import { describe, expect, it } from 'vitest';
import { shouldHideHeader } from './useAutoHideHeader';

describe('shouldHideHeader', () => {
  it('keeps the previous visibility when the scroll position has not moved', () => {
    const metrics = { scrollHeight: 1000, clientHeight: 400 };
    expect(shouldHideHeader(true, 360, 360, metrics)).toBe(true);
    expect(shouldHideHeader(false, 360, 360, metrics)).toBe(false);
  });

  it('still follows intentional scrolling in both directions and shows the header at the top', () => {
    const metrics = { scrollHeight: 1000, clientHeight: 400 };
    expect(shouldHideHeader(false, 0, 360, metrics)).toBe(true);
    expect(shouldHideHeader(true, 360, 300, metrics)).toBe(false);
    expect(shouldHideHeader(true, 15, 0, metrics)).toBe(false);
  });
});
