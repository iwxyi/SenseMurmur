import { expect, it, vi } from 'vitest';
import { beginSpokenTurn, createCallVoiceDetector, createCallSpeechBandDetector } from './avatarCallInterruption';

it('stops on confirmed speech and waits for both the old turn and remote stop before sending', async () => {
  let settle!: () => void;
  let confirm!: (ok: boolean) => void;
  const old = new Promise<void>(resolve => { settle = resolve; });
  const stop = vi.fn(() => new Promise<boolean>(resolve => { confirm = resolve; }));
  const send = vi.fn();
  const turn = beginSpokenTurn(old, stop, vi.fn())('等一下')!.then(ok => ok && send());
  expect(stop).toHaveBeenCalledOnce();
  settle();
  await Promise.resolve();
  expect(send).not.toHaveBeenCalled();
  confirm(true);
  await turn;
  expect(send).toHaveBeenCalledOnce();
});

it('does not interrupt silence or start another turn after a failed stop', async () => {
  const stop = vi.fn(async () => false);
  expect(await beginSpokenTurn(null, stop, vi.fn())('嗯')).toBe(true);
  expect(stop).not.toHaveBeenCalled();
  expect(await beginSpokenTurn(Promise.resolve(), stop, vi.fn())('等一下')).toBe(false);
});

it('ignores weak echo and isolated loud sounds, then keeps listening through a short pause', () => {
  const detect = createCallVoiceDetector();
  expect(detect(.018, 500, true)).toBe('waiting');
  expect(detect(.06, 90, true)).toBe('waiting');
  expect(detect(0, 180, true)).toBe('waiting');
  expect(detect(.04, 180, true)).toBe('waiting');
  expect(detect(.04, 90, true)).toBe('start');
  expect(detect(0, 600, false)).toBe('speaking');
  expect(detect(.015, 100, false)).toBe('speaking');
  expect(detect(0, 750, false)).toBe('end');
});

it.each([44100, 48000])('starts on a quiet short reply and keeps softer syllables at %i Hz', rate => {
  const voiceLevel = vi.fn();
  const detect = createCallVoiceDetector(voiceLevel);
  const ms = 2048 / rate * 1000;
  for (const rms of [0, .0006, .001, .0008, .004, .006]) expect(detect(rms, ms, false)).toBe('waiting');
  expect(detect(.005, ms, false)).toBe('start');
  for (let i = 0; i < 12; i++) expect(detect(.003, ms, false, '你好。')).toBe('speaking');
  expect(voiceLevel).toHaveBeenCalledTimes(15);
  expect(detect(.001, 320, false, '你好。')).toBe('end');
});

it('separates steady room noise from speech and releases the mic at the same room level', () => {
  const voiceLevel = vi.fn();
  const detect = createCallVoiceDetector(voiceLevel);
  for (let i = 0; i < 60; i++) expect(detect(i % 2 ? .0045 : .005, 43, false)).toBe('waiting');
  expect(voiceLevel).not.toHaveBeenCalled();
  expect(detect(.011, 130, false)).toBe('start');
  expect(detect(.005, 750, false)).toBe('end');
});

it('keeps echo protection during playback and resumes quiet detection immediately afterwards', () => {
  const detect = createCallVoiceDetector();
  expect(detect(.001, 80, false)).toBe('waiting');
  expect(detect(.018, 900, true)).toBe('waiting');
  expect(detect(.005, 130, false)).toBe('start');
});

it('preserves normal sensitivity between replies and bounds continuous recording', () => {
  const detect = createCallVoiceDetector();
  expect(detect(.015, 160, false)).toBe('start');
  expect(detect(.015, 29840, false)).toBe('end');
});

it('waits for a stable endpoint and gives unfinished clauses more time', () => {
  for (const [text, pause] of [['好啊。', 320], ['我到家了', 400], ['然后。', 750], ['这个，', 750]] as const) {
    const detect = createCallVoiceDetector();
    expect(detect(.03, 170, false, text)).toBe('start');
    expect(detect(0, pause - 10, false, text)).toBe('speaking');
    expect(detect(0, 10, false, text)).toBe('end');
  }
  const detect = createCallVoiceDetector();
  detect(.03, 180, false);
  expect(detect(0, 400, false, '修正。')).toBe('speaking');
  expect(detect(.03, 80, false, '修正。')).toBe('speaking');
});

it('does not restart the entire pause for a late syllable, but waits on a correction', () => {
  for (const [text, expected] of [['今天的事', 'end'], ['昨天的事', 'speaking'], ['今天的，', 'speaking']] as const) {
    const detect = createCallVoiceDetector();
    detect(.03, 200, false, '今天的');
    detect(0, 360, false, '今天的');
    expect(detect(0, 40, false, text)).toBe(expected);
  }
});

