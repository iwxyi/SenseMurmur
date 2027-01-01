import { describe, expect, it, vi } from 'vitest';
import { lazyModule } from './replyModules';

describe('reply module preload', () => {
  it('shares the same import during preload and on subsequent turns', async () => {
    const load = vi.fn(async () => ({ ready: true }));
    const get = lazyModule(load);
    const preload = get();
    expect(get()).toBe(preload);
    await preload;
    expect(get()).toBe(preload);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('lets the next turn retry a failed preload', async () => {
    const load = vi.fn(async () => 'ready').mockRejectedValueOnce(new Error('offline'));
    const get = lazyModule(load);
    await expect(get()).rejects.toThrow('offline');
    await expect(get()).resolves.toBe('ready');
    expect(load).toHaveBeenCalledTimes(2);
  });
});
