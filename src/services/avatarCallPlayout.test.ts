import { afterEach, describe, expect, it, vi } from 'vitest';
import { avatarCallAudioNeedsReplay, avatarCallListeningCueDue, avatarCallPcmDurationMs, avatarCallPlayoutMetrics, avatarCallReplyPlayout, monitorInterruptedAudioTail } from './avatarCallPlayout';

describe('listening gesture timing', () => {
  it('can use the upload acknowledgement when the short reply is already audible', () => {
    // In the two-turn recording the gesture took another 2.7 s to appear.
    expect(avatarCallListeningCueDue(21_775, 2_064, 21_445, 21_761)).toBe(true);
    expect(avatarCallListeningCueDue(21_775, 2_064, 21_445, 21_445)).toBe(false);
    expect(avatarCallListeningCueDue(23_509, 2_064, 21_445, 23_500)).toBe(false);
  });

  it('allows a short audible start and stays within the final 1.8 seconds of a longer line', () => {
    expect(avatarCallListeningCueDue(1_299, 2_064, 1_000, 1_250)).toBe(false);
    expect(avatarCallListeningCueDue(1_300, 2_064, 1_000, 1_250)).toBe(true);
    expect(avatarCallListeningCueDue(7_199, 8_000, 1_000, 7_150)).toBe(false);
    expect(avatarCallListeningCueDue(7_200, 8_000, 1_000, 7_150)).toBe(true);
    expect(avatarCallListeningCueDue(1_299, 600, 1_000, 1_250)).toBe(false);
    expect(avatarCallListeningCueDue(1_300, 600, 1_000, 1_250)).toBe(true);
    expect(avatarCallListeningCueDue(1_200, 400, 1_000, 1_200)).toBe(true);
  });

  it('waits for handoff on silence, a pause or a stopped output', () => {
    expect(avatarCallListeningCueDue(2_300, 2_000)).toBe(false);
    expect(avatarCallListeningCueDue(2_300, 2_000, 1_000, 1_200)).toBe(false);
    expect(avatarCallListeningCueDue(2_300, 2_000, 1_000, 2_290, 2_295)).toBe(false);
    expect(avatarCallListeningCueDue(1_040, 80, 1_000, 1_000)).toBe(false);
  });
});

