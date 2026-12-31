type PlayoutStats = Pick<RTCInboundRtpStreamStats, 'id' | 'estimatedPlayoutTimestamp' |
  'jitterBufferDelay' | 'jitterBufferTargetDelay' | 'jitterBufferMinimumDelay' |
  'jitterBufferEmittedCount' | 'concealedSamples' | 'silentConcealedSamples' |
  'insertedSamplesForDeceleration' | 'removedSamplesForAcceleration' |
  'framesReceived' | 'framesDecoded' | 'totalDecodeTime' | 'framesDropped' | 'freezeCount' | 'totalFreezesDuration'>;

export interface AvatarCallPlayoutSample {
  audio?: PlayoutStats;
  video?: PlayoutStats;
  player?: Pick<VideoPlaybackQuality, 'totalVideoFrames' | 'droppedVideoFrames'>;
}

// Detect the onset promptly, then return to the normal playback cadence.
export const AVATAR_FIRST_AUDIO_PROBE_MS = 50;
export const AVATAR_PLAYING_PROBE_MS = 100;
const quietTailMs = 750;
const minShortReplyLossMs = 200;
export const AVATAR_CALL_PLAYBACK_GRACE_MS = 5_000;
export const AVATAR_CALL_OUTPUT_STOP_GRACE_MS = 750;

// A control acknowledgement can precede the last buffered RTC audio by seconds.
// Keep the player stopped while measuring the incoming track, even across short pauses.
export function monitorInterruptedAudioTail(level: () => number) {
  let lastSound = performance.now();
  const sample = () => {
    if (level() > 0.012) lastSound = performance.now();
  };
  // Start during synthesis. Count only observed silence, not time since the stop request.
  const timer = setInterval(sample, AVATAR_PLAYING_PROBE_MS);
  const stop = () => clearInterval(timer);
  return {
    stop,
    async wait(signal: AbortSignal) {
      stop();
      const start = performance.now();
      for (;;) {
        signal.throwIfAborted();
        sample();
        const now = performance.now();
        if (now - lastSound >= quietTailMs) return;
        if (now - start >= AVATAR_CALL_PLAYBACK_GRACE_MS) {
          throw new Error('上一轮语音还未停止，请稍后重试播放。');
        }
        await new Promise<void>(resolve => setTimeout(resolve, AVATAR_PLAYING_PROBE_MS));
      }
    },
  };
}

export function avatarCallPcmDurationMs(pcm: string) {
  const padding = pcm.endsWith('==') ? 2 : pcm.endsWith('=') ? 1 : 0;
  const bytes = pcm.length * 3 / 4 - padding;
  return bytes / 48; // 24 kHz, signed 16-bit mono PCM.
}

export function avatarCallListeningCueDue(now: number, durationMs: number,
  firstAudibleAt?: number, lastAudibleAt?: number, outputStoppedAt?: number) {
  if (firstAudibleAt === undefined || lastAudibleAt === undefined || outputStoppedAt !== undefined ||
    lastAudibleAt <= firstAudibleAt || now - lastAudibleAt > AVATAR_PLAYING_PROBE_MS) return false;
  // The gaze change took over two seconds to appear. Confirm speech has started,
  // but don't spend half a normal reply waiting to submit an approved gesture.
  const elapsed = now - firstAudibleAt;
  const remaining = durationMs - elapsed;
  return elapsed >= Math.min(300, durationMs / 2) && remaining > 0 && remaining <= 1_800;
}

export function avatarCallReplyPlayout(now: number, acknowledgedAt: number, durationMs: number,
  firstAudibleAt?: number, lastAudibleAt?: number, outputStoppedAt?: number) {
  if (outputStoppedAt !== undefined) {
    return now - outputStoppedAt >= AVATAR_CALL_OUTPUT_STOP_GRACE_MS ? 'output-stopped' : 'pending';
  }
  if (firstAudibleAt === undefined || lastAudibleAt === undefined) {
    return now >= acknowledgedAt + AVATAR_CALL_PLAYBACK_GRACE_MS ? 'no-sound' : 'pending';
  }
  // The upload acknowledgement is not a playback event. A pause inside the
  // expected speech window must not hand the microphone back to the caller.
  const expectedEnd = firstAudibleAt + durationMs;
  // Keep the longer guard for an early dropout. After the final probe, four
  // quiet samples are enough to yield the floor without waiting through a second tail.
  const tail = lastAudibleAt >= expectedEnd - AVATAR_PLAYING_PROBE_MS ? 400 : quietTailMs;
  if (now >= expectedEnd && now - lastAudibleAt >= tail) return 'finished';
  return now >= Math.max(acknowledgedAt, expectedEnd) + AVATAR_CALL_PLAYBACK_GRACE_MS ? 'overrun' : 'pending';
}

