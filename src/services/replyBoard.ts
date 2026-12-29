export const WIDTH = 1200;
export const HEIGHT = 900;
export type Point = [number, number];
export type Drawing = {
  tool: 'pen' | 'marker' | 'eraser' | 'line' | 'rect' | 'ellipse' | 'arrow' | 'text';
  points: Point[];
  color: string;
  text?: string;
  size?: number;
  opacity?: number;
  filled?: boolean;
  pressure?: number[];
};
export type Tool = Drawing['tool'] | 'move' | 'pan' | 'picker';
export type Layer = { id: number; name: string; shapes: Drawing[]; hidden?: boolean; locked?: boolean; opacity: number };
export type Scene = { layers: Layer[]; active: number; image?: HTMLCanvasElement; paper: string };
export const newLayer = (id: number): Layer => ({ id, name: '图层 ' + id, shapes: [], opacity: 1 });
export const emptyScene = (): Scene => ({ layers: [newLayer(1)], active: 1, paper: '#ffffff' });

export type BoardHistory = { past: Scene[]; scene: Scene; future: Scene[] };
export function updateHistory(history: BoardHistory, change: Scene | 'undo' | 'redo'): BoardHistory {
  const { past, scene, future } = history;
  if (change === 'undo') return past.length
    ? { past: past.slice(0, -1), scene: past[past.length - 1], future: [scene, ...future] } : history;
  if (change === 'redo') return future.length
    ? { past: [...past, scene], scene: future[0], future: future.slice(1) } : history;
  if (change === scene) return history;
  // Snapshots share unchanged shapes. Limit retained decoded background images separately.
  const images = new Set([change.image]);
  let start = Math.max(0, past.length - 59);
  const next = [...past, scene];
  for (let i = next.length - 1; i >= start; i--) {
    if (next[i].image) images.add(next[i].image);
    if (images.size > 4) { start = i + 1; break; }
  }
  return { past: next.slice(start), scene: change, future: [] };
}