describe('reply playback completion', () => {
  it('derives the sample duration without decoding the base64 upload again', () => {
    expect(avatarCallPcmDurationMs('AAAA')).toBe(3 / 48);
    expect(avatarCallPcmDurationMs('AA==')).toBe(1 / 48);
    expect(avatarCallPcmDurationMs('AAA=')).toBe(2 / 48);
    expect(avatarCallPcmDurationMs('A'.repeat(64_000))).toBe(1_000);
  });

  it('keeps the microphone gated across a mid-reply pause and beyond five seconds after upload', () => {
    expect(avatarCallReplyPlayout(3_500, 1_000, 8_000, 1_400, 2_600)).toBe('pending');
    expect(avatarCallReplyPlayout(6_100, 1_000, 8_000, 1_400, 6_000)).toBe('pending');
    expect(avatarCallReplyPlayout(9_400, 1_000, 8_000, 1_400, 9_300)).toBe('pending');
    expect(avatarCallReplyPlayout(10_050, 1_000, 8_000, 1_400, 9_300)).toBe('finished');
  });

  it('allows a short, already-drained reply to complete immediately after upload', () => {
    expect(avatarCallReplyPlayout(4_700, 4_700, 1_800, 700, 2_500)).toBe('finished');
  });

  it('hands the turn back sooner when the track has covered the expected final syllable', () => {
    // The actual track fell quiet for part of the reply, then ran beyond the 2064 ms PCM.
    expect(avatarCallReplyPlayout(19_300, 18_200, 2_064, 17_632, 19_050)).toBe('pending');
    expect(avatarCallReplyPlayout(20_328, 18_200, 2_064, 17_632, 19_929)).toBe('pending');
    expect(avatarCallReplyPlayout(20_329, 18_200, 2_064, 17_632, 19_929)).toBe('finished');
    expect(avatarCallReplyPlayout(20_329, 18_200, 2_064, 17_632, 20_210)).toBe('pending');
  });

  it('still waits out a gap when sound cuts off before the last playback probe', () => {
    expect(avatarCallReplyPlayout(3_400, 2_000, 2_000, 1_000, 2_800)).toBe('pending');
    expect(avatarCallReplyPlayout(3_550, 2_000, 2_000, 1_000, 2_800)).toBe('finished');
    expect(avatarCallReplyPlayout(3_300, 2_000, 2_000, 1_000, 2_900)).toBe('finished');
  });

  it('keeps first-audio timeout and an abnormally long audible tail distinct', () => {
    expect(avatarCallReplyPlayout(5_999, 1_000, 8_000)).toBe('pending');
    expect(avatarCallReplyPlayout(6_000, 1_000, 8_000)).toBe('no-sound');
    expect(avatarCallReplyPlayout(3_600, 1_000, 2_000, 3_500, 3_550)).toBe('pending');
    expect(avatarCallReplyPlayout(10_499, 1_000, 2_000, 3_500, 10_450)).toBe('pending');
    expect(avatarCallReplyPlayout(10_500, 1_000, 2_000, 3_500, 10_450)).toBe('overrun');
  });

  it('waits out a brief player stop and reports a sustained stop even when speech had already started', () => {
    expect(avatarCallReplyPlayout(2_249, 1_000, 2_000, 1_100, 1_500, 1_500)).toBe('pending');
    expect(avatarCallReplyPlayout(2_250, 1_000, 2_000, 1_100, 1_500, 1_500)).toBe('output-stopped');
    expect(avatarCallReplyPlayout(3_300, 1_000, 2_000, 1_100, 3_000)).toBe('pending');
    expect(avatarCallReplyPlayout(3_300, 1_000, 2_000, 1_100, 2_500, 3_200)).toBe('pending');
    expect(avatarCallReplyPlayout(3_500, 1_000, 2_000, 1_100, 2_600, 2_600)).toBe('output-stopped');
    expect(avatarCallReplyPlayout(1_800, 1_000, 2_000, undefined, undefined, 1_050)).toBe('output-stopped');
  });
});

