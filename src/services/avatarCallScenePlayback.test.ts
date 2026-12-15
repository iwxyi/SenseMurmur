import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { observeAvatarScenePlayback } from './avatarCallScenePlayback';

function frame(left: number, middle: number, right: number) {
  return Uint8ClampedArray.from({ length: 20 * 20 * 4 }, (_, index) => {
    if (index % 4 === 3) return 255;
    const column = Math.floor(index / 4) % 20;
    if (column < 5) return left;
    if (column >= 15) return right;
    return middle;
  });
}

function playbackFixture() {
  let pixels = frame(15, 15, 15);
  const context = { drawImage: vi.fn(), getImageData: vi.fn(() => ({ data: pixels })) };
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => context }) });
  vi.stubGlobal('HTMLMediaElement', { HAVE_CURRENT_DATA: 2 });
  vi.stubGlobal('window', globalThis);
  const video = { videoWidth: 640, isConnected: true, readyState: 4, currentTime: 1 } as HTMLVideoElement;
  return {
    observe: () => observeAvatarScenePlayback(video)!,
    render: (next: Uint8ClampedArray) => { pixels = next; video.currentTime += 0.15; },
    samples: context.getImageData,
  };
}

describe('avatar scene playback verification', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('waits past an old frame and a transient change until the new scene spans two advancing frames', async () => {
    const { observe, render } = playbackFixture();
    const finished = vi.fn();
    const pending = observe()(new AbortController().signal, () => true).then(finished);
    render(frame(15, 120, 15)); // The face or body can move on the old background.
    await vi.advanceTimersByTimeAsync(150);
    render(frame(85, 60, 15));
    await vi.advanceTimersByTimeAsync(150);
    render(frame(85, 62, 15));
    await vi.advanceTimersByTimeAsync(150);
    expect(finished).not.toHaveBeenCalled();
    render(frame(80, 15, 90));
    await vi.advanceTimersByTimeAsync(300); // A duplicate frame is not another observation.
    render(frame(15, 15, 15));
    await vi.advanceTimersByTimeAsync(150);
    expect(finished).not.toHaveBeenCalled();
    render(frame(83, 15, 92));
    await vi.advanceTimersByTimeAsync(150);
    expect(finished).not.toHaveBeenCalled();
    render(frame(85, 60, 91));
    await vi.advanceTimersByTimeAsync(150);
    await pending;
    expect(finished).toHaveBeenCalledWith(true);
  });

  it('stops sampling a stale operation even when a changed frame is already available', async () => {
    const { observe, render, samples } = playbackFixture();
    let current = true;
    const pending = observe()(new AbortController().signal, () => current);
    render(frame(85, 15, 90));
    await vi.advanceTimersByTimeAsync(150);
    current = false;
    render(frame(85, 15, 90));
    await vi.advanceTimersByTimeAsync(150);
    await expect(pending).resolves.toBe(false);
    const count = samples.mock.calls.length;
    await vi.advanceTimersByTimeAsync(300);
    expect(samples).toHaveBeenCalledTimes(count);
  });

  it('does not confirm a scene change on consecutive blank transition frames', async () => {
    const { observe, render } = playbackFixture();
    render(frame(60, 80, 65));
    const confirmed = vi.fn();
    const pending = observe()(new AbortController().signal, () => true).then(confirmed);
    for (const shade of [0, 4, 10]) {
      render(frame(shade, shade, shade));
      await vi.advanceTimersByTimeAsync(150);
    }
    expect(confirmed).not.toHaveBeenCalled();
    render(frame(7, 90, 8)); // A dark environment can still show the character.
    await vi.advanceTimersByTimeAsync(150);
    render(frame(8, 94, 9));
    await vi.advanceTimersByTimeAsync(150);
    await pending;
    expect(confirmed).toHaveBeenCalledWith(true);
  });

  it('does not use a blank frame as the scene before a transition', () => {
    const { observe, render } = playbackFixture();
    render(frame(0, 0, 0));
    expect(observe()).toBeUndefined();
  });

  it('resolves on hangup or on timeout when there is no change in the displayed background', async () => {
    const { observe } = playbackFixture();
    const abort = new AbortController();
    const pending = observe()(abort.signal, () => true);
    abort.abort();
    await expect(pending).resolves.toBe(false);
    const timedOut = observe()(new AbortController().signal, () => true);
    await vi.advanceTimersByTimeAsync(8_000);
    await expect(timedOut).resolves.toBe(false);
  });
});
