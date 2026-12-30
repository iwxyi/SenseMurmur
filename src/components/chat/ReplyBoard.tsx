import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Divider, Drawer, IconButton,
  LinearProgress, Slider, Stack, SvgIcon, Switch, TextField, Tooltip, Typography, useMediaQuery } from '@mui/material';
import Crop from '@mui/icons-material/Crop';
import Nodes from '@mui/icons-material/Polyline';
import { boardDraft } from '../../services/boardDraft';
import { editNode } from '../../services/boardEditing';
import Add from '@mui/icons-material/Add';
import Arrow from '@mui/icons-material/ArrowOutward';
import Close from '@mui/icons-material/Close';
import Copy from '@mui/icons-material/ContentCopy';
import Delete from '@mui/icons-material/DeleteOutlineOutlined';
import Down from '@mui/icons-material/KeyboardArrowDown';
import Download from '@mui/icons-material/FileDownloadOutlined';
import Edit from '@mui/icons-material/Edit';
import Ellipse from '@mui/icons-material/RadioButtonUnchecked';
import Fit from '@mui/icons-material/FitScreen';
import Front from '@mui/icons-material/FlipToFront';
import Back from '@mui/icons-material/FlipToBack';
import Grid from '@mui/icons-material/GridOn';
import Hand from '@mui/icons-material/PanToolOutlined';
import Hidden from '@mui/icons-material/VisibilityOff';
import Highlight from '@mui/icons-material/Highlight';
import Layers from '@mui/icons-material/LayersOutlined';
import Lock from '@mui/icons-material/Lock';
import Move from '@mui/icons-material/NearMeOutlined';
import Photo from '@mui/icons-material/PhotoOutlined';
import Picker from '@mui/icons-material/Colorize';
import Rectangle from '@mui/icons-material/RectangleOutlined';
import Redo from '@mui/icons-material/Redo';
import Remove from '@mui/icons-material/Remove';
import Swap from '@mui/icons-material/SwapVert';
import Text from '@mui/icons-material/TextFields';
import Tune from '@mui/icons-material/Tune';
import Undo from '@mui/icons-material/Undo';
import Unlock from '@mui/icons-material/LockOpen';
import Up from '@mui/icons-material/KeyboardArrowUp';
import Visible from '@mui/icons-material/Visibility';
import { clamp, emptyScene, exportBoard, fitContent, initialView, minZoom, maxZoom, boardImage, contentRect, loadBoardImage, moveShape, newLayer, outputSize, updateHistory,
  type BoardHistory, type Drawing, type Layer, type Point, type Rect, type Scene, type Tool } from '../../services/replyBoard';
import { ReplyContext } from './replyContext';
import BoardColor from './BoardColor';
import BoardPalette from './BoardPalette';
import BoardCanvas, { type Brush } from './BoardCanvas';
import { storageKey } from '../../constants/brand';
import { getLocalDataUserId } from '../../services/authStorageScope';

const defaults = ['#1d293d', '#ee4256', '#f5ce31', '#20ac7d', '#2265ed', '#8051db'];
const paletteKey = () => storageKey('board-palette-' + getLocalDataUserId());

function readPalette(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(paletteKey()) ?? 'null');
    if (Array.isArray(saved) && saved.length === defaults.length &&
      saved.every(c => typeof c === 'string' && /^#[a-f0-9]{6}$/i.test(c))) return saved;
  } catch {
    console.warn('[board] 无法读取常用颜色，已使用默认色板');
  }
  return defaults;
}

