import { expect, it, vi } from 'vitest';
import { createTestCharacter, createTestChat } from '../test/fixtures';
import { runQuietGroupPlan } from './dailyMomentRuntime';
import { afterGroupSilence, requestPersonalTime } from './personalActivity';
import { getRoomTemplate } from './roomTemplates';
import { chooseNightAction } from './sessionScenarios/nightChoice';
import { createApplicationSocialScheduler } from './worldSocialScheduler';
import { DEFAULT_AI_PROFILE } from '../types/settings';
import { observeMixedWorld } from '../test/mixedWorld';
import { generateJsonResponse } from './aiClient';
import { generateJsonWithAdapter } from './aiGenerationAdapter';

vi.mock('./aiClient', () => ({ generateJsonResponse: vi.fn() }));
vi.mock('./aiGenerationAdapter', () => ({ generateJsonWithAdapter: vi.fn() }));

it('lets a private decision and a legal inspection proceed while the same people wait in other rooms', async () => {
  vi.mocked(generateJsonWithAdapter).mockResolvedValue('{"choice":"plan","text":"我想试试软铅笔。","discuss":false}');
  vi.mocked(generateJsonResponse).mockResolvedValue('{"seat":4}');
  const result = await observeMixedWorld({ ...DEFAULT_AI_PROFILE, model: 'test-model', apiKey: 'test-key' });
  expect(result).toBe('plan');
  expect(generateJsonWithAdapter).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(vi.mocked(generateJsonWithAdapter).mock.calls)).not.toMatch(/局内隐情|查验|狼人|进门/);
});

it.each(['night first', 'long inspection', 'revoke booking', 'remove room', 'release at night', 'private first', 'stopped while waiting', 'aborted', 'different actor'])(
  'keeps a due private appointment separate from an in-flight inspection (%s)', async mode => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    const scheduler = createApplicationSocialScheduler();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    try {
      const start = new Date(2026, 9, 14, 12).getTime();
      vi.setSystemTime(start);
      const memberIds = ['a', 'b', 'c', 'd'];
      const actors = memberIds.map(id => createTestCharacter({ id, generationPreferences: { diaries: 'on', moments: 'off' } }));
      const home = createTestChat({ id: 'home', memberIds, isActive: true, lastMessageAt: start,
        scenarioState: { allowQuietPlans: 'follow' } });
      const game = createTestChat({ id: 'night', memberIds, isActive: true, mode: 'werewolf',
        sessionKind: getRoomTemplate('werewolf').sessionKind, scenarioState: { phase: 'night' } });
      const actorId = mode === 'different actor' ? 'b' : 'a';
      Object.assign(home, requestPersonalTime(home, actorId, 2, start, 'own-time'));
      Object.assign(home, afterGroupSilence(home, start));
      vi.setSystemTime(start + 2 * 86400000);
      const profile = { ...DEFAULT_AI_PROFILE, model: 'test-model', apiKey: 'test-key' };
      const delayed = ['long inspection', 'revoke booking', 'remove room', 'release at night'].includes(mode);
      const first = !delayed && mode !== 'night first' && mode !== 'different actor';
      vi.mocked(generateJsonResponse).mockImplementation(async () => {
        if (!first) await gate;
        return '{"seat":4}';
      });
      vi.mocked(generateJsonWithAdapter).mockImplementation(async () => {
        if (first) await gate;
        return '{"choice":"skip","text":""}';
      });
      const errors = vi.fn();
      const run = vi.fn(() => runQuietGroupPlan(home, {
        isCurrentSource: () => true, getChats: () => [home, game], getCharacters: () => actors,
        getProfiles: () => [profile], loadCharacter: async id => actors.find(a => a.id === id) ?? null,
        applyChatRuntimePatch: async (_, build) => {
          const patch = build(home);
          if (patch) Object.assign(home, patch);
          return !!patch;
        },
      }, new AbortController().signal));
      scheduler.update([home, game], vi.fn(), errors, run);
      if (first) await vi.advanceTimersByTimeAsync(0);
      const controller = new AbortController();
      const night = chooseNightAction(game, actors, profile, () => game, controller.signal);
      await vi.advanceTimersByTimeAsync(0);
      expect(generateJsonResponse).toHaveBeenCalledTimes(first ? 0 : 1);
      expect(generateJsonWithAdapter).toHaveBeenCalledTimes(mode === 'night first' || delayed ? 0 : 1);
      if (delayed) {
        await vi.advanceTimersByTimeAsync(4 * 60000);
        expect(errors).not.toHaveBeenCalled();
        expect(run).not.toHaveBeenCalled();
        expect(home.scenarioState?.quietPlanWake?.claimed).toBeFalsy();
        if (mode === 'revoke booking') home.scenarioState!.allowQuietPlans = false;
        scheduler.update(mode === 'remove room' ? [game] : [home, game], vi.fn(), errors, run);
        if (mode === 'release at night') vi.setSystemTime(start + 2 * 86400000 + 11 * 3600000);
      }
      if (mode === 'night first') expect(home.scenarioState?.quietPlanWake?.claimed).toBeFalsy();
      if (mode === 'stopped while waiting') game.isActive = false;
      if (mode === 'aborted') {
        controller.abort();
        expect(await night).toBeUndefined();
      }
      release();
      const action = await night;
      const completed = game.isActive && !controller.signal.aborted;
      if (completed) expect(action?.chatPatch).toBeTruthy();
      else expect(action).toBeUndefined();
      await vi.advanceTimersByTimeAsync(180000);
      expect(generateJsonResponse).toHaveBeenCalledTimes(completed ? 1 : 0);
      if (mode === 'revoke booking' || mode === 'remove room') {
        expect(run).not.toHaveBeenCalled();
        expect(generateJsonWithAdapter).not.toHaveBeenCalled();
        return;
      }
      if (mode === 'release at night') {
        expect(run).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(9 * 3600000);
      }
      expect(generateJsonWithAdapter).toHaveBeenCalledTimes(1);
      expect(home.runtimeEventsV2?.at(-1)).toMatchObject({ actorIds: [actorId], visibility: 'role_private',
        payload: { artifactType: 'life_step', choice: 'skip' } });
      expect(errors).not.toHaveBeenCalled();
    } finally {
      release();
      scheduler.dispose();
      vi.useRealTimers();
    }
  });
