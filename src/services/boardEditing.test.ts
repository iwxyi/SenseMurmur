import { expect, it } from 'vitest';
import 'fake-indexeddb/auto';
import { boardDraft } from './boardDraft';
import { editNode, enclosed, groupBounds, moveNode, region, snapPoint, transformGroup } from './boardEditing';
import { bounds, contentRect, emptyScene, incomingHandle, initialView, type Drawing } from './replyBoard';

const a: Drawing = { tool: 'rect', color: '#123456', points: [[10, 20], [110, 120]] };
const b: Drawing = { ...a, points: [[150, 20], [250, 120]] };

it('retains a minimum frame across the reference page boundary', () => {
  const scene = emptyScene();
  scene.layers[0].shapes = [{ ...a, points: [[900, 400], [1200, 400]] }];
  expect(contentRect(scene)).toEqual({ x: 5, y: 0, w: 1200, h: 900 });
});

it('marquees ink in either direction and transforms selected shapes as one', () => {
  const ids = enclosed([a, b, { ...a, tool: 'eraser' }], region([300, 150], [0, 0]));
  expect(ids).toEqual([0, 1]);
  const result = transformGroup([a, b], ids, [250, 120], [490, 220], true, false, 0);
  expect(groupBounds(result.shapes, ids)).toEqual({ x: 10, y: 20, w: 480, h: 200 });
  expect(bounds(result.shapes[1]).x).toBe(290);
  expect(bounds(b).x).toBe(150);
});

it('snaps to an edge and allows free positioning', () => {
  const snap = transformGroup([a, b], [0], [0, 0], [39, 3], false, false, 5);
  expect(snap.guides).toEqual([150, 20]);
  expect(bounds(snap.shapes[0]).x).toBe(50);
  expect(bounds(transformGroup([a, b], [0], [0, 0], [39, 3], false, false, 0).shapes[0]).x).toBe(49);
});

it('edits cubic handles without mutating undo snapshots', () => {
  const curve: Drawing = { tool: 'bezier', color: '#333', points: [[0, 0], [0, 100], [100, 0], [100, -100]] };
  const split = editNode(curve, 0, 'insert');
  expect(bounds(split)).toEqual(bounds(curve));
  expect(split.points[2]).toEqual([50, 75]);
  const moved = moveNode(split, 2, [80, 40], 'anchor');
  expect(moved.points[3]).toEqual([105, 40]);
  expect(moveNode(moved, 2, [50, 20], 'in').points[3]).toEqual([110, 60]);
  expect(editNode(moved, 2, 'toggle').points[3]).toEqual([80, 40]);
  expect(editNode(moved, 2, 'remove').points).toHaveLength(4);
  expect(curve.points[1]).toEqual([0, 100]);
});

it('recovers the latest local scene only in the same account and chat and deletes it on discard', async () => {
  const store = boardDraft('alice', 'room');
  const scene = emptyScene();
  scene.layers[0].shapes = [a];
  await store.write({ scene, view: initialView });
  const otherChat = boardDraft('alice', 'other');
  const otherAccount = boardDraft('bob', 'room');
  expect(await otherChat.read()).toBeUndefined();
  expect(await otherAccount.read()).toBeUndefined();
  store.close();
  const reopened = boardDraft('alice', 'room');
  expect(await reopened.read()).toEqual({ scene, view: initialView });
  await reopened.write();
  expect(await reopened.read()).toBeUndefined();
  for (const draft of [reopened, otherChat, otherAccount]) draft.close();
});

it('finds nearby endpoints and ignores distant or erased-tool targets', () => {
  const line: Drawing = { tool: 'arrow', points: [[35, 41], [176, 220]], color: '#000' };
  expect(snapPoint([line], [36, 43], 5)).toEqual([35, 41]);
  expect(snapPoint([line], [40, 49], 5)).toEqual([40, 49]);
  expect(snapPoint([{ ...line, tool: 'eraser' }], [36, 43], 5)).toEqual([36, 43]);
});

it('preserves the neighboring cubic segments when inserting a new node', () => {
  const path: Drawing = { tool: 'bezier', color: '#000', closed: true,
    points: [[0, 0], [10, 10], [60, 100], [70, 90], [120, 40], [150, 60]] };
  const split = editNode(path, 2, 'insert');
  expect(incomingHandle(split, 2)).toEqual(incomingHandle(path, 2));
  expect(split.points[7]).toEqual(path.points[5]);
  expect(incomingHandle(split, 0)).toEqual(incomingHandle(path, 0));
});

it('orders quick save and discard operations', async () => {
  const store = boardDraft('alice', 'race');
  const scene = emptyScene();
  await Promise.all([store.write({ scene, view: initialView }), store.write()]);
  expect(await store.read()).toBeUndefined();
  store.close();
});
