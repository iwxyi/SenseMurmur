import type { Message } from '../types/message';
import { getNextStreamingDisplayContent, streamingDisplayTick, STREAMING_DISPLAY_TICK_MS } from './streamingDisplayBuffer';

export function createStreamingMessageDisplay(params: {
  upsertMessage: (message: Message) => void;
  isAnimationEnabled: () => boolean;
}) {
  let target: Message | null = null;
  let displayed: Message | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const freeze = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const flush = (due = performance.now()) => {
    timer = null;
    if (!target) return;
    const { steps, next, delay } = streamingDisplayTick(due);
    const content = getNextStreamingDisplayContent(displayed?.content || '', target.content, steps);
    displayed = { ...target, content };
    if (content !== target.content) timer = setTimeout(() => flush(next), delay());
    params.upsertMessage(displayed);
  };

  return {
    update(message: Message | null, options?: { immediate?: boolean }) {
      target = message;
      if (!message) {
        freeze();
        displayed = null;
        return;
      }
      if (options?.immediate || !params.isAnimationEnabled()) {
        freeze();
        displayed = message;
        params.upsertMessage(message);
        return;
      }
      if (displayed?.id !== message.id) {
        freeze();
        displayed = { ...message, content: '' };
      }
      // Don't spend an animation interval on the empty typing placeholder.
      if (!displayed.content && message.content.trim()) {
        freeze();
        flush();
        return;
      }
      if (timer === null) {
        // An idle network gap is not rendering debt.
        const due = performance.now() + STREAMING_DISPLAY_TICK_MS;
        timer = setTimeout(() => flush(due), STREAMING_DISPLAY_TICK_MS);
      }
    },
    freeze,
    clear() {
      freeze();
      target = null;
      displayed = null;
    },
    getDisplayed: () => displayed,
  };
}
