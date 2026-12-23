import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, expect, it, vi } from 'vitest';
import { historyRanker, warmHistoryVectors, HISTORY_MODEL } from './historyVectorIndex';

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  return () => { vi.unstubAllGlobals(); vi.restoreAllMocks(); };
});

function fixture() {
  const embed = vi.fn(async (input: string[]) => input.map(s => s === 'other' ? [0,1] : [1,0]));
  const options = { owner: 'first', model: HISTORY_MODEL, check: vi.fn(), embed };
  return { options, rank: historyRanker(options), embed };
}

it('persists across callers, reuses only currently visible content and isolates owners and models', async () => {
  const { options, rank, embed } = fixture();
  await rank('query', ['old','other','old']);
  expect(embed).toHaveBeenCalledWith(['query','old','other']);
  const next = historyRanker(options);
  expect(await next('query', ['other'])).toEqual([{ id: 0, score: 0 }]);
  expect(embed).toHaveBeenCalledTimes(1);
  await next('query', ['edited','other']);
  expect(embed).toHaveBeenLastCalledWith(['edited']);
  await next('new query', ['edited','other']);
  expect(embed).toHaveBeenLastCalledWith(['new query']);
  for (const override of [{owner: 'second'}, {model: 'large'}]) {
    await historyRanker({ ...options, ...override })('query', ['old']);
    expect(embed).toHaveBeenLastCalledWith(['query','old']);
  }
  expect(embed).toHaveBeenCalledTimes(5);
});

it('fills 16 new rows per turn and maps cached hits back to original positions', async () => {
  const { rank, embed } = fixture();
  const rows = Array.from({ length: 34 }, (_, i) => String(i));
  expect(await rank('query', rows)).toHaveLength(16);
  expect(await rank('query', rows)).toHaveLength(32);
  expect(await rank('query', rows)).toHaveLength(34);
  await rank('query', rows);
  expect(embed.mock.calls.map(([texts]) => texts.length)).toEqual([17,16,2]);
  expect((await rank('query', [...rows.map(s => 'new' + s), '1'])).at(-1)?.id).toBe(34);
});

it('expires old vectors and never persists invalid or revoked batches', async () => {
  const { rank, embed, options } = fixture();
  embed.mockResolvedValueOnce([[0,0],[1,0]]);
  await expect(rank('query', ['old'])).rejects.toThrow();
  options.check.mockImplementationOnce(() => true).mockImplementationOnce(() => true)
    .mockImplementationOnce(() => { throw new Error('revoked'); });
  await expect(rank('query', ['old'])).rejects.toThrow('revoked');
  await rank('query', ['old']);
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31 * 86400000);
  await rank('query', ['old']);
  expect(embed).toHaveBeenCalledTimes(4);
});

it('bounds idle writes and skips cold foreground calls even when the query is new', async () => {
  const { options, embed } = fixture();
  const rank = historyRanker(options, true);
  const rows = Array.from({ length: 19 }, (_, i) => 'row' + i);
  expect(await rank('question', rows)).toEqual([]);
  expect(embed).not.toHaveBeenCalled();
  await warmHistoryVectors(options, rows);
  expect(embed).toHaveBeenLastCalledWith(rows.slice(0,16));
  expect(await rank('question', rows)).toHaveLength(16);
  expect(embed).toHaveBeenLastCalledWith(['question']);
  await warmHistoryVectors(options, rows);
  expect(embed).toHaveBeenLastCalledWith(rows.slice(16));
  expect(await rank('question', rows)).toHaveLength(19);
  expect(await rank('question', ['new private room'])).toEqual([]);
  expect(embed).toHaveBeenCalledTimes(3);
});
