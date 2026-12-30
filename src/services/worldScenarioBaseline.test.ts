// Characterization before moving scheduling outside individual rooms.
// This exercises the current engines. A chat turn policy alone never grants world execution.
import { describe, expect, it } from 'vitest';
import { createTestCharacter, createTestChat } from '../test/fixtures';
import type { GroupChat } from '../types/chat';
import type { Message } from '../types/message';
import { deriveLoopDecisionFromTurnPolicy, getSessionScenarioResolution } from '../types/sessionEngine';
import { runSessionActionExecutor } from './sessionActionExecutors/sessionActionExecutorRegistry';
import { projectSessionInfoCards } from './sessionInfoProjection';
import { isAutoRunnableSessionAction } from './conversationCapabilities';
import { applyAnalysisRunPolicy } from './analysisRunPolicy';
import { recallScope } from './recallScope';
import { loadSessionEngine } from './sessionEngineLoader';
import { resolveSessionEngine } from './sessionEngineRegistry';
import { privateNightResult } from './sessionScenarios/werewolfScenario';
import { getCurrentSessionPhase } from './sessionStateMachine';

const scenarios = [
  ['open-chat', 'open_chat', 'history'],
  ['story-reader', 'scripted_play', 'story'],
  ['learning-progress', 'classroom', 'study'],
  ['roundtable-review', 'group_discussion', 'off'],
  ['courtroom-deliberation', 'group_discussion', 'off'],
  ['murder-mystery', 'murder_mystery', 'game'],
  ['werewolf-classic', 'werewolf', 'game'],
] as const;

function room(scenarioId: string, mode: GroupChat['mode'], phase: string) {
  const { family, surfaceProfile } = getSessionScenarioResolution(scenarioId);
  return createTestChat({ id: scenarioId, mode, isActive: true, memberIds: ['a','b','c','d'],
    sessionKind: { scenarioId, family, surfaceProfile: surfaceProfile ?? 'text',
      topology: family === 'mystery' || family === 'deduction' ? 'table' : 'group' },
    scenarioState: { phase } });
}

function turn(chat: GroupChat, messages: Message[]) {
  const engine = resolveSessionEngine(chat);
  if (!engine.resolveTurnPolicy) throw Error('This scenario uses the runner fallback');
  return engine.resolveTurnPolicy({ conversation: chat, messages,
    characters: chat.memberIds.filter(id => id !== 'user').map(id => createTestCharacter({ id })) });
}

function line(chat: GroupChat, type: 'user' | 'ai', timestamp: number): Message {
  return { id: String(timestamp), chatId: chat.id, type, senderId: type === 'user' ? 'user' : 'a',
    senderName: type === 'user' ? '我' : '小甲', content: '继续', emotion: 0, isDeleted: false, timestamp };
}

