// Admit foreground immediately. Background requests finish once admitted so
// a new message never wastes an already billed generation.
let foreground = 0;
let background = 0;
const waiting = new Set<() => void>();
const BACKGROUND_LIMIT = 2;

function admit() {
  while (!foreground && background < BACKGROUND_LIMIT && waiting.size) {
    waiting.values().next().value?.();
  }
}

export async function withChatPriority<T>(run: () => Promise<T>) {
  foreground++;
  try {
    return await run();
  } finally {
    foreground--;
    admit();
  }
}

export async function withBackgroundSlot<T>(run: () => Promise<T>, signal: AbortSignal) {
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const cancel = () => {
      waiting.delete(start);
      reject(signal.reason);
    };
    const start = () => {
      waiting.delete(start);
      signal.removeEventListener('abort', cancel);
      background++;
      resolve();
    };
    signal.addEventListener('abort', cancel, { once: true });
    waiting.add(start);
    admit();
  });
  try {
    signal.throwIfAborted();
    return await run();
  } finally {
    background--;
    admit();
  }
}
