import 'fake-indexeddb/auto';
import { expect, it, vi } from 'vitest';
import { createVideoOutbox } from './chatVideoOutbox';
import { clearChatVideos, videoRecord, videoRef } from './chatVideoDb';
import { runVideoCompression } from './videoWork';
import { api } from './api';

it('restores queued messages without credentials or automatic resubmission, then recovers the paid result', async () => {
  const key = JSON.stringify(['room', 'branch']);
  const profile = { id: 'p', name: '测试', type: 'videoUnderstanding' as const, provider: 'official-2',
    apiKey: 'private-key', model: 'gemini', baseUrl: '/api/ai', videoInputVerified: true };
  const queue = createVideoOutbox('room', 'branch');
  await queue.ready;
  const ref = videoRef('room', 'clip');
  await videoRecord('videos', ref, new Blob(['abc']));
  await videoRecord('posters', ref, 'poster');
  await videoRecord('posters', ref, 'other', 'other-user');
  queue.enqueue('clip', '配文', [{ kind: 'video', status: 'ready', id: 'clip', url: ref, mimeType: 'video/mp4',
    createdAt: 1, updatedAt: 1, altText: '视频' }], [], profile);
  queue.enqueue('text', '后续', [], []);
  await queue.flushed();
  const saved = await videoRecord<Record<string, unknown>[]>('queues', key);
  expect(JSON.stringify(saved)).not.toMatch(/private-key|base64/);
  queue.dispose();
  await videoRecord('queues', key, [{ ...saved![0], phase: 'understanding', lookup: true }, saved![1]]);
  const send = vi.spyOn(api, 'fetchWithAuth').mockResolvedValueOnce(Response.json({
    state: 'completed', result: { choices: [{ message: { content: '红色' } }] },
  }));
  const next = createVideoOutbox('room', 'branch');
  await next.ready;
  const head = () => next.store.getState().items[0];
  expect(next.store.getState().items.map(item => item.content)).toEqual(['配文', '后续']);
  const deliver = vi.fn();
  await next.advance(deliver, true);
  expect(send).not.toHaveBeenCalled();
  // The account can recover a completed result after the original profile was removed.
  next.retry(head());
  await next.advance(deliver, false);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][1]?.method).toBe('GET');
  expect(head().attachments[0].videoDescription).toBe('红色');
  await next.flushed();
  next.dispose();
  send.mockRestore();
  await clearChatVideos('room');
  expect(await videoRecord('queues', key)).toBeUndefined();
  expect(await videoRecord('videos', ref)).toBeUndefined();
  expect(await videoRecord('posters', ref)).toBeUndefined();
  expect(await videoRecord('posters', ref, undefined, 'other-user')).toBe('other');
});

it('serializes encoders and skips cancelled waiting work', async () => {
  const events: number[] = [];
  const controller = new AbortController();
  const first = runVideoCompression(new AbortController().signal, async () => {
    events.push(1);
    await Promise.resolve();
    events.push(2);
  });
  const second = runVideoCompression(controller.signal, async () => events.push(3));
  controller.abort();
  const third = runVideoCompression(new AbortController().signal, async () => events.push(4));
  await expect(second).rejects.toMatchObject({ name: 'AbortError' });
  await Promise.all([first, third]);
  expect(events).toEqual([1, 2, 4]);
});
