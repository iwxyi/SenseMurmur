import { expect, it } from 'vitest';
import { constrain, emptyScene, newLayer, resizeShape, toHex, toHsv, updateHistory, type BoardHistory, bounds, hitShape, moveShape, type Drawing } from './replyBoard';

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

it('keeps immutable scene history, discards redo after branching and caps undo at 60 edits', () => {
  const scene = emptyScene();
  let history: BoardHistory = { scene, past: [], future: [] };
  const withLayers = { ...scene, layers: [...scene.layers, newLayer(2)], active: 2 };
  history = updateHistory(history, withLayers);
  expect(updateHistory(history, 'undo').scene).toBe(scene);
  expect(updateHistory(updateHistory(history, 'undo'), 'redo').scene).toBe(withLayers);
  history = updateHistory(updateHistory(history, 'undo'), { ...scene, paper: '' });
  expect(history.future).toHaveLength(0);
  for (let i = 0; i < 100; i++) history = updateHistory(history, { ...scene });
  expect(history.past).toHaveLength(60);
  expect(scene.layers).toHaveLength(1);
});

it('tests strokes against their path and ignores erased portions', () => {
  const pen: Drawing = { tool: 'pen', color: '#333', points: [[0, 0], [200, 200]] };
  const eraser: Drawing = { ...pen, tool: 'eraser', size: 40, points: [[100, 100]] };
  expect(hitShape([pen], [180, 10])).toBe(-1);
  expect(hitShape([pen, eraser], [100, 100])).toBe(-1);
  expect(hitShape([pen, eraser], [50, 50])).toBe(0);
  expect(hitShape([pen, eraser, pen], [100, 100])).toBe(2);
});

it('scales reversed corners and constrains shifted shapes inside the board', () => {
  expect(resizeShape(rect, [120, 60], true).points).toEqual([[120, 60], [20, 20]]);
  expect(constrain([1150, 100], [1190, 400], true)).toEqual([1200, 150]);
  expect(constrain([300, 200], [50, 220], false)).toEqual([50, 200]);
  expect(constrain([300, 200], [400, 330], false)).toEqual([430, 330]);
});

it('keeps multiline labels on the page', () => {
  const label: Drawing = { tool: 'text', text: '测试\n文字', size: 40, color: '#333', points: [[1180, 850]] };
  expect(bounds(moveShape(label, [0, 0], [0, 0]))).toEqual({ x: 1120, y: 800, w: 80, h: 100 });
});

it.each(['#ffffff', '#000000', '#1d293d', '#0099ff', '#fcee77', '#ff00cc', '#00ff00'])('round trips palette color %s', hex => {
  expect(toHex(toHsv(hex))).toBe(hex);
});
it('retains the last hue while editing neutral colors', () => {
  expect(toHsv('#eeeeee', 236).h).toBe(236);
});