export function bounds(shape: Drawing) {
  const [x, y] = shape.points[0];
  if (shape.tool === 'text') {
    const size = shape.size ?? 36;
    const lines = (shape.text || '').split('\n');
    return { x, y, w: Math.min(WIDTH, Math.max(1, ...lines.map(line => Array.from(line).length)) * size),
      h: Math.min(HEIGHT, size * 1.25 * lines.length) };
  }
  let minX = x, maxX = x, minY = y, maxY = y;
  for (const [px, py] of shape.points) {
    minX = Math.min(minX, px);
    minY = Math.min(minY, py);
    maxX = Math.max(maxX, px);
    maxY = Math.max(maxY, py);
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

export const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
function nearPath(points: Point[], [x, y]: Point, radius: number) {
  return points.some(([a, b], i) => {
    const [u, v] = points[i + 1] ?? points[i];
    const dx = u - a, dy = v - b;
    const t = clamp(((x - a) * dx + (y - b) * dy) / (dx * dx + dy * dy || 1), 0, 1);
    return Math.hypot(x - a - t * dx, y - b - t * dy) <= radius;
  });
}

export function hitShape(shapes: Drawing[], point: Point) {
  const [x, y] = point;
  for (let i = shapes.length - 1; i >= 0; i--) {
    const shape = shapes[i];
    const radius = (shape.size ?? 5) / 2;
    if (shape.tool === 'eraser') {
      if (nearPath(shape.points, point, radius)) return -1;
    } else if (['rect', 'ellipse', 'text'].includes(shape.tool)) {
      const b = bounds(shape);
      if (x >= b.x - 8 && x <= b.x + b.w + 8 && y >= b.y - 8 && y <= b.y + b.h + 8) return i;
    } else if (nearPath(shape.points, point, radius + 8)) return i;
  }
  return -1;
}

export function moveShape(shape: Drawing, start: Point, end: Point): Drawing {
  const { x, y, w, h } = bounds(shape);
  const dx = clamp(end[0] - start[0], -x, WIDTH - x - w);
  const dy = clamp(end[1] - start[1], -y, HEIGHT - y - h);
  return { ...shape, points: shape.points.map(([a, b]) => [a + dx, b + dy]) };
}

export function resizeShape(shape: Drawing, end: Point, proportional: boolean): Drawing {
  const { x, y, w, h } = bounds(shape);
  let sx = Math.max(5, end[0] - x) / (w || 1);
  let sy = Math.max(5, end[1] - y) / (h || 1);
  if (shape.tool === 'text') return { ...shape, size: clamp(Math.round((shape.size ?? 36) * Math.min(sx, sy)), 10, 144) };
  if (proportional) sx = sy = Math.min(sx, sy);
  return { ...shape, points: shape.points.map(([a, b]) => [x + (a - x) * sx, y + (b - y) * sy]) };
}

export function constrain(start: Point, end: Point, square: boolean): Point {
  const [x, y] = start;
  const dx = end[0] - x, dy = end[1] - y;
  if (!square) {
    if (Math.abs(dx) > 2.414 * Math.abs(dy)) return [end[0], y];
    if (Math.abs(dy) > 2.414 * Math.abs(dx)) return [x, end[1]];
  }
  const d = Math.min(Math.max(Math.abs(dx), Math.abs(dy)), dx < 0 ? x : WIDTH - x, dy < 0 ? y : HEIGHT - y);
  return [x + (dx < 0 ? -d : d), y + (dy < 0 ? -d : d)];
}

export function paintShape(ctx: CanvasRenderingContext2D, shape: Drawing) {
  const { tool, points, size = 5 } = shape;
  const [x, y] = points[0];
  const [a, b] = points[points.length - 1];
  ctx.save();
  ctx.globalCompositeOperation = tool === 'eraser' ? 'destination-out' : 'source-over';
  ctx.globalAlpha = tool === 'eraser' ? 1 : shape.opacity ?? 1;
  ctx.strokeStyle = ctx.fillStyle = shape.color;
  ctx.lineWidth = size;
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.beginPath();
  switch (tool) {
    case 'text':
      ctx.font = (shape.size ?? 36) + 'px sans-serif';
      ctx.textBaseline = 'top';
      shape.text?.split('\n').forEach((line, i) => ctx.fillText(line, x, y + i * size * 1.25, WIDTH - x));
      break;
    case 'rect': ctx.rect(x, y, a - x, b - y); break;
    case 'ellipse': ctx.ellipse((x + a) / 2, (y + b) / 2, Math.abs(a - x) / 2, Math.abs(b - y) / 2, 0, 0, Math.PI * 2); break;
    case 'line':
    case 'arrow': {
      ctx.moveTo(x, y);
      ctx.lineTo(a, b);
      if (tool === 'arrow') {
        const angle = Math.atan2(b - y, a - x);
        const length = Math.min(Math.hypot(a - x, b - y) * 0.55, 16 + size * 2);
        for (const delta of [-0.5, 0.5]) {
          ctx.moveTo(a, b);
          ctx.lineTo(a - length * Math.cos(angle + delta), b - length * Math.sin(angle + delta));
        }
      }
      break;
    }
    default: {
      // Build pressure strokes as a single filled path, so overlapping samples
      // do not accumulate opacity within a stroke.
      if (shape.pressure) {
        const r = (i: number) => size * (0.15 + 0.85 * (shape.pressure?.[i] ?? 1)) / 2;
        points.forEach(([px, py], i) => {
          ctx.moveTo(px + r(i), py);
          ctx.arc(px, py, r(i), 0, Math.PI * 2);
          if (!i) return;
          const [u, v] = points[i - 1];
          const angle = Math.atan2(py - v, px - u);
          const nx = -Math.sin(angle), ny = Math.cos(angle);
          ctx.moveTo(u + nx * r(i - 1), v + ny * r(i - 1));
          ctx.lineTo(u - nx * r(i - 1), v - ny * r(i - 1));
          ctx.lineTo(px - nx * r(i), py - ny * r(i));
          ctx.lineTo(px + nx * r(i), py + ny * r(i));
          ctx.closePath();
        });
      } else {
        ctx.moveTo(x, y);
        for (let i = 1; i < points.length - 1; i++) {
          const [u, v] = points[i], [s, t] = points[i + 1];
          ctx.quadraticCurveTo(u, v, (u + s) / 2, (v + t) / 2);
        }
        ctx.lineTo(a, b);
      }
    }
  }
  if (shape.pressure || (shape.filled && (tool === 'rect' || tool === 'ellipse'))) ctx.fill();
  else ctx.stroke();
  ctx.restore();
}

export function surface() {
  const el = document.createElement('canvas');
  el.width = WIDTH;
  el.height = HEIGHT;
  const ctx = el.getContext('2d');
  if (!ctx) throw new Error('无法创建绘图画布');
  return ctx;
}

// Only live layers retain a bitmap. Undo/redo stores vector data.
export function boardRenderer() {
  const pixels = new Map<number, { shapes: Drawing[]; canvas: HTMLCanvasElement }>();
  const preview = surface();
  return (ctx: CanvasRenderingContext2D, scene: Scene, edit?: { index: number; shape: Drawing }) => {
    ctx.clearRect(0, 0, WIDTH, HEIGHT);
    if (scene.paper) {
      ctx.fillStyle = scene.paper;
      ctx.fillRect(0, 0, WIDTH, HEIGHT);
    }
    if (scene.image) ctx.drawImage(scene.image, 0, 0);
    for (const id of pixels.keys()) if (!scene.layers.some(layer => layer.id === id)) pixels.delete(id);
    for (const layer of scene.layers) {
      if (layer.hidden) continue;
      let cached = pixels.get(layer.id);
      if (cached?.shapes !== layer.shapes) {
        const raster = cached?.canvas.getContext('2d') ?? surface();
        const append = cached && layer.shapes.length === cached.shapes.length + 1
          && cached.shapes.every((shape, i) => layer.shapes[i] === shape);
        if (append) paintShape(raster, layer.shapes[layer.shapes.length - 1]);
        else {
          raster.clearRect(0, 0, WIDTH, HEIGHT);
          for (const shape of layer.shapes) paintShape(raster, shape);
        }
        cached = { shapes: layer.shapes, canvas: raster.canvas };
        pixels.set(layer.id, cached);
      }
      let canvas = cached.canvas;
      if (edit && layer.id === scene.active) {
        preview.clearRect(0, 0, WIDTH, HEIGHT);
        if (edit.index === layer.shapes.length) {
          preview.drawImage(canvas, 0, 0);
          paintShape(preview, edit.shape);
        } else layer.shapes.forEach((shape, i) => paintShape(preview, i === edit.index ? edit.shape : shape));
        canvas = preview.canvas;
      }
      ctx.globalAlpha = layer.opacity;
      ctx.drawImage(canvas, 0, 0);
    }
    ctx.globalAlpha = 1;
  };
}

export function toHsv(hex: string, fallbackHue = 0) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
  const v = Math.max(r, g, b);
  const d = v - Math.min(r, g, b);
  const h = !d ? fallbackHue : ((v === r ? (g - b) / d : v === g ? (b - r) / d + 2 : (r - g) / d + 4) + 6) % 6 * 60;
  return { h, s: v ? d / v : 0, v };
}
export function toHex({ h, s, v }: ReturnType<typeof toHsv>) {
  return '#' + [5, 3, 1].map(n => {
    const k = (n + h / 60) % 6;
    const c = v * (1 - s * clamp(Math.min(k, 4 - k), 0, 1));
    return Math.round(c * 255).toString(16).padStart(2, '0');
  }).join('');
}
