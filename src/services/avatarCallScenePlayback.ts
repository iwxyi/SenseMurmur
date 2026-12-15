const frameSize = 20;
const borderWidth = 5;
const sampleIntervalMs = 150;
const sceneWaitMs = 8_000;
const sceneDifference = 18;
const stableDifference = 8;
const minVisibleComponent = 12;

function hasVisibleSceneSample(image: Uint8ClampedArray) {
  return image.some((value, index) => index % 4 !== 3 && value > minVisibleComponent);
}

function avatarSceneBorderDifferences(previous: Uint8ClampedArray, current: Uint8ClampedArray) {
  const sums = [0, 0, 0, 0];
  for (let y = 0; y < frameSize; y++) {
    for (let x = 0; x < frameSize; x++) {
      if (x >= borderWidth && x < frameSize - borderWidth) continue;
      const region = (y < frameSize / 2 ? 0 : 2) + (x < borderWidth ? 0 : 1);
      const offset = (y * frameSize + x) * 4;
      for (let channel = 0; channel < 3; channel++) sums[region] += Math.abs(previous[offset + channel] - current[offset + channel]);
    }
  }
  const regionComponents = borderWidth * frameSize / 2 * 3;
  return sums.map((sum) => sum / regionComponents);
}

/** Capture the currently displayed border before the provider starts changing it. */
export function observeAvatarScenePlayback(video: HTMLVideoElement | null) {
  if (!video?.videoWidth) return;
  let sample: () => Uint8ClampedArray;
  let baseline: Uint8ClampedArray;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = frameSize;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return;
    sample = () => {
      context.drawImage(video, 0, 0, frameSize, frameSize);
      return context.getImageData(0, 0, frameSize, frameSize).data;
    };
    baseline = sample();
    if (!hasVisibleSceneSample(baseline)) return;
  } catch {
    // Some embedded browsers disallow sampling the RTC stream into a canvas.
    return;
  }

  const stream = video.srcObject;
  return (signal: AbortSignal, isCurrent: () => boolean) => new Promise<boolean>((resolve) => {
    let candidate: Uint8ClampedArray | undefined;
    let lastFrame = -1;
    const finish = (changed: boolean) => {
      window.clearTimeout(deadline);
      window.clearInterval(timer);
      signal.removeEventListener('abort', abort);
      resolve(changed);
    };
    const abort = () => finish(false);
    const check = () => {
      if (signal.aborted || !isCurrent() || !video.isConnected || video.srcObject !== stream) return finish(false);
      if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
      try {
        const quality = video.getVideoPlaybackQuality?.();
        const frame = quality?.totalVideoFrames ? quality.totalVideoFrames - quality.droppedVideoFrames : video.currentTime;
        if (frame === lastFrame) return;
        lastFrame = frame;
        const image = sample();
        if (!hasVisibleSceneSample(image)) {
          candidate = undefined;
          return;
        }
        const [topLeft, topRight, bottomLeft, bottomRight] = avatarSceneBorderDifferences(baseline, image);
        if (Math.max(topLeft, bottomLeft) < sceneDifference || Math.max(topRight, bottomRight) < sceneDifference) {
          candidate = undefined;
          return;
        }
        if (candidate && avatarSceneBorderDifferences(candidate, image).filter((value) => value >= stableDifference).length < 2) return finish(true);
        candidate = image;
      } catch {
        finish(false);
      }
    };
    const timer = window.setInterval(check, sampleIntervalMs);
    const deadline = window.setTimeout(abort, sceneWaitMs);
    signal.addEventListener('abort', abort, { once: true });
    check();
  });
}
