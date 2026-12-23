import { expect, it } from 'vitest';
import type { Message } from '../types/message';
import { mergeHistoryWindows, rankHistoryVectors, selectHistoryVector } from './historySearch';

it('merges by room and identity, preserving live tombstones and rejecting a misplaced cached row', () => {
  const first = { id: 'one', chatId: 'a', content: 'old' } as Message;
  const other = { ...first, chatId: 'b' };
  const removed = { ...first, isDeleted: true };
  expect(mergeHistoryWindows({ messages: [removed, other], messageWindowsByChatId: {
    a: { messages: [first, { ...other, id: 'misplaced' }] },
  } })).toEqual({ a: [removed], b: [other] });
});

it('keeps a confidence floor and a margin for nonliteral associations', () => {
  const ranks = rankHistoryVectors([1, 0], [[0, 2], [5, 0]]);
  expect(selectHistoryVector(ranks, -1)).toBe(1);
  expect(selectHistoryVector([{ id: 0, score: 0.49 }], 0)).toBe(-1);
  const tied = [{ id: 1, score: 0.7 }, { id: 0, score: 0.68 }];
  expect(selectHistoryVector(tied, 0)).toBe(-1);
  expect(selectHistoryVector(tied, 1)).toBe(1);
  expect(() => rankHistoryVectors([1], [[0]])).toThrow();
  expect(() => rankHistoryVectors([1], [[1, 1]])).toThrow();
});
