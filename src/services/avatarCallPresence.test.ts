import { expect, it } from 'vitest';
import { carryPresenceUntilSpeech, createActivityHistory, createAvatarPresence, createVoiceDynamics, followsListeningTurn } from './avatarCallPresence';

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
  for (let i = 0; i < 7; i++) history.remember('动作' + i);
  expect(history.recent()).toEqual(['动作2','动作3','动作4','动作5','动作6']);
  history.clear();
  expect(history.recent()).toEqual([]);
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
    expect(carryPresenceUntilSpeech(mode, true, true, false)).toBe(true);
    expect(carryPresenceUntilSpeech(mode, false, true, false)).toBe(false);
    expect(carryPresenceUntilSpeech(mode, true, false, false)).toBe(false);
    expect(carryPresenceUntilSpeech(mode, true, true, true)).toBe(false);
  }
  expect(carryPresenceUntilSpeech('waiting', true, true, false)).toBe(false);
  expect(carryPresenceUntilSpeech(undefined, true, true, false)).toBe(false);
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