describe('world migration baseline across existing rooms', () => {
  it.each(scenarios)('routes %s consistently in foreground and background', async (id, mode, scope) => {
    const chat = room(id, mode, 'idle');
    expect(resolveSessionEngine(chat).key).toBe(mode);
    expect(await loadSessionEngine(chat)).toBe(resolveSessionEngine(chat));
    expect(recallScope(chat)).toBe(scope);
  });

  it('a visible story choice blocks narration while the same cast can still talk elsewhere', () => {
    const story = room('story-reader', 'scripted_play', 'choice');
    const choice = { ...line(story, 'ai', 1), metadata: { storyChoices: [
      { label: '推门', prompt: '推门进去' }, { label: '等候', prompt: '留在门外' },
    ] } };
    expect(turn(story, [choice]).runChat).toBe(false);
    expect(turn(room('open-chat', 'open_chat', 'free'), []).runChat).toBe(true);
    expect(turn(story, [choice]).runChat).toBe(false);
  });

  it('requires a new learner turn after a teacher response', () => {
    const study = room('learning-progress', 'classroom', 'learning');
    study.memberIds = ['user', 'a'];
    const question = line(study, 'user', 1);
    expect(turn(study, []).runChat).toBe(false);
    expect(turn(study, [question]).runChat).toBe(true);
    expect(turn(study, [question, line(study, 'ai', 2)]).runChat).toBe(false);
  });

  it.each(['roundtable-review', 'courtroom-deliberation'])('only continues %s after new discussion material', id => {
    const chat = room(id, 'group_discussion', id === 'roundtable-review' ? 'roundtable' : 'courtroom');
    const messages = [line(chat, 'ai', 1)];
    const rawDecision = deriveLoopDecisionFromTurnPolicy(turn(chat, messages));
    expect(rawDecision.canRun).toBe(false);
    const result = applyAnalysisRunPolicy({ chat, messages, iterationCount: 2, rawDecision });
    expect(result.trace.latestHasArtifacts).toBe(false);
    expect(result.decision.runChat).toBe(false);
    expect(result.trace.reason).toBe('no_structural_progress');
    const issue = { ...line(chat, 'ai', 2), metadata: { deliberationArtifacts: { issues: [{ text: '原件是否核对？' }] } } };
    const resume = applyAnalysisRunPolicy({ chat, messages: [...messages, issue], iterationCount: 2, rawDecision });
    expect(resume.decision.runChat).toBe(true);
    expect(resume.trace.reason).toBe('structural_continuation');
  });

  it('distinguishes a night turn from permission to speak publicly', () => {
    const chat = room('werewolf-classic', 'werewolf', 'warming');
    chat.worldState = { ...chat.worldState, phase: 'warming' };
    const engine = resolveSessionEngine(chat);
    expect(turn(chat, []).runAction).toBe(true);
    const actions = getCurrentSessionPhase(engine, chat).allowedActions;
    expect(actions).toContain('inspect_player');
    expect(actions).not.toContain('send_message');
  });

  it('loads the mystery engine for legacy rooms without a scenario', async () => {
    const legacy = { mode: 'murder_mystery' } as const;
    expect(resolveSessionEngine(legacy).key).toBe('murder_mystery');
    expect(await loadSessionEngine(legacy)).toBe(resolveSessionEngine(legacy));
  });

  it('limits inspection to the seer at night and keeps the result at that seat', () => {
    const chat = room('werewolf-classic', 'werewolf', 'night');
    const inspect = { type: 'inspect_player', actorId: 'a', targetIds: ['d'] };
    expect(runSessionActionExecutor(chat, { ...inspect, actorId: 'b' })).toBeNull();
    const result = runSessionActionExecutor(chat, inspect);
    expect(result?.runtimeEvents).toEqual([]);
    const after = { ...chat, ...result?.chatPatch };
    expect(privateNightResult(after, 'a')).toContain('狼人');
    for (const viewer of ['b', 'c', 'd', 'user']) expect(privateNightResult(after, viewer)).toBeUndefined();
    expect(runSessionActionExecutor(after, inspect)).toBeNull();
    chat.scenarioState = { phase: 'day_discussion' };
    expect(runSessionActionExecutor(chat, inspect)).toBeNull();
  });

  it.each(['roundtable-review', 'courtroom-deliberation'])('rechecks a question at execution in %s', scenario => {
    const chat = room(scenario, 'group_discussion', 'deliberation');
    const ask = { type: 'question_member', actorId: 'a', targetIds: ['b'], payload: { targetId: 'b', prompt: '依据是什么？' } };
    const result = runSessionActionExecutor(chat, ask);
    expect(result?.runtimeEvents?.[0]?.visibilityScope).toBe('public');
    expect(result?.chatPatch?.runtimeEventsV2?.at(-1)?.targetIds).toEqual(['b']);
    expect(runSessionActionExecutor(chat, { ...ask, actorId: 'outsider' })).toBeNull();
    expect(runSessionActionExecutor(chat, { ...ask, visibility: 'moderator_only' })).toBeNull();
    expect(runSessionActionExecutor(chat, { ...ask, targetIds: ['c'] })).toBeNull();
    expect(runSessionActionExecutor(chat, { ...ask, targetIds: ['b','c'] })).toBeNull();
    expect(runSessionActionExecutor(room('open-chat', 'open_chat', 'idle'), ask)).toBeNull();
    chat.scenarioState = { phase: 'synthesis' };
    expect(runSessionActionExecutor(chat, ask)).toBeNull();
  });

  it('does not treat ordinary messages as searches or bypass a missing action input', async () => {
    const chat = room('murder-mystery', 'murder_mystery', 'investigation');
    chat.scenarioState = { phase: 'investigation', mysteryScript: '未公开的答案', branches: [
      { branchId: 'first', label: '走廊', status: 'available' }, { branchId: 'second', label: '阳台', status: 'locked' },
    ] };
    const engine = resolveSessionEngine(chat);
    const message = await engine.onMessageCommitted({ conversation: chat, characters: [], message: line(chat, 'ai', 1) });
    expect(message.chatPatch.scenarioState).toBeUndefined();
    expect(message.runtimeEvents).toEqual([]);
    const schema = engine.getActionSchema?.({ conversation: chat, participants: engine.buildParticipants(chat) });
    const search = schema?.actions.find(item => item.type === 'search_clue');
    expect(search?.fields?.[0].options).toEqual([{ label: '走廊', value: 'first' }]);
    expect(JSON.stringify([schema, message, projectSessionInfoCards({ chat, chats: [chat] })])).not.toContain('未公开的答案');
    expect(isAutoRunnableSessionAction({ type: 'search_clue', ...search, autoRun: true })).toBe(false);
    const attempt = (clueId: string) => runSessionActionExecutor(chat, { type: 'search_clue', payload: { clueId } });
    expect(attempt('')).toBeNull();
    expect(attempt('second')).toBeNull();
    expect(attempt('unknown')).toBeNull();
    expect(runSessionActionExecutor(chat, { type: 'reconstruct_case', payload: { hypothesis: '提前提交' } })).toBeNull();
    const searchAction = { type: 'search_clue', actorId: 'a', payload: { clueId: 'first' } };
    expect(runSessionActionExecutor(chat, { ...searchAction, actorId: 'outsider' })).toBeNull();
    expect(runSessionActionExecutor(chat, { ...searchAction, payload: { clueId: 'first', actorId: 'b' } })).toBeNull();
    expect(runSessionActionExecutor(chat, { ...searchAction, visibility: 'moderator_only' })).toBeNull();
    const found = runSessionActionExecutor(chat, searchAction);
    expect(found?.runtimeEvents?.[0]?.visibilityScope).toBe('public');
    expect(JSON.stringify(found?.runtimeEvents)).not.toContain('未公开的答案');
    const first = attempt('first');
    Object.assign(chat, first?.chatPatch);
    expect(chat.scenarioState.progress?.[0].value).toBe(1);
    expect(attempt('first')).toBeNull();
    Object.assign(chat, attempt('second')?.chatPatch);
    expect(chat.scenarioState.phase).toBe('reconstruction');
    expect(chat.scenarioState.progress?.[0].value).toBe(2);
    expect(attempt('second')).toBeNull();
    expect(runSessionActionExecutor(chat, { type: 'reconstruct_case', payload: { hypothesis: ' ' } })).toBeNull();
    expect(runSessionActionExecutor(chat, { type: 'reconstruct_case', payload: { hypothesis: '先看时间线' } })).not.toBeNull();
  });

  it('keeps role assignments out of public room cards', () => {
    const chat = room('werewolf-classic', 'werewolf', 'warming');
    chat.scenarioState = { phase: 'warming', werewolfRoleConfig: '未公开的身份对应表' };
    expect(JSON.stringify(projectSessionInfoCards({ chat, chats: [chat] }))).not.toContain('未公开的身份对应表');
  });

  it('keeps clue search in the investigation phase', () => {
    const chat = room('murder-mystery', 'murder_mystery', 'investigation');
    const engine = resolveSessionEngine(chat);
    expect(getCurrentSessionPhase(engine, chat).allowedActions).toContain('search_clue');
    chat.scenarioState = { phase: 'reconstruction' };
    expect(getCurrentSessionPhase(engine, chat).allowedActions).not.toContain('search_clue');
  });
});
