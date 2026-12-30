export const WIDTH = 1200;
export const HEIGHT = 900;
export type Point = [number, number];
export type Drawing = {
  tool: 'bezier' | 'pen' | 'marker' | 'eraser' | 'line' | 'rect' | 'ellipse' | 'arrow' | 'text';
  points: Point[];
  color: string;
  text?: string;
  size?: number;
  opacity?: number;
  filled?: boolean;
  pressure?: number[];
  closed?: boolean;
  // Splitting a segment shortens only its two handles, leaving adjacent curves intact.
  incoming?: Point[];
};
export type Tool = Drawing['tool'] | 'move' | 'pan' | 'picker' | 'crop' | 'nodes';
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

// A pen path stores alternating anchors and outgoing handles. Reflecting the
// handle gives a smooth incoming tangent. A coincident handle makes a corner.
export function opposite(anchor: Point, handle: Point): Point {
  return [2 * anchor[0] - handle[0], 2 * anchor[1] - handle[1]];
}

export function incomingHandle(shape: Drawing, index: number): Point {
  return shape.incoming?.[index / 2] ?? opposite(shape.points[index], shape.points[index + 1]);
}

function eachSegment(shape: Drawing, visit: (a: Point, b: Point, c: Point, d: Point) => void) {
  const p = shape.points;
  for (let i = 2; i < p.length + (shape.closed ? 2 : 0); i += 2) {
    const j = i % p.length;
    visit(p[i - 2], p[i - 1], incomingHandle(shape, j), p[j]);
  }
}

// Selection and transforms follow the ink, not the control polygon.
function outline(shape: Drawing): Point[] {
  if (shape.tool !== 'bezier') return shape.points;
  const samples = [shape.points[0]];
  eachSegment(shape, (a, b, c, d) => {
    for (let i = 1; i <= 32; i++) {
      const t = i / 32, u = 1 - t;
      const coord = (k: number) => u ** 3 * a[k] + 3 * u * t * (u * b[k] + t * c[k]) + t ** 3 * d[k];
      samples.push([coord(0), coord(1)]);
    }
  });
  return samples;
}

function insidePolygon(points: Point[], [x, y]: Point) {
  let inside = false;
  for (let i = 1; i < points.length; i++) {
    const [a, b] = points[i - 1], [c, d] = points[i];
    if ((b > y) !== (d > y) && x < a + (y - b) * (c - a) / (d - b)) inside = !inside;
  }
  return inside;
}

export function bounds(shape: Drawing) {
  const [x, y] = shape.points[0];
  if (shape.tool === 'text') {
    const size = shape.size ?? 36;
    const lines = (shape.text || '').split('\n');
    return { x, y, w: Math.max(1, ...lines.map(line => Array.from(line).length)) * size,
      h: size * 1.25 * lines.length };
  }
  let minX = x, maxX = x, minY = y, maxY = y;
  for (const [px, py] of outline(shape)) {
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
    } else {
      const path = outline(shape);
      if (nearPath(path, point, radius + 8) || (shape.closed && shape.filled && insidePolygon(path, point))) return i;
    }
  }
  return -1;
}

export function mapShape(shape: Drawing, map: (p: Point) => Point): Drawing {
  return { ...shape, points: shape.points.map(map), incoming: shape.incoming?.map(map) };
}

export function moveShape(shape: Drawing, start: Point, end: Point): Drawing {
  const dx = end[0] - start[0], dy = end[1] - start[1];
  return mapShape(shape, ([a, b]) => [a + dx, b + dy]);
}

export function resizeShape(shape: Drawing, end: Point, proportional: boolean): Drawing {
  const { x, y, w, h } = bounds(shape);
  let sx = Math.max(5, end[0] - x) / (w || 1);
  let sy = Math.max(5, end[1] - y) / (h || 1);
  if (shape.tool === 'text') return { ...shape, size: clamp(Math.round((shape.size ?? 36) * Math.min(sx, sy)), 10, 144) };
  if (proportional) sx = sy = Math.min(sx, sy);
  return mapShape(shape, ([a, b]) => [x + (a - x) * sx, y + (b - y) * sy]);
}

