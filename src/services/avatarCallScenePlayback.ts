const frameSize = 20;
const borderWidth = 5;
const sampleIntervalMs = 150;
const sceneWaitMs = 8_000;
const sceneDifference = 18;
const stableDifference = 8;
const minVisibleComponent = 12;
const restorePlayoutGraceMs = 1_500;

function sceneSampler(video: HTMLVideoElement) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = frameSize;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return;
  return () => {
    context.drawImage(video, 0, 0, frameSize, frameSize);
    return context.getImageData(0, 0, frameSize, frameSize).data;
  };
}

export function captureAvatarScene(video: HTMLVideoElement) {
  try {
    const sample = sceneSampler(video)?.();
    return sample && hasVisibleSceneSample(sample) ? sample : undefined;
  } catch {
    return undefined;
  }
}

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
    const read = sceneSampler(video);
    if (!read) return;
    sample = read;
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

export function coverAvatarPoseRestoration(video: HTMLVideoElement, host: HTMLElement, initial: Uint8ClampedArray) {
  if (!video.videoWidth || document.hidden) return;
  const sample = sceneSampler(video);
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 720 / Math.max(video.videoWidth, video.videoHeight));
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  const context = canvas.getContext('2d');
  if (!sample || !context) return;
  try {
    const current = sample();
    if (!hasVisibleSceneSample(current) || avatarSceneBorderDifferences(initial, current).filter((region) => region >= sceneDifference).length < 2) return;
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
  } catch {
    return undefined;
  }
  Object.assign(canvas.style, { position: 'absolute', inset: '0', width: '100%', height: '100%',
    objectFit: 'contain', pointerEvents: 'none', opacity: '0.999' });
  canvas.setAttribute('aria-hidden', 'true');
  host.append(canvas);
  const stream = video.srcObject;
  let confirmedAt: number | undefined;
  let sawInitial = false;
  let candidate: Uint8ClampedArray | undefined;
  let lastFrame = -1;
  let frameRequest: number | undefined;
  let complete!: () => void;
  const done = new Promise<void>((resolve) => { complete = resolve; });
  const cancel = () => {
    window.clearTimeout(deadline);
    window.clearInterval(timer);
    if (frameRequest !== undefined) video.cancelVideoFrameCallback(frameRequest);
    canvas.remove();
    complete();
  };
  const update = () => {
    if (document.hidden || !video.isConnected || video.srcObject !== stream || !canvas.isConnected) return cancel();
    try {
      const current = sample();
      if (!hasVisibleSceneSample(current)) {
        candidate = undefined;
        return;
      }
      const differsFromInitial = avatarSceneBorderDifferences(initial, current).filter((region) => region >= sceneDifference).length >= 2;
      if (!differsFromInitial) {
        sawInitial = true;
        candidate = undefined;
        return;
      }
      if (!sawInitial) context.drawImage(video, 0, 0, canvas.width, canvas.height);
      // A successful operation may skip the initial scene in the browser. Give
      // queued RTC frames time to arrive before accepting the current scene.
      if (confirmedAt === undefined || (!sawInitial && performance.now() - confirmedAt < restorePlayoutGraceMs)) return;
      if (candidate && avatarSceneBorderDifferences(candidate, current).filter((region) => region >= stableDifference).length < 2) return cancel();
      candidate = current;
    } catch {
      cancel();
    }
  };
  const onFrame = () => {
    frameRequest = undefined;
    update();
    if (canvas.isConnected) frameRequest = video.requestVideoFrameCallback(onFrame);
  };
  const deadline = window.setTimeout(cancel, 9_000);
  const useFrameCallback = typeof video.requestVideoFrameCallback === 'function';
  const timer = useFrameCallback ? undefined : window.setInterval(() => {
    const frame = video.currentTime;
    if (frame === lastFrame) return;
    lastFrame = frame;
    update();
  }, sampleIntervalMs);
  if (useFrameCallback) frameRequest = video.requestVideoFrameCallback(onFrame);
  return { done, cancel, confirm: () => { confirmedAt ??= performance.now(); } };
}
