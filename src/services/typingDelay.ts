import { GenerationCancelledError } from './generationCancellation';

type Chunk = (text: string) => void;

// Streaming callbacks carry the full prefix, so the latest one subsumes every
// earlier write. Both the first visible prefix and the final commit must wait.
export async function generateDuringTyping<T>(
  ms: number, signal: AbortSignal | undefined, display: Chunk | undefined,
  generate: (onChunk?: Chunk) => Promise<T>,
): Promise<T> {
  if (signal?.aborted) throw new GenerationCancelledError();
  if (ms <= 0 && !signal) return generate(display);
  let pending: string | undefined;
  let ready = ms <= 0;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel: (() => void) | undefined;
  // The model may stall even after the first prefix was displayed. Cancellation
  // must remain independent of the pause and the transport's abort handling.
  const interrupted = signal && new Promise<never>((_, reject) => {
    cancel = () => reject(new GenerationCancelledError());
    signal.addEventListener('abort', cancel, { once: true });
  });
  const pause = ready ? Promise.resolve() : new Promise<void>(resolve => {
    timer = setTimeout(resolve, ms);
  }).then(() => {
    ready = true;
    if (!closed && !signal?.aborted && pending !== undefined) display?.(pending);
  });
  try {
    const work = Promise.all([Promise.resolve().then(() => {
      if (signal?.aborted) throw new GenerationCancelledError();
      return generate(display && (text => {
        if (closed || signal?.aborted) return;
        if (ready) display(text);
        else pending = text;
      }));
    }), pause]);
    const [result] = await (interrupted ? Promise.race([work, interrupted]) : work);
    if (signal?.aborted) throw new GenerationCancelledError();
    return result;
  } finally {
    closed = true;
    clearTimeout(timer);
    if (cancel) signal?.removeEventListener('abort', cancel);
  }
}