export function constrain(start: Point, end: Point, square: boolean): Point {
  const [x, y] = start;
  const dx = end[0] - x, dy = end[1] - y;
  if (!square) {
    if (Math.abs(dx) > 2.414 * Math.abs(dy)) return [end[0], y];
    if (Math.abs(dy) > 2.414 * Math.abs(dx)) return [x, end[1]];
  }
  const d = Math.max(Math.abs(dx), Math.abs(dy));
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
    case 'bezier':
      ctx.moveTo(x, y);
      if (points.length === 2) ctx.lineTo(x, y);
      eachSegment(shape, (_, b, c, d) => ctx.bezierCurveTo(...b, ...c, ...d));
      if (shape.closed) {
        ctx.closePath();
        if (shape.filled) ctx.fill('evenodd');
      }
      break;
    case 'text':
      ctx.font = (shape.size ?? 36) + 'px sans-serif';
      ctx.textBaseline = 'top';
      shape.text?.split('\n').forEach((line, i) => ctx.fillText(line, x, y + i * size * 1.25));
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

export type BoardView = { x: number; y: number; zoom: number };
export const initialView: BoardView = { x: WIDTH / 2, y: HEIGHT / 2, zoom: 1 };
export const minZoom = 0.000001;
export const maxZoom = 32;
export const fitScale = (w: number, h: number) => Math.max(0.01, Math.min((w - 36) / WIDTH, (h - 36) / HEIGHT));

// x and y are the world coordinates under the viewport center. Gesture positions
// are CSS pixels relative to that center, so resize and device scale are independent.
export function transformView(view: BoardView, fit: number, ratio: number, from: Point, to: Point): BoardView {
  const zoom = clamp(view.zoom * ratio, minZoom, maxZoom);
  return {
    zoom,
    x: view.x + (from[0] / view.zoom - to[0] / zoom) / fit,
    y: view.y + (from[1] / view.zoom - to[1] / zoom) / fit,
  };
}

export type Rect = ReturnType<typeof bounds>;
const extents = new WeakMap<Drawing, Rect>();
function inkBounds(shape: Drawing) {
  let rect = extents.get(shape);
  if (!rect) {
    const { x, y, w, h } = bounds(shape);
    const size = shape.size ?? 5;
    const pad = (shape.tool === 'arrow' ? 16 + size * 2 : 0) + size / 2 + 2;
    rect = { x: x - pad, y: y - pad, w: w + pad * 2, h: h + pad * 2 };
    extents.set(shape, rect);
  }
  return rect;
}

// Replay only overlapping later erasers on a bounded mask. Never use a
// whole-world bitmap: a single distant stroke may be many screens away.
function remainingInk(shape: Drawing, erasers: Drawing[], b: Rect): Rect | undefined {
  const overlap = erasers.filter(e => {
    const r = inkBounds(e);
    return r.x <= b.x + b.w && r.x + r.w >= b.x && r.y <= b.y + b.h && r.y + r.h >= b.y;
  });
  if (!overlap.length) return b;
  const scale = Math.min(1, 1024 / Math.max(b.w, b.h));
  const ctx = surface(Math.ceil(b.w * scale), Math.ceil(b.h * scale));
  const { width, height } = ctx.canvas;
  ctx.setTransform(scale, 0, 0, scale, -b.x * scale, -b.y * scale);
  paintShape(ctx, { ...shape, opacity: 1 });
  for (const eraser of overlap) paintShape(ctx, eraser);
  const pixels = ctx.getImageData(0, 0, width, height).data;
  let left = width, top = height, right = -1, bottom = -1;
  for (let i = 3; i < pixels.length; i += 4) {
    if (!pixels[i]) continue;
    const x = (i >> 2) % width, y = Math.floor((i >> 2) / width);
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  ctx.canvas.width = 0;
  if (right < 0) return;
  return { x: b.x + (left - 1) / scale, y: b.y + (top - 1) / scale,
    w: (right - left + 3) / scale, h: (bottom - top + 3) / scale };
}

export function contentRect(scene: { layers: Layer[]; image?: { width: number; height: number } }): Rect {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const layer of scene.layers) {
    if (layer.hidden || !layer.opacity) continue;
    const erasers: Drawing[] = [];
    for (let i = layer.shapes.length - 1; i >= 0; i--) {
      const shape = layer.shapes[i];
      if (shape.tool === 'eraser') { erasers.push(shape); continue; }
      if (shape.opacity === 0) continue;
      const b = remainingInk(shape, erasers, inkBounds(shape));
      if (!b) continue;
      left = Math.min(left, b.x);
      right = Math.max(right, b.x + b.w);
      top = Math.min(top, b.y);
      bottom = Math.max(bottom, b.y + b.h);
    }
  }
  if (scene.image) {
    const x = Math.min(0, Math.floor(left)), y = Math.min(0, Math.floor(top));
    return { x, y, w: Math.max(scene.image.width, Math.ceil(right)) - x, h: Math.max(scene.image.height, Math.ceil(bottom)) - y };
  }
  if (left === Infinity || (left >= 0 && top >= 0 && right <= WIDTH && bottom <= HEIGHT)) {
    left = Math.min(left, 0);
    top = Math.min(top, 0);
    right = Math.max(right, WIDTH);
    bottom = Math.max(bottom, HEIGHT);
  }
  const w = Math.max(WIDTH, Math.ceil(right) - Math.floor(left));
  const h = Math.max(HEIGHT, Math.ceil(bottom) - Math.floor(top));
  return { x: clamp(0, Math.ceil(right) - w, Math.floor(left)), y: clamp(0, Math.ceil(bottom) - h, Math.floor(top)), w, h };
}

export function fitContent(scene: Scene, width: number, height: number): BoardView {
  const { x, y, w, h } = contentRect(scene);
  const zoom = Math.min((width - 36) / w, (height - 36) / h) / fitScale(width, height);
  return { x: x + w / 2, y: y + h / 2, zoom: clamp(zoom, minZoom, scene.image ? maxZoom : 1) };
}

export function surface(width = WIDTH, height = HEIGHT) {
  const el = document.createElement('canvas');
  el.width = width;
  el.height = height;
  const ctx = el.getContext('2d');
  if (!ctx) throw new Error('无法创建绘图画布');
  return ctx;
}

type Transform = { scale: number; dx: number; dy: number };

// One scratch bitmap and a cached active layer, independent of world size.
export function boardRenderer() {
  let scratch: CanvasRenderingContext2D;
  let cache: { ctx: CanvasRenderingContext2D; shapes: Drawing[]; transform: Transform } | undefined;
  return (ctx: CanvasRenderingContext2D, scene: Scene, transform: Transform, edit?: { index: number; shape: Drawing }) => {
    const { width, height } = ctx.canvas;
    const { scale, dx, dy } = transform;
    if (!scratch || scratch.canvas.width !== width || scratch.canvas.height !== height) {
      scratch = surface(width, height);
      cache = undefined;
    }
    ctx.clearRect(0, 0, width, height);
    if (scene.paper) {
      ctx.fillStyle = scene.paper;
      ctx.fillRect(0, 0, width, height);
    }
    if (scene.image) ctx.drawImage(scene.image, dx, dy, scene.image.width * scale, scene.image.height * scale);
    function draw(raster: CanvasRenderingContext2D, shape: Drawing) {
      const b = inkBounds(shape);
      if ((b.x + b.w) * scale + dx < 0 || (b.y + b.h) * scale + dy < 0 ||
        b.x * scale + dx > width || b.y * scale + dy > height) return;
      paintShape(raster, shape);
    }
    for (const layer of scene.layers) {
      if (layer.hidden || !layer.opacity) continue;
      const active = edit && layer.id === scene.active;
      const append = active && edit.index === layer.shapes.length;
      scratch.resetTransform();
      scratch.clearRect(0, 0, width, height);
      if (append && layer.shapes.length) {
        if (cache?.shapes !== layer.shapes || cache.transform !== transform) {
          const raster = cache?.ctx ?? surface(width, height);
          raster.resetTransform();
          raster.clearRect(0, 0, width, height);
          raster.setTransform(scale, 0, 0, scale, dx, dy);
          for (const shape of layer.shapes) draw(raster, shape);
          cache = { ctx: raster, shapes: layer.shapes, transform };
        }
        scratch.drawImage(cache.ctx.canvas, 0, 0);
      }
      scratch.setTransform(scale, 0, 0, scale, dx, dy);
      if (!append) layer.shapes.forEach((shape, i) => {
        if (active && i === edit.index) paintShape(scratch, edit.shape);
        else draw(scratch, shape);
      });
      if (append) paintShape(scratch, edit.shape);
      ctx.globalAlpha = layer.opacity;
      ctx.drawImage(scratch.canvas, 0, 0);
    }
    ctx.globalAlpha = 1;
  };
}

export function outputSize(w: number, h: number, maxScale = 1) {
  const scale = Math.min(maxScale, 8192 / Math.max(w, h), Math.sqrt(12_000_000 / (w * h)));
  return { scale, width: Math.max(1, Math.floor(w * scale)), height: Math.max(1, Math.floor(h * scale)) };
}

export function boardImage(image: HTMLImageElement | ImageBitmap) {
  const w = 'naturalWidth' in image ? image.naturalWidth : image.width;
  const h = 'naturalHeight' in image ? image.naturalHeight : image.height;
  if (!w || !h) throw new Error('图片没有可用尺寸');
  const { width, height } = outputSize(w, h);
  const ctx = surface(width, height);
  ctx.drawImage(image, 0, 0, width, height);
  // Reject a cross-origin canvas before it can taint the editor and its exports.
  ctx.getImageData(0, 0, 1, 1);
  return ctx.canvas;
}

export async function loadBoardImage(src: string) {
  const image = new Image();
  image.crossOrigin = 'anonymous';
  // Mermaid uses percentage dimensions. Resolve its viewBox before rasterizing.
  if (/^data:image\/svg\+xml[^,]*,/i.test(src)) {
    const svg = new DOMParser().parseFromString(await (await fetch(src)).text(), 'image/svg+xml').documentElement;
    if (svg instanceof SVGSVGElement && svg.hasAttribute('viewBox')) {
      const { width, height } = svg.viewBox.baseVal;
      if (width > 0 && height > 0) {
        const ratio = Math.max(1, 1600 / Math.max(width, height));
        const size = outputSize(width * ratio, height * ratio);
        svg.style.maxWidth = 'none';
        svg.setAttribute('width', String(size.width));
        svg.setAttribute('height', String(size.height));
        src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svg));
      }
    }
  }
  image.src = src;
  await image.decode();
  return boardImage(image);
}

async function encodeBoard(scene: Scene, region: Rect, maxScale: number) {
  const { x, y, w, h } = region;
  const { width, height, scale } = outputSize(w, h, maxScale);
  const ctx = surface(width, height);
  boardRenderer()(ctx, scene, { scale, dx: -x * scale, dy: -y * scale });
  return new Promise<Blob>((resolve, reject) => {
    ctx.canvas.toBlob(blob => {
      ctx.canvas.width = 0;
      if (blob) resolve(blob);
      else reject(new Error('无法生成白板图片'));
    }, 'image/png');
  });
}

export async function exportBoard(scene: Scene, region = contentRect(scene), forDraft = false) {
  const limit = 8 * 1024 * 1024;
  let { scale } = outputSize(region.w, region.h);
  let blob = await encodeBoard(scene, region, scale);
  while (forDraft && blob.size > limit) {
    scale *= 0.9 * Math.sqrt(limit / blob.size);
    blob = await encodeBoard(scene, region, scale);
  }
  return blob;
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
