import { expect, it } from 'vitest';
import { bounds, hitShape, moveShape, type Drawing } from './replyBoard';

const rect: Drawing = { tool: 'rect', points: [[220, 100], [20, 20]], color: '#000' };

it('selects the topmost drawing and supports reversed corners', () => {
  const shapes = [rect, moveShape(rect, [0, 0], [50, 10])];
  expect(bounds(rect)).toEqual({ x: 20, y: 20, w: 200, h: 80 });
  expect(hitShape(shapes, [100, 50])).toBe(1);
  expect(hitShape(shapes, [20, 20])).toBe(0);
  expect(hitShape(shapes, [500, 500])).toBe(-1);
});

it('keeps the whole shape in the canvas and never mutates the original', () => {
  expect(moveShape(rect, [0, 0], [1200, 900]).points).toEqual([[1200, 900], [1000, 820]]);
  expect(moveShape(rect, [200, 100], [0, 0]).points).toEqual([[200, 80], [0, 0]]);
  expect(rect.points).toEqual([[220, 100], [20, 20]]);
});
