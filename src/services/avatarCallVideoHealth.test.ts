import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { observeAvatarCallVideoProgress } from './avatarCallVideoHealth';

describe('avatar call video progress', () => {
  const visibility = Object.assign(new EventTarget(), { hidden: false });
  let nextFrame: (() => void) | undefined;
  const requestVideoFrameCallback = vi.fn((callback: () => void) => {
    nextFrame = callback;
    return 1;
  });
  const cancelVideoFrameCallback = vi.fn(() => { nextFrame = undefined; });
  const video = { requestVideoFrameCallback, cancelVideoFrameCallback } as unknown as HTMLVideoElement;
  const onStallChange = vi.fn();
  const onTimeout = vi.fn();
  const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('document', visibility);
    visibility.hidden = false;
    nextFrame = undefined;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('waits for a new presented frame and resumes without ending the call', async () => {
    const stop = observeAvatarCallVideoProgress(video, onStallChange, onTimeout);
    await advance(4_000);
    expect(onStallChange).not.toHaveBeenCalled();
    await advance(1_000);
    expect(onStallChange).toHaveBeenCalledExactlyOnceWith(true);
    expect(requestVideoFrameCallback).toHaveBeenCalledTimes(1);
    nextFrame?.();
    expect(onStallChange.mock.calls).toEqual([[true], [false]]);
    stop();
    await advance(20_000);
    expect(onTimeout).not.toHaveBeenCalled();
  });

  it('does not count hidden time toward a frozen picture timeout', async () => {
    observeAvatarCallVideoProgress(video, onStallChange, onTimeout);
    visibility.hidden = true;
    visibility.dispatchEvent(new Event('visibilitychange'));
    await advance(30_000);
    expect(onStallChange).not.toHaveBeenCalled();
    expect(onTimeout).not.toHaveBeenCalled();
    visibility.hidden = false;
    visibility.dispatchEvent(new Event('visibilitychange'));
    await advance(17_000);
    expect(onStallChange).toHaveBeenCalledExactlyOnceWith(true);
    expect(onTimeout).not.toHaveBeenCalled();
    await advance(1_000);
    expect(onTimeout).toHaveBeenCalledTimes(1);
    expect(cancelVideoFrameCallback).toHaveBeenCalledTimes(1);
  });

  it('prefers actual frame counters to a progressing timeline without a frame callback', async () => {
    const media = {
      currentTime: 0,
      getVideoPlaybackQuality: () => ({ totalVideoFrames: 10, droppedVideoFrames: 1 }),
    };
    const stop = observeAvatarCallVideoProgress(media as unknown as HTMLVideoElement, onStallChange, onTimeout);
    media.currentTime = 7;
    await advance(5_000);
    expect(onStallChange).toHaveBeenCalledExactlyOnceWith(true);
    media.getVideoPlaybackQuality = () => ({ totalVideoFrames: 11, droppedVideoFrames: 1 });
    await advance(1_000);
    expect(onStallChange.mock.calls).toEqual([[true], [false]]);
    stop();
  });
});
