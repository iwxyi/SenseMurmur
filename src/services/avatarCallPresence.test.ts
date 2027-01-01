import { expect, it, vi } from 'vitest';
import { pauseIsDue, createCallTurnMemory, speakingActivityContext, carryIntoListening, scheduleGestureEnd, gestureResetDelay, canContinuePresence, createActivityHistory, createAvatarPresence, createVoiceDynamics, followsListeningTurn } from './avatarCallPresence';

it('paces autonomous requests and lets the model extend the quiet interval', () => {
  const cue = createAvatarPresence();
  expect(cue.due(0, 'waiting')).toBe(false);
  expect(cue.due(4500, 'waiting')).toBe(true);
  cue.defer('waiting', 5000, 27);
  expect(cue.due(31000, 'waiting')).toBe(false);
  expect(cue.due(32000, 'waiting')).toBe(true);
  expect(cue.due(52000, undefined)).toBe(false);
  expect(cue.due(52001, 'waiting')).toBe(false);
});

it('retains recent open-ended actions without an action dictionary', () => {
  const history = createActivityHistory();
  for (let i = 0; i < 7; i++) history.remember('动作' + i, 'a');
  expect(history.recent('a')).toEqual(['动作2','动作3','动作4','动作5','动作6']);
  expect(history.recent('b')).toEqual([]);
  history.remember('新动作', 'b');
  expect(history.recent('a')).toEqual([]);
  expect(history.recent('b')).toEqual(['新动作']);
  history.clear();
  expect(history.recent('b')).toEqual([]);
});

it('makes an emphatic passage eligible earlier without prescribing an emotion', () => {
  const voice = createVoiceDynamics();
  const cue = createAvatarPresence();
  cue.due(0, 'listening');
  voice(.024, 100);
  expect(voice(.022, 200)).toBe(false);
  expect(voice(.068, 320)).toBe(true);
  expect(cue.due(500, 'listening', voice(0, 500))).toBe(true);
  expect(voice(0, 2500)).toBe(false);
});

it('starts a quiet reaction within one short pause without repeating on the thinking transition', () => {
  const cue = createAvatarPresence();
  expect(cue.due(0, 'listening')).toBe(false);
  expect(cue.due(320, 'listening')).toBe(true);
  expect(cue.due(500, 'thinking')).toBe(false);
  expect(cue.due(900, 'thinking')).toBe(false);
});

it('allows one caller commit, never a rewritten history, repeated turn or a role answer', () => {
  const before = Array.from({ length: 12 }, (_, timestamp) => ({ who: '角色', text: '嗯', timestamp }));
  const caller = { who: '来电者', text: '还有一件事。', timestamp: 12 };
  expect(followsListeningTurn(before, [...before.slice(1), caller])).toBe(true);
  expect(followsListeningTurn(before, [...before.slice(2), caller, { ...caller, timestamp: 13 }])).toBe(false);
  expect(followsListeningTurn([], [{ ...caller, who: '角色' }])).toBe(false);
  expect(followsListeningTurn(before, [{ ...before[1], text: '改过' }, ...before.slice(2), caller])).toBe(false);
});

it('bridges only confirmed conversational cues while waiting for audible Vidu output', () => {
  for (const mode of ['listening', 'thinking'] as const) {
    expect(canContinuePresence(mode, true, true)).toBe(true);
    expect(canContinuePresence(mode, false, true)).toBe(false);
    expect(canContinuePresence(mode, true, false)).toBe(false);
  }
  expect(canContinuePresence('waiting', true, true)).toBe(false);
  expect(canContinuePresence(undefined, true, true)).toBe(false);
});

it('lets a new caller speak during a long idle cooldown without scheduling back-to-back gestures', () => {
  const cue = createAvatarPresence();
  cue.due(0, 'waiting');
  expect(cue.due(4500, 'waiting')).toBe(true);
  cue.defer('waiting', 5000, 60);
  cue.due(6100, 'listening');
  expect(cue.due(6600, 'listening')).toBe(false);
  expect(cue.due(8000, 'listening')).toBe(true);
  cue.defer('listening', 8200, 12);
  cue.due(8500, 'thinking');
  expect(cue.due(18000, 'thinking')).toBe(false);
  expect(cue.due(20200, 'thinking')).toBe(true);
  cue.due(21000, 'waiting');
  expect(cue.due(30000, 'waiting')).toBe(false);
  expect(cue.due(65000, 'waiting')).toBe(true);
});