describe('avatarCallPlayoutMetrics', () => {
  const before = {
    audio: { id: 'audio', jitterBufferDelay: 10, jitterBufferEmittedCount: 1_000 },
    video: { id: 'video', jitterBufferDelay: 20, jitterBufferEmittedCount: 1_000, framesDecoded: 1_000, framesDropped: 20 },
  };

  it('retains replay only for substantial silent concealment on the same receiver', () => {
    const start = { id: 'audio', silentConcealedSamples: 500, jitterBufferEmittedCount: 200_000 };
    const heavy = { id: 'audio', silentConcealedSamples: 58_675, jitterBufferEmittedCount: 380_000 };
    expect(avatarCallAudioNeedsReplay(start, heavy, 5_472)).toBe(true);
    expect(avatarCallAudioNeedsReplay(start, { ...heavy, silentConcealedSamples: 2_000 }, 5_472)).toBe(false);
    expect(avatarCallAudioNeedsReplay(start, heavy, 1_000)).toBe(false);
    expect(avatarCallAudioNeedsReplay(start, { ...heavy, id: 'other-audio' }, 5_472)).toBe(false);
    expect(avatarCallAudioNeedsReplay(start, { ...heavy, silentConcealedSamples: 20 }, 5_472)).toBe(false);
    expect(avatarCallAudioNeedsReplay(start, { ...heavy, silentConcealedSamples: undefined }, 5_472)).toBe(false);
  });

  it('keeps a reply replayable when the silent concealment happens before the first sound', () => {
    const beforeReply = { id: 'audio', silentConcealedSamples: 0, jitterBufferEmittedCount: 327_360 };
    const atSpeechStart = { id: 'audio', opusClockRate: 48_000, silentConcealedSamples: 54_814, jitterBufferEmittedCount: 373_440 };
    const afterReply = { ...atSpeechStart, jitterBufferEmittedCount: 632_640 };
    expect(avatarCallAudioNeedsReplay(atSpeechStart, afterReply, 5_472)).toBe(false);
    expect(avatarCallAudioNeedsReplay(atSpeechStart, afterReply, 5_472, beforeReply)).toBe(true);
    expect(avatarCallAudioNeedsReplay(atSpeechStart, undefined, 5_472, beforeReply)).toBe(true);
    expect(avatarCallAudioNeedsReplay({ ...atSpeechStart, silentConcealedSamples: 0 }, undefined, 5_472, beforeReply)).toBe(false);
    expect(avatarCallAudioNeedsReplay({ ...atSpeechStart, opusClockRate: undefined }, undefined, 5_472, beforeReply)).toBe(false);
    expect(avatarCallAudioNeedsReplay({ ...atSpeechStart, id: 'other-audio' }, undefined, 5_472, beforeReply)).toBe(false);
    expect(avatarCallAudioNeedsReplay({ ...atSpeechStart, silentConcealedSamples: 35_999 }, undefined, 2_000, beforeReply)).toBe(false);
  });

  it('combines substantial loss before and during speech for the same receiver', () => {
    const beforeReply = { id: 'audio', silentConcealedSamples: 3_000, jitterBufferEmittedCount: 300_000 };
    const atSpeechStart = { id: 'audio', opusClockRate: 48_000, silentConcealedSamples: 32_000, jitterBufferEmittedCount: 345_000 };
    const afterReply = { ...atSpeechStart, silentConcealedSamples: 59_000, jitterBufferEmittedCount: 580_000 };
    expect(avatarCallAudioNeedsReplay(atSpeechStart, afterReply, 5_472)).toBe(false);
    expect(avatarCallAudioNeedsReplay(atSpeechStart, undefined, 5_472, beforeReply)).toBe(false);
    expect(avatarCallAudioNeedsReplay(atSpeechStart, afterReply, 5_472, beforeReply)).toBe(true);
    expect(avatarCallAudioNeedsReplay(atSpeechStart, { ...afterReply, id: 'new-audio' }, 5_472, beforeReply)).toBe(false);
    expect(avatarCallAudioNeedsReplay(atSpeechStart, afterReply, 5_472, { ...beforeReply, silentConcealedSamples: 40_000 })).toBe(false);
    expect(avatarCallAudioNeedsReplay(atSpeechStart, { ...afterReply, silentConcealedSamples: 12_000 }, 5_472, beforeReply)).toBe(false);
  });

  it('retains replay when at least half of a short reply is concealed, with a floor for tiny gaps', () => {
    const beforeReply = { id: 'audio', silentConcealedSamples: 0, jitterBufferEmittedCount: 0, opusClockRate: 48_000 };
    const atSpeechStart = { ...beforeReply, silentConcealedSamples: 24_000, jitterBufferEmittedCount: 26_000 };
    expect(avatarCallAudioNeedsReplay(atSpeechStart, undefined, 840, beforeReply)).toBe(true);
    expect(avatarCallAudioNeedsReplay(atSpeechStart, undefined, 5_472, beforeReply)).toBe(false);
    expect(avatarCallAudioNeedsReplay({ ...atSpeechStart, silentConcealedSamples: 7_200 }, undefined, 300, beforeReply)).toBe(false);

    const afterSpeech = { ...beforeReply, silentConcealedSamples: 24_000, jitterBufferEmittedCount: 40_000 };
    expect(avatarCallAudioNeedsReplay(beforeReply, afterSpeech, 840)).toBe(true);
    expect(avatarCallAudioNeedsReplay(beforeReply, { ...afterSpeech, silentConcealedSamples: 16_000 }, 840)).toBe(false);
  });

  it('counts synthesized concealment before the first sound of an otherwise short reply', () => {
    const beforeReply = { id: 'audio', concealedSamples: 4_795, silentConcealedSamples: 0, jitterBufferEmittedCount: 274_560 };
    const atSpeechStart = { ...beforeReply, concealedSamples: 31_827, silentConcealedSamples: 5_886, opusClockRate: 48_000 };
    expect(avatarCallAudioNeedsReplay(atSpeechStart, undefined, 840, beforeReply)).toBe(true);
    expect(avatarCallAudioNeedsReplay(atSpeechStart, undefined, 5_472, beforeReply)).toBe(false);
    expect(avatarCallAudioNeedsReplay(atSpeechStart, undefined, 840, { ...beforeReply, id: 'other' })).toBe(false);
    expect(avatarCallAudioNeedsReplay(beforeReply, atSpeechStart, 840, beforeReply)).toBe(false);
  });

  it('reports buffers and decoded frames accumulated during this reply', () => {
    expect(avatarCallPlayoutMetrics(before, {
      audio: { id: 'audio', jitterBufferDelay: 19, jitterBufferEmittedCount: 1_100, estimatedPlayoutTimestamp: 1_021 },
      video: { id: 'video', jitterBufferDelay: 28, jitterBufferEmittedCount: 1_050, estimatedPlayoutTimestamp: 1_000, framesDecoded: 1_049, framesDropped: 21 },
    })).toEqual({
      audioAheadMs: 21,
      audioBufferMs: 90,
      videoBufferMs: 160,
      videoFramesDecoded: 49,
      videoFramesDropped: 1,
    });
  });

  it('omits window metrics when a receiver changes or its counters reset', () => {
    expect(avatarCallPlayoutMetrics(before, {
      audio: { id: 'audio', jitterBufferDelay: 2, jitterBufferEmittedCount: 20 },
      video: { id: 'new-video', jitterBufferDelay: 200, jitterBufferEmittedCount: 1_800, framesDecoded: 1_800, framesDropped: 30 },
    })).toEqual({
      audioAheadMs: undefined,
      audioBufferMs: undefined,
      videoBufferMs: undefined,
      videoFramesDecoded: undefined,
      videoFramesDropped: undefined,
    });
  });

  it('keeps clock estimates available before any new samples have entered the buffers', () => {
    expect(avatarCallPlayoutMetrics(before, {
      audio: { ...before.audio, estimatedPlayoutTimestamp: 1_000 },
      video: { ...before.video, estimatedPlayoutTimestamp: 1_020 },
    })).toEqual({
      audioAheadMs: -20,
      audioBufferMs: undefined,
      videoBufferMs: undefined,
      videoFramesDecoded: 0,
      videoFramesDropped: 0,
    });
  });

  it('summarizes the current receiver pair and reports target and minimum buffer delays separately', () => {
    const baseline = {
      audio: { ...before.audio, jitterBufferTargetDelay: 10, jitterBufferMinimumDelay: 7 },
      video: { ...before.video, jitterBufferTargetDelay: 5, jitterBufferMinimumDelay: 3 },
    };
    const after = {
      audio: { ...baseline.audio, jitterBufferDelay: 29, jitterBufferTargetDelay: 30, jitterBufferMinimumDelay: 15,
        jitterBufferEmittedCount: 1_100, estimatedPlayoutTimestamp: 1_066 },
      video: { ...baseline.video, jitterBufferDelay: 28, jitterBufferTargetDelay: 13, jitterBufferMinimumDelay: 4,
        jitterBufferEmittedCount: 1_050, estimatedPlayoutTimestamp: 1_010 },
    };
    const atOffset = (offset: number) => ({
      audio: { id: 'audio', estimatedPlayoutTimestamp: 900 + offset },
      video: { id: 'video', estimatedPlayoutTimestamp: 900 },
    });
    expect(avatarCallPlayoutMetrics(baseline, after, [
      atOffset(12), atOffset(-40), atOffset(20), atOffset(28),
      { ...atOffset(999), video: { id: 'other-video', estimatedPlayoutTimestamp: 900 } },
      atOffset(NaN),
    ])).toMatchObject({
      audioAheadMs: 56, playoutClockSamples: 4, audioAheadMedianMs: 16, audioAheadRangeMs: [-40, 28],
      audioBufferMs: 190, audioBufferTargetMs: 200, audioBufferMinimumMs: 80,
      videoBufferMs: 160, videoBufferTargetMs: 160, videoBufferMinimumMs: 20,
    });
  });

  it('distinguishes renderer drops from receiver drops and freezes', () => {
    const baseline = {
      video: { ...before.video, totalDecodeTime: 5, framesReceived: 1_050, freezeCount: 2, totalFreezesDuration: 0.5 },
      player: { totalVideoFrames: 990, droppedVideoFrames: 11 },
    };
    expect(avatarCallPlayoutMetrics(baseline, {
      video: { ...baseline.video, totalDecodeTime: 7.92, framesReceived: 1_144, framesDecoded: 1_073, freezeCount: 3, totalFreezesDuration: 1.15 },
      player: { totalVideoFrames: 1_063, droppedVideoFrames: 21 },
    })).toMatchObject({
      videoFramesReceived: 94, videoFramesDecoded: 73, videoDecodeMsPerFrame: 40, videoFramesDropped: 0,
      videoFreezeCount: 1, videoFreezeMs: 650, playerTotalFrames: 73, playerDroppedFrames: 10,
    });
    expect(avatarCallPlayoutMetrics(baseline, {
      player: { totalVideoFrames: 20, droppedVideoFrames: 1 },
    }).playerDroppedFrames).toBeUndefined();
  });

  it('reports audio concealment and changes in playout rate for the same receiver', () => {
    const audio = {
      ...before.audio, concealedSamples: 120, silentConcealedSamples: 20,
      insertedSamplesForDeceleration: 80, removedSamplesForAcceleration: 40,
    };
    const after = {
      ...audio, concealedSamples: 216, silentConcealedSamples: 56,
      insertedSamplesForDeceleration: 128, removedSamplesForAcceleration: 40,
    };
    expect(avatarCallPlayoutMetrics({ audio }, { audio: after })).toMatchObject({
      audioConcealedSamples: 96, audioSilentConcealedSamples: 36,
      audioInsertedSamples: 48, audioRemovedSamples: 0,
    });
    expect(avatarCallPlayoutMetrics({ audio }, { audio: { ...after, id: 'other-audio' } })).toMatchObject({
      audioConcealedSamples: undefined, audioSilentConcealedSamples: undefined,
      audioInsertedSamples: undefined, audioRemovedSamples: undefined,
    });
    expect(avatarCallPlayoutMetrics({ audio }, { audio: { ...audio, concealedSamples: 0 } }).audioConcealedSamples)
      .toBeUndefined();
  });
});


