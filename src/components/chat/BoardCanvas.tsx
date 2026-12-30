import { Box } from '@mui/material';
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction, type PointerEvent, type RefObject } from 'react';
import { enclosed, groupBounds, moveNode, region, snapPoint, transformGroup } from '../../services/boardEditing';
import { boardRenderer, constrain, fitScale, hitShape, incomingHandle, transformView, type Rect, type BoardView,
  type Drawing, type Point, type Scene, type Tool } from '../../services/replyBoard';

export type Brush = { color: string; size: number; opacity: number; filled: boolean };
type Drag = { id: number; start: Point; index: number; shape: Drawing; resize: boolean;
  node?: { index: number; part: 'in' | 'out' | 'anchor' };
  ids?: number[]; group?: ReturnType<typeof transformGroup> };
const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const middle = (a: Point, b: Point): Point => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

export default function BoardCanvas({ frame: exportFrame, scene, canvas, tool, brush, selection, select, commit, crop, setCrop, snap, smoothing, node, setNode, history, pick, text, view, setView, grid, busy, warn }: {
  frame?: Rect; scene: Scene; canvas: RefObject<HTMLCanvasElement | null>; tool: Tool; brush: Brush;
  selection: number[]; select: (index: number | number[]) => void; commit: (shapes: Drawing[], index: number | number[]) => void;
  crop?: Rect; setCrop: (value?: Rect) => void; snap: boolean; smoothing: number;
  node: number; setNode: (value: number) => void; history: (op: 'undo' | 'redo') => void;
  pick: (color: string) => void; text: (point: Point) => void; view: BoardView; setView: Dispatch<SetStateAction<BoardView>>;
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
  const selected = selection.length === 1 ? selection[0] : -1;
  const [group, setGroup] = useState<Drag['group']>();
  const [areaBox, setAreaBox] = useState<Rect>();
  const marquee = useRef<{ id: number; start: Point; add: boolean } | null>(null);
  const pen = useRef<number | null>(null);
  const fingers = useRef<{ time: number; points: Map<number, Point>; moved: boolean } | null>(null);
  const [preview, setPreview] = useState<Drawing>();
  const shape = preview ?? layer.shapes[selected];
  const box = tool === 'move' && selection.length > 0 && groupBounds(group?.shapes ?? layer.shapes, selection);
  const regionBox = areaBox ?? crop;
  const path = (tool === 'bezier' || tool === 'nodes') && shape?.tool === 'bezier' ? shape.points : undefined;
  const fit = fitScale(area.w, area.h);
  const scale = fit * view.zoom;
  const dx = area.w / 2 - view.x * scale, dy = area.h / 2 - view.y * scale;
  const density = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(4_000_000 / (area.w * area.h)));
  const transform = useMemo(() => ({ scale: scale * density, dx: dx * density, dy: dy * density }), [scale, dx, dy, density]);
  const step = 50 * scale * Math.pow(2, Math.max(0, Math.ceil(Math.log2(12 / (50 * scale)))));
  const tap = useRef<(() => void) | null>(null);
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
    paint.current(ctx, scene, transform);
    return () => {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, [scene, canvas, warn, tool, transform, area]);

  function cancelDrawing() {
    drag.current = null;
    tap.current = null;
    marquee.current = null;
    setGroup(undefined);
    setAreaBox(undefined);
    setPreview(undefined);
  }
  useLayoutEffect(cancelDrawing, [scene, tool]);

  function repaint() {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const ctx = canvas.current?.getContext('2d');
      const edit = drag.current;
      if (tool === 'move') setGroup(edit?.group);
      if (ctx && edit?.group) {
        const shapes = edit.group.shapes;
        paint.current?.(ctx, { ...scene, layers: scene.layers.map(l => l === layer ? { ...l, shapes } : l) }, transform);
      } else if (ctx) paint.current?.(ctx, scene, transform, edit ?? undefined);
      if (tool === 'nodes' || tool === 'bezier') setPreview(edit?.shape);
    });
  }
  function point(e: { clientX: number; clientY: number }): Point {
    const r = canvas.current!.getBoundingClientRect();
    return [(e.clientX - r.left - dx) / scale, (e.clientY - r.top - dy) / scale];
  }
  const zoomAt = useCallback((ratio: number, from: Point, to: Point) => {
    const r = stage.current!.getBoundingClientRect();
    const relative = ([x, y]: Point): Point => [x - r.left - r.width / 2, y - r.top - r.height / 2];
    setView(prev => transformView(prev, fit, ratio, relative(from), relative(to)));
  }, [fit, setView]);

  useLayoutEffect(() => {
    const node = stage.current!;
    let gestureScale = 0;
    let gesturePoint: Point | undefined;
    function wheel(e: WheelEvent) {
      e.preventDefault();
      if (busy || pointers.current.size || gestureScale) return;
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? node.clientHeight : 1;
      const x = e.deltaX * unit, y = e.deltaY * unit;
      const at: Point = [e.clientX, e.clientY];
      if (e.ctrlKey || e.metaKey) zoomAt(Math.exp(-y * 0.01), at, at);
      else zoomAt(1, at, [at[0] - (e.shiftKey && !x ? y : x), at[1] - (e.shiftKey && !x ? 0 : y)]);
    }
    // Safari emits gesture events for trackpad pinch. Touchscreens use pointers.
    function gesture(event: Event) {
      event.preventDefault();
      const e = event as MouseEvent & { scale: number };
      if (event.type === 'gestureend') { gestureScale = 0; gesturePoint = undefined; return; }
      if (busy || pointers.current.size || !(e.scale > 0)) return;
      const r = node.getBoundingClientRect();
      const at: Point = Number.isFinite(e.clientX) && Number.isFinite(e.clientY)
        ? [e.clientX, e.clientY] : [r.left + r.width / 2, r.top + r.height / 2];
      if (event.type === 'gesturechange' && gestureScale && gesturePoint) {
        zoomAt(e.scale / gestureScale, gesturePoint, at);
      }
      gestureScale = e.scale;
      gesturePoint = at;
    }
    node.addEventListener('wheel', wheel, { passive: false });
    const gestures = ['gesturestart', 'gesturechange', 'gestureend'];
    for (const type of gestures) node.addEventListener(type, gesture, { passive: false });
    return () => {
      node.removeEventListener('wheel', wheel);
      for (const type of gestures) node.removeEventListener(type, gesture);
    };
  }, [busy, zoomAt]);

  function down(e: PointerEvent<HTMLDivElement>) {
    if (busy || e.button > 1) return;
    if (e.pointerType === 'touch' && (pen.current !== null || Math.max(e.width, e.height) > 50)) return;
    if (e.pointerType === 'pen' && pointers.current.size) {
      pointers.current.clear();
      setPanning(false);
      cancelDrawing();
    }
    if (pointers.current.size >= 3) return;
    if (e.pointerType === 'pen') pen.current = e.pointerId;
    if (e.pointerType === 'touch') {
      if (!pointers.current.size) fingers.current = { time: performance.now(), points: new Map(), moved: false };
      fingers.current?.points.set(e.pointerId, [e.clientX, e.clientY]);
    }
    e.currentTarget.focus({ preventScroll: true });
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, [e.clientX, e.clientY]);
    if (pointers.current.size >= 2 || tool === 'pan' || e.button === 1 || space.current) {
      cancelDrawing();
      repaint();
      setPanning(true);
      return;
    }
    const raw = point(e);
    const start = snap && !e.altKey && (tool === 'line' || tool === 'arrow')
      ? snapPoint(layer.shapes, raw, 6 / scale) : raw;
    if (e.target !== canvas.current && !(e.target as HTMLElement).hasAttribute('data-handle')) { select(-1); return; }
    warn('');
    if (tool === 'picker') {
      const x = Math.floor((start[0] * scale + dx) * density);
      const y = Math.floor((start[1] * scale + dy) * density);
      tap.current = () => {
        const pixel = canvas.current?.getContext('2d')?.getImageData(x, y, 1, 1).data;
        if (pixel?.[3]) pick('#' + [...pixel.slice(0, 3)].map(n => n.toString(16).padStart(2, '0')).join(''));
        else warn('这里是透明区域，请从有颜色的位置取色。');
      };
      return;
    }
    if (tool !== 'crop' && (layer.hidden || layer.locked)) { warn(layer.hidden ? '当前图层已隐藏，请先显示图层。' : '当前图层已锁定，请先解锁。'); return; }
    if (tool === 'text') { tap.current = () => text(start); return; }
    if (tool === 'bezier') {
      const active = layer.shapes[selected];
      const points = active?.points ?? [];
      const tolerance = (e.pointerType === 'touch' ? 14 : 8) / scale;
      const last = points.at(-2);
      if (last && distance(last, start) <= tolerance) { tap.current = () => select(-1); return; }
      const close = points.length >= 6 && distance(points[0], start) <= tolerance;
      const anchor = last && e.shiftKey ? constrain(last, start, false) : start;
      drag.current = {
        id: e.pointerId, start, index: active ? selected : layer.shapes.length, resize: false,
        shape: close ? { ...active, closed: true } : { ...brush, tool, points: [...points, anchor, anchor] },
      };
      repaint();
      return;
    }
    if (tool === 'nodes') {
      const active = layer.shapes[selected];
      if (!active || active.tool !== 'bezier') return;
      const tolerance = (e.pointerType === 'touch' ? 15 : 8) / scale;
      let index = -1;
      let part: 'anchor' | 'in' | 'out' = 'anchor';
      const p = active.points;
      for (let i = 0; i < p.length; i += 2) {
        if (distance(start, p[i]) <= tolerance) { index = i; break; }
      }
      if (index < 0 && p[node]) {
        if (distance(start, p[node + 1]) <= tolerance) { part = 'out'; index = node; }
        else if (distance(start, incomingHandle(active, node)) <= tolerance) { part = 'in'; index = node; }
      }
      if (index < 0) return;
      setNode(index);
      drag.current = { id: e.pointerId, start, index: selected, shape: active, resize: false, node: { index, part } };
      return;
    }
    const resize = (e.target as HTMLElement).hasAttribute('data-handle');
    const hit = tool === 'move' ? hitShape(layer.shapes, start) : -1;
    if (tool === 'crop' || (tool === 'move' && !resize && hit < 0)) {
      marquee.current = { id: e.pointerId, start, add: e.shiftKey };
      setAreaBox(region(start, start));
      return;
    }
    if (tool === 'move') {
      if (e.shiftKey && !resize) {
        tap.current = () => select(selection.includes(hit) ? selection.filter(i => i !== hit) : [...selection, hit]);
        return;
      }
      const ids = resize || selection.includes(hit) ? selection : [hit];
      select(ids);
      drag.current = { id: e.pointerId, start, index: ids[0], shape: layer.shapes[ids[0]], resize, ids };
      return;
    }
    select(-1);
    const drawing: Drawing = {
      ...brush, tool, points: [start], pressure: tool === 'pen' && e.pointerType === 'pen' ? [e.pressure] : undefined,
    };
    drag.current = { id: e.pointerId, start, index: layer.shapes.length, shape: drawing, resize: false };
    repaint();
  }

  function sample(d: Drag, event: globalThis.PointerEvent) {
    const end = point(event);
    if (d.ids) {
      d.group = distance(d.start, end) * scale < 1 ? undefined :
        transformGroup(layer.shapes, d.ids, d.start, end, d.resize, event.shiftKey, snap && !event.altKey ? 5 / scale : 0);
    } else if (d.node) {
      const original = layer.shapes[d.index];
      if (distance(d.start, end) * scale < 2) { d.shape = original; return; }
      const { index, part } = d.node;
      const p = original.points;
      const origin = part === 'anchor' ? p[index] : part === 'out' ? p[index + 1] : incomingHandle(original, index);
      d.shape = moveNode(original, index, [origin[0] + end[0] - d.start[0], origin[1] + end[1] - d.start[1]], part);
    } else if (tool === 'bezier') {
      if (d.shape.closed) return;
      const anchor = d.shape.points[d.shape.points.length - 2];
      const handle: Point = distance(d.start, end) * scale < 3 ? anchor
        : [anchor[0] + end[0] - d.start[0], anchor[1] + end[1] - d.start[1]];
      d.shape = { ...d.shape, points: [...d.shape.points.slice(0, -1), handle] };
    } else if (tool === 'pen' || tool === 'marker' || tool === 'eraser') {
      const last = d.shape.points[d.shape.points.length - 1];
      const gap = distance(last, end);
      if (gap * scale < 0.35) return;
      const weight = tool === 'eraser' || event.type === 'pointerup' ? 1 : 1 / (1 + smoothing * 0.04 / (1 + gap * scale / 18));
      d.shape.points.push([last[0] + weight * (end[0] - last[0]), last[1] + weight * (end[1] - last[1])]);
      d.shape.pressure?.push(event.pressure);
    } else {
      const target = snap && !event.altKey && (tool === 'line' || tool === 'arrow')
        ? snapPoint(layer.shapes, end, 6 / scale) : end;
      d.shape.points = [d.start, event.shiftKey ? constrain(d.start, target, tool === 'rect' || tool === 'ellipse') : target];
    }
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
    const initial = fingers.current?.points.get(e.pointerId);
    if (initial && fingers.current && distance(initial, pos) > 7) fingers.current.moved = true;
    if (pointers.current.size > 2) return;
    if (marquee.current) { setAreaBox(region(marquee.current.start, point(e))); return; }
    if (panning || pointers.current.size === 2) {
      if (fingers.current && !fingers.current.moved) return;
      const other = [...pointers.current.entries()].find(([id]) => id !== e.pointerId)?.[1];
      if (other) zoomAt(distance(pos, other) / Math.max(1, distance(prev, other)), middle(prev, other), middle(pos, other));
      else zoomAt(1, prev, pos);
      return;
    }
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const samples = e.nativeEvent.getCoalescedEvents?.();
    if (samples?.length && (tool === 'pen' || tool === 'marker' || tool === 'eraser')) {
      for (const event of samples) sample(d, event);
    } else sample(d, e.nativeEvent);
    repaint();
  }
  function end(e: PointerEvent<HTMLDivElement>) {
    if (!pointers.current.delete(e.pointerId)) return;
    if (pen.current === e.pointerId) pen.current = null;
    const touches = fingers.current;
    if (touches && e.type !== 'pointerup') touches.moved = true;
    if (!pointers.current.size) {
      fingers.current = null;
      setPanning(false);
      if (e.type === 'pointerup') tap.current?.();
      tap.current = null;
      if (touches && !touches.moved && touches.points.size >= 2 && performance.now() - touches.time < 300) {
        history(touches.points.size === 2 ? 'undo' : 'redo');
        return;
      }
    }
    const m = marquee.current;
    if (m?.id === e.pointerId) {
      marquee.current = null;
      setAreaBox(undefined);
      if (e.type === 'pointerup') {
        const b = region(m.start, point(e));
        if (tool === 'crop') setCrop(b.w * scale >= 3 && b.h * scale >= 3 ? b : undefined);
        else select([...new Set([...(m.add ? selection : []), ...enclosed(layer.shapes, b)])]);
      }
      return;
    }
    const d = drag.current;
    if (d?.id !== e.pointerId) return;
    drag.current = null;
    if (e.type === 'pointerup') {
      sample(d, e.nativeEvent);
      if (d.ids) {
        if (d.group) commit(d.group.shapes, d.ids);
        else repaint();
        return;
      }
      const shapes = layer.shapes.slice();
      const skip = d.shape === shapes[d.index] || (!shapes.length && tool === 'eraser')
        || (['ellipse','rect','arrow','line'].includes(tool) && distance(d.start, d.shape.points[1]) < 1);
      if (!skip) {
        shapes[d.index] = d.shape;
        commit(shapes, tool === 'nodes' || (tool === 'bezier' && !d.shape.closed) ? d.index : -1);
      }
    }
    repaint();
  }

  return <Box ref={stage} tabIndex={-1} onPointerDown={down} onPointerMove={move} onPointerUp={end} onPointerCancel={end}
    onLostPointerCapture={end} onPointerLeave={() => { if (cursor.current) cursor.current.style.visibility = 'hidden'; }}
    sx={{ flex: 1, minHeight: 0, minWidth: 0, overflow: 'hidden', position: 'relative', touchAction: 'none',
      outline: 'none', userSelect: 'none', bgcolor: theme => theme.palette.mode === 'dark' ? '#12151c' : '#e9ecf1',
      cursor: panning ? 'grabbing' : tool === 'pan' ? 'grab' : tool === 'move' ? 'default' : tool === 'text' ? 'text' : 'crosshair' }}>
    <Box sx={{ position: 'absolute', inset: 0,
      background: scene.paper || 'repeating-conic-gradient(#ddd 0% 25%, white 0% 50%) 0 / 20px 20px' }}>
      <canvas width={Math.round(area.w * density)} height={Math.round(area.h * density)} ref={canvas}
        aria-label="绘图区域" style={{ display: 'block', width: '100%', height: '100%' }} />
      {grid && <Box sx={{ position: 'absolute', inset: 0, pointerEvents: 'none', backgroundSize: step + 'px ' + step + 'px',
        backgroundPosition: (dx % step) + 'px ' + (dy % step) + 'px',
        backgroundImage: 'linear-gradient(#6580a933 1px,transparent 1px),linear-gradient(90deg,#6580a933 1px,transparent 1px)' }} />}
      {exportFrame && !crop && <Box aria-label="自动导出范围" sx={{ position: 'absolute', pointerEvents: 'none',
        left: dx + exportFrame.x * scale, top: dy + exportFrame.y * scale, width: exportFrame.w * scale, height: exportFrame.h * scale,
        outline: '1px solid #6882a966', boxShadow: '0 0 0 100vmax #52647f1f' }} />}
      {regionBox && <Box sx={{ position: 'absolute', pointerEvents: 'none', left: dx + regionBox.x * scale, top: dy + regionBox.y * scale,
        width: regionBox.w * scale, height: regionBox.h * scale, outline: '1.5px dashed #2874ef',
        bgcolor: tool === 'crop' ? undefined : '#2874ef18', boxShadow: tool === 'crop' ? '0 0 0 100vmax #15213966' : undefined }} />}
      {group?.guides.map((line, i) => line !== undefined && <Box key={i} sx={{ position: 'absolute', pointerEvents: 'none', bgcolor: '#ef3987',
        ...(i ? { left: 0, right: 0, top: dy + line * scale, height: '1px' } : { top: 0, bottom: 0, left: dx + line * scale, width: '1px' }) }} />)}
      {path && <svg aria-hidden="true" width="100%" height="100%" style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
        <g transform={`translate(${dx} ${dy})`}>
        {path.map(([x, y], i) => i % 2 === 0 && <circle key={i} cx={x * scale} cy={y * scale} r={i === 0 ? 5 : 4}
          fill={i === (tool === 'nodes' ? node : path.length - 2) ? '#2874ef' : 'white'} stroke="#2874ef" strokeWidth={1.5} />)}
        {(() => {
          const idx = tool === 'nodes' ? node : path.length - 2;
          const anchor = path[idx], handle = path[idx + 1];
          if (!anchor) return null;
          if (!distance(anchor, handle)) return null;
          const [x, y] = incomingHandle(shape, idx);
          return <g stroke="#2874ef" fill="white">
            <line x1={x * scale} y1={y * scale} x2={handle[0] * scale} y2={handle[1] * scale} />
            <circle cx={x * scale} cy={y * scale} r={3} />
            <circle cx={handle[0] * scale} cy={handle[1] * scale} r={3} />
          </g>;
        })()}
        </g>
      </svg>}
      {box && <Box sx={{ position: 'absolute', pointerEvents: 'none', left: dx + box.x * scale, top: dy + box.y * scale,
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