it('uses confirmed speech on the next tick without bypassing cooldowns or leaking into another turn', () => {
  const cue = createAvatarPresence();
  cue.confirmSpeech(1000);
  expect(cue.due(1100, 'listening')).toBe(true);
  cue.confirmSpeech(1300);
  expect(cue.due(1400, 'listening')).toBe(false);
  cue.due(1500, undefined);
  cue.confirmSpeech(10000);
  expect(cue.due(11000, 'listening')).toBe(false);
  expect(cue.due(11300, 'listening')).toBe(true);
});

it('gives acoustic evidence a bounded lead, with no second settling delay', () => {
  for (let offset = 0; offset < 200; offset++) {
    const cue = createAvatarPresence();
    cue.confirmSpeech(1000);
    expect(cue.due(1000 + offset, 'listening', false, true)).toBe(false);
    expect(cue.due(1200 + offset, 'listening', false, true)).toBe(false);
    const tick = 1000 + offset + Math.ceil((500 - offset) / 200) * 200;
    expect(cue.due(tick, 'listening', false, true)).toBe(true);
    expect(cue.due(tick + 200, 'thinking')).toBe(false);
  }
});

it('can react early to sound without a transcript and keeps the cooldown', () => {
  const cue = createAvatarPresence();
  cue.confirmSpeech(100);
  expect(cue.due(150, 'listening', false, true)).toBe(false);
  expect(cue.due(350, 'listening', false, false)).toBe(true);
  cue.confirmSpeech(800);
  expect(cue.due(900, 'listening', true, false)).toBe(false);
  cue.confirmSpeech(9100);
  expect(cue.due(9200, 'listening', true, true)).toBe(true);
});

it('allows remote body motion to finish without restarting its clock at speech end', () => {
  expect(gestureResetDelay(2000)).toBe(7500);
  expect(gestureResetDelay(12000)).toBe(12000);
  expect(gestureResetDelay(600, 3200)).toBe(4300);
  expect(gestureResetDelay(600, 6300)).toBe(1200);
  expect(gestureResetDelay(600, 7600)).toBe(600);
  expect(gestureResetDelay(1200, 4000, 16.5)).toBe(12500);
  expect(gestureResetDelay(1200, 17000, 16.5)).toBe(1200);
  expect(gestureResetDelay(1200, 4000, 2)).toBe(3500);
});

