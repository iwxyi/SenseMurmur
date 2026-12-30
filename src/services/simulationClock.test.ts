import { applyPresenceUpdateToTransition } from './characterPresence';
import { describe, expect, it, vi } from 'vitest';
import { createTestChat } from '../test/fixtures';
import type { Message } from '../types/message';
import { getRoomTemplate, listAvailableRoomTemplates } from './roomTemplates';
import { resolveSessionFamilyKey } from './sessionEngineKeys';
import { nextSimulationMinute, simulationTimeLabel, simulationTimePrompt } from './simulationClock';
import { splitGeneratedRoundMessage } from './generatedMessageSegmenter';
import { openChatEngine } from './engines/openChatEngine';
import { createChatAutoSocialScheduler } from '../hooks/useChatAutoSocialFlow';

const simulation = createTestChat({ sessionKind: getRoomTemplate('social_simulation').sessionKind,
  scenarioState: { simulationStepMinutes: 360 }, isActive: true });
function turn(minute: number): Message {
  return { id: String(minute), chatId: simulation.id, type: 'ai', senderId: 'a', senderName: '甲',
    content: '我在这里。', timestamp: 100, isDeleted: false, emotion: 0, metadata: { simulationMinute: minute } };
}

describe('room-local simulation time', () => {
  it('exposes a distinct simulation without reinterpreting existing rooms', () => {
    expect(listAvailableRoomTemplates({ developerMode: false, agentEntitled: false }).map(t => t.key)).toContain('social_simulation');
    expect(resolveSessionFamilyKey(simulation)).toBe('simulation');
    const ordinary = createTestChat({ scenarioState: simulation.scenarioState });
    expect(nextSimulationMinute(ordinary, [turn(480)])).toBeUndefined();
    expect(simulationTimePrompt(nextSimulationMinute(ordinary, []))).toBe('');
    expect(nextSimulationMinute({ ...simulation, sessionKind: { ...simulation.sessionKind!, scenarioId: 'open-chat' } }, [])).toBeUndefined();
  });

  it('advances only from committed turns on the projected timeline, including overnight', () => {
    expect(nextSimulationMinute(simulation, [])).toBe(480);
    expect(nextSimulationMinute(simulation, [turn(480), { ...turn(840), isStreaming: true }])).toBe(840);
    expect(nextSimulationMinute(simulation, [turn(480), { ...turn(840), isDeleted: true }])).toBe(840);
    expect(nextSimulationMinute(simulation, [turn(480), { ...turn(840), chatId: 'other' }])).toBe(840);
    expect(simulationTimeLabel(nextSimulationMinute(simulation, [turn(1200)])!)).toBe('第 2 天 02:00');
    expect(simulationTimePrompt(1560)).toContain('第 2 天 02:00');
  });

  it.each([true, false])('shares one clock reading across split sends (parts=%s)', (modern) => {
    const split = splitGeneratedRoundMessage({ ...turn(480), ...(modern
      ? { messageParts: [{ content: '第一句。' }, { content: '第二句。' }] } : { extraMessages: ['第二句。'] }) });
    expect(split.map(m => m.metadata?.simulationMinute)).toEqual([480, 480]);
  });

  it('keeps the room checkpoint through window eviction without changing global characters', async () => {
    const result = await openChatEngine.onMessageCommitted({ conversation: simulation, characters: [],
      message: turn(840), previousAiMessage: null });
    expect(result.characterPatches).toEqual([]);
    expect(result.runtimeEvents).toEqual([]);
    expect(nextSimulationMinute({ ...simulation, ...result.chatPatch }, [])).toBe(1200);
  });

  it('keeps a fictional activity out of real calendars and presence', () => {
    const message = turn(840);
    message.content = '我打算去散步。';
    message.metadata = { activityUpdate: { kind: 'activity', title: '散步', status: 'planned',
      durationMinutes: 30, evidenceText: message.content } };
    const transition = { chatPatch: {}, characterPatches: [], runtimeEvents: [] };
    expect(applyPresenceUpdateToTransition({ chat: { ...simulation, memberIds: ['a'] }, message, transition })).toBe(transition);
    expect(applyPresenceUpdateToTransition({ chat: createTestChat({ memberIds: ['a'] }), message, transition })).not.toBe(transition);
  });

  it('does not send simulated life to the wall-clock social scheduler', async () => {
    vi.useFakeTimers();
    const scheduler = createChatAutoSocialScheduler();
    const run = vi.fn();
    try {
      scheduler.update({ chat: simulation, runAutoSocialEventFlow: run, onError: error => { throw error; } });
      await vi.advanceTimersByTimeAsync(86400000);
      expect(run).not.toHaveBeenCalled();
    } finally {
      scheduler.dispose();
      vi.useRealTimers();
    }
  });
});

it('does not let previews, imported invalid times or user turns advance a simulated world', async () => {
  const preview = { ...turn(840), isOptimistic: true };
  const attributedToUser = { ...turn(840), type: 'user' as const };
  for (const message of [preview, attributedToUser, turn(-1), turn(0.5), turn(Number.MAX_SAFE_INTEGER)]) {
    expect(nextSimulationMinute(simulation, [turn(480), message])).toBe(840);
    const result = await openChatEngine.onMessageCommitted({ conversation: simulation, characters: [], message });
    expect(result.chatPatch).toEqual({});
  }
});