function counterDelta(before: number | undefined, after: number | undefined) {
  if (before === undefined || after === undefined || !Number.isFinite(before) || !Number.isFinite(after) || after < before) return;
  return after - before;
}

type AudioConcealmentStats = Pick<PlayoutStats, 'id' | 'concealedSamples' | 'silentConcealedSamples' | 'jitterBufferEmittedCount'> & {
  opusClockRate?: number;
};

export function avatarCallAudioNeedsReplay(
  atSpeechStart: AudioConcealmentStats | undefined,
  afterReply: AudioConcealmentStats | undefined,
  durationMs: number,
  beforeReply?: AudioConcealmentStats,
) {
  if (!atSpeechStart) return false;
  // A missing half of a brief answer can be material before reaching the usual quiet-tail duration.
  const minimumLossMs = Math.max(durationMs * 0.2, Math.min(quietTailMs, Math.max(minShortReplyLossMs, durationMs / 2)));
  const end = afterReply?.id === atSpeechStart.id ? afterReply : undefined;
  const baseline = beforeReply?.id === atSpeechStart.id ? beforeReply : undefined;
  const during = counterDelta(atSpeechStart.silentConcealedSamples, end?.silentConcealedSamples);
  const leading = counterDelta(baseline?.silentConcealedSamples, atSpeechStart.silentConcealedSamples);
  const opusClockRate = atSpeechStart.opusClockRate ?? end?.opusClockRate;
  // Contiguous samples on one receiver let us count loss on both sides of the first sound.
  if (opusClockRate && opusClockRate > 0 && Number.isFinite(opusClockRate)) {
    if (leading !== undefined && (leading + (during ?? 0)) * 1000 / opusClockRate >= minimumLossMs) return true;
    // Opus can fill the lost opening with synthesized samples that are not counted as silent.
    const concealedOpening = counterDelta(baseline?.concealedSamples, atSpeechStart.concealedSamples);
    if (durationMs < quietTailMs * 2 && concealedOpening !== undefined &&
      concealedOpening * 1000 / opusClockRate >= minimumLossMs) return true;
  }

  const emitted = counterDelta(atSpeechStart.jitterBufferEmittedCount, end?.jitterBufferEmittedCount);
  if (!emitted || during === undefined) return false;
  // Require a material gap in the reply. An ordinary pause has no concealment samples.
  return durationMs * (during / emitted) >= minimumLossMs;
}

function bufferMs(before: PlayoutStats | undefined, after: PlayoutStats | undefined,
  field: 'jitterBufferDelay' | 'jitterBufferTargetDelay' | 'jitterBufferMinimumDelay') {
  if (!before || !after || before.id !== after.id) return;
  const emitted = counterDelta(before.jitterBufferEmittedCount, after.jitterBufferEmittedCount);
  const delay = counterDelta(before[field], after[field]);
  if (emitted && delay !== undefined) return Math.round(delay * 1000 / emitted);
}

function audioAhead(sample: AvatarCallPlayoutSample) {
  const audio = sample.audio?.estimatedPlayoutTimestamp;
  const video = sample.video?.estimatedPlayoutTimestamp;
  if (audio !== undefined && video !== undefined && Number.isFinite(audio) && Number.isFinite(video)) return audio - video;
}

export function avatarCallVideoBufferState(before: AvatarCallPlayoutSample, after: AvatarCallPlayoutSample) {
  const audioBuffer = bufferMs(before.audio, after.audio, 'jitterBufferDelay');
  const videoBuffer = bufferMs(before.video, after.video, 'jitterBufferDelay');
  const skew = audioAhead(after);
  if (skew === undefined || audioBuffer === undefined || videoBuffer === undefined) return;
  const extraVideoBuffer = videoBuffer - audioBuffer;
  // A continuously decoding track can be over 1.5 s behind without ever
  // stalling. Require both clocks and buffer deltas across consecutive windows.
  if (skew >= 1_500 && extraVideoBuffer >= 1_500) return 'lagging';
  if (Math.abs(skew) <= 500 && Math.abs(extraVideoBuffer) <= 500) return 'aligned';
}

