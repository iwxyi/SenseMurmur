import { useStoredMedia } from '../hooks/useLocalChatImage';
import { readMediaOriginal, mediaPath } from '../services/mediaOriginal';
import { downloadBlob } from '../utils/downloadImage';
import { mediaPressSx, selectionCountSx, selectionMarkSx } from '../styles/interaction';
import { ResourceVersionsDialog } from '../components/ResourceVersionsDialog';
import { ResourceEditor } from '../components/ResourceEditor';
import { insightVersion } from '../services/resourcePolicy';
import { InsightDialog } from '../components/ResourceInsights';
import { resourceSources, selectionProblem, sourceKey, type PickerLimits, type ResourceSource } from '../services/libraryAttachments';
import ResourceLibrary, { type LibraryRow } from '../components/ResourceLibrary';
import { syncResources } from '../services/resourceSync';
import { useCallback, useEffect, useRef, useState, useMemo } from 'react';
import { Alert, Box, Button, Card, CardContent, Checkbox, CircularProgress, Dialog, DialogActions, DialogTitle, DialogContent, IconButton, Menu, MenuItem, ListItemButton, ListItemText, Slider, Snackbar, Typography } from '@mui/material';
import {
  StarFilledIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  Trash2Icon as DeleteOutlineIcon,
  XIcon as CloseIcon,
  FileIcon as InsertDriveFileOutlinedIcon,
  ImageIcon as ImageOutlinedIcon,
  FileAudioIcon as AudioFileOutlinedIcon,
  MonitorPlayIcon as OndemandVideoIcon,
  PlayIcon as PlayArrowIcon,
  PauseIcon,
  EllipsisVerticalIcon as MoreVertIcon,
  CircleHelpIcon as HelpOutlineIcon,
} from '../icons';
import { api } from '../services/api';
import { useLayoutHeaderActions } from '../components/layout/AppLayoutContext';
import { useNavigate } from 'react-router-dom';
import { useAuthStore } from '../stores/useAuthStore';
import { useMessageStore } from '../stores/useMessageStore';
import { useChatStore } from '../stores/useChatStore';
import { useCharacterStore } from '../stores/useCharacterStore';
import { deleteFileItems } from '../services/fileDeletion';

import ResourcePreview from '../components/ResourcePreview';
import { downloadResourceFile, libraryOwner, libraryRecord, analysisKind, controlResource, type LibraryFile } from '../services/resourceFiles';
import { getVisualReferenceImages } from '../types/character';
import { messageFiles, type FileItem } from '../services/resourceCatalog';

function icon(category: string, name = '') {
  const marker = `${category} ${name}`.toLowerCase();
  if (/(audio|voice|语音|音频|\.mp3$|\.wav$|\.ogg$|\.m4a$)/i.test(marker)) return <AudioFileOutlinedIcon />;
  if (/(video|视频|\.mp4$|\.webm$|\.mov$)/i.test(marker)) return <OndemandVideoIcon />;
  if (/(image|photo|picture|图片|照片|头像|形象|背景|表情|\.png$|\.jpe?g$|\.gif$|\.webp$|\.svg$)/i.test(marker)) return <ImageOutlinedIcon />;
  return <InsertDriveFileOutlinedIcon />;
}
function formatSize(size: number) { if (!Number.isFinite(size) || size <= 0) return '0'; return size < 1024*1024 ? `${Math.max(1, Math.round(size/1024))} KB` : `${(size/1024/1024).toFixed(1)} MB`; }
function isImageItem(item: { category: string; mimeType?: string; url?: string }) { return Boolean(item.url) && (item.mimeType?.startsWith('image/') || ['image', 'sticker', 'avatar', 'character', 'background'].includes(item.category)); }
function isVideoItem(item: { category: string; mimeType?: string; url?: string }) { return Boolean(item.url) && !item.url?.startsWith('local-video:') && (item.mimeType?.startsWith('video/') || item.category === 'video'); }
function formatAudioTime(value: number) { if (!Number.isFinite(value) || value < 0) return '0:00'; const minutes = Math.floor(value / 60); const seconds = Math.floor(value % 60).toString().padStart(2, '0'); return `${minutes}:${seconds}`; }