const tools: [Tool, string, string, ReactNode][] = [
  ['move', '选择与变形', 'V', <Move />], ['pen', '画笔', 'B', <Edit />],
  ['bezier', '钢笔', 'P', <SvgIcon><path d="M14 5 19 10 9 21 3 22 4 16Z" fill="none" stroke="currentColor" strokeWidth="1.8" /><path d="m15 4 3-3 5 5-3 3Z M3 21l7-8" stroke="currentColor" strokeWidth="1.5" /><circle cx="11" cy="13" r="2" /></SvgIcon>],
  ['marker', '荧光笔', 'M', <Highlight />],
  ['eraser', '橡皮擦', 'E', <SvgIcon><path fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" d="M3 15 14 4Q15 3 16 4L21 9 10 20H7Z M8 10 15 17M9 20H22" /></SvgIcon>],
  ['crop', '框选导出', 'C', <Crop />], ['line', '直线', 'L', <SvgIcon><path d="M4 20 20 4" stroke="currentColor" strokeWidth="2" /></SvgIcon>],
  ['arrow', '箭头', 'A', <Arrow />], ['rect', '矩形', 'R', <Rectangle />], ['ellipse', '椭圆', 'O', <Ellipse />],
  ['text', '文字', 'T', <Text />], ['picker', '吸管取色', 'I', <Picker />], ['pan', '平移', 'H', <Hand />],
];
const row = { display: 'flex', alignItems: 'center', gap: 0.5 };
function Action({ name, tip, children, active, disabled, click }: {
  name: string; tip?: string; children: ReactNode; active?: boolean; disabled?: boolean; click: () => void;
}) {
  return <Tooltip title={tip || name} enterDelay={450}>
    <span><IconButton size="small" aria-label={name} aria-pressed={active} disabled={disabled} onClick={click}
      sx={{ width: 36, height: 36, borderRadius: 1.5, '& svg': { fontSize: 20 },
        ...(active && { bgcolor: 'primary.main', color: 'primary.contrastText', '&:hover': { bgcolor: 'primary.dark' } }) }}>
      {children}
    </IconButton></span>
  </Tooltip>;
}

function Control({ label, value, unit, max, min = 1, change }: {
  label: string; value: number; unit: string; max: number; min?: number; change: (n: number) => void;
}) {
  const [preview, setPreview] = useState<number>();
  return <Box>
    <Box sx={{ ...row, justifyContent: 'space-between' }}>
      <Typography variant="body2">{label}</Typography>
      <Typography variant="caption" sx={{ fontVariantNumeric: 'tabular-nums', color: 'text.secondary' }}>{preview ?? value} {unit}</Typography>
    </Box>
    <Box sx={{ px: 0.75, height: 30, ...row }}>
      <Slider aria-label={label} size="small" min={min} max={max} value={preview ?? value}
        onChange={(_, n) => setPreview(Number(n))} onChangeCommitted={(_, n) => { setPreview(undefined); change(Number(n)); }} />
    </Box>
  </Box>;
}

type BoardProps = { close: () => void } & (
  | { scope: string; source?: never; onAdded?: never }
  | { source: string; onAdded: () => void; scope?: never }
);

export default function ReplyBoard({ close, scope, source, onAdded }: BoardProps) {
  const context = useContext(ReplyContext);
  const canvas = useRef<HTMLCanvasElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const counter = useRef(1);
  const [history, setHistory] = useState<BoardHistory>(() => ({ scene: emptyScene(), past: [], future: [] }));
  const { scene, past, future } = history;
  const layer = scene.layers.find(l => l.id === scene.active)!;
  const [tool, setTool] = useState<Tool>('pen');
  const [selection, setSelection] = useState<number[]>([]);
  const selected = selection.length === 1 ? selection[0] : -1;
  const [node, setNode] = useState(0);
  const [crop, setCrop] = useState<Rect>();
  const [smoothing, setSmoothing] = useState(20);
  const [snap, setSnap] = useState(true);
  function select(value: number | number[]) {
    setSelection(Array.isArray(value) ? value : value < 0 ? [] : [value]);
  }
  const current = layer.shapes[selected];
  const [palette, setPalette] = useState(readPalette);
  const [editingColor, setEditingColor] = useState<number | 'custom'>();
  const [color, setColor] = useState(palette[0]);
  const [alternate, setAlternate] = useState(palette[1]);
  const [sizes, setSizes] = useState<Record<string, number>>({ pen: 6, marker: 32, eraser: 42, text: 38 });
  const [opacities, setOpacities] = useState<Record<string, number>>({ marker: 0.35 });
  const [filled, setFilled] = useState(false);
  const [view, setView] = useState(initialView);
  const [grid, setGrid] = useState(false);
  const [working, setBusy] = useState(false);
  const draft = useRef<ReturnType<typeof boardDraft> | null>(null);
  const [ready, setReady] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const savedScene = useRef<Scene | null>(null);
  const mounted = useRef(false);
  const [error, warn] = useState('');
  function showImage(image: HTMLCanvasElement, base: Scene) {
    const next = { ...base, image };
    const el = canvas.current;
    if (el) setView(fitContent(next, el.clientWidth, el.clientHeight));
    return next;
  }
  useEffect(() => {
    mounted.current = true;
    // Preview annotations must never read or overwrite the chat's freehand draft.
    if (scope === undefined) {
      let active = true;
      loadBoardImage(source).then(image => {
        if (active) setHistory({ scene: showImage(image, emptyScene()), past: [], future: [] });
      }).catch(() => {
        if (active) warn('无法读取底图，请下载图片后从本机添加。');
      }).finally(() => { if (active) setReady(true); });
      return () => { active = false; mounted.current = false; };
    }
    const store = boardDraft(getLocalDataUserId(), scope);
    draft.current = store;
    store.read().then(data => {
      if (draft.current !== store || !data) return;
      counter.current = Math.max(...data.scene.layers.map(l => l.id));
      savedScene.current = data.scene;
      setHistory({ scene: data.scene, past: [], future: [] });
      setView(data.view);
    }).catch(() => setSaveError(true)).finally(() => {
      if (draft.current === store) setReady(true);
    });
    return () => {
      mounted.current = false;
      draft.current = null;
      store.close();
    };
  }, [scope, source]);
  useEffect(() => {
    if (!draft.current || !ready || savedScene.current === scene || (!savedScene.current && !past.length && !future.length)) return;
    savedScene.current = scene;
    const content = scene.image || scene.layers.some(l => l.shapes.length);
    void draft.current?.write(content ? { scene, view } : undefined)
      .then(() => setSaveError(false), () => setSaveError(true));
  }, [ready, scene, past, future, view]);
  async function forget() {
    try { await draft.current?.write(); }
    catch { setSaveError(true); return false; }
    return true;
  }
  const busy = working || !ready;
  const [panel, setPanel] = useState<'brush' | 'layers'>();
  const [writing, setWriting] = useState<{ at: Point; value: string }>();
  const [discard, setDiscard] = useState(false);
  const narrow = useMediaQuery('(max-width: 459px)');
  const compact = useMediaQuery('(max-width: 870px), (max-height: 530px)');
  const hasContent = !!scene.image || scene.layers.some(l => l.shapes.length && !l.hidden);
  const frame = useMemo(() => scene.image ? contentRect(scene) : undefined, [scene]);
  const region = crop ?? frame;
  const size = region && outputSize(region.w, region.h);
  const canExport = hasContent && !busy && (tool !== 'crop' || !!crop);
  const kind = current?.tool ?? tool;
  const brush: Brush = {
    size: current?.size ?? sizes[kind] ?? 5, color: current?.color ?? color,
    opacity: current?.opacity ?? opacities[kind] ?? 1, filled: current?.filled ?? filled,
  };
  function commit(next: Scene | 'undo' | 'redo', index: number | number[] = -1) {
    if (busy && typeof next === 'string') return;
    if (typeof next === 'string' && tool === 'bezier') {
      const target = next === 'undo' ? past.at(-1) : future[0];
      // Closing deselects the path. Undoing that edit should resume the open path.
      const slot = current ? selected : layer.shapes.length - 1;
      const previous = layer.shapes[slot];
      const path = target?.layers.find(l => l.id === target.active)?.shapes[slot];
      if (target?.active === layer.id && path?.tool === 'bezier' && !path.closed &&
        (current || previous?.closed) && path.points[0] === previous.points[0]) index = slot;
    }
    if (tool === 'nodes' && (typeof next === 'string' || index === -1)) setTool('move');
    setHistory(h => updateHistory(h, next));
    select(index);
    warn('');
  }
  function setLayer(changes: Partial<Layer>, index: number | number[] = -1, id = layer.id) {
    commit({ ...scene, layers: scene.layers.map(l => l.id === id ? { ...l, ...changes } : l) }, index);
  }
  function replace(drawing: Drawing, index = selected) {
    const shapes = layer.shapes.slice();
    shapes[index] = drawing;
    setLayer({ shapes }, index);
  }
  function changeColor(next: string) {
    if (selection.length) setLayer({ shapes: layer.shapes.map((s, i) => selection.includes(i) ? { ...s, color: next } : s) }, selection);
    setColor(next);
    if (['eraser', 'picker', 'pan'].includes(tool)) setTool('pen');
  }
  function choose(next: Tool) {
    setCrop(undefined);
    select(-1);
    warn('');
    setTool(next);
  }
  function object(action: 'copy' | 'delete' | 'front' | 'back') {
    if (!selection.length) return;
    const ids = new Set(selection);
    const picked = layer.shapes.filter((_, i) => ids.has(i));
    const rest = layer.shapes.filter((_, i) => !ids.has(i));
    if (action === 'delete') { setLayer({ shapes: rest }); return; }
    const base = action === 'copy' ? layer.shapes : rest;
    const group = action === 'copy' ? picked.map(s => moveShape(s, [0, 0], [24, 24])) : picked;
    const first = action === 'back' ? 0 : base.length;
    setLayer({ shapes: action === 'back' ? [...group, ...base] : [...base, ...group] }, group.map((_, i) => first + i));
  }
  function nodeAction(action: 'insert' | 'remove' | 'toggle') {
    if (!current) return;
    const updated = editNode(current, node, action);
    replace(updated);
    setNode(Math.min(updated.points.length - 2, node + (action === 'insert' ? 2 : 0)));
  }
  function saveText() {
    if (!writing?.value.trim()) return;
    const next: Drawing = { ...brush, tool: 'text', points: [writing.at], text: writing.value.trim() };
    replace(next, current ? selected : layer.shapes.length);
    setTool('move');
    setWriting(undefined);
  }
  function reorder(from: number, to: number) {
    const layers = scene.layers.slice();
    layers.splice(to, 0, ...layers.splice(from, 1));
    commit({ ...scene, layers });
  }
  function requestClose() {
    if (working) return;
    if (onAdded && !past.length) { close(); return; }
    if (!ready) return;
    if (hasContent || scene.layers.some(l => l.shapes.length)) setDiscard(true);
    else close();
  }
  async function load(file: File) {
    setBusy(true);
    warn('');
    try {
      const bitmap = await createImageBitmap(file);
      try {
        commit(showImage(boardImage(bitmap), scene));
      } finally { bitmap.close(); }
    } catch { warn('无法读取底图，请选择 PNG、JPEG 或 WebP 图片。'); }
    finally { setBusy(false); }
  }
  function fitView() {
    const el = canvas.current;
    if (el) setView(fitContent(scene, el.clientWidth, el.clientHeight));
  }
  async function output(download: boolean) {
    if (!canExport) return;
    setBusy(true);
    try {
      const blob = await exportBoard(scene, region, !download);
      if (!mounted.current) return;
      if (download) {
        const link = document.createElement('a');
        link.download = crop ? '白板选区.png' : '白板.png';
        link.href = URL.createObjectURL(blob);
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(link.href), 30000);
        return;
      }
      const url = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
      if (!mounted.current) return;
      if (!context?.composer.current?.addFeedback({ kind: 'board', url, size: blob.size })) {
        warn('无法加入草稿，请检查图片输入权限和附件余量。');
        return;
      }
      if (onAdded) { onAdded(); return; }
      if (!crop && !await forget()) {
        warn('图片已加入聊天草稿，但未能移除本机白板草稿。');
        return;
      }
      close();
    } catch { warn('无法生成白板图片，请缩小绘制范围后重试。'); }
    finally { setBusy(false); }
  }
  useEffect(() => {
    function keyboard(e: KeyboardEvent) {
      if (busy || writing || discard || panel || editingColor !== undefined || e.altKey || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const key = e.key.toLowerCase();
      const ctrl = e.ctrlKey || e.metaKey;
      if (ctrl && key === 'z') commit(e.shiftKey ? 'redo' : 'undo');
      else if (ctrl && key === 'y') commit('redo');
      else if (ctrl && key === 'd' && selection.length) object('copy');
      else if (ctrl && key === 's') output(true);
      else if (ctrl) return;
      else if (tool === 'bezier' && current && (key === 'enter' || key === 'escape')) select(-1);
      else if (key === 'escape' && (tool === 'nodes' || tool === 'crop')) choose('move');
      else if (key === 'delete' || key === 'backspace') {
        if (tool === 'nodes' && current) nodeAction('remove');
        else object('delete');
      }
      else if (key === 'x') { setAlternate(brush.color); changeColor(alternate); }
      else if (key === '0') fitView();
      else if (key === '[' || key === ']') {
        const size = clamp(brush.size + (key === '[' ? -2 : 2), kind === 'text' ? 10 : 1, 144);
        if (current) replace({ ...current, size });
        else setSizes({ ...sizes, [kind]: size });
      } else {
        const match = tools.find(t => t[2].toLowerCase() === key);
        if (!match) return;
        choose(match[0]);
      }
      e.preventDefault();
      e.stopPropagation();
    }
    window.addEventListener('keydown', keyboard, true);
    return () => window.removeEventListener('keydown', keyboard, true);
  });

  const editing = selection.length > 0 && <Box sx={{ ...row, flexWrap: 'wrap' }}>
    {current?.tool === 'bezier' && tool !== 'nodes' && <Action name="编辑锚点" click={() => { setTool('nodes'); setNode(0); setPanel(undefined); }}><Nodes /></Action>}
    {tool === 'nodes' && current && <>
      <Button size="small" disabled={!current.closed && node === current.points.length - 2} onClick={() => nodeAction('insert')}>插入锚点</Button>
      <Button size="small" disabled={current.points.length <= (current.closed ? 6 : 4)} onClick={() => nodeAction('remove')}>删除锚点</Button>
      <Button size="small" disabled={current.points.length < 4} onClick={() => nodeAction('toggle')}>尖角 / 平滑</Button>
    </>}
    {current?.tool === 'text' && <Action name="编辑文字" click={() => { setPanel(undefined); setWriting({ at: current.points[0], value: current.text ?? '' }); }}><Text /></Action>}
    <Action name="复制选中" tip="复制选中 (Ctrl+D)" click={() => object('copy')}><Copy /></Action>
    <Action name="置顶" click={() => object('front')}><Front /></Action>
    <Action name="置底" click={() => object('back')}><Back /></Action>
    <Action name="删除选中" click={() => object('delete')}><Delete /></Action>
  </Box>;
  const swatches = <BoardPalette colors={palette} color={brush.color} change={changeColor} edit={setEditingColor} />;
  const brushPanel = <Stack spacing={1.25}>
    {tool === 'move' && <Box sx={row}>
      <Typography variant="body2">自动对齐</Typography><Switch size="small" checked={snap} onChange={(_, v) => setSnap(v)} />
    </Box>}
    {tool === 'crop' && <Typography variant="body2">拖动框选要下载或加入聊天草稿的区域。原画将保留在本机。</Typography>}
    <Box sx={{ ...row, justifyContent: 'space-between' }}>
      <Typography variant="subtitle2">{tools.find(t => t[0] === kind)?.[1]}</Typography>
      <Typography variant="caption" color="text.secondary">{selection.length ? '选中 ' + selection.length + ' 项' : '工具属性'}</Typography>
    </Box>
    {tool === 'nodes' && <Typography variant="caption" color="text.secondary">拖动锚点调整路径，拖动圆形手柄调整曲线。</Typography>}
    {tool === 'bezier' && <Typography variant="caption" color="text.secondary">点按添加锚点，拖动绘制曲线。点末端结束，点起点闭合。</Typography>}
    {editing}
    {tool !== 'crop' && selection.length < 2 && <>
      <Box sx={{ bgcolor: '#fff', border: '1px solid', borderColor: 'divider', borderRadius: 2, height: 58, overflow: 'hidden' }}>
        <svg viewBox="0 0 220 58" width="100%" height="100%" aria-label="笔触预览">
          <path d="M0 29H220" stroke="#c7d0db" strokeDasharray="2 5" />
          {kind === 'eraser' ? <circle cx="110" cy="29" r={Math.min(26,brush.size / 2)} stroke="#546374" fill="white" />
            : kind === 'text' ? <text x="110" y="39" textAnchor="middle" fontSize={Math.min(brush.size, 40)} fill={brush.color} opacity={brush.opacity}>文字 Aa</text>
            : <path d="M20 38 C74 -24 108 82 200 16" stroke={brush.color} strokeWidth={Math.min(brush.size, 42)} opacity={brush.opacity} fill="none" strokeLinecap="round" />}
        </svg>
      </Box>
      <Control label={kind === 'text' ? '字号' : '大小'} unit="px" max={144} min={kind === 'text' ? 10 : 1} value={brush.size}
        change={size => current ? replace({ ...current, size }) : setSizes({ ...sizes, [kind]: size })} />
      {kind !== 'eraser' && <Control label="不透明度" unit="%" max={100} value={Math.round(brush.opacity * 100)}
        change={n => current ? replace({ ...current, opacity: n / 100 }) : setOpacities({ ...opacities, [kind]: n / 100 })} />}
      {['rect','ellipse','bezier'].includes(kind) && <Box sx={{ ...row, justifyContent: 'space-between' }}>
        <Typography variant="body2">填充形状</Typography>
        <Switch size="small" checked={brush.filled} onChange={(_, value) => current ? replace({ ...current, filled: value }) : setFilled(value)} />
      </Box>}
      {(tool === 'pen' || tool === 'marker') && <Control label="笔迹平滑" unit="%" min={0} max={100} value={smoothing} change={setSmoothing} />}
      <Divider />
      <Box sx={row}>
        <Typography variant="caption" color="text.secondary" sx={{ flex: 1 }}>{compact ? '长按色块修改' : '前景色与备用色'}</Typography>
        <Box sx={{ width: 22, height: 22, bgcolor: brush.color, borderRadius: 1, border: '1px solid', borderColor: 'divider' }} />
        <Box sx={{ width: 19, height: 19, bgcolor: alternate, borderRadius: 1, border: '1px solid', borderColor: 'divider' }} />
        <Action name="交换颜色" tip="交换前景色与备用色 (X)" click={() => { setAlternate(brush.color); changeColor(alternate); }}><Swap /></Action>
      </Box>
      {compact && swatches}
    </>}
  </Stack>;
  const layerIndex = scene.layers.indexOf(layer);
  const layerPanel = <Stack spacing={1}>
    <Box sx={row}>
      <Typography variant="subtitle2" sx={{ flex: 1 }}>图层</Typography>
      <Action name="新建图层" disabled={scene.layers.length >= 8} click={() => {
        const next = newLayer(++counter.current);
        commit({ ...scene, active: next.id, layers: [...scene.layers, next] });
      }}><Add /></Action>
      <Action name="上移图层" disabled={layerIndex === scene.layers.length - 1} click={() => reorder(layerIndex, layerIndex + 1)}><Up /></Action>
      <Action name="下移图层" disabled={layerIndex === 0} click={() => reorder(layerIndex, layerIndex - 1)}><Down /></Action>
    </Box>
    <Box>
      {scene.layers.slice().reverse().map(l => <Box key={l.id} sx={{ ...row, borderRadius: 1, bgcolor: l === layer ? 'action.selected' : undefined }}>
        <Action name={(l.hidden ? '显示' : '隐藏') + l.name} click={() => setLayer({ hidden: !l.hidden }, -1, l.id)}>{l.hidden ? <Hidden /> : <Visible />}</Action>
        <Button size="small" aria-pressed={l === layer} color={l === layer ? 'primary' : 'inherit'} sx={{ flex: 1, justifyContent: 'start' }}
          onClick={() => { if (tool === 'nodes') setTool('move'); select(-1); warn(''); setHistory(h => ({ ...h, scene: { ...h.scene, active: l.id } })); }}>{l.name}</Button>
        <Action name={(l.locked ? '解锁' : '锁定') + l.name} click={() => setLayer({ locked: !l.locked }, -1, l.id)}>{l.locked ? <Lock /> : <Unlock />}</Action>
      </Box>)}
    </Box>
    <Control label="图层不透明度" min={0} max={100} value={Math.round(layer.opacity * 100)} unit="%" change={n => setLayer({ opacity: n / 100 })} />
    <Box sx={row}>
      <Button size="small" disabled={!layer.shapes.length || layer.locked} onClick={() => setLayer({ shapes: [] })}>清空本层</Button>
      <Button size="small" color="error" disabled={scene.layers.length === 1 || layer.locked} onClick={() => {
        const layers = scene.layers.filter(l => l !== layer);
        commit({ ...scene, layers, active: layers[Math.max(0, layerIndex - 1)].id });
      }}>删除本层</Button>
    </Box>
    <Divider />
    <Box sx={row}>
      <Typography variant="body2" sx={{ flex: 1 }}>背景</Typography>
      <input aria-label="背景颜色" type="color" value={scene.paper || '#ffffff'} onChange={e => commit({ ...scene, paper: e.target.value })}
        style={{ cursor: 'pointer', width: 34, height: 28, border: 0, background: 'none' }} />
      <Button size="small" onClick={() => commit({ ...scene, paper: scene.paper ? '' : '#ffffff' })}>{scene.paper ? '透明背景' : '白色背景'}</Button>
    </Box>
    <Box sx={row}>
      <Button size="small" startIcon={<Photo />} onClick={() => input.current?.click()}>{scene.image ? '替换底图' : '添加底图'}</Button>
      {scene.image && <Button size="small" color="inherit" onClick={() => commit({ ...scene, image: undefined })}>移除底图</Button>}
    </Box>
  </Stack>;
  const gridButton = <Action name="辅助网格" active={grid} click={() => setGrid(!grid)}><Grid /></Action>;
  const zoomOut = <Action name="缩小" disabled={view.zoom <= minZoom} click={() => setView({ ...view, zoom: Math.max(minZoom, view.zoom / 1.25) })}><Remove /></Action>;
  const zoomIn = <Action name="放大" disabled={view.zoom >= maxZoom} click={() => setView({ ...view, zoom: Math.min(maxZoom, view.zoom * 1.25) })}><Add /></Action>;
  return <Dialog open fullScreen onClose={requestClose} aria-label="白板与标注" slotProps={{ paper: { sx: { overflow: 'hidden' } } }}>
    <input hidden type="file" ref={input} accept="image/png,image/jpeg,image/webp" onChange={e => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (file) { setPanel(undefined); void load(file); }
    }} />
    <Box sx={{ ...row, px: compact ? 0.5 : 2, py: 0.75, borderBottom: 1, borderColor: 'divider' }}>
      <Action name="关闭白板" click={requestClose}><Close /></Action>
      {!compact && <Typography variant="subtitle1" sx={{ fontWeight: 600, mr: 2 }}>白板与标注</Typography>}
      <Divider orientation="vertical" flexItem sx={{ mx: 0.5 }} />
      <Action name="撤销" tip="撤销 (Ctrl+Z)" disabled={busy || !past.length} click={() => commit('undo')}><Undo /></Action>
      <Action name="重做" tip="重做 (Ctrl+Shift+Z)" disabled={busy || !future.length} click={() => commit('redo')}><Redo /></Action>
      <Box sx={{ flex: 1 }} />
      <Action name="添加底图" disabled={busy} click={() => input.current?.click()}><Photo /></Action>
      <Action name="下载 PNG" disabled={!canExport} click={() => output(true)}><Download /></Action>
      {context?.canAttach && <Button variant="contained" disableElevation size={compact ? 'small' : 'medium'} disabled={!canExport}
        sx={{ ml: 0.5, whiteSpace: 'nowrap' }} onClick={() => output(false)}>{busy ? '处理中…' : tool === 'crop' ? '选区加入草稿' : '加入草稿'}</Button>}
    </Box>
    {!ready && <LinearProgress aria-label="加载底图" />}
    {size && size.scale < 1 && <Alert severity="warning">范围较大，将缩小至 {size.width} × {size.height} 像素。可框选局部导出。</Alert>}
    {saveError && <Alert severity="warning">无法保存本机草稿，请在关闭前下载图片。</Alert>}
    {error && <Alert severity="warning" onClose={() => warn('')}>{error}</Alert>}
    <Box sx={{ display: 'flex', flexDirection: compact ? 'column' : 'row', flex: 1, minHeight: 0, pointerEvents: busy ? 'none' : undefined }}>
      <Box role="toolbar" aria-label="绘图工具" sx={{ ...row, flexDirection: compact ? 'row' : 'column', p: 0.75,
        overflow: 'auto', flexShrink: 0, scrollbarWidth: 'thin', borderRight: compact ? 0 : 1, borderColor: 'divider' }}>
        {tools.map(([key, name, shortcut, icon]) => <Action key={key} name={name} tip={name + ' (' + shortcut + ')'}
          active={tool === key || (tool === 'nodes' && key === 'move')} click={() => choose(key)}>{icon}</Action>)}
        {narrow && <><Divider orientation="vertical" flexItem />{gridButton}{zoomOut}{zoomIn}</>}
      </Box>
      <Stack sx={{ minWidth: 0, minHeight: 0, flex: 1 }}>
        <BoardCanvas frame={frame} scene={scene} tool={tool} canvas={canvas} brush={brush} selection={selection} select={select} snap={snap} smoothing={smoothing}
          crop={crop} setCrop={setCrop} node={node} setNode={setNode} history={commit}
          commit={(shapes, index) => setLayer({ shapes }, index)} text={at => setWriting({ at, value: '' })}
          pick={changeColor} grid={grid} view={view} setView={setView} busy={busy || !!panel || discard || !!writing || editingColor !== undefined} warn={warn} />
        <Box sx={{ ...row, px: narrow ? 0.5 : 1, py: 0.5, gap: compact ? 0 : 0.5, borderTop: 1, borderColor: 'divider', flexShrink: 0,
          pb: 'max(4px, env(safe-area-inset-bottom))' }}>
          <Box sx={{ flex: '0 1 266px', minWidth: 0, mr: 0.5 }}>{swatches}</Box>
          {compact ? <>
            <Button size="small" sx={{ minWidth: 36, px: 0.5, '& .MuiButton-startIcon': { m: 0 } }} color="inherit" aria-label="笔触与颜色" onClick={() => setPanel('brush')} startIcon={<Tune />}>
              {!narrow && <Box component="span" sx={{ ml: 0.5 }}>{brush.size}</Box>}
            </Button>
            <Action name="图层管理" click={() => setPanel('layers')}><Layers /></Action>
          </> : <Typography noWrap variant="caption" color="text.secondary" sx={{ pl: 1, flex: 1 }}>
            {size ? `导出 ${size.width} × ${size.height}` : '无限画布'} · {layer.name} · {tool === 'bezier' ? '点末端结束 · 点起点闭合' : tool === 'crop' ? '拖动框选导出范围' : tool === 'move' ? '框选或 Shift 多选 · Alt 暂停吸附' : ['rect','ellipse','arrow','line'].includes(tool) ? '按住 Shift 约束比例或角度' : '双指平移 · 捏合缩放'}
          </Typography>}
          {compact && <Box sx={{ flex: 1 }} />}
          {!narrow && gridButton}
          {!narrow && zoomOut}
          <Button color="inherit" size="small" sx={{ minWidth: 44, px: 0.5, fontVariantNumeric: 'tabular-nums' }} title="适应全部内容" onClick={fitView}>
            {view.zoom < 0.01 ? '<1' : Math.round(view.zoom * 100)}%
          </Button>
          {!narrow && zoomIn}
          {!compact && <Action name="适应窗口" click={fitView}><Fit /></Action>}
        </Box>
      </Stack>
      {!compact && <Stack spacing={1.5} sx={{ width: 264, p: 2, overflow: 'auto', borderLeft: 1, borderColor: 'divider' }}>
        {brushPanel}<Divider />{layerPanel}
      </Stack>}
    </Box>
    <Drawer sx={{ zIndex: theme => theme.zIndex.modal + 1 }} anchor="bottom" open={!!panel} onClose={() => setPanel(undefined)} slotProps={{ paper: { sx: { maxHeight: '80dvh', borderRadius: '18px 18px 0 0' } } }}>
      <Box sx={{ p: 2, maxWidth: 540, width: '100%', mx: 'auto', pb: 'max(16px, env(safe-area-inset-bottom))' }}>
        {panel === 'brush' ? brushPanel : layerPanel}
      </Box>
    </Drawer>
    {editingColor !== undefined && <BoardColor slot={editingColor}
      color={editingColor === 'custom' ? brush.color : palette[editingColor]}
      close={() => setEditingColor(undefined)}
      save={next => {
        changeColor(next);
        if (editingColor !== 'custom') {
          const updated = palette.map((c, i) => i === editingColor ? next : c);
          setPalette(updated);
          try { localStorage.setItem(paletteKey(), JSON.stringify(updated)); }
          catch { warn('无法保存常用颜色，本次绘制仍可使用'); }
        }
        setEditingColor(undefined);
      }} />}
    <Dialog open={!!writing} fullWidth maxWidth="xs" onClose={() => setWriting(undefined)}>
      <DialogTitle>文字标注</DialogTitle>
      <DialogContent><TextField autoFocus fullWidth multiline minRows={2} maxRows={6} placeholder="输入文字" value={writing?.value ?? ''}
        slotProps={{ htmlInput: { maxLength: 500 } }} onChange={e => writing && setWriting({ ...writing, value: e.target.value })} /></DialogContent>
      <DialogActions><Button onClick={() => setWriting(undefined)}>取消</Button>
        <Button disabled={!writing?.value.trim()} onClick={saveText}>确定</Button></DialogActions>
    </Dialog>
    <Dialog open={discard} onClose={() => setDiscard(false)}>
      <DialogTitle>关闭白板？</DialogTitle>
      <DialogContent>{onAdded ? '关闭后将放弃本次标注，原图不受影响。' : saveError ? '本机存储不可用，关闭时可能丢失新内容或保留旧草稿。' : '保留草稿后，在当前聊天重新打开白板可继续绘制。'}</DialogContent>
      <DialogActions><Button onClick={() => setDiscard(false)}>继续绘制</Button><Button color="error" disabled={working} onClick={async () => {
          if (saveError) { close(); return; }
          setBusy(true);
          if (await forget()) close();
          else { setDiscard(false); warn('无法清除本机草稿，关闭后可能再次恢复。'); }
          setBusy(false);
        }}>{saveError ? '直接关闭' : '放弃'}</Button>
        {!onAdded && <Button disabled={saveError || working} onClick={async () => {
          setBusy(true);
          try { await draft.current?.write({ scene, view }); close(); }
          catch { setSaveError(true); setDiscard(false); }
          finally { setBusy(false); }
        }}>保留草稿</Button>}</DialogActions>
    </Dialog>
  </Dialog>;
}
