import { createStore } from 'zustand';

export const videoWork = createStore<{ busy: boolean }>(() => ({ busy: false }));
const active = new Set<object>();
export function setVideoBusy(queue: object, busy: boolean) {
  if (busy) active.add(queue);
  else active.delete(queue);
  if (videoWork.getState().busy !== Boolean(active.size)) videoWork.setState({ busy: Boolean(active.size) });
}

// FFmpeg allocates a WASM heap per worker. Serialize across conversations.
let tail = Promise.resolve();
export function runVideoCompression<T>(signal: AbortSignal, work: () => Promise<T>) {
  const next = tail.then(() => {
    signal.throwIfAborted();
    return work();
  });
  tail = next.then(() => undefined, () => undefined);
  return next;
}