it('only advances an accepted current beat in an uninterrupted quiet interval', () => {
  vi.useFakeTimers();
  vi.stubGlobal('window', globalThis);
  try {
    const finish = vi.fn();
    const advance = vi.fn();
    const scope = new AbortController();
    let quiet = true;
    const sequence = { remaining: ['伸手', '收手'], intervalsMs: [6600, 9700, 12000], valid: () => quiet, scope: scope.signal };
    const schedule = (current = true, accepted = true) =>
      scheduleGestureEnd(3500, sequence, () => current, () => accepted, finish, advance);
    schedule();
    vi.advanceTimersByTime(6599);
    expect(advance).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(advance).toHaveBeenCalledWith('伸手', expect.objectContaining({ remaining: ['收手'], intervalsMs: [9700, 12000] }));
    expect(finish).not.toHaveBeenCalled();
    schedule(false);
    schedule(true, false);
    vi.advanceTimersByTime(6600);
    expect(finish).toHaveBeenCalledTimes(1);
    schedule();
    quiet = false;
    vi.advanceTimersByTime(6600);
    quiet = true;
    schedule();
    scope.abort();
    vi.advanceTimersByTime(6600);
    expect(finish).toHaveBeenCalledTimes(3);
    expect(advance).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it('keeps a submitted activity when speech starts, but never carries an expired gesture or spoken turn', () => {
  const cue = { text: '视线下移，同时伸手', presence: 'waiting' as const, submitted: true, remaining: ['抬眼微笑'] };
  const activity = carryIntoListening(cue);
  expect(activity).toEqual({ current: cue.text, remaining: cue.remaining });
  expect(activity?.remaining).not.toBe(cue.remaining);
  expect(carryIntoListening({ ...cue, stillRelevant: () => false })).toBeUndefined();
  expect(carryIntoListening({ ...cue, presence: undefined })).toBeUndefined();
  expect(carryIntoListening({ ...cue, submitted: false })).toBeUndefined();
  const clock = createAvatarPresence();
  clock.due(0, 'waiting');
  expect(clock.due(4500, 'waiting')).toBe(true);
  clock.confirmSpeech(5000, true);
  expect(clock.due(5100, 'listening')).toBe(true);
  expect(clock.due(5300, 'listening')).toBe(false);
});

it('lets a finished reply flow into listening only during its requested hold', () => {
  const pose = { text: '侧坐看向镜头', submitted: true, finished: true, holdUntil: 15000 };
  expect(carryIntoListening(pose, 14999)).toEqual({ current: pose.text, remaining: [] });
  expect(carryIntoListening(pose, 15000)).toBeUndefined();
  expect(carryIntoListening({ ...pose, finished: false }, 7000)).toBeUndefined();
  expect(carryIntoListening({ ...pose, submitted: false }, 7000)).toBeUndefined();
  expect(carryIntoListening({ ...pose, stillRelevant: () => false }, 7000)).toBeUndefined();
});

it('remembers an interrupted delivery only after the caller could hear it', () => {
  const memory = createCallTurnMemory();
  const first = new AbortController();
  memory.start(first.signal, 'main', '轻笑');
  memory.finish(first.signal);
  const next = new AbortController();
  memory.finish(next.signal, true);
  expect(memory.read('main')).toBe('轻笑');
  memory.start(next.signal, 'main', '犹豫');
  memory.finish(first.signal, true);
  expect(memory.read('main')).toBe('轻笑');
  memory.finish(next.signal, true);
  next.abort();
  memory.finish(next.signal);
  expect(memory.read('main')).toContain('不能假定对方听完');
  expect(memory.read('main')).toContain('犹豫');
  expect(memory.read('other')).toBeUndefined();
  const final = new AbortController();
  memory.start(final.signal, 'main');
  memory.finish(final.signal);
  expect(memory.read('main')).toBeUndefined();
});

it('does not confuse a lost connection or a new call with a caller interruption', () => {
  const memory = createCallTurnMemory();
  const lost = new AbortController();
  memory.start(lost.signal, 'main');
  lost.abort();
  memory.finish(lost.signal, true);
  expect(memory.read('main')).toBeUndefined();
  const live = new AbortController();
  memory.start(live.signal, 'main');
  memory.finish(live.signal, true);
  expect(memory.read('main')).toContain('接话');
  memory.clear();
  expect(memory.read('main')).toBeUndefined();
});

it('distinguishes the current cue from a paused plan without treating either as observed', () => {
  const cue = { text: '靠着椅背翻书', submitted: true, branchName: 'main', remaining: ['合上书', '把书放回桌面'] };
  const context = speakingActivityContext(cue, 'main');
  expect(context).toContain('画面进度未知）：靠着椅背翻书');
  expect(context).toContain('尚未发出：合上书、把书放回桌面');
  expect(speakingActivityContext(cue, 'other')).toBeUndefined();
  expect(speakingActivityContext({ ...cue, submitted: false }, 'main')).toBeUndefined();
  expect(speakingActivityContext({ ...cue, stillRelevant: () => false }, 'main')).toBeUndefined();
});

it('keeps an optional pause check pending until the current activity finishes', () => {
  expect(pauseIsDue(8500, 1000, 8000, false)).toBe(false);
  expect(pauseIsDue(9000, 1000, 8000, true)).toBe(false);
  expect(pauseIsDue(10500, 1000, 8000, false)).toBe(true);
});