it('keeps replies alive through noise and short acknowledgements and interrupts once at three characters', async () => {
  const stop = vi.fn(async () => true);
  const confirm = beginSpokenTurn(Promise.resolve(), stop, vi.fn());
  for (const text of ['', '嗯', '好的', '好 的。', '好的！', '…', '👏👏👏', '等', '等一']) {
    expect(confirm(text)).toBeUndefined();
  }
  expect(stop).not.toHaveBeenCalled();
  const first = confirm('等一下');
  expect(confirm('等一下，我想说')).toBe(first);
  expect(await first).toBe(true);
  expect(stop).toHaveBeenCalledOnce();
});

it('handles a rejected stop even if the utterance never produces a final transcript', async () => {
  const failed = vi.fn();
  const error = new DOMException('interrupted', 'AbortError');
  const confirm = beginSpokenTurn(Promise.resolve(), async () => { throw error; }, failed);
  void confirm('先暂停');
  await vi.waitFor(() => expect(failed).toHaveBeenCalledWith(error));
  expect(await confirm('先暂停')).toBe(false);
});

it.each([44100, 48000])('rejects rumble and hiss without muting soft speech at %i Hz', rate => {
  const bins = new Float32Array(1024);
  const detect = createCallVoiceDetector();
  const detectBand = createCallSpeechBandDetector(rate);
  const frame = (level: number, peaks: [number, number][]) => {
    bins.fill(-Infinity);
    for (const [hz, db] of peaks) bins[Math.round(hz * 2048 / rate)] = db;
    return detect(level, 43, false, '', detectBand(bins, 43));
  };
  expect(frame(0, [])).toBe('waiting');
  for (let i = 0; i < 20; i++) {
    expect(frame(.045, [[50, -30], [600, -60]])).toBe('waiting');
    expect(frame(.03, [[7000, -34]])).toBe('waiting');
  }
  const soft: [number, number][] = [[180, -58], [530, -61], [1600, -65], [6000, -67]];
  expect(frame(.005, soft)).toBe('waiting');
  expect(frame(.005, soft)).toBe('waiting');
  expect(frame(.005, soft)).toBe('start');
  for (let i = 0; i < 17; i++) expect(frame(.03, [[50, -32]])).toBe('speaking');
  expect(frame(.03, [[50, -32]])).toBe('end');
});

it('does not accumulate separated clicks into an utterance', () => {
  const detect = createCallVoiceDetector();
  for (let i = 0; i < 6; i++) {
    expect(detect(.06, 43, false)).toBe('waiting');
    expect(detect(0, 150, false)).toBe('waiting');
  }
});

it('ignores an ongoing loud fan before and after a transcribed sentence', () => {
  const bins = new Float32Array(1024);
  const detectBand = createCallSpeechBandDetector(48000);
  const level = vi.fn();
  const detect = createCallVoiceDetector(level);
  const frame = (i: number, speaking: boolean, text = '') => {
    bins.fill(-Infinity);
    bins[9] = -35 + (i % 3) * .6;
    bins[23] = -39;
    if (speaking) bins[45 + (i % 3) * 35] = -36;
    return detect(speaking ? .023 : .018, 43, false, text, detectBand(bins, 43));
  };
  for (let i = 0; i < 30; i++) expect(frame(i, false)).toBe('waiting');
  expect(level).not.toHaveBeenCalled();
  expect(frame(0, true)).toBe('waiting');
  expect(frame(1, true)).toBe('waiting');
  expect(frame(2, true)).toBe('start');
  level.mockClear();
  for (let i = 0; i < 9; i++) expect(frame(i, false, '听到了')).toBe('speaking');
  expect(frame(9, false, '听到了')).toBe('end');
  expect(level).not.toHaveBeenCalled();
});

it('adapts to a fan starting mid-turn without waiting for the recording limit', () => {
  const detectBand = createCallSpeechBandDetector(48000);
  const detect = createCallVoiceDetector();
  const bins = new Float32Array(1024).fill(-Infinity);
  expect(detect(0, 43, false, '', detectBand(null, 43))).toBe('waiting');
  bins[40] = -55;
  for (let i = 0; i < 3; i++) expect(detect(.005, 43, false, '', detectBand(bins, 43))).toBe(i === 2 ? 'start' : 'waiting');
  bins[40] = -Infinity;
  bins[12] = -32;
  for (let i = 0; i < 30; i++) {
    const state = detect(.024, 43, false, '你好。', detectBand(bins, 43));
    if (state === 'end') return;
    expect(state).toBe('speaking');
  }
  throw new Error('Steady fan held the microphone open');
});

it('does not let intermittent single-frame fan peaks reset a stable endpoint', () => {
  const detect = createCallVoiceDetector();
  expect(detect(.009, 130, false, '说完了', true)).toBe('start');
  for (let i = 0; i < 9; i++) expect(detect(.018, 43, false, '说完了', i === 4 || i === 8)).toBe('speaking');
  expect(detect(.018, 43, false, '说完了', false)).toBe('end');
});
