import { useChatStore } from '../stores/useChatStore';
import { useCharacterStore } from '../stores/useCharacterStore';
import { currentImageIds, mediaOrigin, origins, rangeStart, resourceType, resourceTypes, storageStates,
  type FileItem, type Origin, type ResourceType, type StorageState } from '../services/resourceCatalog';
import { useEffect, useState, type ReactNode } from 'react';
import { Alert, Box, Button, CircularProgress, Collapse, Dialog, DialogActions, DialogContent, DialogTitle, TextField, MenuItem, FormControlLabel, IconButton, Stack, Switch, Tab, Tabs, Tooltip, Typography } from '@mui/material';
import Refresh from '@mui/icons-material/Refresh';
import Tune from '@mui/icons-material/Tune';
import Download from '@mui/icons-material/Download';
import DeleteOutline from '@mui/icons-material/DeleteOutlineOutlined';
import { useNavigate } from 'react-router-dom';
import { useAuthStore } from '../stores/useAuthStore';
import { useAssistantArtifactStore } from '../stores/useAssistantArtifactStore';
import { useLayoutHeaderActions } from './layout/AppLayoutContext';
import { isCloudSyncEnabled } from '../services/cloudSyncPreference';
import { isAssistantArtifactCloudSyncEnabled, setAssistantArtifactCloudSyncEnabled } from '../services/assistantArtifactCloudSyncPreference';
import { downloadResourceFile, saveLibraryFile, setSyncOptions, syncOptions, type LibraryFile } from '../services/resourceFiles';
import { useChatExtensions } from '../hooks/useChatExtensions';
import { listAssistantSkills, skillLibraryEvent } from '../services/assistantSkills';
import { removeResource, syncResources, useResourceSync } from '../services/resourceSync';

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
  media: FileItem[]; range: string; setRange: (value: string) => void; reload: () => Promise<void>;
  children: (rows: LibraryRow[], filterKey: string) => ReactNode;
};
export default function ResourceLibrary({ children, media, range, setRange, reload }: Props) {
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
  const [tab, setTab] = useState('all');
  const [filtering, setFiltering] = useState(false);
  const [filters, setFilters] = useState<Record<string, string>>({});
  const chats = useChatStore(state => state.chats);
  const characters = useCharacterStore(state => state.characters);
  const [expanded, setExpanded] = useState(false);
  const [remove, setRemove] = useState<LibraryFile>();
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
    setHeaderTitle('资源库');
    return () => setHeaderTitle(null);
  }, [setHeaderTitle]);
  useEffect(() => {
    if (owner) void syncResources(owner);
  }, [owner]);

  const options = owner ? syncOptions(owner) : { files: false, extensions: false };
  const busy = working || state.busy;
  const files = new Map((owner && owner === state.owner ? state.files : []).map(file => [file.key, file]));
  const extensions = new Map<string, { name: string; info: string; time: number; storage: StorageState }>();
  for (const row of summary?.items || []) {
    if (row.deletedAt) continue;
    if (row.kind === 'file') files.set(row.key, { ...row, pending: false });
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
  const conflict = active ? state.conflict : undefined;
  const run = async (action: () => Promise<void>, message: string) => {
    setError('');
    setWorking(true);
    try { await action(); }
    catch { setError(message); }
    finally { setWorking(false); }
  };
  const issue = error || (owner === state.owner && state.error);
  const artifactSync = isAssistantArtifactCloudSyncEnabled();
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
    const local = artifacts.some(a => a.id === item.id);
    const storage = item.remote ? local ? 'synced' : 'remote' : artifactSync ? 'pending' : 'local';
    const actions = <>
          {active && !item.remote && artifactSync && <Button disabled={busy} onClick={() => void run(async () => {
            await useAssistantArtifactStore.getState().pushArtifactsToCloud(item.chatId, [item.id]);
            await syncResources(owner);
          }, '产物未能同步，请检查云空间和网络。')}>同步</Button>}
          <Button disabled={item.remote && !artifactSync && !artifacts.some(a => a.id === item.id)}
            onClick={() => navigate('/chats/' + encodeURIComponent(item.chatId) + '?artifact=' + encodeURIComponent(item.id))}>打开</Button>

    </>;
    rows.push({ id: 'artifact/' + item.id, origin: 'ai', type: resourceType(item.kind === 'image' ? '' : item.title, item.kind),
      time: item.updatedAt, chatId: item.chatId, characterId: linked?.characterId, storage,
      media: linked && { ...linked, name: item.title },
      content: linked ? <Box onClick={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()}>{actions}</Box>
        : <Item title={item.title} detail={'AI 生成 · ' + storageStates[storage] + (item.remote ? ' · ' + size(item.sizeBytes) : '')}>{actions}</Item> });
  }
  for (const item of media) {
    if (referenced.has(item.id)) continue;
    referenced.add(item.id);
    rows.push({ id: 'media/' + item.id, media: item, type: resourceType(item.name, item.category, item.mimeType),
      origin: mediaOrigin(item), time: item.createdAt, characterId: item.characterId, chatId: item.chatId,
      storage: item.syncStatus === 'local-only' ? 'local' : item.syncStatus === 'cloud-only' ? 'remote' : 'synced' });
  }
  for (const item of files.values()) {
    if (special) break;
    const uploaded = summary?.items.some(row => row.kind === 'file' && row.key === item.key && !row.deletedAt);
    const storage = uploaded ? state.files.some(file => file.key === item.key) ? 'synced' : 'remote' : item.pending ? 'pending' : 'local';
    const origin = item.source || 'unknown';
    rows.push({ id: 'file/' + item.key, type: resourceType(item.name), origin, storage, time: item.updatedAt, chatId: item.chatId,
      content: <Item title={item.name} detail={[origins[origin], size(item.sizeBytes), storageStates[storage]].join(' · ')}>
          {active && !uploaded && !item.pending && <Button size="small" disabled={busy} onClick={() => void run(async () => {
            const { localFileData } = await import('../services/resourceFiles');
            await saveLibraryFile(owner, item.name, await localFileData(owner, item.key), true, item);
          }, '文件暂时无法上传。')}>上传</Button>}
          <Tooltip title="下载"><IconButton aria-label="下载" disabled={working} onClick={() => void run(() => downloadResourceFile(owner, item.key, item.name), '无法下载该文件。')}><Download /></IconButton></Tooltip>
          <IconButton aria-label="删除" disabled={busy || !active} onClick={() => setRemove(item)}><DeleteOutline /></IconButton>

      </Item> });
  }
  for (const [id, item] of extensions) {
    if (special) break;
    rows.push({ id, type: 'extension', origin: 'extension', storage: item.storage, time: item.time,
      content: <Item title={item.name} detail={item.info}>{null}</Item> });
  }
  const tabs = Object.entries(resourceTypes).filter(([type]) => type === 'all' || rows.some(row => row.type === type));
  const current = tabs.some(([type]) => type === tab) ? tab : 'all';
  const since = rangeStart(range);
  const visible = rows.filter(row => (current === 'all' || current === row.type) && row.time >= since
    && (!filters.origin || filters.origin === row.origin) && (!filters.storage || filters.storage === row.storage)
    && (!filters.chatId || filters.chatId === row.chatId) && (!filters.characterId || filters.characterId === row.characterId))
    .sort((a,b) => b.time - a.time);
  const controls: [string, string, Record<string,string>][] = [
    ['origin', '来源', origins], ['storage', '存储', storageStates],
    ['chatId', '会话', Object.fromEntries(chats.filter(c => rows.some(row => row.chatId === c.id)).map(c => [c.id, c.name]))],
    ['characterId', '角色', Object.fromEntries(characters.filter(c => rows.some(row => row.characterId === c.id)).map(c => [c.id, c.name]))],
    ['range', '时间', { today: '今天', week: '一周内', month: '一月内', halfYear: '半年内' }],
  ];
  const count = Object.values(filters).filter(Boolean).length + Number(range !== 'all');
  return <>
    <Stack spacing={1.25} sx={{ mb: 2 }}>
      {owner && <>
      <Stack direction="row" sx={{ alignItems: 'center', gap: 0.5 }}>
        <Typography variant="subtitle1" sx={{ flex: 1, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
          {summary ? size(summary.used) + ' / ' + (summary.limit === -1 ? '不限容量' : size(summary.limit)) : '云空间'}
        </Typography>
        <Button size="small" onClick={() => navigate('/membership')}>扩容</Button>
        <IconButton aria-label="刷新资源库" disabled={busy || !active} onClick={() => { void reload(); void syncResources(owner); }}>
          {busy ? <CircularProgress size={20} /> : <Refresh fontSize="small" />}
        </IconButton>
        <IconButton aria-label="同步设置" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}><Tune fontSize="small" /></IconButton>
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
      {extensionError && <Alert severity="warning">无法读取本机扩展，请检查本机存储。</Alert>}
      <Stack direction="row" sx={{ alignItems: 'center', gap: 0.5, minWidth: 0 }}>
        <Tabs value={current} variant="scrollable" onChange={(_, value) => setTab(value)}
          sx={{ flex: 1, minWidth: 0, '& .MuiTab-root': { minWidth: 60, px: 1.5 } }}>
          {tabs.map(([value, label]) => <Tab key={value} value={value} label={label} />)}
        </Tabs>
        {current === 'extension' && <Button size="small" aria-label="管理技能与插件" sx={{ minWidth: 'max-content' }}
          onClick={() => navigate('/settings?tab=plugins')}>管理<Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>技能与插件</Box></Button>}
        <Button sx={{ minWidth: 'max-content' }} aria-expanded={filtering} onClick={() => setFiltering(!filtering)}>筛选{count ? ' (' + count + ')' : ''}</Button>
        {count > 0 && <Button size="small" sx={{ minWidth: 'max-content' }} onClick={() => { setFilters({}); setRange('all'); }}>重置</Button>}
      </Stack>
      <Collapse in={filtering}>
        <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(140px,100%),1fr))', gap: 1.5, pt: 1 }}>
          {controls.map(([key, label, choices]) => Object.keys(choices).length > 0 && <TextField key={key} select size="small" label={label}
            value={key === 'range' ? special ? '' : range === 'all' ? '' : range : filters[key] || ''}
            onChange={event => key === 'range' ? setRange(event.target.value || 'all') : setFilters({ ...filters, [key]: event.target.value })}>
            <MenuItem value="">不限</MenuItem>
            {Object.entries(choices).map(([value, name]) => <MenuItem key={value} value={value}>{name}</MenuItem>)}
          </TextField>)}
        </Box>
        {owner && <Stack direction="row" sx={{ mt: 1 }}>
          <Button size="small" variant={range === 'cloud-only' ? 'outlined' : 'text'} onClick={() => setRange(range === 'cloud-only' ? 'all' : 'cloud-only')}>其余设备媒体</Button>
          <Button size="small" variant={range === 'unreferenced' ? 'outlined' : 'text'} onClick={() => setRange(range === 'unreferenced' ? 'all' : 'unreferenced')}>即将删除的媒体</Button>
        </Stack>}
      </Collapse>
    </Stack>
    {children(visible, JSON.stringify([current, filters, range]))}
    <Dialog open={!!remove} onClose={() => setRemove(undefined)}>
      <DialogTitle>删除文件</DialogTitle>
      <DialogContent sx={{ overflowWrap: 'anywhere' }}>删除「{remove?.name}」及其云端副本？其他设备将无法再下载此文件。</DialogContent>
      <DialogActions>
        <Button onClick={() => setRemove(undefined)}>取消</Button>
        <Button color="error" disabled={busy} onClick={() => {
          if (remove) void run(() => removeResource(owner, remove), '删除失败，请刷新后重试。');
          setRemove(undefined);
        }}>删除</Button>
      </DialogActions>
    </Dialog>
  </>;
}
