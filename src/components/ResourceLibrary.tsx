import { ResourceProgress } from './ResourceProgress';
import { displaySummary } from '../services/resourcePolicy';
import { AnalysisControls } from './ResourceInsights';
import { analysisSettings, formatInsight, nextPart } from '../services/resourceInsights';
import { useChatStore } from '../stores/useChatStore';
import { useCharacterStore } from '../stores/useCharacterStore';
import { currentImageIds, mediaOrigin, origins, rangeStart, resourceType, resourceTabs, storageStates,
  type FileItem, type Origin, type ResourceType, type StorageState } from '../services/resourceCatalog';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, Badge, Box, Button, CircularProgress, Collapse, Fab, Snackbar, TextField, MenuItem, FormControlLabel, IconButton, Stack, Switch, Tooltip, Typography } from '@mui/material';
import {
  RefreshCwIcon as Refresh,
  SettingsIcon,
  SlidersHorizontalIcon as Tune,
  UploadIcon,
} from '../icons';
import { useNavigate } from 'react-router-dom';
import { useAuthStore } from '../stores/useAuthStore';
import { getAssistantArtifactCurrentContent, useAssistantArtifactStore } from '../stores/useAssistantArtifactStore';
import { useLayoutHeaderActions } from './layout/AppLayoutContext';
import { isCloudSyncEnabled } from '../services/cloudSyncPreference';
import { isAssistantArtifactCloudSyncEnabled, setAssistantArtifactCloudSyncEnabled } from '../services/assistantArtifactCloudSyncPreference';
import { initialVersionId, stableResourceId } from '../services/resourceIdentity';
import { analysisEvent, analysisKind, queueAnalysis, libraryOwner, listLocalFiles, resourceEvent, uploadLibraryFile, updateLibraryResource, setSyncOptions, syncOptions, type LibraryFile } from '../services/resourceFiles';
import { useChatExtensions } from '../hooks/useChatExtensions';
import { listAssistantSkills, skillLibraryEvent } from '../services/assistantSkills';
import { ResourceChips } from './ResourcePreview';
import { syncResources, useResourceSync } from '../services/resourceSync';

function size(bytes: number) {
  if (bytes < 1024) return bytes + ' B';
  const exponent = Math.min(3, Math.floor(Math.log(bytes) / Math.log(1024)));
  return (bytes / 1024 ** exponent).toFixed(1) + [' B', ' KB', ' MB', ' GB'][exponent];
}
const groups = [
  ['图片', 'primary.main', ['image']], ['音视频', 'info.main', ['audio', 'video']],
  ['附件与导出', 'warning.main', ['file']], ['产物', 'success.main', ['artifact']], ['扩展', 'secondary.main', ['skill', 'plugin']],
] as const;

function Item({ title, detail, children }: { title: string; detail: string; children: ReactNode }) {
  return <Stack direction="row" sx={{ alignItems: 'center', gap: 1, py: 1 }}>
    <Box sx={{ flex: 1, minWidth: 0 }}>
      <Typography variant="body2" noWrap title={title}>{title}</Typography>
      <Typography variant="caption" color="text.secondary">{detail}</Typography>
    </Box>
    {children}
  </Stack>;
}

