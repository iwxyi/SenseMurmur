import { afterEach, expect, it, vi } from 'vitest';
import type { MessageAttachment } from '../types/message';
import type { AIModelProfile } from '../types/settings';
import { api } from './api';
import { createVideoOutbox } from './chatVideoOutbox';

const profile: AIModelProfile = { id: 'v', name: 'Video', type: 'videoUnderstanding', provider: 'custom',
  model: 'vision', apiKey: 'fixture', baseUrl: 'https://example.test/v1', videoInputVerified: true };
const clip: MessageAttachment = { id: 'clip', kind: 'video', mimeType: 'video/mp4', status: 'ready', altText: '视频',
  url: 'data:video/mp4;base64,AQID', createdAt: 1, updatedAt: 1 };
const success = () => Response.json({ choices: [{ message: { content: '海面有船' } }] });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('holds both the caption and the next message until the video is understood and committed', async () => {
  const queue = createVideoOutbox();
  const fetch = vi.fn().mockResolvedValueOnce(success());
  vi.stubGlobal('fetch', fetch);
  const deliver = vi.fn();
  queue.enqueue('one', '船在哪里？', [clip], [], profile);
  queue.enqueue('two', '还有谁？', [], []);
  queue.setVideoInfo(queue.store.getState().items[0], { width: 720, height: 1280, durationMs: 65000 });
  const first = queue.advance(deliver, true);
  await queue.advance(deliver, true);
  await first;
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(deliver).not.toHaveBeenCalled();
  expect(JSON.stringify(JSON.parse(fetch.mock.calls[0][1].body))).not.toContain('还有谁');
  await queue.advance(async (item, committed) => {
    expect(item.content).toBe('船在哪里？');
    expect(item.attachments[0]).toMatchObject({ videoDescription: '海面有船', width: 720, height: 1280, durationMs: 65000 });
    committed();
    expect(queue.store.getState().items.map(row => row.id)).toEqual(['two']);
    await queue.advance(deliver, true);
    expect(deliver).not.toHaveBeenCalled();
  }, true);
  await queue.advance(deliver, true);
  expect(deliver.mock.calls[0][0].content).toBe('还有谁？');
  expect(queue.store.getState().items).toEqual([]);
});

it('keeps failed messages in order and reuses a completed description on delivery retry', async () => {
  const queue = createVideoOutbox();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const fetch = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(success());
  vi.stubGlobal('fetch', fetch);
  const deliver = vi.fn().mockRejectedValueOnce(new Error('not committed')).mockResolvedValueOnce(undefined);
  queue.enqueue('one', '配文', [clip], [], profile);
  queue.enqueue('two', '下一条', [], []);
  await queue.advance(deliver, true);
  await queue.advance(deliver, true);
  const head = () => queue.store.getState().items[0];
  expect(head()).toMatchObject({ phase: 'failed', content: '配文' });
  expect(deliver).not.toHaveBeenCalled();
  queue.retry(head(), profile);
  await queue.advance(deliver, true);
  await queue.advance(deliver, true);
  expect(head().phase).toBe('failed');
  queue.retry(head(), profile);
  await queue.advance(deliver, true);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(head().id).toBe('two');
});

it('cancels a video without sending its caption or accepting a late result', async () => {
  const queue = createVideoOutbox();
  const deliver = vi.fn();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(success()));
  queue.enqueue('one', '配文', [clip], [], profile);
  queue.enqueue('two', '下一条', [], []);
  const task = queue.advance(deliver, true);
  queue.remove(queue.store.getState().items[0]);
  await task;
  await queue.advance(deliver, true);
  expect(deliver).toHaveBeenCalledTimes(1);
  expect(deliver.mock.calls[0][0].content).toBe('下一条');
});

it('never resubmits during recovery, including after switching to a third-party profile', async () => {
  const queue = createVideoOutbox();
  const deliver = vi.fn();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const official = vi.spyOn(api, 'fetchWithAuth')
    .mockRejectedValueOnce(new Error('connection lost'))
    .mockResolvedValueOnce(Response.json({ state: 'processing' }))
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(Response.json({ state: 'missing' }));
  const custom = vi.fn().mockResolvedValueOnce(success());
  vi.stubGlobal('fetch', custom);
  const head = () => queue.store.getState().items[0];
  queue.enqueue('clip', '配文', [clip], [], { ...profile, provider: 'official-2', baseUrl: '/api/ai' });
  await queue.advance(deliver, true);
  for (const expected of ['处理中', '查询上次结果失败', '再次产生费用']) {
    queue.retry(head(), profile);
    await queue.advance(deliver, true);
    expect(head().error).toContain(expected);
    expect(custom).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
  }
  expect(official.mock.calls.map(call => call[1]?.method)).toEqual(['POST', 'GET', 'GET', 'GET']);
  expect(head().resubmit).toBe(true);
  queue.retry(head(), profile);
  await queue.advance(deliver, true);
  expect(custom).toHaveBeenCalledTimes(1);
  expect(head().attachments[0].videoDescription).toBe('海面有船');
  queue.dispose();
});

it('sends a library reference without uploading or analyzing the video again', async () => {
  const queue = createVideoOutbox();
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const attachment = { ...clip, url: undefined, resourceKey: 'stored', libraryId: 'stored', videoDescription: '海面有船' };
  queue.enqueue('reference', '船在哪里？', [attachment], []);
  const deliver = vi.fn();
  await queue.advance(deliver, false);
  expect(fetch).not.toHaveBeenCalled();
  expect(deliver).toHaveBeenCalledOnce();
  expect(deliver.mock.calls[0][0].attachments).toEqual([attachment]);
  expect(queue.store.getState().items).toEqual([]);
});
