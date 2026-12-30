import { useCallback, useEffect, useRef, useState } from 'react';
import { captionLines, captionTimeline } from '../services/avatarCallCaptions';

export function useAvatarCallCaption() {
  const [caption, setCaption] = useState<{ line: string; own: boolean }>();
  const timer = useRef<number | undefined>(undefined);
  const clearCaption = useCallback(() => {
    window.clearTimeout(timer.current);
    setCaption(undefined);
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const showCaption = useCallback((text: string, durationMs: number, own = false, start = performance.now()) => {
    window.clearTimeout(timer.current);
    const cues = captionTimeline(own ? captionLines(text).at(-1) ?? '' : text, durationMs);
    const advance = () => {
      const elapsed = performance.now() - start;
      const next = cues.find(cue => elapsed < cue.end);
      setCaption(next && { line: next.line, own });
      if (next) timer.current = window.setTimeout(advance, Math.ceil(next.end - elapsed));
    };
    advance();
  }, []);
  return { caption, clearCaption, showCaption };
}
