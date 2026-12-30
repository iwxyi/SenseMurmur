import { expect, vi } from 'vitest';
import { createApplicationSocialScheduler } from '../hooks/useApplicationSocialFlow';
import { useMessageStore } from '../stores/useMessageStore';
import { createTestCharacter, createTestChat } from './fixtures';
import type { GroupChat } from '../types/chat';
import type { Message } from '../types/message';
import type { AIModelProfile } from '../types/settings';
import { runQuietGroupPlan } from '../services/dailyMomentRuntime';
import { STUDY_ENGINE } from '../services/engines/studyEngine';
import { afterGroupSilence, rememberInterest } from '../services/personalActivity';
import { getRoomTemplate, type RoomTemplateKey } from '../services/roomTemplates';
import { runSessionLoop } from '../services/sessionRunner';
import { privateNightResult } from '../services/sessionScenarios/werewolfScenario';
import { getStoryChoiceGateState } from '../services/storyChoices';


export async function observeMixedWorld(profile: AIModelProfile) {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const state = useMessageStore.getState();
  const scheduler = createApplicationSocialScheduler();
  try {
    vi.setSystemTime(new Date(2026, 11, 29, 12));
    const actors = ['甲','乙','丙','丁'].map((name, i) => createTestCharacter({
      id: 'actor' + i, name, generationPreferences: { diaries: 'on', moments: 'off' },
    }));
    const memberIds = actors.map(a => a.id);
    const home = createTestChat({ id: 'home', memberIds, isActive: true, lastMessageAt: Date.now(),
      scenarioState: { allowQuietPlans: true } });
    const turn: Message = { chatId: home.id, id: 'line', type: 'ai', senderId: actors[0].id,
      senderName: actors[0].name, content: '软铅笔的线条很特别。', emotion: 0, isDeleted: false,
      timestamp: Date.now(), metadata: { memoryAudience: ['user', ...memberIds] } };
    home.runtimeEventsV2 = rememberInterest(home, actors[0].id, [turn], '软铅笔')?.runtimeEventsV2.upserts;
    Object.assign(home, afterGroupSilence(home, Date.now()));
    const other = (key: RoomTemplateKey, mode: GroupChat['mode'], phase: string) => createTestChat({
      id: key, mode, memberIds, sessionKind: getRoomTemplate(key).sessionKind, isActive: true,
      scenarioState: { phase, choiceEpoch: 1 },
      runtimeEventsV2: [{ id: 'candidate', conversationId: key, kind: 'event_candidate',
        visibility: 'role_private', actorIds: [actors[0].id], createdAt: Date.now(),
        summary: '局内隐情', payload: { eventKind: 'check_in' } }],
    });
    const story = other('story_reader', 'scripted_play', 'choice');
    const study = other('learning_progress', 'classroom', 'practice');
    const game = other('werewolf', 'werewolf', 'night');
    game.memberIds = [...memberIds, 'user'];
    const control = createTestChat({ id: 'control', memberIds, isActive: false });
    const waiting = [story, study, control, other('courtroom_deliberation', 'roundtable', 'courtroom'),
      other('roundtable_review', 'roundtable', 'roundtable'), other('murder_mystery', 'murder_mystery', 'investigation'),
      other('social_simulation', 'open_chat', 'free')];
    const before = structuredClone(waiting);
    const chats = [home, game, ...waiting];
    const reader: Message = { ...turn, id: 'reader', chatId: story.id, content: '请选择',
      metadata: { storyChoices: [{ label: '进门', prompt: '开门' }, { label: '离开', prompt: '转身' }] } };
    const lesson: Message = { ...turn, id: 'lesson', chatId: study.id, content: '请你来试试。' };
    useMessageStore.setState({ activeChatId: null, messages: [turn, reader, lesson] });
    const run = vi.fn();
    const errors = vi.fn();
    const requests: ReturnType<typeof runQuietGroupPlan>[] = [];
    scheduler.update(chats, run, errors, room => {
      const request = runQuietGroupPlan(room, {
        isCurrentSource: () => true, getChats: () => chats, getCharacters: () => actors,
        getProfiles: () => [profile], loadCharacter: async id => actors.find(actor => actor.id === id) ?? null,
        applyChatRuntimePatch: async (id, build) => {
          const target = chats.find(c => c.id === id);
          if (!target) return false;
          const patch = build(target);
          if (!patch) return false;
          Object.assign(target, patch);
          return true;
        },
      }, new AbortController().signal);
      requests.push(request);
      return request;
    });
    const due = home.scenarioState?.quietPlanWake?.at;
    if (!due || due <= Date.now()) throw Error('Expected a future appointment');
    await vi.advanceTimersByTimeAsync(due - Date.now() - 1000);
    const committed = vi.fn();
    const unexpected = vi.fn((): never => { throw Error('Unexpected speech or public event during inspection'); });
    const loopErrors = vi.fn();
    let startsDuringSave: number | undefined;
    const paused = vi.fn();
    const turnInGame = () => runSessionLoop({
      pauseLoop: paused,
      loopId: 'mixed-inspection', executionMode: 'single_turn', chatId: game.id, chat: game,
      characters: actors, api: profile, getCurrentChat: () => game, getCurrentMessages: () => [],
      isRunning: () => true, isPaused: () => false, isActiveLoop: () => true,
      onActionCommitted: committed, onSpeakerSelected: unexpected, onMessageChunk: unexpected,
      onDiscardStreamingMessage: vi.fn(), onClearStreamingState: vi.fn(),
      onEngineError: loopErrors, onLoopError: loopErrors, onCommit: unexpected, upsertMessage: unexpected,
      updateCharacter: unexpected, appendEventMessage: unexpected, recordSpeak: unexpected,
      updateChat: async (id, patch) => {
        expect(id).toBe(game.id);
        await vi.advanceTimersByTimeAsync(1000);
        startsDuringSave = requests.length;
        Object.assign(game, patch);
      },
    });
    await turnInGame();
    expect(paused).not.toHaveBeenCalled();
    expect(startsDuringSave).toBe(0);
    expect(privateNightResult(game, actors[0].id)).toBeTruthy();
    expect(privateNightResult(game, actors[1].id)).toBeFalsy();
    expect(privateNightResult(game, 'user')).toBeUndefined();
    const afterInspection = structuredClone(game);
    await turnInGame();
    expect(paused).toHaveBeenCalledTimes(1);
    expect(loopErrors.mock.calls).toEqual([]);
    expect(unexpected).not.toHaveBeenCalled();
    expect(committed).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await Promise.all(requests);
    expect(requests).toHaveLength(1);
    expect(errors).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    const decisions = home.runtimeEventsV2?.filter(e => 'artifactType' in e.payload && e.payload.artifactType === 'life_step') ?? [];
    expect(decisions).toHaveLength(1);
    expect(decisions[0].visibility).toBe('role_private');
    const decision = decisions[0].payload;
    const choice = 'choice' in decision ? decision.choice : undefined;
    expect(['plan', 'skip']).toContain(choice);
    expect(getStoryChoiceGateState(story, [reader]).waiting).toBe(true);
    expect(STUDY_ENGINE.resolveTurnPolicy?.({ conversation: study, characters: actors, messages: [lesson] })?.runChat).toBe(false);
    expect(game).toEqual(afterInspection);
    expect(waiting).toEqual(before);
    return choice;
  } finally {
    scheduler.dispose();
    useMessageStore.setState(state, true);
    vi.useRealTimers();
  }
}
