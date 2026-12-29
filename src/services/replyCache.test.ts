import { afterEach, describe, expect, it, vi } from 'vitest';
import { blockKey, ReplyCache } from './replyCache';

describe('reply session edits', () => {
  afterEach(() => vi.unstubAllGlobals());
  const scope = { owner: 'local', chatId: 'room' };
  const key = blockKey('message', 1, '原回复');
  it('restores scoped edits, never copies unchanged cells and clears resets', () => {
    const data = new Map<string, string>();
    vi.stubGlobal('sessionStorage', { getItem: data.get.bind(data), setItem: data.set.bind(data), removeItem: data.delete.bind(data) });
    const original = [['不变', '23']];
    const edited = [['不变', '56']];
    new ReplyCache(scope).saveTable(key, original, edited, [0]);
    expect(JSON.stringify([...data])).not.toContain('不变');
    expect(new ReplyCache(scope).table(key, original)).toMatchObject({ rows: edited, selected: [0] });
    expect(new ReplyCache({ ...scope, owner: 'another' }).table(key, original).rows).toEqual(original);
    expect(new ReplyCache({ ...scope, chatId: 'other' }).table(key, original).rows).toEqual(original);
    expect(new ReplyCache(scope).table(blockKey('message', 1, '新回复'), original).rows).toEqual(original);
    new ReplyCache(scope).saveTable(key, original, original, []);
    expect(data.size).toBe(0);
  });
  it('keeps local files ephemeral and handles unavailable session storage', () => {
    vi.stubGlobal('sessionStorage', undefined);
    const cache = new ReplyCache(scope);
    expect(cache.saveTasks(key, [false], [true])).toBe(false);
    expect(cache.tasks(key, [false]).checks).toEqual([true]);
    expect(new ReplyCache().saveTasks(key, [false], [true])).toBe(true);
    expect(new ReplyCache().tasks(key, [false]).checks).toEqual([false]);
  });
});
