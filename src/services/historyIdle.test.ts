import { beforeEach, expect, it, vi } from 'vitest';
import { scheduleHistoryIdle } from './historyIdle';

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('window', { setTimeout, clearTimeout });
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
  vi.stubGlobal('navigator', { onLine: true });
  return () => { vi.unstubAllGlobals(); vi.useRealTimers(); };
});

it('waits for quiet, defers to idle time and cancels the idle handle on leaving', () => {
  const run = vi.fn();
  window.requestIdleCallback = vi.fn(() => 17);
  window.cancelIdleCallback = vi.fn();
  const stop = scheduleHistoryIdle(run);
  vi.advanceTimersByTime(7000);
  document.dispatchEvent(new Event('keydown'));
  vi.advanceTimersByTime(7000);
  expect(window.requestIdleCallback).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1000);
  stop();
  expect(window.cancelIdleCallback).toHaveBeenCalledWith(17);
  expect(run).not.toHaveBeenCalled();
});

it('skips hidden tabs, falls back without idle API and interrupts work on input', async () => {
  const run = vi.fn((signal: AbortSignal) => new Promise<void>(resolve => signal.addEventListener('abort', () => resolve())));
  const stop = scheduleHistoryIdle(run);
  Object.assign(document, { hidden: true });
  document.dispatchEvent(new Event('visibilitychange'));
  vi.advanceTimersByTime(20000);
  expect(run).not.toHaveBeenCalled();
  Object.assign(document, { hidden: false });
  document.dispatchEvent(new Event('visibilitychange'));
  vi.advanceTimersByTime(8000);
  expect(run).toHaveBeenCalledOnce();
  document.dispatchEvent(new Event('input'));
  expect(run.mock.calls[0][0].aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(30000);
  expect(run).toHaveBeenCalledOnce();
  stop();
});

it('prepares local documents offline after quiet time and cancels on navigation', async () => {
  Object.assign(navigator, { onLine: false });
  const run = vi.fn().mockResolvedValue(undefined);
  const leave = scheduleHistoryIdle(run, 'documents');
  vi.advanceTimersByTime(490);
  document.dispatchEvent(new Event('input'));
  vi.advanceTimersByTime(490);
  expect(run).not.toHaveBeenCalled();
  leave();
  await vi.advanceTimersByTimeAsync(1000);
  expect(run).not.toHaveBeenCalled();
  scheduleHistoryIdle(run, 'documents');
  await vi.advanceTimersByTimeAsync(500);
  expect(run).toHaveBeenCalledOnce();
});
