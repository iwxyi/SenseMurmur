import { bounds, incomingHandle, mapShape, moveShape, opposite, resizeShape, type Drawing, type Point, type Rect } from './replyBoard';

export function region(a: Point, b: Point): Rect {
  return { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(a[0] - b[0]), h: Math.abs(a[1] - b[1]) };
}

export function enclosed(shapes: Drawing[], area: Rect) {
  return shapes.flatMap((shape, i) => {
    if (shape.tool === 'eraser') return [];
    const { x, y, w, h } = bounds(shape);
    return x >= area.x && y >= area.y && x + w <= area.x + area.w && y + h <= area.y + area.h ? [i] : [];
  });
}

export function groupBounds(shapes: Drawing[], indices: number[]) {
  const boxes = indices.map(i => bounds(shapes[i]));
  const x = Math.min(...boxes.map(b => b.x)), y = Math.min(...boxes.map(b => b.y));
  return { x, y, w: Math.max(...boxes.map(b => b.x + b.w)) - x, h: Math.max(...boxes.map(b => b.y + b.h)) - y };
}

export function snapPoint(shapes: Drawing[], point: Point, tolerance: number): Point {
  let best = tolerance;
  let result = point;
  for (const shape of shapes) {
    if (shape.tool === 'eraser') continue;
    const { x, y, w, h } = bounds(shape);
    const targets: Point[] = [[x + w / 2, y + h / 2], [x, y + h / 2], [x + w, y + h / 2],
      [x + w / 2, y], [x + w / 2, y + h]];
    if (shape.tool === 'rect') targets.push([x, y], [x + w, y + h], [x + w, y], [x, y + h]);
    else if (shape.tool === 'bezier') targets.push(...shape.points.filter((_, i) => i % 2 === 0));
    else if (shape.tool !== 'ellipse') targets.push(shape.points[0], shape.points[shape.points.length - 1]);
    for (const target of targets) {
      const gap = Math.hypot(point[0] - target[0], point[1] - target[1]);
      if (gap < best) { best = gap; result = target; }
    }
  }
  return result;
}

export function transformGroup(shapes: Drawing[], indices: number[], start: Point, end: Point,
  resize: boolean, proportional: boolean, tolerance: number) {
  const group = groupBounds(shapes, indices);
  const result = shapes.slice();
  const guides: (number | undefined)[] = [];
  const target: Point = [...end];
  if (!resize && tolerance) {
    const selected = new Set(indices);
    const others = shapes.filter((s, i) => !selected.has(i) && s.tool !== 'eraser').map(bounds);
    for (const axis of [0, 1]) {
      const anchors = (r: Rect) => {
        const a = axis ? r.y : r.x, size = axis ? r.h : r.w;
        return [a, a + size / 2, a + size];
      };
      let best = tolerance;
      for (const anchor of anchors(group)) {
        for (const other of others) for (const line of anchors(other)) {
          const delta = line - (anchor + end[axis] - start[axis]);
          if (Math.abs(delta) >= best) continue;
          best = Math.abs(delta);
          guides[axis] = line;
          target[axis] = end[axis] + delta;
        }
      }
    }
  }
  let sx = group.w ? Math.max(5, end[0] - group.x) / group.w : 1;
  let sy = group.h ? Math.max(5, end[1] - group.y) / group.h : 1;
  if (proportional) sx = sy = Math.min(sx, sy);
  for (const i of indices) {
    const shape = shapes[i];
    if (!resize) result[i] = moveShape(shape, start, target);
    else if (indices.length === 1) result[i] = resizeShape(shape, end, proportional);
    else result[i] = { ...mapShape(shape, ([x, y]) => [group.x + (x - group.x) * sx, group.y + (y - group.y) * sy]),
      ...(shape.tool === 'text' && { size: Math.max(1, (shape.size ?? 36) * Math.min(sx, sy)) }),
    };
  }
  return { shapes: result, guides };
}

export function moveNode(shape: Drawing, index: number, point: Point, handle: 'anchor' | 'in' | 'out'): Drawing {
  const points = shape.points.slice();
  const incoming = shape.incoming?.slice();
  const [x, y] = points[index], [a, b] = points[index + 1];
  if (handle === 'anchor') {
    points[index] = point;
    points[index + 1] = [point[0] + a - x, point[1] + b - y];
    if (incoming) {
      const old = incoming[index / 2];
      incoming[index / 2] = [point[0] + old[0] - x, point[1] + old[1] - y];
    }
  } else {
    points[index + 1] = handle === 'out' ? point : opposite(points[index], point);
    if (incoming) incoming[index / 2] = opposite(points[index], points[index + 1]);
  }
  return { ...shape, points, incoming };
}

export function editNode(shape: Drawing, index: number, action: 'insert' | 'remove' | 'toggle'): Drawing {
  const p = shape.points.slice();
  const incoming = Array.from({ length: p.length / 2 }, (_, i) => incomingHandle(shape, 2 * i));
  const prev = p[(index + p.length - 2) % p.length], next = p[(index + 2) % p.length];
  const [x, y] = p[index];
  if (action === 'remove') {
    if (p.length <= (shape.closed ? 6 : 4)) return shape;
    p.splice(index, 2);
    incoming.splice(index / 2, 1);
  } else if (action === 'toggle') {
    const a = !shape.closed && !index ? p[index] : prev;
    const b = !shape.closed && index === p.length - 2 ? p[index] : next;
    p[index + 1] = x === p[index + 1][0] && y === p[index + 1][1]
      ? [x + (b[0] - a[0]) / 6, y + (b[1] - a[1]) / 6] : [x, y];
    incoming[index / 2] = opposite(p[index], p[index + 1]);
  } else {
    if (index === p.length - 2 && !shape.closed) return shape;
    const end = (index + 2) % p.length;
    const mid = (a: Point, b: Point): Point => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const c = incoming[end / 2];
    const m = mid(p[index + 1], c);
    const left = mid(p[index], p[index + 1]), right = mid(c, next);
    const entry = mid(left, m), outgoing = mid(m, right);
    p[index + 1] = left;
    incoming[end / 2] = right;
    incoming.splice(index / 2 + 1, 0, entry);
    p.splice(index + 2, 0, mid(entry, outgoing), outgoing);
  }
  return { ...shape, points: p, incoming };
}
