import { avatarCallVideoBufferState, type AvatarCallPlayoutSample } from './avatarCallPlayout';

const watchIntervalMs = 1_000;
const stallNoticeMs = 5_000;
const stallTimeoutMs = 18_000;
export const AVATAR_CALL_REPLY_VIDEO_WAIT_MS = 10_000;

export function observeAvatarCallVideoLag(
  read: () => Promise<AvatarCallPlayoutSample | undefined>,
  recover: () => void,
  recovery = { armed: true },
) {
  let previous: AvatarCallPlayoutSample | undefined;
  let laggingWindows = 0;
  let alignedWindows = 0;
  let reading = false;
  let stopped = false;
  let visibilityEpoch = 0;
  const reset = () => {
    visibilityEpoch++;
    previous = undefined;
    laggingWindows = 0;
    alignedWindows = 0;
  };
  const stop = () => {
    stopped = true;
    window.clearInterval(timer);
    document.removeEventListener('visibilitychange', reset);
  };
  const timer = window.setInterval(async () => {
    if (document.hidden || reading) return;
    reading = true;
    const epoch = visibilityEpoch;
    try {
      const next = await read();
      if (stopped || document.hidden || epoch !== visibilityEpoch) return;
      const state = previous && next ? avatarCallVideoBufferState(previous, next) : undefined;
      previous = next;
      if (!recovery.armed) {
        alignedWindows = state === 'aligned' ? alignedWindows + 1 : 0;
        if (alignedWindows >= 3) {
          recovery.armed = true;
          alignedWindows = 0;
        }
        return;
      }
      laggingWindows = state === 'lagging' ? laggingWindows + 1 : 0;
      if (laggingWindows >= 2) {
        // A replacement video track must first prove recovery from this episode.
        recovery.armed = false;
        laggingWindows = 0;
        recover();
      }
    } finally {
      reading = false;
    }
  }, watchIntervalMs);
  document.addEventListener('visibilitychange', reset);
  return stop;
}

export function observeAvatarCallVideoProgress(
  video: HTMLVideoElement,
  onStallChange: (stalled: boolean) => void,
  onTimeout: () => void,
) {
  let lastFrameAt = performance.now();
  let frameRequest: number | undefined;
  let lastPolledPosition: number | undefined;
  let stalled = false;
  const supportsFrameCallback = typeof video.requestVideoFrameCallback === 'function';

  const resetClock = () => {
    lastFrameAt = performance.now();
    lastPolledPosition = undefined;
  };
  const framePresented = () => {
    lastFrameAt = performance.now();
    if (stalled) {
      stalled = false;
      onStallChange(false);
    }
  };
  const stop = () => {
    window.clearInterval(timer);
    if (frameRequest !== undefined) video.cancelVideoFrameCallback(frameRequest);
    document.removeEventListener('visibilitychange', resetClock);
  };
  const check = () => {
    if (document.hidden) return;
    if (supportsFrameCallback) {
      frameRequest ??= video.requestVideoFrameCallback(() => {
        frameRequest = undefined;
        if (!document.hidden) framePresented();
      });
    }
    // Compositing can keep advancing before the main thread receives the frame callback.
    const quality = video.getVideoPlaybackQuality?.();
    const position = quality ? quality.totalVideoFrames - quality.droppedVideoFrames
      : supportsFrameCallback ? undefined : video.currentTime;
    if (position !== undefined && lastPolledPosition !== undefined && position > lastPolledPosition) framePresented();
    lastPolledPosition = position;

    const wait = performance.now() - lastFrameAt;
    if (wait >= stallTimeoutMs) {
      stop();
      onTimeout();
    } else if (!stalled && wait >= stallNoticeMs) {
      stalled = true;
      onStallChange(true);
    }
  };
  const timer = window.setInterval(check, watchIntervalMs);
  document.addEventListener('visibilitychange', resetClock);
  check();
  return stop;
}
