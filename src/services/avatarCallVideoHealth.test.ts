import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { observeAvatarCallVideoLag, observeAvatarCallVideoProgress } from './avatarCallVideoHealth';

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

  it('keeps the call connected when presentation counters advance without a frame callback', async () => {
    let presented = 10;
    const media = {
      ...video,
      getVideoPlaybackQuality: () => ({ totalVideoFrames: presented, droppedVideoFrames: 0 }),
    } as HTMLVideoElement;
    const stop = observeAvatarCallVideoProgress(media, onStallChange, onTimeout);
    for (let index = 0; index < 7; index++) {
      presented++;
      await advance(3_000);
    }
    expect(onStallChange).not.toHaveBeenCalled();
    expect(onTimeout).not.toHaveBeenCalled();
    expect(requestVideoFrameCallback).toHaveBeenCalledTimes(1);
    stop();
  });

  it('reports a stalled picture when all new frames are dropped despite a progressing clock', async () => {
    let dropped = 0;
    const media = {
      ...video,
      currentTime: 0,
      getVideoPlaybackQuality: () => ({ totalVideoFrames: dropped, droppedVideoFrames: dropped }),
    } as HTMLVideoElement;
    observeAvatarCallVideoProgress(media, onStallChange, onTimeout);
    for (let index = 0; index < 6; index++) {
      dropped++;
      media.currentTime++;
      await advance(3_000);
    }
    expect(onStallChange).toHaveBeenCalledExactlyOnceWith(true);
    expect(onTimeout).toHaveBeenCalledTimes(1);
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

  it('requests one video recovery after two windows of sustained skew with a deeper video buffer', async () => {
    let tick = 0;
    let skew = 3_500;
    let videoBuffer = 4;
    const read = async () => {
      tick++;
      return {
        audio: { id: 'audio', estimatedPlayoutTimestamp: tick * 1_000, jitterBufferDelay: tick * 4_800, jitterBufferEmittedCount: tick * 48_000 },
        video: { id: 'video', estimatedPlayoutTimestamp: tick * 1_000 - skew, jitterBufferDelay: tick * 25 * videoBuffer, jitterBufferEmittedCount: tick * 25 },
      };
    };
    const recovery = vi.fn();
    observeAvatarCallVideoLag(read, recovery);
    await advance(2_000);
    expect(recovery).not.toHaveBeenCalled();
    skew = 350;
    await advance(1_000);
    skew = 3_500;
    await advance(1_000);
    expect(recovery).not.toHaveBeenCalled();
    visibility.hidden = true;
    visibility.dispatchEvent(new Event('visibilitychange'));
    await advance(4_000);
    visibility.hidden = false;
    visibility.dispatchEvent(new Event('visibilitychange'));
    videoBuffer = 0.2;
    await advance(3_000);
    expect(recovery).not.toHaveBeenCalled();
    videoBuffer = 4;
    await advance(2_000);
    expect(recovery).toHaveBeenCalledTimes(1);
    await advance(8_000);
    expect(recovery).toHaveBeenCalledTimes(1);
  });

  it('recovers the measured growing backlog before two seconds, without reacting to one spike', async () => {
    // Audio and video buffer durations and estimated audio lead, in ms.
    const windows = [[166, 1518, 1566], [169, 1642, 1477], [147, 1772, 1663], [116, 1800, 1892]];
    let tick = 0;
    let audioDelay = 0;
    let videoDelay = 0;
    const recovery = vi.fn();
    observeAvatarCallVideoLag(async () => {
      const [audio, video, skew] = windows[tick - 1] ?? [0, 0, 0];
      audioDelay += audio * 48;
      videoDelay += video * 25 / 1000;
      tick++;
      return {
        audio: { id: 'a', estimatedPlayoutTimestamp: tick * 1000, jitterBufferDelay: audioDelay, jitterBufferEmittedCount: tick * 48000 },
        video: { id: 'v', estimatedPlayoutTimestamp: tick * 1000 - skew, jitterBufferDelay: videoDelay, jitterBufferEmittedCount: tick * 25 },
      };
    }, recovery);
    await advance(4000);
    expect(recovery).not.toHaveBeenCalled();
    await advance(1000);
    expect(recovery).toHaveBeenCalledOnce();
  });

  it('rearms after sustained alignment on the replacement track and recovers a second episode', async () => {
    let tick = 0;
    let delay = 0;
    let track = 'video-1';
    let skew = 3_500;
    let videoBuffer = 4;
    let available = true;
    const read = async () => {
      if (!available) return;
      tick++;
      delay += 25 * videoBuffer;
      return {
        audio: { id: 'audio', estimatedPlayoutTimestamp: tick * 1_000, jitterBufferDelay: tick * 4_800, jitterBufferEmittedCount: tick * 48_000 },
        video: { id: track, estimatedPlayoutTimestamp: tick * 1_000 - skew, jitterBufferDelay: delay, jitterBufferEmittedCount: tick * 25 },
      };
    };
    const recover = vi.fn();
    const recovery = { armed: true };
    const stopOriginal = observeAvatarCallVideoLag(read, recover, recovery);
    await advance(3_000);
    expect(recover).toHaveBeenCalledTimes(1);
    stopOriginal();

    track = 'video-2';
    const stop = observeAvatarCallVideoLag(read, recover, recovery);
    await advance(5_000);
    expect(recover).toHaveBeenCalledTimes(1);
    skew = 150;
    videoBuffer = 0.2;
    await advance(2_000);
    available = false;
    await advance(4_000);
    available = true;
    await advance(3_000);
    expect(recovery.armed).toBe(false);
    await advance(1_000);
    expect(recovery.armed).toBe(true);

    skew = 3_500;
    videoBuffer = 4;
    await advance(2_000);
    expect(recover).toHaveBeenCalledTimes(2);
    await advance(5_000);
    expect(recover).toHaveBeenCalledTimes(2);
    stop();
  });
});
