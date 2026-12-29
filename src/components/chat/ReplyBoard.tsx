import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Divider, Drawer, IconButton,
  Slider, Stack, SvgIcon, Switch, TextField, Tooltip, Typography, useMediaQuery } from '@mui/material';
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
import { clamp, emptyScene, HEIGHT, moveShape, newLayer, surface, updateHistory, WIDTH,
  type BoardHistory, type Drawing, type Layer, type Point, type Scene, type Tool } from '../../services/replyBoard';
import { ReplyContext } from './replyContext';
import BoardColor from './BoardColor';
import BoardCanvas, { type Brush } from './BoardCanvas';

const fitView = { zoom: 1, x: 0, y: 0 };
const tools: [Tool, string, string, ReactNode][] = [
  ['move', '选择与变形', 'V', <Move />], ['pen', '画笔', 'B', <Edit />], ['marker', '荧光笔', 'M', <Highlight />],
  ['eraser', '橡皮擦', 'E', <SvgIcon><path fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" d="M3 15 14 4Q15 3 16 4L21 9 10 20H7Z M8 10 15 17M9 20H22" /></SvgIcon>],
  ['line', '直线', 'L', <SvgIcon><path d="M4 20 20 4" stroke="currentColor" strokeWidth="2" /></SvgIcon>],
  ['arrow', '箭头', 'A', <Arrow />], ['rect', '矩形', 'R', <Rectangle />], ['ellipse', '椭圆', 'O', <Ellipse />],
  ['text', '文字', 'T', <Text />], ['picker', '吸管取色', 'I', <Picker />], ['pan', '平移', 'H', <Hand />],
];
const palette = ['#1d293d','#66758b','#ffffff','#ee4256','#ff8b38','#f5ce31','#20ac7d','#10b6c9','#2265ed','#8051db','#d744a8','#925735'];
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

export default function ReplyBoard({ close }: { close: () => void }) {
  const context = useContext(ReplyContext);
  const canvas = useRef<HTMLCanvasElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const counter = useRef(1);
  const [history, setHistory] = useState<BoardHistory>(() => ({ scene: emptyScene(), past: [], future: [] }));
  const { scene, past, future } = history;
  const layer = scene.layers.find(l => l.id === scene.active)!;
  const [tool, setTool] = useState<Tool>('pen');
  const [selected, select] = useState(-1);
  const current = layer.shapes[selected];
  const [color, setColor] = useState(palette[0]);
  const [alternate, setAlternate] = useState(palette[3]);
  const [recent, setRecent] = useState<string[]>([]);
  const [sizes, setSizes] = useState<Record<string, number>>({ pen: 6, marker: 32, eraser: 42, text: 38 });
  const [opacities, setOpacities] = useState<Record<string, number>>({ marker: 0.35 });
  const [filled, setFilled] = useState(false);
  const [view, setView] = useState(fitView);
  const [grid, setGrid] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, warn] = useState('');
  const [panel, setPanel] = useState<'brush' | 'layers'>();
  const [writing, setWriting] = useState<{ at: Point; value: string }>();
  const [discard, setDiscard] = useState(false);
  const compact = useMediaQuery('(max-width: 870px), (max-height: 530px)');
  const hasContent = !!scene.image || scene.layers.some(l => l.shapes.length && !l.hidden);
  const kind = current?.tool ?? tool;
  const brush: Brush = {
    size: current?.size ?? sizes[kind] ?? 5, color: current?.color ?? color,
    opacity: current?.opacity ?? opacities[kind] ?? 1, filled: current?.filled ?? filled,
  };
  function commit(next: Scene | 'undo' | 'redo', index = -1) {
    if (busy && typeof next === 'string') return;
    setHistory(h => updateHistory(h, next));
    select(index);
    warn('');
  }
  function setLayer(changes: Partial<Layer>, index = -1, id = layer.id) {
    commit({ ...scene, layers: scene.layers.map(l => l.id === id ? { ...l, ...changes } : l) }, index);
  }
  function replace(drawing: Drawing, index = selected) {
    const shapes = layer.shapes.slice();
    shapes[index] = drawing;
    setLayer({ shapes }, index);
  }
  function changeColor(next: string) {
    if (current) replace({ ...current, color: next });
    setColor(next);
    setRecent(prev => [next, ...prev.filter(c => c !== next)].slice(0, 6));
    if (['eraser', 'picker', 'pan'].includes(tool)) setTool('pen');
  }
  function choose(next: Tool) {
    select(-1);
    warn('');
    setTool(next);
  }
  function object(action: 'copy' | 'delete' | 'front' | 'back') {
    if (!current) return;
    const shapes = layer.shapes.slice();
    if (action === 'copy') {
      shapes.push(moveShape(current, [0, 0], [24, 24]));
      setLayer({ shapes }, shapes.length - 1);
      return;
    }
    shapes.splice(selected, 1);
    if (action === 'front') shapes.push(current);
    if (action === 'back') shapes.unshift(current);
    setLayer({ shapes }, action === 'delete' ? -1 : action === 'front' ? shapes.length - 1 : 0);
  }
  function saveText() {
    if (!writing?.value.trim()) return;
    const next: Drawing = { ...brush, tool: 'text', points: [writing.at], text: writing.value.trim() };
    replace(moveShape(next, [0, 0], [0, 0]), current ? selected : layer.shapes.length);
    setTool('move');
    setWriting(undefined);
  }
  function reorder(from: number, to: number) {
    const layers = scene.layers.slice();
    layers.splice(to, 0, ...layers.splice(from, 1));
    commit({ ...scene, layers });
  }
  function requestClose() {
    if (past.length && (hasContent || scene.layers.some(l => l.shapes.length))) setDiscard(true);
    else close();
  }
  async function load(file: File) {
    setBusy(true);
    warn('');
    try {
      const bitmap = await createImageBitmap(file);
      try {
        const ctx = surface();
        const ratio = Math.min(WIDTH / bitmap.width, HEIGHT / bitmap.height);
        const w = bitmap.width * ratio, h = bitmap.height * ratio;
        ctx.drawImage(bitmap, (WIDTH - w) / 2, (HEIGHT - h) / 2, w, h);
        commit({ ...scene, image: ctx.canvas });
      } finally { bitmap.close(); }
    } catch { warn('无法读取底图，请选择 PNG、JPEG 或 WebP 图片。'); }
    finally { setBusy(false); }
  }
  function output(download: boolean) {
    if (!canvas.current) return;
    const url = canvas.current.toDataURL('image/png');
    if (download) {
      const link = document.createElement('a');
      link.download = '白板.png';
      link.href = url;
      link.click();
      return;
    }
    const size = Math.floor(url.slice(url.indexOf(',') + 1).replace(/=+$/, '').length * 3 / 4);
    if (context?.composer.current?.addFeedback({ kind: 'board', url, size })) close();
    else warn('无法加入草稿，请检查图片输入权限和附件余量。');
  }

  useEffect(() => {
    function keyboard(e: KeyboardEvent) {
      if (busy || writing || discard || panel || e.altKey || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const key = e.key.toLowerCase();
      const ctrl = e.ctrlKey || e.metaKey;
      if (ctrl && key === 'z') commit(e.shiftKey ? 'redo' : 'undo');
      else if (ctrl && key === 'y') commit('redo');
      else if (ctrl && key === 'd' && current) object('copy');
      else if (ctrl && key === 's') output(true);
      else if (ctrl) return;
      else if (key === 'delete' || key === 'backspace') object('delete');
      else if (key === 'x') { setAlternate(brush.color); changeColor(alternate); }
      else if (key === '0') setView(fitView);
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

  const editing = current && <Box sx={{ ...row, flexWrap: 'wrap' }}>
    {current.tool === 'text' && <Action name="编辑文字" click={() => { setPanel(undefined); setWriting({ at: current.points[0], value: current.text ?? '' }); }}><Text /></Action>}
    <Action name="复制选中" tip="复制选中 (Ctrl+D)" click={() => object('copy')}><Copy /></Action>
    <Action name="置顶" click={() => object('front')}><Front /></Action>
    <Action name="置底" click={() => object('back')}><Back /></Action>
    <Action name="删除选中" click={() => object('delete')}><Delete /></Action>
  </Box>;
  const brushPanel = <Stack spacing={1.25}>
    <Box sx={{ ...row, justifyContent: 'space-between' }}>
      <Typography variant="subtitle2">{tools.find(t => t[0] === kind)?.[1]}</Typography>
      <Typography variant="caption" color="text.secondary">{current ? '选中对象' : '工具属性'}</Typography>
    </Box>
    {editing}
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
    {['rect','ellipse'].includes(kind) && <Box sx={{ ...row, justifyContent: 'space-between' }}>
      <Typography variant="body2">填充形状</Typography>
      <Switch size="small" checked={brush.filled} onChange={(_, value) => current ? replace({ ...current, filled: value }) : setFilled(value)} />
    </Box>}
    <Divider />
    <BoardColor color={brush.color} change={changeColor} />
    <Box sx={row}>
      <Box component="label" sx={{ ...row, cursor: 'pointer', flex: 1 }}>
        <input type="color" aria-label="自定义颜色" value={brush.color} style={{ width: 38, height: 32, cursor: 'pointer', border: 0, background: 'none' }}
          onChange={e => changeColor(e.target.value)} />
        <Typography variant="caption" color="text.secondary">自定义颜色</Typography>
      </Box>
      <Box sx={{ width: 19, height: 19, bgcolor: alternate, borderRadius: 1, border: '1px solid', borderColor: 'divider' }} />
      <Action name="交换颜色" tip="交换前景色与备用色 (X)" click={() => { setAlternate(brush.color); changeColor(alternate); }}><Swap /></Action>
    </Box>
    <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: 0.75 }}>
      {[...palette, ...recent.filter(c => !palette.includes(c))].map(c =>
        <Box component="button" key={c} aria-label={'颜色 ' + c} aria-pressed={brush.color === c} onClick={() => changeColor(c)}
          sx={{ height: 28, border: '1px solid #9198a644', cursor: 'pointer', bgcolor: c, borderRadius: 1.2,
            outline: brush.color === c ? '2px solid' : undefined, outlineOffset: 1, outlineColor: 'primary.main' }} />)}
    </Box>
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
          onClick={() => { select(-1); warn(''); setHistory(h => ({ ...h, scene: { ...h.scene, active: l.id } })); }}>{l.name}</Button>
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
      <Action name="下载 PNG" disabled={!hasContent || busy} click={() => output(true)}><Download /></Action>
      <Button variant="contained" disableElevation size={compact ? 'small' : 'medium'} disabled={!hasContent || busy}
        sx={{ ml: 0.5, whiteSpace: 'nowrap' }} onClick={() => output(false)}>{busy ? '读取中…' : '加入草稿'}</Button>
    </Box>
    {error && <Alert severity="warning" onClose={() => warn('')}>{error}</Alert>}
    <Box sx={{ display: 'flex', flexDirection: compact ? 'column' : 'row', flex: 1, minHeight: 0, pointerEvents: busy ? 'none' : undefined }}>
      <Box role="toolbar" aria-label="绘图工具" sx={{ ...row, flexDirection: compact ? 'row' : 'column', p: 0.75,
        overflow: 'auto', flexShrink: 0, scrollbarWidth: 'thin', borderRight: compact ? 0 : 1, borderColor: 'divider' }}>
        {tools.map(([key, name, shortcut, icon]) => <Action key={key} name={name} tip={name + ' (' + shortcut + ')'}
          active={tool === key} click={() => choose(key)}>{icon}</Action>)}
      </Box>
      <Stack sx={{ minWidth: 0, minHeight: 0, flex: 1 }}>
        <BoardCanvas scene={scene} tool={tool} canvas={canvas} brush={brush} selected={selected} select={select}
          commit={(shapes, index) => setLayer({ shapes }, index)} text={at => setWriting({ at, value: '' })}
          pick={changeColor} grid={grid} view={view} setView={setView} busy={busy || !!panel || discard || !!writing} warn={warn} />
        <Box sx={{ ...row, px: 1, py: 0.5, gap: compact ? 0 : 0.5, borderTop: 1, borderColor: 'divider', flexWrap: 'wrap',
          pb: 'max(4px, env(safe-area-inset-bottom))' }}>
          {compact ? <>
            <Button size="small" color="inherit" aria-label="笔触与颜色" onClick={() => setPanel('brush')} startIcon={<Tune />}>
              <Box sx={{ bgcolor: brush.color, width: 18, height: 18, borderRadius: '50%', border: '1px solid #8995aa' }} />
              <Box component="span" sx={{ ml: 0.5 }}>{brush.size}</Box>
            </Button>
            <Action name="图层管理" click={() => setPanel('layers')}><Layers /></Action>
          </> : <Typography variant="caption" color="text.secondary" sx={{ pl: 1 }}>
            1200 × 900 px · {layer.name} · {tool === 'move' ? '拖动对象，右下角缩放' : ['rect','ellipse','arrow','line'].includes(tool) ? '按住 Shift 约束比例或角度' : '滚轮缩放 · 双指平移'}
          </Typography>}
          <Box sx={{ flex: 1 }} />
          <Action name="辅助网格" active={grid} click={() => setGrid(!grid)}><Grid /></Action>
          <Action name="缩小" disabled={view.zoom <= 0.5} click={() => setView({ ...view, zoom: Math.max(0.5, view.zoom / 1.25) })}><Remove /></Action>
          <Button color="inherit" size="small" sx={{ minWidth: 44, px: 0.5, fontVariantNumeric: 'tabular-nums' }} onClick={() => setView(fitView)}>
            {Math.round(view.zoom * 100)}%
          </Button>
          <Action name="放大" disabled={view.zoom >= 8} click={() => setView({ ...view, zoom: Math.min(8, view.zoom * 1.25) })}><Add /></Action>
          {!compact && <Action name="适应窗口" click={() => setView(fitView)}><Fit /></Action>}
        </Box>
      </Stack>
      {!compact && <Stack spacing={1.5} sx={{ width: 264, p: 2, overflow: 'auto', borderLeft: 1, borderColor: 'divider' }}>
        {brushPanel}<Divider />{layerPanel}
      </Stack>}
    </Box>
    <Drawer sx={{ zIndex: theme => theme.zIndex.modal + 1 }} anchor="bottom" open={!!panel} onClose={() => setPanel(undefined)} slotProps={{ paper: { sx: { maxHeight: '80dvh', borderRadius: '18px 18px 0 0' } } }}>
      <Box sx={{ p: 2, maxWidth: 540, width: '100%', mx: 'auto', pb: 'max(16px, env(safe-area-inset-bottom))' }}>
        {panel === 'brush' ? brushPanel : layerPanel}
        <Button fullWidth sx={{ mt: 1 }} onClick={() => setPanel(undefined)}>完成</Button>
      </Box>
    </Drawer>
    <Dialog open={!!writing} fullWidth maxWidth="xs" onClose={() => setWriting(undefined)}>
      <DialogTitle>文字标注</DialogTitle>
      <DialogContent><TextField autoFocus fullWidth multiline minRows={2} maxRows={6} placeholder="输入文字" value={writing?.value ?? ''}
        slotProps={{ htmlInput: { maxLength: 500 } }} onChange={e => writing && setWriting({ ...writing, value: e.target.value })} /></DialogContent>
      <DialogActions><Button onClick={() => setWriting(undefined)}>取消</Button>
        <Button disabled={!writing?.value.trim()} onClick={saveText}>确定</Button></DialogActions>
    </Dialog>
    <Dialog open={discard} onClose={() => setDiscard(false)}>
      <DialogTitle>放弃本次绘制？</DialogTitle>
      <DialogContent>关闭后未导出的内容将丢失。</DialogContent>
      <DialogActions><Button onClick={() => setDiscard(false)}>继续绘制</Button><Button color="error" onClick={close}>放弃</Button></DialogActions>
    </Dialog>
  </Dialog>;
}