function AudioTile({ url, onOpen }: { url: string; onOpen?: () => void }) {
  const audioOriginal = useStoredMedia(url, 'audio');
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return undefined;
    const sync = () => { setCurrentTime(audio.currentTime || 0); setDuration(Number.isFinite(audio.duration) ? audio.duration : 0); };
    const ended = () => { setPlaying(false); sync(); };
    audio.addEventListener('loadedmetadata', sync); audio.addEventListener('timeupdate', sync); audio.addEventListener('ended', ended);
    return () => { audio.removeEventListener('loadedmetadata', sync); audio.removeEventListener('timeupdate', sync); audio.removeEventListener('ended', ended); };
  }, []);
  const togglePlayback = async () => { const audio = audioRef.current; if (!audio) return; if (audio.paused) { await audio.play(); setPlaying(true); } else { audio.pause(); setPlaying(false); } };
  return <Box onClick={(event) => event.stopPropagation()} onDoubleClick={() => onOpen?.()} sx={{ width: '100%', height: '100%', position: 'relative', display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', gap: 0, px: 1, pt: 1, pb: .5 }}>
    <audio ref={audioRef} src={audioOriginal.src} preload="metadata" style={{ display: 'none' }} />
    <IconButton aria-label={playing ? '暂停语音' : '播放语音'} size="small" onClick={() => void togglePlayback()} sx={{ p: .25, alignSelf: 'center', mt: .25 }}>{playing ? <PauseIcon /> : <PlayArrowIcon />}</IconButton>
    <Box sx={{ width: '78%', display: 'flex', justifyContent: 'flex-end', minHeight: 17 }}>{playing && <Typography variant="caption" color="text.secondary" sx={{ fontVariantNumeric: 'tabular-nums' }}>{formatAudioTime(currentTime)} / {formatAudioTime(duration)}</Typography>}{!playing && duration > 0 && <Typography variant="caption" color="text.secondary" sx={{ fontVariantNumeric: 'tabular-nums' }}>{formatAudioTime(duration)}</Typography>}</Box>
    <Slider aria-label="语音进度" size="small" value={duration ? currentTime : 0} max={duration || 1} onChange={(_, value) => { const next = Array.isArray(value) ? value[0] : value; if (audioRef.current) audioRef.current.currentTime = next; setCurrentTime(next); }} sx={{ width: '78%', py: .25, mt: -.25 }} />
  </Box>;
}

export default function FilesPage() {
  const account = useAuthStore(state => state.user?.id);
  return <Box sx={{ maxWidth: 1160, mx: 'auto', p: { xs: 2, md: 4 }, pb: 8 }}>
    <MediaLibrary key={account} />
  </Box>;
}

type Picker = {
  close: () => void;
  selected: FileItem[];
  toggle: (item: FileItem) => void;
  removed: (items: FileItem[]) => void;
  limits: PickerLimits;
};
export function ResourcePicker({ limits, close, attach }: {
  limits: PickerLimits; close: () => void; attach: (items: FileItem[]) => void;
}) {
  const [selected, setSelected] = useState<FileItem[]>([]);
  const [warning, setWarning] = useState('');
  async function attachCurrent() {
    try {
      const owner = libraryOwner();
      const fresh: FileItem[] = [];
      for (const item of selected) {
        const file = item.libraryFile && await libraryRecord(owner,item.libraryFile.resourceId || item.libraryFile.key);
        if (item.libraryFile && !file && !('revision' in item.libraryFile)) throw new Error('资源已移除');
        const current = file ? { ...item, libraryFile:file, resourceKey:file.key, mimeType:file.mimeType || item.mimeType, sizeBytes:file.sizeBytes, name:file.edits?.title || file.name } : item;
        const problem = selectionProblem(current,limits,fresh);
        if (problem) return setWarning(problem);
        fresh.push(current);
      }
      if (owner === libraryOwner()) attach(fresh);
    } catch { setWarning('文件状态已变化，请重新选择'); }
  }
  const toggle = (item: FileItem) => {
    setWarning('');
    if (selected.some(other => other.id === item.id)) {
      setSelected(selected.filter(other => other.id !== item.id));
      return;
    }
    const prior = limits.remaining === 1 ? [] : selected;
    const problem = selectionProblem(item, limits, prior);
    if (problem) {
      const file = item.libraryFile;
      if (file?.analysis === 'queued' && !file.task?.hold) void controlResource(libraryOwner(),file.key,'chat')
        .catch(() => setWarning('无法调整分析优先级'));
      return setWarning(problem);
    }
    setSelected([...prior, item]);
  };
  return <Dialog open onClose={close} fullWidth maxWidth="md" aria-labelledby="library-picker-title"
    sx={{ '& .MuiDialog-paper': { m: { xs: 1, sm: 3 }, width: '100%', height: '82dvh', maxHeight: '94dvh' } }}>
    <DialogTitle id="library-picker-title" sx={{ display: 'flex', alignItems: 'center', py: 1.25 }}>
      资源库<IconButton sx={{ ml: 'auto' }} aria-label="关闭资源库" onClick={close}><CloseIcon /></IconButton>
    </DialogTitle>
    <DialogContent sx={{ px: { xs: 1.5, sm: 2.5 } }}>
      <MediaLibrary picker={{ selected, limits, toggle, close,
        removed: removed => setSelected(current => current.filter(item => !removed.some(other => item.id === other.id))) }} />
    </DialogContent>
    {warning && <Alert severity="info" onClose={() => setWarning('')}>{warning}</Alert>}
    <DialogActions sx={{ px: 2, py: 1.5 }}>
      <Typography variant="body2" color="text.secondary" sx={{ mr: 'auto' }}>已选 {selected.length} / {limits.remaining}</Typography>
      <Button onClick={close}>取消</Button>
      <Button variant="contained" disabled={!selected.length || selected.length > limits.remaining} onClick={() => void attachCurrent()}>添加到聊天</Button>
    </DialogActions>
  </Dialog>;
}

function MediaLibrary({ picker }: { picker?: Picker }) {
  const picking = !!picker;
  const authMode = useAuthStore(state => state.authMode);
  const [allItems, setAllItems] = useState<FileItem[]>([]);
  const [range, setRange] = useState('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const isUnreferenced = range === 'unreferenced';
  const isCloudOnly = range === 'cloud-only';
  const loadSequence = useRef(0);
  const load = useCallback(async () => {
    const sequence = ++loadSequence.current;
    setLoading(true);
    setError('');
    const messageState = useMessageStore.getState();
    const localMessages = Array.from(new Map([...messageState.messages,
      ...Object.values(messageState.messageWindowsByChatId).flatMap(window => window.messages)].map(m => [m.id, m])).values());
    const localItems = messageFiles(localMessages);
    for (const character of useCharacterStore.getState().characters) {
      const images = getVisualReferenceImages(character);
      const visual = { name: character.name, createdAt: character.updatedAt || character.createdAt, deletedAt: null,
        characterId: character.id, characterName: character.name, sourceType: 'character-visual', syncStatus: 'local-only' };
      if (!character.isPreset && character.avatar && !images.some(image => image.url === character.avatar)) localItems.push({
        ...visual, id: 'avatar/' + character.id, url: character.avatar, category: 'avatar', kind: 'avatar',
        sizeBytes: 0, mimeType: 'image/png', description: '头像',
      });
      for (const asset of [...images, ...(character.visualIdentity?.sheets ?? [])]) {
        if (!asset.url) continue;
        const assetId = 'assetId' in asset && typeof asset.assetId === 'string' ? asset.assetId : undefined;
        localItems.push({ ...visual, id: assetId || asset.id, url: asset.url, mimeType: asset.mimeType || 'image/png',
          sizeBytes: 'sizeBytes' in asset && typeof asset.sizeBytes === 'number' ? asset.sizeBytes : 0,
          kind: 'character', category: 'character', createdAt: asset.createdAt || visual.createdAt,
          semanticSummary: 'visionDescription' in asset && typeof asset.visionDescription === 'string' ? asset.visionDescription : undefined,
          promptText: asset.generationPrompt, description: asset.label || '形象图', syncStatus: authMode === 'cloud' && assetId ? 'synced' : 'local-only' });
      }
    }
    for (const chat of useChatStore.getState().chats) {
      for (const category of ['avatar', 'background'] as const) {
        const url = chat.groupVisual?.[category === 'avatar' ? 'avatarUrl' : 'backgroundUrl'];
        if (!url) continue;
        localItems.push({ id: 'group/' + category + '/' + chat.id, chatId: chat.id, kind: category, category,
          name: chat.name, url, mimeType: 'image/png', sizeBytes: 0, createdAt: chat.updatedAt || chat.createdAt,
          deletedAt: null, syncStatus: 'local-only', description: category === 'avatar' ? '会话头像' : '会话背景' });
      }
    }
    setAllItems(isCloudOnly || isUnreferenced ? [] : localItems);
    if (authMode !== 'cloud') { setLoading(false); return; }
    try {
      const result = await api.listFiles({ trash: isUnreferenced ? 'unreferenced' : false, limit: 100, offset: 0 });
      for (let offset = 100; sequence === loadSequence.current && result.hasMore; offset += 100) {
        const next = await api.listFiles({ trash: isUnreferenced ? 'unreferenced' : false, limit: 100, offset });
        result.items.push(...next.items);
        result.hasMore = next.hasMore;
      }
      if (sequence !== loadSequence.current) return;
      const matched = new Set<string>();
      const cloudItems = result.items.map(item => {
        const local = localItems.find(candidate => candidate.id === item.id)
          ?? localItems.find(candidate => !candidate.id.startsWith('avatar/') && (
            (candidate.url && candidate.url === item.url) ||
            (candidate.attachmentId && candidate.chatId === item.chatId && candidate.messageId === item.messageId && candidate.attachmentId === item.attachmentId)));
        if (!local) return isCloudOnly ? { ...item, url: '', description: undefined, promptText: undefined } : item;
        matched.add(local.id);
        return { ...item, resourceId: local.resourceId, versionId: local.versionId, semanticSummary: local.semanticSummary || item.semanticSummary, videoDescription: local.videoDescription || item.videoDescription, videoInsight: local.videoInsight, promptText: local.promptText || item.promptText, name: local.name, sourceType: local.sourceType || item.sourceType, url: local.url || item.url,
          characterName: local.characterName || item.characterName, syncStatus: 'synced' };
      });
      const merged = isUnreferenced || isCloudOnly ? cloudItems : [...localItems.filter(item => !matched.has(item.id)), ...cloudItems];
      setAllItems(isCloudOnly ? cloudItems.filter(item => item.syncStatus === 'cloud-only') : merged);
    } catch {
      if (sequence === loadSequence.current) setError('云端媒体暂时无法加载，请重试。');
    } finally { if (sequence === loadSequence.current) setLoading(false); }
  }, [authMode, isUnreferenced, isCloudOnly]);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!picking) await Promise.all([useMessageStore.persist.rehydrate(), useCharacterStore.persist.rehydrate()]);
      if (!cancelled) await load();
    })().catch(() => {
      if (!cancelled) { setLoading(false); setError('本机资料未能加载，请重试。'); }
    });
    return () => { cancelled = true; };
  }, [load, picking]);

  return <ResourceLibrary picking={picking} media={allItems} range={range} setRange={setRange} reload={load}>
    {(rows, filterKey) => <>
      <Snackbar message={notice} open={!!notice} autoHideDuration={2400} onClose={() => setNotice('')} />
      {error && <Alert severity="error" action={<Button onClick={() => void load()}>重试</Button>}>{error}</Alert>}
      {loading ? <Box sx={{ display: 'grid', placeItems: 'center', minHeight: 180 }}><CircularProgress /></Box> :
        <LibraryGrid picker={picker} key={filterKey} rows={rows} load={load} setError={setError} setNotice={setNotice} isCloudOnly={isCloudOnly} />}
    </>}
  </ResourceLibrary>;
}

