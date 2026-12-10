import { afterEach, describe, expect, it, vi } from 'vitest';

const { load, terminate } = vi.hoisted(() => ({ load: vi.fn(), terminate: vi.fn() }));
vi.mock('@ffmpeg/ffmpeg', () => ({
  FFmpeg: class {
    on = vi.fn();
    load = load;
    terminate = terminate;
  },
}));

import { composeLocalMedia } from './localMediaComposition';

describe('local media composition', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('terminates a stuck engine load and reports a retryable error', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', class {});
    vi.stubGlobal('document', { baseURI: 'https://example.test/' });
    vi.stubGlobal('navigator', {
      locks: { request: (_name: string, _options: unknown, run: () => Promise<unknown>) => run() },
    });
    let rejectLoad!: (error: Error) => void;
    load.mockImplementation(() => new Promise((_resolve, reject) => { rejectLoad = reject; }));
    terminate.mockImplementationOnce(() => rejectLoad(new Error('worker terminated')));

    const result = composeLocalMedia({
      plan: { clips: [{ taskId: 'clip' }] },
      sources: new Map(),
      signal: new AbortController().signal,
    });
    const rejected = expect(result).rejects.toThrow('本地合成引擎加载超时');
    await vi.advanceTimersByTimeAsync(59_999);
    expect(terminate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await rejected;
    expect(terminate).toHaveBeenCalled();
  });
});