describe('interrupted RTC audio', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('credits silence during synthesis but restarts the quiet window on new sound', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearInterval', 'performance'] });
    const signal = new AbortController().signal;
    const quiet = monitorInterruptedAudioTail(() => 0);
    await vi.advanceTimersByTimeAsync(1200);
    await quiet.wait(signal);
    expect(vi.getTimerCount()).toBe(0);
    let volume = 0;
    const tail = monitorInterruptedAudioTail(() => volume);
    await vi.advanceTimersByTimeAsync(1200);
    volume = 0.1;
    await vi.advanceTimersByTimeAsync(100);
    volume = 0;
    const done = vi.fn();
    const waiting = tail.wait(signal).then(done);
    await vi.advanceTimersByTimeAsync(700);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    await waiting;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps playback suppressed across a brief gap in buffered speech', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] });
    const level = () => performance.now() < 400 || performance.now() === 900 ? 0.1 : 0;
    const done = vi.fn();
    const waiting = monitorInterruptedAudioTail(level).wait(new AbortController().signal).then(done);
    await vi.advanceTimersByTimeAsync(1600);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    await waiting;
    expect(done).toHaveBeenCalledOnce();
  });

  it('leaves a noisy track stopped and respects cancellation', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] });
    const controller = new AbortController();
    const noisy = expect(monitorInterruptedAudioTail(() => 1).wait(controller.signal)).rejects.toThrow('还未停止');
    await vi.advanceTimersByTimeAsync(5000);
    await noisy;
    const cancelled = expect(monitorInterruptedAudioTail(() => 0).wait(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    controller.abort();
    await vi.advanceTimersByTimeAsync(100);
    await cancelled;
  });
});