function LibraryGrid({ picker, rows, load, setError, setNotice, isCloudOnly }: {
  picker?: Picker; rows: LibraryRow[]; setNotice: (message: string) => void; load: () => Promise<void>; setError: (message: string) => void; isCloudOnly: boolean;
}) {
  const items = useMemo(() => rows.flatMap(row => row.media ? [row.media] : []), [rows]);
  const currentItems = useRef(items);
  useEffect(() => { currentItems.current = items; }, [items]);
  const mediaIndices = new Map(items.map((item, index) => [item.id, index]));
  const [selected, setSelected] = useState<string[]>([]);
  const { setHeaderActions } = useLayoutHeaderActions();
  const navigate = useNavigate();
  const [selectionMode, setSelectionMode] = useState(false);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const [menuItem, setMenuItem] = useState<(typeof items)[number] | null>(null);
  const picking = !!picker;
  const [editing,setEditing] = useState<LibraryFile>();
  const [versions, setVersions] = useState<LibraryFile>();
  const currentFile = menuItem?.libraryFile;
  const syncFile = menuItem && rows.find(row => row.media?.id === menuItem.id)?.syncFile;
  function schedule(command: 'refresh'|'backfill'|'resume') {
    setMenuAnchor(null);
    if (currentFile) void controlResource(libraryOwner(),currentFile.key,command).catch(() => setError('无法加入分析队列'));
  }
  const [insightId, setInsightId] = useState('');
  const insightItem = items.find(item => item.id === insightId);
  const insightFile = insightItem?.libraryFile || (insightItem?.videoInsight && {
    key: insightItem.id, name: insightItem.name, insight: insightItem.videoInsight,
  });
  const [sources, setSources] = useState<ResourceSource[]>([]);
  const [finding, setFinding] = useState(false);
  const [confirm, setConfirm] = useState<FileItem[]>([]);
  const [deleting, setDeleting] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const selectionAnchor = useRef<number | null>(null);
  const activeItem = activeIndex == null ? null : items[activeIndex] ?? null;
  const activeOriginal = useStoredMedia(activeItem && !isCloudOnly && (isImageItem(activeItem) || isVideoItem(activeItem) || activeItem.category === 'audio') ? activeItem.url : undefined,
    activeItem && isImageItem(activeItem) ? 'image' : activeItem && isVideoItem(activeItem) ? 'video' : 'audio', activeItem?.checksum);
  const toggle = useCallback((id: string) => setSelected((current) => { const index = items.findIndex((item) => item.id === id); if (index >= 0) selectionAnchor.current = index; return current.includes(id) ? current.filter((item) => item !== id) : [...current, id]; }), [items]);
  const selectRange = useCallback((index: number) => { const anchor = selectionAnchor.current ?? index; const lo = Math.max(0, Math.min(anchor, index)); const hi = Math.min(items.length - 1, Math.max(anchor, index)); const ids = items.slice(lo, hi + 1).map((item) => item.id); setSelected((current) => { const allSelected = ids.every((id) => current.includes(id)); return allSelected ? current.filter((id) => !ids.includes(id)) : Array.from(new Set([...current, ...ids])); }); selectionAnchor.current = index; }, [items]);
  useEffect(() => { if (picking) return; const handleKeyDown = (event: KeyboardEvent) => { const target = event.target as HTMLElement | null; if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return; const modifier = event.ctrlKey || event.metaKey; if (items.length && modifier && event.key.toLowerCase() === 'a') { event.preventDefault(); setSelectionMode(true); setSelected(items.map((item) => item.id)); return; } if (event.key === 'Escape' && selectionMode) { event.preventDefault(); setSelectionMode(false); setSelected([]); return; } if (activeIndex == null || !items[activeIndex]) return; if (modifier && event.key === ' ') { event.preventDefault(); toggle(items[activeIndex].id); return; } if (event.shiftKey && (event.key === 'ArrowRight' || event.key === 'ArrowDown' || event.key === 'ArrowLeft' || event.key === 'ArrowUp')) { event.preventDefault(); const next = Math.max(0, Math.min(items.length - 1, activeIndex + ((event.key === 'ArrowRight' || event.key === 'ArrowDown') ? 1 : -1))); setSelectionMode(true); selectRange(next); setActiveIndex(next); } }; window.addEventListener('keydown', handleKeyDown); return () => window.removeEventListener('keydown', handleKeyDown); }, [items, activeIndex, selectionMode, toggle, selectRange, picking]);
  const deletingRef = useRef(false);
  const doDelete = useCallback(async () => {
    if (!confirm.length || deletingRef.current) return;
    deletingRef.current = true;
    setDeleting(true);
    let deletionError = '';
    try {
      await deleteFileItems(confirm);
      picker?.removed(confirm);
      setNotice('已删除 ' + confirm.length + ' 项');
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      deletionError = /^(工作区文件已修改|请重新授权工作区|请开启 AI 产物同步|消息尚未完成同步|部分文件未删除|附件已变化|素材已变化)/.test(message)
        ? message : '部分文件未能删除，请刷新后重试。';
    } finally {
      setConfirm([]);
      setDeleting(false);
      await load();
      const account = useAuthStore.getState().user?.id;
      if (account) void syncResources(account);
      if (deletionError) setError(deletionError);
      deletingRef.current = false;
    }
  }, [confirm, load, setError, setNotice, picker]);
  const downloadItem = () => {
    if (menuItem?.libraryFile) {
      void downloadResourceFile(libraryOwner(), menuItem.libraryFile.key, menuItem.name).catch(() => setError('下载失败'));
      setMenuAnchor(null);
      return;
    }
    if (menuItem?.url && (mediaPath(menuItem.url) || /^\/uploads\/(avatars|visual-identity)\//.test(menuItem.url))) {
      const kind = isImageItem(menuItem) ? 'image' : isVideoItem(menuItem) ? 'video' : 'audio';
      void readMediaOriginal(menuItem.url, kind, menuItem.checksum)
        .then(blob => downloadBlob(blob, menuItem.name.replace(/\.[^.]+$/, '')))
        .catch(() => setError('下载原件失败'));
      setMenuAnchor(null);
      return;
    }
    if (!menuItem?.url || !/^(https?:|blob:|data:|\/)/i.test(menuItem.url)) return; const link = document.createElement('a'); link.href = menuItem.url; link.download = menuItem.name || '文件'; link.target = '_blank'; link.rel = 'noreferrer'; link.click(); setMenuAnchor(null); setMenuItem(null); };
  const openCharacter = () => { if (!menuItem?.characterId) return; window.open(`/characters/${encodeURIComponent(menuItem.characterId)}/edit`, '_blank', 'noopener,noreferrer'); setMenuAnchor(null); setMenuItem(null); };
  const openSource = (source: ResourceSource) => {
    const query = new URLSearchParams();
    if (source.artifactId) query.set('artifact', source.artifactId);
    else if (source.messageId) {
      query.set('messageId', source.messageId);
      query.set('aroundTimestamp', String(source.time));
    }
    setSources([]);
    picker?.close();
    navigate('/chats/' + encodeURIComponent(source.chatId) + (query.size ? '?' + query : ''));
  };
  const findSources = async () => {
    if (!menuItem || finding) return;
    setMenuAnchor(null);
    setFinding(true);
    try {
      const cloud = useAuthStore.getState().authMode === 'cloud' && navigator.onLine;
      const keys = new Set([sourceKey(menuItem), menuItem.libraryFile?.resourceId, menuItem.libraryFile?.versions?.[0]?.checksum]);
      const remote = cloud ? (await Promise.all([...keys].flatMap(key => key ? [api.fileSources(key)] : []))).flatMap(result => result.items) : [];
      const state = useMessageStore.getState();
      const messages = [...state.messages, ...Object.values(state.messageWindowsByChatId).flatMap(window => window.messages)];
      const chats = useChatStore.getState().chats;
      const found = resourceSources(menuItem, messages, remote).map(source => ({
        ...source, name: chats.find(chat => chat.id === source.chatId)?.name || source.name || '聊天会话',
      }));
      if (!found.length) setNotice('暂无聊天引用');
      else if (found.length === 1) openSource(found[0]);
      else setSources(found);
    } catch { setError('未能加载文件来源，请稍后重试。'); }
    finally { setFinding(false); }
  };
  const multiSelect = selected.length > 0 || selectionMode;
  useEffect(() => {
    if (picking) return;
    setHeaderActions(items.length && multiSelect ? <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
      <Typography variant="body2" sx={selectionCountSx}>{selected.length} 项</Typography>
      <IconButton aria-label="取消选择" onClick={() => { setSelectionMode(false); setSelected([]); }}><CloseIcon /></IconButton>
      <IconButton aria-label="删除所选文件" color="error" disabled={!selected.length}
        onClick={() => setConfirm(currentItems.current.filter(item => selected.includes(item.id)))}><DeleteOutlineIcon /></IconButton>
    </Box> : null);
    return () => setHeaderActions(null);
  }, [setHeaderActions, multiSelect, selected, items.length, picking]);
  const pressTimer = useRef<number | null>(null);
  const longPressed = useRef(false);
  const beginPress = (id: string) => { longPressed.current = false; pressTimer.current = window.setTimeout(() => { longPressed.current = true; if (!selectionMode) { setSelectionMode(true); toggle(id); } else selectRange(items.findIndex((item) => item.id === id)); }, 520); };
  const endPress = () => { if (pressTimer.current !== null) { window.clearTimeout(pressTimer.current); pressTimer.current = null; } };
  return <Box sx={{ '& .MuiCard-root': { opacity: 1, backgroundColor: 'background.paper' }, '& .MuiCard-root:hover': { opacity: 1, backgroundColor: 'background.paper' }, '& .MuiCard-root .MuiCheckbox-root': { width: 30, height: 30, backgroundColor: 'background.paper', borderRadius: 1, zIndex: 3 } }}>
    <Menu anchorEl={menuAnchor} open={Boolean(menuAnchor)} onClose={() => { setMenuAnchor(null); setMenuItem(null); }}>{menuItem?.characterId && <MenuItem onClick={openCharacter}>查看角色</MenuItem>}<MenuItem disabled={finding} onClick={() => void findSources()}>查看来源</MenuItem>
      {syncFile && <MenuItem onClick={() => { setMenuAnchor(null); syncFile(); }}>同步到云端</MenuItem>}
      {currentFile?.resourceId && <MenuItem onClick={() => { setVersions(currentFile); setMenuAnchor(null); }}>文件版本</MenuItem>}
      {currentFile && (currentFile.uploaded || currentFile.pending || !('revision' in currentFile)) && <MenuItem onClick={() => { setEditing(currentFile); setMenuAnchor(null); }}>编辑与权限</MenuItem>}
      {currentFile && analysisKind(currentFile) && currentFile.semanticSummary && currentFile.analysis !== 'running' &&
        <MenuItem onClick={() => schedule('refresh')}>重新分析</MenuItem>}
      {currentFile?.semanticSummary && analysisKind(currentFile) && (currentFile.stamp?.version ?? 0) < insightVersion &&
        <MenuItem onClick={() => schedule('backfill')}>补全旧版分析</MenuItem>}
      {currentFile?.task?.hold && <MenuItem onClick={() => schedule('resume')}>恢复分析</MenuItem>}
      {(menuItem?.libraryFile?.semanticSummary || menuItem?.videoInsight) && <MenuItem onClick={() => { setInsightId(menuItem.id); setMenuAnchor(null); }}>
        {menuItem.libraryFile?.documentIndex ? '分析结果与深读' : '查看分析结果'}
      </MenuItem>}
      {picking && <MenuItem onClick={() => { if (menuItem) setActiveIndex(mediaIndices.get(menuItem.id) ?? null); setMenuAnchor(null); }}>预览</MenuItem>}{(menuItem?.url || menuItem?.libraryFile) && <MenuItem onClick={downloadItem}>下载文件</MenuItem>}
      <MenuItem sx={{ color: 'error.main' }} onClick={() => { if (menuItem) setConfirm([menuItem]); setMenuAnchor(null); }}>删除</MenuItem></Menu>

    {versions && <ResourceVersionsDialog file={versions} close={() => setVersions(undefined)} />}
    {editing && <ResourceEditor file={editing} close={() => setEditing(undefined)} />}
    {insightFile && <InsightDialog key={insightId} file={insightFile} close={() => setInsightId('')} />}
    {finding && <Box role="status" sx={{ textAlign: 'center', py: 1 }}>正在查找来源…</Box>}
    <Dialog open={!!sources.length} onClose={() => setSources([])} fullWidth maxWidth="xs">
      <DialogTitle>选择文件来源</DialogTitle>
      <DialogContent sx={{ px: 1 }}>
        {sources.map(source => <ListItemButton key={source.chatId + '/' + (source.artifactId || source.messageId)} onClick={() => openSource(source)}>
          <ListItemText primary={source.artifactId ? '原始产物 · ' + source.name : source.name} secondary={new Date(source.time).toLocaleString()} sx={{ overflowWrap: 'anywhere' }} />
        </ListItemButton>)}
      </DialogContent>
      <DialogActions><Button onClick={() => setSources([])}>取消</Button></DialogActions>
    </Dialog>
    <Dialog open={!!confirm.length} onClose={() => { if (!deleting) setConfirm([]); }}>
      <DialogTitle>删除{confirm.length} 个文件？</DialogTitle>
      <DialogContent sx={{ overflowWrap: 'anywhere' }}>
        {confirm.length === 1 && <Typography sx={{ mb: 1 }}>{confirm[0].name}</Typography>}
        删除后无法恢复。关联头像将恢复默认，形象图将移除，聊天中会保留“此文件已删除”的占位。
        {confirm.some(item => item.libraryFile?.workspace) && '工作区中的原文件也将删除。'}
        {confirm.some(item => item.artifactId) && '所选 AI 产物及其版本也将删除。'}
      </DialogContent>
      <DialogActions><Button disabled={deleting} onClick={() => setConfirm([])}>取消</Button>
        <Button color="error" disabled={deleting} onClick={() => void doDelete()}>{deleting ? '删除中…' : '删除'}</Button></DialogActions>
    </Dialog>
    {!rows.length ? <Typography color="text.secondary" sx={{ py: 4, textAlign: 'center' }}>暂无资源</Typography> :
      <Box sx={{ display: 'grid', gridTemplateColumns: picking ? 'repeat(auto-fill,minmax(min(138px, 100%),1fr))' : 'repeat(auto-fill,minmax(min(155px, 100%),1fr))', gap: 1.5 }}>
        {rows.map(row => {
          const item = row.media;
          if (!item) return <Box key={row.id} sx={{ gridColumn: '1 / -1', borderBottom: 1, borderColor: 'divider' }}>{row.content}</Box>;
          const index = mediaIndices.get(item.id)!;
          const checked = picker ? picker.selected.some(other => other.id === item.id) : selected.includes(item.id);
          const unavailable = picker && !checked && selectionProblem(item, picker.limits, []);
          return <Card key={row.id} onClick={() => { if (picker) return picker.toggle(item); if (longPressed.current) { longPressed.current = false; return; } if (selectionMode) toggle(item.id); else if (!isCloudOnly) setActiveIndex(index); }} onContextMenu={(e) => { e.preventDefault(); if (picker) return; endPress(); if (longPressed.current) return; longPressed.current = true; if (selectionMode) selectRange(index); else { setSelectionMode(true); toggle(item.id); } }} onPointerDown={() => { if (!picker) beginPress(item.id); }} onPointerCancel={endPress} onPointerUp={endPress} onPointerLeave={endPress} sx={{ position: 'relative', outline: checked ? '2px solid' : undefined, outlineColor: 'primary.main', borderRadius: 2.5, cursor: 'pointer', ...mediaPressSx }}><CardContent sx={{ p: 1.5 }}>{(selectionMode || picking) && <Checkbox disabled={!!unavailable} size="small" onPointerDown={e => e.stopPropagation()} checked={checked} onChange={() => picker ? picker.toggle(item) : toggle(item.id)} onClick={(e) => e.stopPropagation()} sx={{ ...selectionMarkSx, position: 'absolute', top: 10, left: 10, zIndex: 2, p: .2, bgcolor: 'background.paper', borderRadius: 1 }} />}<Box sx={{ display: 'flex', alignItems: 'center', gap: .6, minWidth: 0, mb: .8, pl: picking || selectionMode ? 4 : 0, pr: .25 }}><Box sx={{ display: picking ? 'none' : 'grid', placeItems: 'center', color: 'primary.main' }}>{icon(item.category, item.name)}</Box><Typography noWrap sx={{ fontWeight: 600, fontSize: '0.9rem', lineHeight: 1.35, minWidth: 0 }}>{item.name}</Typography>{item.libraryFile?.edits?.favorite && <StarFilledIcon titleAccess="已收藏" color="warning" sx={{ fontSize: 16, flexShrink: 0 }} />}{!selectionMode && <IconButton aria-label="文件菜单" onPointerDown={e => e.stopPropagation()} size="small" onClick={(e) => { e.stopPropagation(); setMenuAnchor(e.currentTarget); setMenuItem(item); }} sx={{ ml: 'auto', p: .25 }}><MoreVertIcon fontSize="small" /></IconButton>}</Box><Box sx={{ width: '100%', aspectRatio: '1 / 1', height: 'auto', display: 'grid', gridTemplateRows: 'minmax(0,1fr)', gridTemplateColumns: 'minmax(0,1fr)', placeItems: 'center', overflow: 'hidden', borderRadius: 1.5, bgcolor: 'action.hover', color: 'primary.main' }}>{isImageItem(item) || isVideoItem(item) ? <ResourcePreview item={item} /> : item.category === 'audio' && item.url ? <AudioTile url={item.url} onOpen={() => setActiveIndex(index)} /> : isCloudOnly ? <HelpOutlineIcon sx={{ fontSize: 42, color: 'text.disabled' }} /> : <ResourcePreview item={item} />}</Box>{unavailable && <Typography variant="caption" color="text.secondary">{unavailable}</Typography>}{item.description && !isCloudOnly && !unavailable && <Typography variant="caption" color="text.secondary" sx={{ display: "-webkit-box", mt: .8, minHeight: '2.6em', lineHeight: 1.3, overflow: 'hidden', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }}>{item.description}</Typography>}<Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: item.description ? .35 : .8 }}>{formatSize(item.sizeBytes)} · {new Date(item.createdAt).toLocaleDateString()}</Typography>{row.content}</CardContent></Card>;
        })}
      </Box>}
    <Dialog open={activeItem !== null && !isCloudOnly} onClose={() => setActiveIndex(null)} maxWidth="md" fullWidth><DialogContent sx={{ p: 1.5, minHeight: 320, position: 'relative' }}>{activeItem && !isCloudOnly && <><IconButton onClick={() => setActiveIndex((index) => index == null ? null : (index - 1 + items.length) % items.length)} sx={{ position: 'absolute', left: 8, top: '50%', zIndex: 2 }}><ChevronLeftIcon /></IconButton><IconButton onClick={() => setActiveIndex((index) => index == null ? null : (index + 1) % items.length)} sx={{ position: 'absolute', right: 8, top: '50%', zIndex: 2 }}><ChevronRightIcon /></IconButton><Box sx={{ px: 5, py: 2 }}>{activeItem.characterName && <Typography variant="caption" color="text.secondary" sx={{ display: "block", mb: 1, cursor: "pointer" }} onClick={() => navigate(`/characters/${activeItem.characterId}/edit`)}>角色：{activeItem.characterName}</Typography>}{activeItem.promptText && <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>提示词：{activeItem.promptText}</Typography>}{activeItem.description && <Typography variant="body2" sx={{ mb: 1 }}>{activeItem.description}</Typography>}{activeOriginal.failed ? <Typography>原件加载失败</Typography> : isImageItem(activeItem) ? <Box component="img" src={activeOriginal.src} alt={activeItem.name} sx={{ display: 'block', maxWidth: '100%', maxHeight: '70vh', mx: 'auto', objectFit: 'contain' }} /> : isVideoItem(activeItem) ? <Box component="video" src={activeOriginal.src} controls autoPlay sx={{ display: 'block', width: '100%', maxHeight: '70vh', bgcolor: 'common.black' }} /> : activeItem.category === 'audio' && activeItem.url ? <Box sx={{ display: 'grid', placeItems: 'center', minHeight: 220 }}><audio ref={audioRef} src={activeOriginal.src} controls autoPlay style={{ width: '100%' }} /></Box> : <ResourcePreview item={activeItem} full />}</Box></>}</DialogContent></Dialog>
  </Box>;
}
