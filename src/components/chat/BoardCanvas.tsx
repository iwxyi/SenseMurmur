import { Box } from '@mui/material';
import { useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction, type PointerEvent, type RefObject } from 'react';
import { boardRenderer, bounds, clamp, constrain, HEIGHT, hitShape, moveShape, resizeShape, WIDTH,
  type Drawing, type Point, type Scene, type Tool } from '../../services/replyBoard';

type View = { zoom: number; x: number; y: number };
export type Brush = { color: string; size: number; opacity: number; filled: boolean };
type Drag = { id: number; start: Point; index: number; shape: Drawing; resize: boolean };
const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const middle = (a: Point, b: Point): Point => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

export default function BoardCanvas({ scene, canvas, tool, brush, selected, select, commit, pick, text, view, setView, grid, busy, warn }: {
  scene: Scene; canvas: RefObject<HTMLCanvasElement | null>; tool: Tool; brush: Brush;
  selected: number; select: (index: number) => void; commit: (shapes: Drawing[], index: number) => void;
  pick: (color: string) => void; text: (point: Point) => void; view: View; setView: Dispatch<SetStateAction<View>>;
  grid: boolean; busy: boolean; warn: (message: string) => void;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState({ w: 1, h: 1 });
  const paint = useRef<ReturnType<typeof boardRenderer> | null>(null);
  const drag = useRef<Drag | null>(null);
  const pointers = useRef(new Map<number, Point>());
  const frame = useRef(0);
  const space = useRef(false);
  const [panning, setPanning] = useState(false);
  const layer = scene.layers.find(l => l.id === scene.active)!;
  const shape = layer.shapes[selected];
  const box = shape && bounds(shape);
  const fit = Math.max(0.01, Math.min((area.w - 36) / WIDTH, (area.h - 36) / HEIGHT));
  const scale = fit * view.zoom;
  const limitX = Math.max(0, (WIDTH * scale - area.w) / 2 + 36);
  const limitY = Math.max(0, (HEIGHT * scale - area.h) / 2 + 36);
  const dx = clamp(view.x, -limitX, limitX), dy = clamp(view.y, -limitY, limitY);
  const cursor = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setArea({ w: entry.contentRect.width, h: entry.contentRect.height }));
    observer.observe(stage.current!);
    const hold = (e: KeyboardEvent) => {
      if (e.code === 'Space' && (e.target === document.body || e.target === stage.current)) { e.preventDefault(); space.current = true; }
    };
    const release = () => { space.current = false; };
    window.addEventListener('keydown', hold);
    window.addEventListener('keyup', release);
    window.addEventListener('blur', release);
    return () => {
      observer.disconnect();
      window.removeEventListener('keydown', hold);
      window.removeEventListener('keyup', release);
      window.removeEventListener('blur', release);
    };
  }, []);

  useLayoutEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx) { warn('无法初始化画布。'); return; }
    paint.current ??= boardRenderer();
    paint.current(ctx, scene);
    return () => {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      drag.current = null;
    };
  }, [scene, canvas, warn, tool]);

  function repaint() {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const ctx = canvas.current?.getContext('2d');
      if (ctx) paint.current?.(ctx, scene, drag.current ?? undefined);
    });
  }
  function point(e: { clientX: number; clientY: number }): Point {
    const r = canvas.current!.getBoundingClientRect();
    return [clamp((e.clientX - r.left) / scale, 0, WIDTH), clamp((e.clientY - r.top) / scale, 0, HEIGHT)];
  }
  function zoomAt(ratio: number, from: Point, to: Point) {
    const r = stage.current!.getBoundingClientRect();
    // Both fingers can move before React renders the next frame.
    setView(prev => {
      const zoom = clamp(prev.zoom * ratio, 0.5, 8);
      const diff = zoom / prev.zoom - 1;
      function offset(value: number, axis: 0 | 1, length: number, extent: number, center: number) {
        const limit = Math.max(0, (length * fit * prev.zoom - extent) / 2 + 36);
        const start = clamp(value, -limit, limit);
        return start + to[axis] - from[axis] + (start + center - from[axis]) * diff;
      }
      return { zoom, x: offset(prev.x, 0, WIDTH, r.width, r.left + r.width / 2),
        y: offset(prev.y, 1, HEIGHT, r.height, r.top + r.height / 2) };
    });
  }

  function down(e: PointerEvent<HTMLDivElement>) {
    if (busy || e.button > 1 || pointers.current.size >= 2) return;
    e.currentTarget.focus({ preventScroll: true });
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, [e.clientX, e.clientY]);
    if (pointers.current.size === 2 || tool === 'pan' || e.button === 1 || space.current) {
      drag.current = null;
      repaint();
      setPanning(true);
      return;
    }
    const start = point(e);
    if (e.target !== canvas.current && !(e.target as HTMLElement).hasAttribute('data-handle')) { select(-1); return; }
    warn('');
    if (tool === 'picker') {
      const pixel = canvas.current?.getContext('2d')?.getImageData(Math.min(WIDTH - 1, Math.floor(start[0])), Math.min(HEIGHT - 1, Math.floor(start[1])), 1, 1).data;
      if (pixel?.[3]) pick('#' + [...pixel.slice(0, 3)].map(n => n.toString(16).padStart(2, '0')).join(''));
      else warn('这里是透明区域，请从有颜色的位置取色。');
      return;
    }
    if (layer.hidden || layer.locked) { warn(layer.hidden ? '当前图层已隐藏，请先显示图层。' : '当前图层已锁定，请先解锁。'); return; }
    if (tool === 'text') { text(start); return; }
    const resize = (e.target as HTMLElement).hasAttribute('data-handle');
    const index = tool === 'move' ? resize ? selected : hitShape(layer.shapes, start) : layer.shapes.length;
    select(tool === 'move' ? index : -1);
    if (index < 0) return;
    const drawing: Drawing = tool === 'move' ? layer.shapes[index] : {
      ...brush, tool, points: [start], pressure: tool === 'pen' && e.pointerType === 'pen' ? [e.pressure] : undefined,
    };
    drag.current = { id: e.pointerId, start, index, shape: drawing, resize };
    repaint();
  }

  function sample(d: Drag, event: globalThis.PointerEvent) {
    const end = point(event);
    if (tool === 'move') {
      const original = layer.shapes[d.index];
      if (distance(d.start, end) < 0.5) { d.shape = original; return; }
      d.shape = d.resize ? resizeShape(original, end, event.shiftKey) : moveShape(original, d.start, end);
    } else if (tool === 'pen' || tool === 'marker' || tool === 'eraser') {
      if (distance(d.shape.points[d.shape.points.length - 1], end) < 0.7) return;
      d.shape.points.push(end);
      d.shape.pressure?.push(event.pressure);
    } else d.shape.points = [d.start, event.shiftKey ? constrain(d.start, end, tool === 'rect' || tool === 'ellipse') : end];
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const pos: Point = [e.clientX, e.clientY];
    if (cursor.current) {
      const rect = stage.current!.getBoundingClientRect();
      cursor.current.style.transform = 'translate(' + (pos[0] - rect.left) + 'px,' + (pos[1] - rect.top) + 'px) translate(-50%,-50%)';
      cursor.current.style.visibility = e.pointerType === 'touch' || panning ? 'hidden' : 'visible';
    }
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    pointers.current.set(e.pointerId, pos);
    if (panning) {
      const other = [...pointers.current.entries()].find(([id]) => id !== e.pointerId)?.[1];
      if (other) zoomAt(distance(pos, other) / Math.max(1, distance(prev, other)), middle(prev, other), middle(pos, other));
      else zoomAt(1, prev, pos);
      return;
    }
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const samples = e.nativeEvent.getCoalescedEvents?.();
    if (samples?.length) for (const event of samples) sample(d, event);
    else sample(d, e.nativeEvent);
    repaint();
  }
  function end(e: PointerEvent<HTMLDivElement>) {
    pointers.current.delete(e.pointerId);
    if (!pointers.current.size) setPanning(false);
    const d = drag.current;
    if (d?.id !== e.pointerId) return;
    drag.current = null;
    if (e.type === 'pointerup') {
      sample(d, e.nativeEvent);
      const shapes = layer.shapes.slice();
      const skip = d.shape === shapes[d.index] || (!shapes.length && tool === 'eraser')
        || (['ellipse','rect','arrow','line'].includes(tool) && distance(d.start, d.shape.points[1]) < 1);
      if (!skip) {
        shapes[d.index] = d.shape;
        commit(shapes, tool === 'move' ? d.index : -1);
      }
    }
    repaint();
  }

  return <Box ref={stage} tabIndex={-1} onPointerDown={down} onPointerMove={move} onPointerUp={end} onPointerCancel={end}
    onLostPointerCapture={end} onPointerLeave={() => { if (cursor.current) cursor.current.style.visibility = 'hidden'; }}
    onWheel={e => { if (!pointers.current.size) zoomAt(Math.exp(-e.deltaY * 0.0015), [e.clientX, e.clientY], [e.clientX, e.clientY]); }}
    sx={{ flex: 1, minHeight: 0, minWidth: 0, overflow: 'hidden', position: 'relative', touchAction: 'none',
      outline: 'none', userSelect: 'none', bgcolor: theme => theme.palette.mode === 'dark' ? '#12151c' : '#e9ecf1',
      cursor: panning ? 'grabbing' : tool === 'pan' ? 'grab' : tool === 'move' ? 'default' : tool === 'text' ? 'text' : 'crosshair' }}>
    <Box sx={{ position: 'absolute', width: WIDTH * scale, height: HEIGHT * scale, left: '50%', top: '50%',
      transform: 'translate(-50%,-50%) translate(' + dx + 'px,' + dy + 'px)', boxShadow: '0 2px 14px #14253221',
      background: scene.paper || 'repeating-conic-gradient(#ddd 0% 25%, white 0% 50%) 0 / 20px 20px' }}>
      <canvas width={WIDTH} height={HEIGHT} ref={canvas} aria-label="绘图区域" style={{ display: 'block', width: '100%', height: '100%' }} />
      {grid && <Box sx={{ position: 'absolute', inset: 0, pointerEvents: 'none', backgroundSize: 50 * scale + 'px ' + 50 * scale + 'px',
        backgroundImage: 'linear-gradient(#6580a933 1px,transparent 1px),linear-gradient(90deg,#6580a933 1px,transparent 1px)' }} />}
      {box && tool === 'move' && <Box sx={{ position: 'absolute', pointerEvents: 'none', left: box.x * scale, top: box.y * scale,
        width: box.w * scale, height: box.h * scale, outline: '1.5px dashed #2874ef' }}>
        <Box data-handle="" sx={{ position: 'absolute', bottom: -8, right: -8, width: 16, height: 16, border: '2px solid #2874ef',
          bgcolor: 'white', borderRadius: 0.5, cursor: 'nwse-resize', pointerEvents: 'auto' }} />
      </Box>}
    </Box>
    {['eraser','pen','marker'].includes(tool) && <Box ref={cursor} sx={{ position: 'absolute', pointerEvents: 'none', top: 0, left: 0,
      visibility: 'hidden', borderRadius: '50%', border: '1px solid #192540', boxShadow: '0 0 0 1px white',
      width: Math.max(4, brush.size * scale), aspectRatio: '1' }} />}
  </Box>;
}
