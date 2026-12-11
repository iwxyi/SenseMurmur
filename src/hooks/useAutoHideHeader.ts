import { useCallback, useRef, useState } from 'react';

const SHOW_THRESHOLD = 20;
const HIDE_THRESHOLD = 56;
// Ignore touch-scroll noise so the header does not toggle around a resting point.
const MIN_DELTA = 12;
const MIN_HIDE_SCROLL_RANGE = 80;
const MIN_HIDE_BOTTOM_SLACK = 72;

type AutoHideHeaderMetrics = {
  scrollHeight: number;
  clientHeight: number;
};

export function shouldHideHeader(hidden: boolean, previousTop: number, nextTop: number, metrics?: AutoHideHeaderMetrics) {
  const scrollRange = metrics ? Math.max(0, metrics.scrollHeight - metrics.clientHeight) : Number.POSITIVE_INFINITY;
  const bottomSlack = Math.max(0, scrollRange - nextTop);
  if (nextTop <= SHOW_THRESHOLD || scrollRange < MIN_HIDE_SCROLL_RANGE) return false;
  if (!hidden && bottomSlack < MIN_HIDE_BOTTOM_SLACK) return false;
  const delta = nextTop - previousTop;
  if (Math.abs(delta) < MIN_DELTA) return hidden;
  return delta > 0 && (hidden || nextTop >= HIDE_THRESHOLD);
}

export function useAutoHideHeader(disabled: boolean, activeKey: string) {
  const lastScrollTop = useRef(new Map<string, number>());
  const [hiddenKeys, setHiddenKeys] = useState(() => new Set<string>());

  const reset = useCallback((key: string) => {
    lastScrollTop.current.delete(key);
    setHiddenKeys((current) => {
      if (!current.has(key)) return current;
      const next = new Set(current);
      next.delete(key);
      return next;
    });
  }, []);

  const syncScrollTop = useCallback((nextTop: number, key: string) => {
    lastScrollTop.current.set(key, nextTop);
  }, []);

  const handleScrollTop = useCallback((nextTop: number, metrics: AutoHideHeaderMetrics, key: string) => {
    if (disabled) return;
    const previousTop = lastScrollTop.current.get(key) ?? 0;
    lastScrollTop.current.set(key, nextTop);
    setHiddenKeys((current) => {
      const hidden = current.has(key);
      const nextHidden = shouldHideHeader(hidden, previousTop, nextTop, metrics);
      if (nextHidden === hidden) return current;
      const next = new Set(current);
      if (nextHidden) next.add(key);
      else next.delete(key);
      return next;
    });
  }, [disabled]);

  return { hidden: !disabled && hiddenKeys.has(activeKey), reset, syncScrollTop, handleScrollTop };
}
