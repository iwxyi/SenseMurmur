import { expect, it, vi } from 'vitest';
import { withBackgroundSlot, withChatPriority } from './chatRequestBudget';

it('admits chat immediately, caps background concurrency and discards cancelled queued work', async () => {
  const controller = new AbortController();
  const signal = new AbortController().signal;
  const start = vi.fn();
  let endChat!: () => void;
  let finish!: () => void;
  const busy = new Promise<void>(resolve => { finish = resolve; });
  const tasks = Array.from({ length: 3 }, () => withBackgroundSlot(async () => {
    start();
    await busy;
  }, signal));
  await Promise.resolve();
  expect(start).toHaveBeenCalledTimes(2);
  const chat = withChatPriority(() => new Promise<void>(resolve => { endChat = resolve; }));
  const cancelled = withBackgroundSlot(async () => start(), controller.signal);
  controller.abort();
  await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
  finish();
  await Promise.all(tasks.slice(0, 2));
  expect(start).toHaveBeenCalledTimes(2);
  endChat();
  await Promise.all([chat, ...tasks]);
  expect(start).toHaveBeenCalledTimes(3);
});
