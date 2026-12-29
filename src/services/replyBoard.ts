export type Point = [number, number];
export type Drawing = {
  tool: 'pen' | 'rect' | 'ellipse' | 'arrow' | 'text';
  points: Point[];
  color: string;
  text?: string;
};

export function bounds(shape: Drawing) {
  const [x, y] = shape.points[0];
  if (shape.tool === 'text') return { x, y, w: Math.max(36, Array.from(shape.text ?? '').length * 36), h: 44 };
  let minX = x, maxX = x, minY = y, maxY = y;
  for (const [px, py] of shape.points) {
    minX = Math.min(minX, px);
    minY = Math.min(minY, py);
    maxX = Math.max(maxX, px);
    maxY = Math.max(maxY, py);
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

export function hitShape(shapes: Drawing[], [x, y]: Point) {
  return shapes.findLastIndex(shape => {
    const b = bounds(shape);
    return x >= b.x - 10 && x <= b.x + b.w + 10 && y >= b.y - 10 && y <= b.y + b.h + 10;
  });
}

export function moveShape(shape: Drawing, start: Point, end: Point): Drawing {
  const { x, y, w, h } = bounds(shape);
  const dx = Math.max(-x, Math.min(1200 - x - w, end[0] - start[0]));
  const dy = Math.max(-y, Math.min(900 - y - h, end[1] - start[1]));
  return { ...shape, points: shape.points.map(([a, b]) => [a + dx, b + dy]) };
}

export function paintBoard(ctx: CanvasRenderingContext2D, shapes: Drawing[], image?: HTMLImageElement) {
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, 1200, 900);
  if (image) ctx.drawImage(image, 0, 0, 1200, 900);
  ctx.lineWidth = 5;
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.font = '36px sans-serif';
  ctx.textBaseline = 'top';
  for (const shape of shapes) {
    const [x, y] = shape.points[0];
    const [a, b] = shape.points[shape.points.length - 1];
    ctx.strokeStyle = ctx.fillStyle = shape.color;
    ctx.beginPath();
    switch (shape.tool) {
      case 'text': ctx.fillText(shape.text ?? '', x, y, 1200 - x); break;
      case 'rect': ctx.rect(x, y, a - x, b - y); break;
      case 'ellipse': ctx.ellipse((x + a) / 2, (y + b) / 2, Math.abs(a - x) / 2, Math.abs(b - y) / 2, 0, 0, Math.PI * 2); break;
      case 'arrow': {
        const angle = Math.atan2(b - y, a - x);
        ctx.moveTo(x, y);
        ctx.lineTo(a, b);
        for (const delta of [-0.5, 0.5]) {
          ctx.moveTo(a, b);
          ctx.lineTo(a - 24 * Math.cos(angle + delta), b - 24 * Math.sin(angle + delta));
        }
        break;
      }
      case 'pen':
        ctx.moveTo(x, y);
        for (const p of shape.points) ctx.lineTo(...p);
        break;
    }
    ctx.stroke();
  }
}
