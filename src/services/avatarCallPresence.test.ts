import { expect, it } from 'vitest';
import { createActivityHistory, createAvatarPresence, createVoiceDynamics } from './avatarCallPresence';

it('paces autonomous requests and lets the model extend the quiet interval', () => {
  const cue = createAvatarPresence();
  expect(cue.due(0, 'waiting')).toBe(false);
  expect(cue.due(4500, 'waiting')).toBe(true);
  cue.defer(5000, 27);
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
