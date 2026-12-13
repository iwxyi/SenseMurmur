const watchIntervalMs = 1_000;
const stallNoticeMs = 5_000;
const stallTimeoutMs = 18_000;
export const AVATAR_CALL_REPLY_VIDEO_WAIT_MS = 10_000;

export function observeAvatarCallVideoProgress(
  video: HTMLVideoElement,
  onStallChange: (stalled: boolean) => void,
  onTimeout: () => void,
) {
  let lastFrameAt = performance.now();
  let frameRequest: number | undefined;
  let fallbackPosition: number | undefined;
  let stalled = false;

  const resetClock = () => {
    lastFrameAt = performance.now();
    fallbackPosition = undefined;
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
    if (typeof video.requestVideoFrameCallback === 'function') {
      frameRequest ??= video.requestVideoFrameCallback(() => {
        frameRequest = undefined;
        if (!document.hidden) framePresented();
      });
    } else {
      const quality = video.getVideoPlaybackQuality?.();
      const position = quality?.totalVideoFrames ? quality.totalVideoFrames - quality.droppedVideoFrames : video.currentTime;
      if (fallbackPosition !== undefined && position > fallbackPosition) framePresented();
      fallbackPosition = position;
    }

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