export function avatarCallPlayoutMetrics(before: AvatarCallPlayoutSample | undefined, after: AvatarCallPlayoutSample,
  during: AvatarCallPlayoutSample[] = []) {
  const audioAheadMs = audioAhead(after);
  const audioBefore = before?.audio?.id === after.audio?.id ? before?.audio : undefined;
  const sameVideo = before?.video && before.video.id === after.video?.id;
  const pairSamples = after.audio && after.video ? during.flatMap((sample) => {
    if (sample.audio?.id !== after.audio?.id || sample.video?.id !== after.video?.id) return [];
    const offset = audioAhead(sample);
    return offset === undefined ? [] : [offset];
  }).sort((left, right) => left - right) : [];
  const lowerMiddle = Math.floor((pairSamples.length - 1) / 2);
  const upperMiddle = Math.floor(pairSamples.length / 2);
  const decodeSeconds = sameVideo ? counterDelta(before.video?.totalDecodeTime, after.video?.totalDecodeTime) : undefined;
  const decoded = sameVideo ? counterDelta(before.video?.framesDecoded, after.video?.framesDecoded) : undefined;
  const freezeSeconds = sameVideo ? counterDelta(before.video?.totalFreezesDuration, after.video?.totalFreezesDuration) : undefined;
  return {
    audioAheadMs: audioAheadMs === undefined ? undefined : Math.round(audioAheadMs),
    ...(pairSamples.length >= 2 ? {
      playoutClockSamples: pairSamples.length,
      audioAheadMedianMs: Math.round((pairSamples[lowerMiddle] + pairSamples[upperMiddle]) / 2),
      audioAheadRangeMs: [Math.round(pairSamples[0]), Math.round(pairSamples[pairSamples.length - 1])],
    } : {}),
    audioBufferMs: bufferMs(before?.audio, after.audio, 'jitterBufferDelay'),
    videoBufferMs: bufferMs(before?.video, after.video, 'jitterBufferDelay'),
    audioBufferTargetMs: bufferMs(before?.audio, after.audio, 'jitterBufferTargetDelay'),
    videoBufferTargetMs: bufferMs(before?.video, after.video, 'jitterBufferTargetDelay'),
    audioBufferMinimumMs: bufferMs(before?.audio, after.audio, 'jitterBufferMinimumDelay'),
    audioConcealedSamples: counterDelta(audioBefore?.concealedSamples, after.audio?.concealedSamples),
    audioSilentConcealedSamples: counterDelta(audioBefore?.silentConcealedSamples, after.audio?.silentConcealedSamples),
    audioInsertedSamples: counterDelta(audioBefore?.insertedSamplesForDeceleration, after.audio?.insertedSamplesForDeceleration),
    audioRemovedSamples: counterDelta(audioBefore?.removedSamplesForAcceleration, after.audio?.removedSamplesForAcceleration),
    videoBufferMinimumMs: bufferMs(before?.video, after.video, 'jitterBufferMinimumDelay'),
    videoFramesReceived: sameVideo ? counterDelta(before.video?.framesReceived, after.video?.framesReceived) : undefined,
    videoFramesDecoded: decoded,
    videoDecodeMsPerFrame: decoded && decodeSeconds !== undefined ? Math.round(decodeSeconds * 1000 / decoded) : undefined,
    videoFramesDropped: sameVideo ? counterDelta(before.video?.framesDropped, after.video?.framesDropped) : undefined,
    videoFreezeCount: sameVideo ? counterDelta(before.video?.freezeCount, after.video?.freezeCount) : undefined,
    videoFreezeMs: freezeSeconds === undefined ? undefined : Math.round(freezeSeconds * 1000),
    playerTotalFrames: counterDelta(before?.player?.totalVideoFrames, after.player?.totalVideoFrames),
    playerDroppedFrames: counterDelta(before?.player?.droppedVideoFrames, after.player?.droppedVideoFrames),
  };
}
