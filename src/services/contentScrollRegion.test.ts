import { describe, expect, it } from 'vitest';
import { restoreContentScrollTop } from './contentScrollRegion';

describe('restoreContentScrollTop', () => {
  it('starts an unvisited route at zero even when it reuses a scrolled container', () => {
    const region = { scrollTop: 380, scrollHeight: 1400, clientHeight: 500 };
    expect(restoreContentScrollTop(region)).toBe(true);
    expect(region.scrollTop).toBe(0);
    expect(restoreContentScrollTop(region, 380)).toBe(true);
    expect(region.scrollTop).toBe(380);
  });

  it('reports an incomplete restoration until the list is tall enough', () => {
    const region = { scrollTop: 0, scrollHeight: 690, clientHeight: 500 };
    expect(restoreContentScrollTop(region, 380)).toBe(false);
    expect(region.scrollTop).toBe(190);
    region.scrollHeight = 1000;
    expect(restoreContentScrollTop(region, 380)).toBe(true);
    expect(region.scrollTop).toBe(380);
  });
});
