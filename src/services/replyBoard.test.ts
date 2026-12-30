import { expect, it } from 'vitest';
import { outputSize, contentRect, initialView, transformView, fitContent, constrain, emptyScene, newLayer, resizeShape, toHex, toHsv, updateHistory, type BoardHistory, bounds, hitShape, moveShape, type Drawing } from './replyBoard';

const rect: Drawing = { tool: 'rect', points: [[220, 100], [20, 20]], color: '#000' };

it('selects the topmost drawing and supports reversed corners', () => {
  const shapes = [rect, moveShape(rect, [0, 0], [50, 10])];
  expect(bounds(rect)).toEqual({ x: 20, y: 20, w: 200, h: 80 });
  expect(hitShape(shapes, [100, 50])).toBe(1);
  expect(hitShape(shapes, [20, 20])).toBe(0);
  expect(hitShape(shapes, [500, 500])).toBe(-1);
});

it('moves shapes beyond both original edges without mutating them', () => {
  expect(moveShape(rect, [0, 0], [1200, 900]).points).toEqual([[1420, 1000], [1220, 920]]);
  expect(moveShape(rect, [200, 100], [0, 0]).points).toEqual([[20, 0], [-180, -80]]);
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

it('scales reversed corners and keeps shifted shapes square across the old edges', () => {
  expect(resizeShape(rect, [120, 60], true).points).toEqual([[120, 60], [20, 20]]);
  expect(constrain([1150, 100], [1190, 400], true)).toEqual([1450, 400]);
  expect(constrain([300, 200], [50, 220], false)).toEqual([50, 200]);
  expect(constrain([300, 200], [400, 330], false)).toEqual([430, 330]);
});

it('keeps multiline labels at the selected world coordinates', () => {
  const label: Drawing = { tool: 'text', text: '测试\n文字', size: 40, color: '#333', points: [[1180, 850]] };
  expect(bounds(moveShape(label, [0, 0], [0, 0]))).toEqual({ x: 1180, y: 850, w: 80, h: 100 });
});

it.each(['#ffffff', '#000000', '#1d293d', '#0099ff', '#fcee77', '#ff00cc', '#00ff00'])('round trips palette color %s', hex => {
  expect(toHex(toHsv(hex))).toBe(hex);
});
it('retains the last hue while editing neutral colors', () => {
  expect(toHsv('#eeeeee', 236).h).toBe(236);
});

it('uses the cubic curve for pen selection, bounds, moving and resizing', () => {
  const curve: Drawing = { tool: 'bezier', color: '#333', points: [[100, 100], [100, 300], [300, 100], [300, -100]] };
  expect(bounds(curve)).toEqual({ x: 100, y: 100, w: 200, h: 150 });
  expect(hitShape([curve], [200, 250])).toBe(0);
  expect(hitShape([curve], [200, 100])).toBe(-1);
  expect(bounds(moveShape(curve, [0, 0], [50, 50]))).toEqual({ x: 150, y: 150, w: 200, h: 150 });
  expect(bounds(resizeShape(curve, [500, 400], false))).toEqual({ x: 100, y: 100, w: 400, h: 300 });
});

it('only selects a pen path by its interior when closed and filled', () => {
  const triangle: Drawing = { tool: 'bezier', color: '#333', filled: true,
    points: [[0, 0], [0, 0], [300, 0], [300, 0], [300, 300], [300, 300]] };
  expect(hitShape([triangle], [200, 100])).toBe(-1);
  expect(hitShape([{ ...triangle, closed: true }], [200, 100])).toBe(0);
  expect(hitShape([{ ...triangle, closed: true }], [100, 200])).toBe(-1);
  expect(hitShape([{ ...triangle, closed: true, filled: false }], [150, 150])).toBe(0);
});

it('anchors zoom to a moving pinch center and allows unlimited two-axis pan', () => {
  const view = transformView(initialView, 0.5, 2, [120, -40], [150, -60]);
  expect(view).toEqual({ x: 690, y: 430, zoom: 2 });
  expect(transformView(view, 0.5, 0.5, [150, -60], [120, -40])).toEqual(initialView);
  expect(transformView(view, 0.5, 1, [0, 0], [45000, -6000])).toEqual({ x: -44310, y: 6430, zoom: 2 });
});

it('fits far apart marks and ignores hidden layers and isolated eraser strokes', () => {
  const scene = emptyScene();
  expect(fitContent(scene, 1236, 936)).toEqual(initialView);
  scene.layers[0].shapes = [moveShape(rect, [0, 0], [-5000, -3000]), moveShape(rect, [0, 0], [5000, 3000])];
  const b = contentRect(scene);
  expect(b.x).toBeLessThan(-4980);
  expect(b.x + b.w).toBeGreaterThan(5220);
  const view = fitContent(scene, 1236, 936);
  expect(view.x).toBe(120);
  expect(view.y).toBe(60);
  expect(b.w * view.zoom).toBeLessThanOrEqual(1200);
  scene.layers.push({ ...newLayer(2), hidden: true, shapes: [moveShape(rect, [0, 0], [90000, 90000])] });
  scene.layers[0].shapes.push({ tool: 'eraser', color: '#000', points: [[-80000, -80000]] });
  expect(contentRect(scene)).toEqual(b);
});

it('keeps the original photo size and expands only the annotated edges', () => {
  const scene = { ...emptyScene(), image: { width: 480, height: 720 } };
  const photo = { x: 0, y: 0, w: 480, h: 720 };
  scene.layers[0].shapes.push(rect);
  expect(contentRect(scene)).toEqual(photo);
  scene.layers[0].shapes.push(moveShape(rect, [0, 0], [-100, 700]));
  const expanded = contentRect(scene);
  expect(expanded.x).toBeLessThan(-80);
  expect(expanded.y).toBe(0);
  expect(expanded.x + expanded.w).toBe(480);
  expect(expanded.h).toBeGreaterThan(800);
  scene.layers[0].hidden = true;
  expect(contentRect(scene)).toEqual(photo);
});

it('limits image exports by both pixels and edge length', () => {
  expect(outputSize(480, 720)).toEqual({ width: 480, height: 720, scale: 1 });
  for (const [w, h] of [[24000, 16000], [500, 90000], [100000000, 1]]) {
    const { width, height } = outputSize(w, h);
    expect(Math.max(width, height)).toBeLessThanOrEqual(8192);
    expect(Math.min(width, height)).toBeGreaterThanOrEqual(1);
    expect(width * height).toBeLessThanOrEqual(12_000_000);
  }
});
