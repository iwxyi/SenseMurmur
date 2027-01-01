import { reportRecoverableWarning } from './diagnostics';

// One bounded pass per quiet period. Never force work through a busy idle
// queue. Changing conversations or starting a reply disposes the whole job.
export function scheduleHistoryIdle(run: (signal: AbortSignal) => Promise<void>, task: 'history' | 'documents' = 'history') {
  const local = task === 'documents';
  let timer: number | undefined;
  let idle: number | undefined;
  let active: AbortController | undefined;
  let done = false;
  const events = ['keydown', 'input', 'pointerdown', 'wheel', 'visibilitychange'];
  function cancel() {
    window.clearTimeout(timer);
    if (idle !== undefined) window.cancelIdleCallback(idle);
    idle = undefined;
    active?.abort();
  }
  function dispose() {
    done = true;
    cancel();
    for (const event of events) document.removeEventListener(event, arm, true);
  }
  function start() {
    idle = undefined;
    if (done || document.hidden || (!local && navigator.onLine === false)) return;
    active = new AbortController();
    const signal = active.signal;
    void run(signal).catch((error: unknown) => {
      if (!signal.aborted && !(error instanceof Error && error.name === 'AbortError')) {
        reportRecoverableWarning({ location: local ? 'documents.idle' : 'memory.idle',
          message: local ? '本地文档预热失败，将在检索时重新读取。' : '空闲时建立记忆索引失败，聊天仍可按原词联想。',
          extra: { reason: error instanceof Error ? error.name : 'unknown' } });
      }
    }).finally(dispose);
  }
  function arm() {
    cancel();
    if (done || document.hidden || active) return;
    timer = window.setTimeout(() => {
      if (typeof window.requestIdleCallback === 'function') idle = window.requestIdleCallback(start);
      else start();
    }, local ? 500 : 8000);
  }
  for (const event of events) document.addEventListener(event, arm, { capture: true, passive: true });
  arm();
  return dispose;
}
