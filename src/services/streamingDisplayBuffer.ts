// Keep the first few characters individually perceptible. The model can still
// stream quickly, but the UI buffer should read as someone typing.
export const STREAMING_DISPLAY_TICK_MS = 30;

const MIN_REVEAL_GRAPHEMES = 1;
const MAX_REVEAL_GRAPHEMES = 6;

function revealStepSize(remaining: number) {
  if (remaining <= MIN_REVEAL_GRAPHEMES) return remaining;
  if (remaining >= 48) return MAX_REVEAL_GRAPHEMES;
  if (remaining >= 16) return 3;
  return MIN_REVEAL_GRAPHEMES;
}

// Count rendering time toward the typing interval. Drop excess debt after a long suspension.
export function streamingDisplayTick(due: number, tick = STREAMING_DISPLAY_TICK_MS) {
  const now = performance.now();
  const late = tick > 0 ? Math.max(0, Math.floor((now - due) / tick)) : 0;
  const steps = 1 + Math.min(3, late);
  const next = late > 3 ? now + tick : due + steps * tick;
  return { steps, next, delay: () => Math.max(0, Math.min(tick, Math.ceil(next - performance.now()))) };
}

export function getNextStreamingDisplayContent(displayContent: string, targetContent: string, ticks = 1) {
  if (!targetContent || displayContent === targetContent) return targetContent;
  if (!targetContent.startsWith(displayContent)) return targetContent;
  const targetChars = Array.from(targetContent);
  let end = Array.from(displayContent).length;
  for (let i = 0; i < ticks && end < targetChars.length; i++) {
    end += revealStepSize(targetChars.length - end);
  }
  return targetChars.slice(0, end).join('');
}
