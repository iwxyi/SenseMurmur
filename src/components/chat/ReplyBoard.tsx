import { useContext, useEffect, useRef, useState, type PointerEvent } from 'react';
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, Stack, TextField } from '@mui/material';
import { bounds, hitShape, moveShape, paintBoard, type Drawing, type Point } from '../../services/replyBoard';
import { ReplyContext } from './replyContext';

const palette = [['黑色', '#172033'], ['红色', '#ce2c3b'], ['蓝色', '#1665ca'], ['绿色', '#078357']];
const tools = { pen: '画笔', rect: '矩形', ellipse: '椭圆', arrow: '箭头', text: '文字', move: '移动' };
type Scene = { shapes: Drawing[]; image?: HTMLImageElement };
export default function ReplyBoard({ close }: { close: () => void }) {
  const context = useContext(ReplyContext);
  const canvas = useRef<HTMLCanvasElement>(null);
  const gesture = useRef<{ id: number; start: Point; before: Scene; index: number } | null>(null);
  const [color, setColor] = useState(palette[0][1]);
  const [tool, setTool] = useState<keyof typeof tools>('pen');
  const [label, setLabel] = useState('');
  const [selected, select] = useState(-1);
  const [scene, setScene] = useState<Scene>({ shapes: [] });
  const [past, setPast] = useState<Scene[]>([]);
  const [future, setFuture] = useState<Scene[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (ctx) paintBoard(ctx, scene.shapes, scene.image);
  }, [scene]);

  function commit(next: Scene) {
    setPast([...past.slice(-29), scene]);
    setFuture([]);
    setScene(next);
    select(-1);
  }
  async function load(file: File) {
    setBusy(true);
    setError('');
    try {
      const bitmap = await createImageBitmap(file);
      const el = document.createElement('canvas');
      el.width = 1200;
      el.height = 900;
      try {
        const ctx = el.getContext('2d');
        if (!ctx) throw new Error('无法创建画布');
        const scale = Math.min(1200 / bitmap.width, 900 / bitmap.height);
        const w = bitmap.width * scale, h = bitmap.height * scale;
        ctx.drawImage(bitmap, (1200 - w) / 2, (900 - h) / 2, w, h);
      } finally { bitmap.close(); }
      const image = new Image();
      image.src = el.toDataURL('image/png');
      await image.decode();
      commit({ ...scene, image });
    } catch { setError('无法打开底图，请选择 PNG、JPEG 或 WebP 图片。'); }
    finally { setBusy(false); }
  }
  function point(event: PointerEvent<HTMLCanvasElement>): Point {
    const rect = event.currentTarget.getBoundingClientRect();
    return [Math.max(0, Math.min(1200, (event.clientX - rect.left) * 1200 / rect.width)),
      Math.max(0, Math.min(900, (event.clientY - rect.top) * 900 / rect.height))];
  }
  function attach() {
    const el = canvas.current;
    if (!el) return;
    const url = el.toDataURL('image/png');
    const size = Math.floor((url.slice(url.indexOf(',') + 1).replace(/=+$/, '').length * 3) / 4);
    if (context?.composer.current?.addFeedback({ kind: 'board', url, size })) close();
    else setError('无法加入草稿，请检查附件余量。');
  }
  const box = scene.shapes[selected] && bounds(scene.shapes[selected]);
  return <Dialog open fullWidth maxWidth="md" onClose={close}>
    <DialogTitle>自由画布</DialogTitle>
    <DialogContent>
      <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 0.5, mb: 1 }}>
        {(Object.keys(tools) as (keyof typeof tools)[]).map(key => <Button key={key} size="small" disabled={busy}
          variant={key === tool ? 'contained' : 'text'} aria-pressed={key === tool}
          onClick={() => { setTool(key); select(-1); }}>{tools[key]}</Button>)}
      </Stack>
      {tool === 'text' && <TextField fullWidth size="small" label="输入文字后点选放置位置" sx={{ mb: 1 }}
        value={label} slotProps={{ htmlInput: { maxLength: 32 } }} onChange={e => setLabel(e.target.value)} />}
      <Stack direction="row" sx={{ alignItems: 'center', flexWrap: 'wrap', gap: 0.5, mb: 1 }}>
        {palette.map(([name, value]) => <IconButton key={value} aria-label={name} aria-pressed={color === value}
          onClick={() => setColor(value)} sx={{ outline: color === value ? '2px solid' : 'none', outlineColor: 'primary.main' }}>
          <Box sx={{ width: 18, height: 18, borderRadius: '50%', bgcolor: value }} />
        </IconButton>)}
        <Button size="small" disabled={busy || !past.length} onClick={() => {
          setFuture([...future, scene]); setScene(past[past.length - 1]); setPast(past.slice(0, -1)); select(-1);
        }}>撤销</Button>
        <Button size="small" disabled={busy || !future.length} onClick={() => {
          setPast([...past, scene]); setScene(future[future.length - 1]); setFuture(future.slice(0, -1)); select(-1);
        }}>重做</Button>
        {tool === 'move' && <Button size="small" disabled={!box || busy} onClick={() =>
          commit({ ...scene, shapes: scene.shapes.filter((_, i) => i !== selected) })}>删除选中</Button>}
        {scene.image ? <Button size="small" onClick={() => commit({ shapes: scene.shapes })}>移除底图</Button>
          : <Button size="small" component="label" disabled={busy}>{busy ? '读取中…' : '添加底图'}
            <input hidden type="file" accept="image/png,image/jpeg,image/webp" onChange={event => {
              const file = event.target.files?.[0];
              if (file) void load(file);
              event.target.value = '';
            }} />
          </Button>}
      </Stack>
      <Box sx={{ position: 'relative', width: 'min(100%, 75dvh)', mx: 'auto', overflow: 'hidden', outline: '1px solid', outlineColor: 'divider' }}>
        <Box component="canvas" width={1200} height={900} ref={canvas} aria-label="绘图区域"
          sx={{ display: 'block', width: '100%', height: 'auto', cursor: tool === 'move' ? 'move' : 'crosshair', touchAction: 'none' }}
          onPointerDown={event => {
            if (event.button !== 0 || gesture.current || busy) return;
            const start = point(event);
            if (tool === 'text' && !label.trim()) { setError('请先输入文字。'); return; }
            setError('');
            const index = tool === 'move' ? hitShape(scene.shapes, start) : scene.shapes.length;
            select(tool === 'move' ? index : -1);
            if (index < 0) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            gesture.current = { id: event.pointerId, start, before: scene, index };
            if (tool !== 'move') {
              const shape: Drawing = { tool, color, points: [start], text: tool === 'text' ? label.trim() : undefined };
              setScene({ ...scene, shapes: [...scene.shapes, tool === 'text' ? moveShape(shape, start, start) : shape] });
            }
          }}
          onPointerMove={event => {
            const drag = gesture.current;
            if (!drag || drag.id !== event.pointerId || tool === 'text') return;
            const end = point(event);
            setScene(prev => {
              const shapes = [...prev.shapes];
              const shape = shapes[drag.index];
              shapes[drag.index] = tool === 'move' ? moveShape(drag.before.shapes[drag.index], drag.start, end)
                : { ...shape, points: tool === 'pen' ? [...shape.points, end] : [drag.start, end] };
              return { ...prev, shapes };
            });
          }}
          onPointerUp={event => {
            const drag = gesture.current;
            if (drag?.id !== event.pointerId) return;
            gesture.current = null;
            if (scene !== drag.before) { setPast([...past.slice(-29), drag.before]); setFuture([]); }
          }}
          onLostPointerCapture={event => {
            if (gesture.current?.id === event.pointerId) { setScene(gesture.current.before); gesture.current = null; }
          }} />
        {box && <Box sx={{ pointerEvents: 'none', position: 'absolute', left: box.x / 12 + '%', top: box.y / 9 + '%',
          width: box.w / 12 + '%', height: box.h / 9 + '%', outline: '1px dashed', outlineColor: 'primary.main' }} />}
      </Box>
      {error && <Alert severity="error">{error}</Alert>}
    </DialogContent>
    <DialogActions>
      <Button onClick={close}>取消</Button>
      <Button variant="contained" disabled={busy || (!scene.shapes.length && !scene.image)} onClick={attach}>加入草稿</Button>
    </DialogActions>
  </Dialog>;
}