export type LibraryRow = {
  id: string; type: ResourceType; origin: Origin; storage: StorageState; time: number;
  chatId?: string; characterId?: string; media?: FileItem; content?: ReactNode;
};
type Props = {
  picking?: boolean; media: FileItem[]; range: string; setRange: (value: string) => void; reload: () => Promise<void>;
  children: (rows: LibraryRow[], filterKey: string) => ReactNode;
};
export default function ResourceLibrary({ picking, children, media, range, setRange, reload }: Props) {
  const navigate = useNavigate();
  const { setHeaderTitle } = useLayoutHeaderActions();
  const user = useAuthStore(state => state.user);
  const authMode = useAuthStore(state => state.authMode);
  const cloud = authMode === 'cloud';
  const account = authMode + ':' + (user?.id ?? 'local');
  const { settings } = useChatExtensions(account);
  const owner = cloud ? user?.id ?? '' : '';
  const state = useResourceSync();
  const active = owner && owner === state.owner && isCloudSyncEnabled() && user?.cloudSyncEntitled !== false;
  const summary = active ? state.summary : undefined;
  const budget = analysisSettings(owner || 'local');
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState('all');
  const [filtering, setFiltering] = useState(false);
  const [filters, setFilters] = useState<Record<string, string>>({});
  const chats = useChatStore(state => state.chats);
  const characters = useCharacterStore(state => state.characters);
  const [expanded, setExpanded] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const [notice, setNotice] = useState('');
  const [localFiles, setLocalFiles] = useState<LibraryFile[]>([]);
  useEffect(() => {
    let current = true;
    let timer: number;
    const read = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void listLocalFiles(owner || 'local').then(files => {
        if (current) setLocalFiles(files);
      }, () => { if (current) setError('本机文件读取失败'); }), 80);
    };
    read();
    window.addEventListener(analysisEvent, read);
    window.addEventListener(resourceEvent, read);
    return () => { current = false; window.clearTimeout(timer); window.removeEventListener(analysisEvent, read); window.removeEventListener(resourceEvent, read); };
  }, [owner, state.files]);
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const [, refresh] = useState(0);
  useEffect(() => {
    const changed = () => refresh(n => n + 1);
    window.addEventListener(skillLibraryEvent, changed);
    return () => window.removeEventListener(skillLibraryEvent, changed);
  }, []);
  const artifacts = useAssistantArtifactStore(s => s.items);
  useEffect(() => {
    if (picking) return;
    setHeaderTitle('资源库');
    return () => setHeaderTitle(null);
  }, [picking, setHeaderTitle]);
  useEffect(() => {
    if (owner) void syncResources(owner);
  }, [owner]);

  const options = owner ? syncOptions(owner) : { files: false, extensions: false };
  const busy = working || state.busy;
  const files = new Map(localFiles.map(file => [file.resourceId || file.key, file]));
  const covered = new Set(localFiles.flatMap(file => file.versions?.map(v => v.checksum) ?? [file.key]));
  for (const index of summary?.catalogue ?? []) {
    if (!index.deleted) for (const version of index.versions) covered.add(version.checksum);
  }
  const extensions = new Map<string, { name: string; info: string; time: number; storage: StorageState }>();
  for (const row of summary?.items || []) {
    if (row.deletedAt) continue;
    if (row.kind === 'file' && !covered.has(row.key)) {
      files.set(row.key, { ...row, pending: false, remoteOnly: true });
      covered.add(row.key);
    }
    if (row.kind === 'skill' || row.kind === 'plugin') extensions.set(row.kind + row.key,
      { name: row.name, time: row.updatedAt, storage: 'remote', info: (row.kind === 'skill' ? '技能' : '插件') + ' · 云端 · ' + size(row.sizeBytes) });
  }
  let extensionError = !settings;
  try {
    const local = [
      ...(settings?.plugins ?? []).map(p => ({ kind: 'plugin', key: p.language, name: p.name, enabled: p.enabled })),
      ...listAssistantSkills(account).map(s => ({ kind: 'skill', key: s.name, name: s.name, enabled: s.enabled !== false })),
    ];
    for (const item of local) {
      const id = item.kind + item.key;
      const info = extensions.get(id)?.info ?? (item.kind === 'skill' ? '技能' : '插件') + ' · 本机';
      extensions.set(id, { name: item.name, time: extensions.get(id)?.time ?? 0, storage: extensions.has(id) ? 'synced' : 'local', info: info + (item.enabled ? ' · 已启用' : ' · 已停用') });
    }
  } catch { extensionError = true; }
  const products = new Map((summary?.artifacts ?? []).map(item => [item.id, { ...item, remote: true }]));
  for (const item of artifacts) {
    if (item.deletedAt) products.delete(item.id);
    else if ((products.get(item.id)?.updatedAt ?? -1) < item.updatedAt) products.set(item.id, { ...item, ...currentImageIds(item), remote: false, sizeBytes: 0 });
  }
  const artifactSync = isAssistantArtifactCloudSyncEnabled();
  useEffect(() => {
    if (!artifactSync || !summary) return;
    const currentArtifacts = useAssistantArtifactStore.getState().items;
    const missing = summary.artifacts.filter(item => !currentArtifacts.some(local => local.id === item.id && local.updatedAt >= item.updatedAt));
    const chats = new Set(missing.map(item => item.chatId));
    void (async () => {
      for (const id of chats) await useAssistantArtifactStore.getState().refreshArtifactsFromCloud(id);
    })().catch(() => setError('部分云端产物预览未能加载'));
  }, [summary, artifactSync]);
  const conflict = active ? state.conflict : undefined;
  const run = async (action: () => Promise<void>, message: string) => {
    setError('');
    setWorking(true);
    try { await action(); }
    catch { setError(message); }
    finally { setWorking(false); }
  };
  const issue = error || (owner === state.owner && state.error);
  const usage = groups.map(([label, color, keys]) => ({ label, color,
    bytes: keys.reduce((n, key) => n + (summary?.totals[key] ?? 0), 0) }));

  const rows: LibraryRow[] = [];
  const referenced = new Set<string>();
  const byId = new Map(media.map(item => [item.id, item]));
  const special = range === 'unreferenced' || range === 'cloud-only';
  for (const item of products.values()) {
    if (special) break;
    const ids = item.mediaIds ?? [];
    const linked = ids.map(id => byId.get(id)).find(asset => asset && !referenced.has(asset.id));
    if (linked) referenced.add(linked.id);
    // Additional full-size images remain individually accessible.
    for (const id of item.thumbnailIds ?? []) referenced.add(id);
    const local = artifacts.find(a => a.id === item.id);
    const storage = item.remote ? local ? 'synced' : 'remote' : artifactSync ? 'pending' : 'local';
    const actions = <>
          {active && !item.remote && artifactSync && <Button disabled={busy} onClick={() => void run(async () => {
            await useAssistantArtifactStore.getState().pushArtifactsToCloud(item.chatId, [item.id]);
            await syncResources(owner);
          }, '产物未能同步，请检查云空间和网络。')}>同步</Button>}
          <Button disabled={item.remote && !artifactSync && !artifacts.some(a => a.id === item.id)}
            onClick={() => navigate('/chats/' + encodeURIComponent(item.chatId) + '?artifact=' + encodeURIComponent(item.id))}>打开</Button>

    </>;
    const identity = { resourceId: stableResourceId('artifact/' + item.id),
      versionId: initialVersionId('artifact/' + item.id + '/' + (local?.currentVersionId || item.updatedAt)) };
    rows.push({ id: 'artifact/' + item.id, origin: 'ai', type: resourceType(item.kind === 'image' ? '' : item.title, item.kind),
      time: item.updatedAt, chatId: item.chatId, characterId: linked?.characterId, storage,
      media: linked ? { ...linked, ...identity, name: item.title, artifactId: item.id } : { ...identity,
        id: 'artifact/' + item.id, artifactId: item.id, chatId: item.chatId, name: item.title, url: '',
        category: item.kind, kind: item.kind, mimeType: '', createdAt: item.updatedAt, deletedAt: null,
        sizeBytes: item.sizeBytes, textContent: local ? getAssistantArtifactCurrentContent(local) : undefined,
        description: 'AI 生成 · ' + storageStates[storage],
      },
      content: <Box onClick={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()}>{actions}</Box> });
  }
  const generated = new Map([...files.values()].filter(f => f.generated && f.versions?.length === 1).map(f => [f.key, f]));
  const merged = new Set<string>();
  for (const item of media) {
    if (item.resourceKey || (item.libraryId && item.id !== item.libraryId && byId.has(item.libraryId)) || referenced.has(item.id) || (item.kind === 'file' && item.checksum && covered.has(item.checksum))) continue;
    referenced.add(item.id);
    const work = !special && item.checksum ? generated.get(item.checksum) : undefined;
    if (work?.resourceId) merged.add(work.resourceId);
    const resourceId = work?.resourceId || item.resourceId || stableResourceId('media/' + item.id);
    const versionId = work?.versionId || item.versionId || initialVersionId(resourceId + '/' + (item.checksum || item.createdAt));
    rows.push({ id: 'media/' + item.id, media: { ...item, resourceId, versionId, libraryFile: work, name: work?.name || item.name }, type: resourceType(item.name, item.category, item.mimeType),
      origin: mediaOrigin(item), time: item.createdAt, characterId: item.characterId, chatId: item.chatId,
      storage: item.syncStatus === 'local-only' ? 'local' : item.syncStatus === 'cloud-only' ? 'remote' : 'synced' });
  }
  for (const item of files.values()) {
    if (special) break;
    if (item.resourceId && merged.has(item.resourceId)) continue;
    const enrolled = item.indexPending !== false || !!item.indexRevision;
    const uploaded = enrolled && summary?.items.some(row => row.kind === 'file' && row.key === item.key && !row.deletedAt);
    const storage = item.indexPending ? 'pending' : uploaded ? state.files.some(file => file.key === item.key && !file.remoteOnly) ? 'synced' : 'remote' : item.pending ? 'pending' : 'local';
    const origin = item.generated ? 'ai' : item.source === 'chat' ? 'upload' : item.source || 'unknown';
    const type = resourceType(item.name, '', item.mimeType || '');
    const kind = analysisKind(item);
    const status = item.analysis === 'model' ? (kind === 'video' ? '需要视频理解模型' : kind === 'document' ? '需要文本模型' : '需要图片理解模型')
      : item.analysis === 'failed' ? '分析失败' : item.analysis === 'running' ? '分析中' : item.analysis ? '等待分析' : '未分析';
    const doc = item.documentIndex;
    const deep = doc && nextPart(doc, budget);
    const unprocessed = kind && !item.semanticSummary;
    const retry = unprocessed && (item.analysis === 'failed' || !item.analysis) && storage !== 'remote';
    rows.push({ id: 'file/' + (item.resourceId || item.key), type, origin, storage, time: item.updatedAt, chatId: item.chatId,
      media: { id: 'file/' + (item.resourceId || item.key), libraryFile: item, resourceId: item.resourceId, versionId: item.versionId, name: item.edits?.title || item.name, url: '', mimeType: item.mimeType || '',
        sizeBytes: item.sizeBytes, kind: 'file', category: type, createdAt: item.updatedAt, deletedAt: null, chatId: item.chatId,
        semanticSummary: item.semanticSummary && displaySummary(item), resourceKey: item.key,
        description: displaySummary(item) || (unprocessed ? status : [origins[origin], item.workspace ? '工作区' : storageStates[storage]].join(' · ')) },
      content: <>
        {doc && <Typography sx={{ display: 'block' }} variant="caption" color="text.secondary">
          {item.deepAnalysis === 'failed' ? '深读失败' : deep && item.deepAnalysis === 'model' ? '等待模型' :
            deep ? '深读中' : '已深读'} · {doc.parts.length}/{doc.total} {doc.pdf ? '页' : '段'}
        </Typography>}
        {retry && <Button size="small" disabled={working} onPointerDown={event => event.stopPropagation()}
          onClick={event => { event.stopPropagation(); void run(() => queueAnalysis(libraryOwner(), item), '无法加入分析队列'); }}>
          {item.analysis === 'failed' ? '重试分析' : '分析'}
        </Button>}
        {active && !uploaded && !item.pending && !item.indexPending && item.sizeBytes <= 10 * 1024 * 1024 && <Button size="small" disabled={busy}
        onPointerDown={event => event.stopPropagation()} onClick={event => {
          event.stopPropagation();
          void run(async () => {
            await updateLibraryResource(owner, item, { sync: true });
          }, '文件暂时无法上传。');
        }}>同步</Button>}</> });
  }
  for (const [id, item] of extensions) {
    if (special || picking) break;
    rows.push({ id, type: 'extension', origin: 'extension', storage: item.storage, time: item.time,
      content: <Item title={item.name} detail={item.info}>{null}</Item> });
  }
  const tabs = resourceTabs(rows);
  const current = tabs.some(([type]) => type === tab) ? tab : 'all';
  const since = rangeStart(range);
  const keyword = query.trim().toLowerCase();
  const visible = rows.filter(row => (!keyword || row.media && ([row.media.name, row.media.libraryFile?.edits?.note, row.media.libraryFile?.insight?.objects?.map(o => [o.label,...o.tags].join(" ")).join(" "), row.media.semanticSummary, row.media.videoDescription, row.media.promptText].join(' ').toLowerCase().includes(keyword)
    || row.media.libraryFile?.documentIndex?.parts.some(part => formatInsight(part).toLowerCase().includes(keyword)))) && (current === 'all' || current === row.type || (current === 'upload' && row.origin === 'upload')) && row.time >= since
    && (!filters.favorite || row.media?.libraryFile?.edits?.favorite) && (!filters.origin || filters.origin === row.origin) && (!filters.storage || filters.storage === row.storage)
    && (!filters.chatId || filters.chatId === row.chatId) && (!filters.characterId || filters.characterId === row.characterId))
    .sort((a,b) => b.time - a.time);
  const controls: [string, string, Record<string,string>][] = [
    ['origin', '来源', origins], ['storage', '存储', storageStates],
    ['chatId', '会话', Object.fromEntries(chats.filter(c => rows.some(row => row.chatId === c.id)).map(c => [c.id, c.name]))],
    ['characterId', '角色', Object.fromEntries(characters.filter(c => rows.some(row => row.characterId === c.id)).map(c => [c.id, c.name]))],
    ['favorite', '收藏', { yes: '仅看收藏' }],
    ['range', '时间', { today: '今天', week: '一周内', month: '一月内', halfYear: '半年内' }],
  ];
  const count = Number(!!keyword) + Object.values(filters).filter(Boolean).length + Number(range !== 'all');
  return <>
    <Stack spacing={1.25} sx={{ mb: 2 }}>
      {!picking && owner && <>
      <Stack direction="row" sx={{ alignItems: 'center', gap: 0.5 }}>
        <Typography variant="subtitle1" sx={{ flex: 1, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
          {summary ? size(summary.used) + ' / ' + (summary.limit === -1 ? '不限容量' : size(summary.limit)) : '云空间'}
        </Typography>
        <Button size="small" onClick={() => navigate('/membership')}>扩容</Button>
        <IconButton aria-label="刷新资源库" disabled={busy || !active} onClick={() => { void reload(); void syncResources(owner); }}>
          {busy ? <CircularProgress size={20} /> : <Refresh fontSize="small" />}
        </IconButton>
        <IconButton aria-label="资源与同步设置" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}><SettingsIcon fontSize="small" /></IconButton>
      </Stack>
      {summary && <>
        <Box sx={{ display: 'flex', height: 8, borderRadius: 4, overflow: 'hidden', bgcolor: 'action.hover' }}>
          {usage.map(g => <Box key={g.label} sx={{ bgcolor: g.color, width: g.bytes / Math.max(summary.used, summary.limit, 1) * 100 + '%' }} />)}
        </Box>
        <Stack direction="row" sx={{ gap: 1.5, flexWrap: 'wrap' }}>
          {usage.map(g => <Typography key={g.label} variant="caption" color="text.secondary">
            <Box component="span" sx={{ display: 'inline-block', mr: 0.5, width: 7, height: 7, borderRadius: '50%', bgcolor: g.color }} />
            {g.label} {size(g.bytes)}
          </Typography>)}
        </Stack>
      </>}
      {active ? <Collapse in={expanded}>
        <Stack direction="row" sx={{ flexWrap: 'wrap' }}>
          {(['extensions', 'files'] as const).map(key => <FormControlLabel key={key} label={key === 'files' ? '自动同步新附件和导出文件' : '技能与插件'}
            control={<Switch size="small" checked={options[key]} disabled={busy} onChange={(_, value) => {
              setSyncOptions(owner, { ...options, [key]: value });
              refresh(n => n + 1);
            }} />} />)}
          <FormControlLabel label="AI 产物" control={<Switch size="small" disabled={busy || !user?.assistantArtifactCloudSyncEntitled}
            checked={artifactSync} onChange={(_, enabled) => {
              setAssistantArtifactCloudSyncEnabled(enabled);
              refresh(n => n + 1);
              if (enabled) void run(async () => {
                for (const chatId of new Set(artifacts.map(item => item.chatId))) {
                  await useAssistantArtifactStore.getState().pushArtifactsToCloud(chatId);
                }
                await syncResources(owner);
              }, '部分产物未能上传，请检查云空间和网络。');
            }} />} />
        </Stack>
      </Collapse> : <Typography variant="body2" color="text.secondary">云同步未开启</Typography>}
      {issue && <Alert severity="warning" action={<Button size="small" disabled={busy} onClick={() => { setError(''); void syncResources(owner); }}>重试</Button>}>{issue}</Alert>}
      {conflict && <Alert severity="warning">
        「{conflict.name}」与云端有不同的修改
        <Box>{(['local', 'cloud'] as const).map(keep => <Button key={keep} disabled={busy}
          onClick={() => void syncResources(owner, { conflict, keep })}>{keep === 'local' ? '保留本机版本' : '采用云端版本'}</Button>)}</Box>
      </Alert>}
      </>}
      {!picking && !owner && <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
        <Button size="small" startIcon={<SettingsIcon fontSize="small" />} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>资源分析</Button>
      </Box>}
      {!picking && <Collapse in={expanded} unmountOnExit>
        <AnalysisControls owner={owner || 'local'} refresh={() => refresh(n => n + 1)} />
      </Collapse>}
      {(!owner || picking) && error && <Alert severity="error" onClose={() => setError('')}>{error}</Alert>}
      {!picking && extensionError && <Alert severity="warning">无法读取本机扩展，请检查本机存储。</Alert>}
      <Stack direction="row" sx={{ alignItems: 'center', gap: 0.5, minWidth: 0 }}>
        <ResourceChips singleRow tabs={tabs} current={current} onChange={setTab} />
        <Tooltip title="筛选">
          <IconButton aria-label={count ? `筛选，已启用 ${count} 项` : '筛选'} aria-expanded={filtering}
            color={filtering || count ? 'primary' : 'default'} onClick={() => setFiltering(!filtering)}
            sx={{ flexShrink: 0, p: 1 }}>
            <Badge badgeContent={count} color="primary" sx={{ '& .MuiBadge-badge': { minWidth: 15, height: 15, px: .4, fontSize: 10 } }}>
              <Tune fontSize="small" />
            </Badge>
          </IconButton>
        </Tooltip>
      </Stack>
      {current === 'extension' && <Button size="small" sx={{ alignSelf: 'flex-start' }}
        onClick={() => navigate('/settings?tab=plugins')}>管理技能与插件</Button>}
      <Collapse in={filtering}>
        <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(140px,100%),1fr))', gap: 1.5, pt: 1 }}>
          <TextField label="文件名、标签或内容" size="small" value={query} onChange={event => setQuery(event.target.value)} />
          {controls.map(([key, label, choices]) => Object.keys(choices).length > 0 && <TextField key={key} select size="small" label={label}
            value={key === 'range' ? special ? '' : range === 'all' ? '' : range : filters[key] || ''}
            onChange={event => key === 'range' ? setRange(event.target.value || 'all') : setFilters({ ...filters, [key]: event.target.value })}>
            <MenuItem value="">不限</MenuItem>
            {Object.entries(choices).map(([value, name]) => <MenuItem key={value} value={value}>{name}</MenuItem>)}
          </TextField>)}
        </Box>
        <Stack direction="row" sx={{ mt: 1, flexWrap: 'wrap' }}>
          {!picking && owner && <>
          <Button size="small" variant={range === 'cloud-only' ? 'outlined' : 'text'} onClick={() => setRange(range === 'cloud-only' ? 'all' : 'cloud-only')}>其余设备媒体</Button>
          <Button size="small" variant={range === 'unreferenced' ? 'outlined' : 'text'} onClick={() => setRange(range === 'unreferenced' ? 'all' : 'unreferenced')}>即将删除的媒体</Button>
          </>}
          {count > 0 && <Button size="small" onClick={() => { setQuery(''); setFilters({}); setRange('all'); }}>重置筛选</Button>}
        </Stack>
      </Collapse>
    </Stack>
    {children(visible, JSON.stringify([current, filters, range]))}
    <input hidden multiple type="file" ref={picker} onChange={event => {
      const selected = Array.from(event.target.files ?? []);
      event.target.value = '';
      if (!selected.length) return;
      const account = libraryOwner();
      void run(async () => {
        let failed = 0;
        for (const file of selected) {
          try { await uploadLibraryFile(account, file); }
          catch { failed++; }
        }
        setRange('all');
        setFilters({});
        setTab('upload');
        if (failed) setError(failed + ' 个文件未能上传，请检查存储权限和文件大小。内置存储单个文件上限为 10 MB。');
        else setNotice('已保存到资源库');
      }, '上传失败，请重试。');
    }} />
    {!picking && <ResourceProgress owner={owner || 'local'} files={localFiles} />}
    {!picking && <Tooltip title="上传文件"><Fab color="primary" aria-label="上传文件" disabled={working}
      onClick={() => picker.current?.click()} sx={{ position: 'fixed', right: { xs: 20, md: 36 }, bottom: 'calc(80px + env(safe-area-inset-bottom))' }}>
      {working ? <CircularProgress size={22} /> : <UploadIcon />}
    </Fab></Tooltip>}
    <Snackbar open={!!notice} message={notice} autoHideDuration={2400} onClose={() => setNotice('')} />
  </>;
}
