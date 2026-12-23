import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { generateDuringTyping } from './typingDelay';
import { GenerationCancelledError } from './generationCancellation';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('starts work immediately, releasing only the newest prefix before a fast commit', async () => {
  const events: string[] = [];
  const result = generateDuringTyping(400, undefined, text => events.push(text), async push => {
    events.push('start');
    push?.('第');
    push?.('第一句');
    return 'done';
  }).then(text => events.push(text));
  await vi.advanceTimersByTimeAsync(399);
  expect(events).toEqual(['start']);
  await vi.advanceTimersByTimeAsync(1);
  await result;
  expect(events).toEqual(['start', '第一句', 'done']);
});

it('lets a slow stream continue immediately after the planned pause', async () => {
  const display = vi.fn();
  const result = generateDuringTyping(400, undefined, display, async push => {
    push?.('先');
    await new Promise(resolve => setTimeout(resolve, 500));
    push?.('先听你说');
  });
  await vi.advanceTimersByTimeAsync(400);
  expect(display.mock.calls).toEqual([['先']]);
  await vi.advanceTimersByTimeAsync(100);
  await result;
  expect(display.mock.calls).toEqual([['先'], ['先听你说']]);
});

it('discards a pending reply on interruption or failure, including a cleared prefix', async () => {
  const display = vi.fn();
  const controller = new AbortController();
  const result = generateDuringTyping(400, controller.signal, display, async push => { push?.('旧话'); });
  await vi.advanceTimersByTimeAsync(10);
  controller.abort();
  await expect(result).rejects.toBeInstanceOf(GenerationCancelledError);
  await expect(generateDuringTyping(400, undefined, display, async push => {
    push?.('废稿');
    throw Error('failed');
  })).rejects.toThrow('failed');
  await vi.runAllTimersAsync();
  expect(display).not.toHaveBeenCalled();
  const cleared = generateDuringTyping(400, undefined, display, async push => { push?.('初稿'); push?.(''); });
  await vi.advanceTimersByTimeAsync(400);
  await cleared;
  expect(display.mock.calls).toEqual([['']]);
});

it.each([0, 200])('releases a stalled generation on abort after a %i ms pause', async ms => {
  const controller = new AbortController();
  const display = vi.fn();
  const result = generateDuringTyping(ms, controller.signal, display, async push => {
    push?.('开头');
    await new Promise(resolve => setTimeout(resolve, 30000));
    push?.('开头和过期的后续');
  });
  await vi.advanceTimersByTimeAsync(ms + 1);
  expect(display).toHaveBeenCalledWith('开头');
  controller.abort();
  await expect(result).rejects.toBeInstanceOf(GenerationCancelledError);
  await vi.runAllTimersAsync();
  expect(display).toHaveBeenCalledTimes(1);
});
