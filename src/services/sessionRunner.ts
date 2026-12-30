import { tryBeginCharacterWork, waitForCharacterWork, isCharacterAvailableForScheduling } from './characterAvailability';
import { v4 as uuid } from 'uuid';
import { allowsQuietPlans, rememberInterest, requestPersonalTime } from './personalActivity';
import type { AICharacter } from '../types/character';
import type { GroupChat, DriverMessageCommitResult } from '../types/chat';
import type { SessionEngineDefinition, SessionGenerationContext, SessionTurnPolicy } from '../types/sessionEngine';
import type { Message } from '../types/message';
import type { APIConfig, AIModelProfile } from '../types/settings';
import type { LocalInterceptionEvent } from './chatEngine';
import { commitGeneratedMessageTurn } from './generatedMessageTurnCommit';
import { createSessionRuntimeContext } from './sessionEngineKernel';
import { getAllowedSessionActions } from './sessionActionBus';
import { resolveSessionFamilyKey } from './sessionEngineKeys';
import { getCurrentSessionPhase } from './sessionStateMachine';
import { getPreferredAIProfile } from '../types/settings';
import { resolveUserInputHold, type UserDraftActivity } from './userInputBuffer';
import { GenerationCancelledError, isGenerationCancelledError } from './generationCancellation';
import { isDeveloperDiagnosticScopeEnabled, logDeveloperDiagnostic } from './developerDiagnostics';
import { isAutoRunnableSessionAction } from './conversationCapabilities';
import { applyAnalysisRunPolicy, buildAnalysisRunPolicyEvent, type SessionLoopDecision } from './analysisRunPolicy';
import { getExplicitReplyTargetIds } from './chatMessageSemantics';
import { resolvePendingReplyContext } from './scheduler';
import { getEffectiveCharacterPresence } from './characterPresence';
import { messagesShareIdentity } from './messageIdentity';

// Keep the external input anchor stable across paging and runtime writes.
// Successful commits explicitly reopen silent members' opportunities below.
type ExternalInputAnchor = NonNullable<SessionLoopContinuation['externalInputAnchor']>;

function latestExternalInput(messages: Message[], previous: ExternalInputAnchor | null = null): ExternalInputAnchor | null {
  const visible = messages.filter((message) => !message.isDeleted && !message.isStreaming
    && (message.type === 'user' || message.type === 'god'));
  const latest = visible.at(-1) || null;
  if (!latest) return previous;
  if (previous && latest.id !== previous.id && latest.timestamp < previous.timestamp) return previous;
  return latest;
}

export function buildNoSendContextKey(chat: GroupChat, messages: Message[], previousExternalInput: ExternalInputAnchor | null = null) {
  const branchName = chat.messageBranchState?.activeBranchName || 'main';
  const input = latestExternalInput(messages, previousExternalInput);
  return JSON.stringify({
    branch: branchName,
    input: input ? [input.id, input.type, input.senderId, input.content,
      input.addressedTargetIds, input.replyDebtTargetIds, input.metadata?.withdrawal] : null,
    room: [chat.topic, chat.runtimeSeed],
    personal: allowsQuietPlans(chat) || undefined,
  });
}

function isAutonomousConversation(chat: GroupChat) {
  return chat.type === 'group' && chat.sessionKind?.scenarioId !== 'story-reader'
    && resolveSessionFamilyKey(chat) === 'conversation';
}

function refreshMemberOpportunityState(
  chat: GroupChat,
  characters: AICharacter[],
  consumedSpeakerIds: Set<string>,
  consumedReplyDebtSpeakerIds: Set<string>,
  presenceByMemberId: Map<string, string>,
) {
  const memberIds = new Set(chat.memberIds);
  for (const memberId of presenceByMemberId.keys()) {
    if (!memberIds.has(memberId)) {
      presenceByMemberId.delete(memberId);
      consumedSpeakerIds.delete(memberId);
      consumedReplyDebtSpeakerIds.delete(memberId);
    }
  }

  for (const character of characters) {
    if (!memberIds.has(character.id)) continue;
    const status = getEffectiveCharacterPresence(character).status;
    if (presenceByMemberId.get(character.id) === 'away' && status === 'online') {
      consumedSpeakerIds.delete(character.id);
      consumedReplyDebtSpeakerIds.delete(character.id);
    }
    presenceByMemberId.set(character.id, status);
  }
}

export function shouldPauseSettledConversation(runStart: GroupChat, after: GroupChat, characters: AICharacter[], messages: Message[]) {
  const settledAt = after.worldState.conversationContinuity?.settledAt;
  return after.type === 'group' && resolveSessionFamilyKey(after) === 'conversation'
    && Boolean(settledAt && settledAt !== runStart.worldState.conversationContinuity?.settledAt)
    && after.worldState.conversationContinuity?.settledScope === 'room'
    && Boolean(after.worldState.conversationContinuity?.settledEvidenceText)
    && !resolvePendingReplyContext(characters, messages, after);
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type SessionLoopPhase = 'starting' | 'paused' | 'waiting_commit' | 'selecting' | 'running_round' | 'sleeping' | 'error_sleeping';

const activeSessionLoops = new Map<string, {
  chatId: string;
  startedAt: number;
  updatedAt: number;
  iterationCount: number;
  phase: SessionLoopPhase;
}>();

function markSessionLoop(loopId: string, patch: Partial<Omit<NonNullable<ReturnType<typeof activeSessionLoops.get>>, 'chatId' | 'startedAt'>>) {
  const current = activeSessionLoops.get(loopId);
  if (!current) return;
  activeSessionLoops.set(loopId, {
    ...current,
    ...patch,
    updatedAt: Date.now(),
  });
}

export function getSessionLoopDebugState() {
  const now = Date.now();
  const loops = Array.from(activeSessionLoops.entries()).map(([loopId, item]) => ({
    loopId,
    chatId: item.chatId,
    ageMs: now - item.startedAt,
    idleMs: now - item.updatedAt,
    iterationCount: item.iterationCount,
    phase: item.phase,
  }));
  return {
    count: loops.length,
    loops,
  };
}

function buildEngineGenerationContext(chat: GroupChat, characters: AICharacter[], messages: Message[]): SessionGenerationContext {
  return {
    conversation: chat,
    characters,
    messages,
  };
}

type SessionEngineResolver = (chat: Pick<GroupChat, 'mode' | 'sessionKind'>) => SessionEngineDefinition | Promise<SessionEngineDefinition>;

async function defaultResolveSessionEngine(chat: Pick<GroupChat, 'mode' | 'sessionKind'>) {
  const { loadSessionEngine } = await import('./sessionEngineLoader');
  return loadSessionEngine(chat);
}

async function getSessionEngine(chat: Pick<GroupChat, 'mode' | 'sessionKind'>, resolver?: SessionEngineResolver) {
  return resolver ? await resolver(chat) : await defaultResolveSessionEngine(chat);
}

function createFallbackTurnPolicy(engine: SessionEngineDefinition, chat: GroupChat) {
  const context = createSessionRuntimeContext(engine, chat);
  const phase = getCurrentSessionPhase(engine, chat);
  const actions = getAllowedSessionActions(engine, context);
  const canSpeak = phase.allowedActions.includes('send_message')
    || phase.allowedActions.includes('speak')
    || phase.allowedActions.includes('all')
    || actions.some((action) => action.type === 'send_message' || action.type === 'speak');
  const canAct = actions.some((action) => action.type !== 'send_message' && action.type !== 'speak');
  const family = resolveSessionFamilyKey(chat);
  if (family === 'interview') return { runChat: canSpeak, runAction: canAct, interleaveAction: canAct };
  if (family === 'deduction' || family === 'mystery') return { runChat: canSpeak, runAction: canAct, interleaveAction: true };
  if (family === 'board_game') return { runChat: canSpeak, runAction: true, interleaveAction: true };
  if (family === 'study' || family === 'analysis' || family === 'agent' || family === 'simulation') {
    return { runChat: canSpeak, runAction: canAct, interleaveAction: canAct };
  }
  return { runChat: canSpeak, runAction: canAct, interleaveAction: canSpeak && canAct };
}

function deriveLoopDecision(policy: SessionTurnPolicy): SessionLoopDecision {
  return {
    canRun: Boolean(policy.runChat || policy.runAction),
    runAction: Boolean(policy.runAction),
    runChat: Boolean(policy.runChat),
    actionFirst: Boolean(policy.interleaveAction && policy.runAction),
  };
}

function getFallbackActionChance(chat: Pick<GroupChat, 'sessionKind' | 'type' | 'mode'>) {
  const family = resolveSessionFamilyKey(chat);
  if (family === 'board_game') return 0.22;
  if (family === 'interview') return 1;
  if (family === 'deduction' || family === 'mystery') return 0.16;
  if (family === 'study') return 0.12;
  if (family === 'analysis' || family === 'simulation') return 0.1;
  if (family === 'agent') return 0.2;
  return 0.08;
}

function resolveEngineTurnPolicy(engine: SessionEngineDefinition, chat: GroupChat, characters: AICharacter[], messages: Message[]) {
  const context = buildEngineGenerationContext(chat, characters, messages);
  return engine.resolveTurnPolicy?.(context) || createFallbackTurnPolicy(engine, chat);
}

function resolveEngineLoopDecision(engine: SessionEngineDefinition, chat: GroupChat, characters: AICharacter[], messages: Message[]) {
  const policy = resolveEngineTurnPolicy(engine, chat, characters, messages);
  return deriveLoopDecision(policy);
}

async function maybeRunNonChatAction(
  engine: SessionEngineDefinition,
  chat: GroupChat,
  updateChat: (id: string, patch: Partial<GroupChat>) => Promise<void>,
  appendEventMessage: (chatId: string, payload: DriverMessageCommitResult['runtimeEvents'][number]) => Promise<void>,
  random: () => number = Math.random,
) {
  const context = createSessionRuntimeContext(engine, chat);
  const actionSchema = engine.getActionSchema?.({ conversation: chat, participants: context.participants }) || null;
  const phase = getCurrentSessionPhase(engine, chat);
  const nonChatAction = actionSchema?.actions.find(action => action.type !== 'send_message' && action.type !== 'speak'
    && (phase.allowedActions.includes('all') || phase.allowedActions.includes(action.type))
    && isAutoRunnableSessionAction(action)) || null;
  if (!nonChatAction) return false;

  const actionChance = getFallbackActionChance(chat);
  if (random() > actionChance) return false;

  const { runSessionActionExecutor } = await import('./sessionActionExecutors/sessionActionExecutorRegistry');
  const result = runSessionActionExecutor(chat, nonChatAction);
  if (!result) return false;
  if (result.chatPatch) await updateChat(chat.id, result.chatPatch);
  for (const event of result.runtimeEvents || []) {
    await appendEventMessage(chat.id, event);
  }
  return true;
}

function getLoopWaitTime(chat: GroupChat, random: () => number = Math.random) {
  return (900 / (chat.speed || 1)) + random() * 600;
}

function getLoopErrorWaitTime() {
  return 5000;
}

function formatErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error || '未知错误');
}

function buildRuntimeErrorEvent(error: unknown, title: string): DriverMessageCommitResult['runtimeEvents'][number] {
  return {
    eventType: 'runtime_error',
    title,
    summary: formatErrorMessage(error),
    eventClass: 'phase',
    visibilityScope: 'public',
    channelId: 'public',
  };
}

async function appendRecoverableRuntimeError(params: {
  chatId: string;
  error: unknown;
  title: string;
  sourceMessageId?: string;
  appendEventMessage: (chatId: string, payload: DriverMessageCommitResult['runtimeEvents'][number], sourceMessageId?: string) => Promise<void>;
  onLoopError: (error: unknown) => void;
}) {
  try {
    await params.appendEventMessage(params.chatId, buildRuntimeErrorEvent(params.error, params.title), params.sourceMessageId);
  } catch (appendError) {
    params.onLoopError(appendError);
  }
}

function shouldContinueLoop(params: { isRunning: () => boolean }) {
  return params.isRunning();
}

function isActiveLoop(params: { isActiveLoop: (loopId: string) => boolean; loopId: string }) {
  return params.isActiveLoop(params.loopId);
}

function getSessionMessages(getCurrentMessages: () => Message[]) {
  return getCurrentMessages();
}

export interface SessionLoopContinuation {
  noSendContextKey: string | null;
  externalInputAnchor: Pick<Message, 'id' | 'timestamp' | 'type' | 'senderId' | 'content' | 'addressedTargetIds' | 'replyDebtTargetIds' | 'metadata'> | null;
  anchorBranchName: string | undefined;
  consumedSpeakerIds: string[];
  consumedReplyDebtSpeakerIds: string[];
  presenceByMemberId: Array<[string, string]>;
}

function nowMs() {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function shouldWaitAfterSessionTick() {
  return true;
}

function resolveCommitApiConfig(api: APIConfig | AIModelProfile[]): APIConfig {
  if (!Array.isArray(api)) return api;
  const profile = getPreferredAIProfile(api, 'text') || api.find((item) => (item.type || 'text') === 'text') || api[0];
  return {
    provider: profile.provider,
    apiKey: profile.apiKey,
    baseUrl: profile.baseUrl,
    model: profile.model,
  };
}

export async function runSessionLoop(params: {
  loopId: string;
  executionMode?: 'continuous' | 'single_turn';
  manualStart?: boolean;
  replyToUserMessageId?: string;
  groupTurnTaskId?: string;
  onCommittedMessage?: (message: Message) => void;
  onActionCommitted?: () => void;
  continuation?: SessionLoopContinuation;
  onContinuation?: (continuation: SessionLoopContinuation) => void | Promise<void>;
  chatId: string;
  chat: GroupChat;
  characters: AICharacter[];
  api: APIConfig | AIModelProfile[];
  getCurrentMessages: () => Message[];
  getUserDraftActivity?: () => UserDraftActivity | null;
  getStreamingMessage?: () => Message | null;
  getDisplayedStreamingMessage?: () => Message | null;
  getCurrentChat?: () => GroupChat | undefined;
  getKnownConversations?: () => GroupChat[];
  getCurrentCharacters?: () => AICharacter[];
  ensureCharacterDetail?: (characterId: string) => Promise<AICharacter | null>;
  isRunning: () => boolean;
  isPaused: () => boolean;
  isActiveLoop: (loopId: string) => boolean;
  onSpeakerSelected: (characterId: string, speaker?: AICharacter) => void;
  onCommitSettled?: () => boolean;
  onCommitStarted?: () => void;
  onCommitFinished?: () => void;
  pauseLoop?: (cause?: 'settled') => void;
  onTurnWorkStarted?: () => void;
  onTurnWorkFinished?: () => void;
  onIdle?: (reason: string) => void;
  onQuiet?: () => void;
  onNoSendDecision?: () => void;
  onWaitingForInput?: (reason: 'all_passed' | 'no_listener' | 'input_hold') => void;
  onMessageChunk: (content: string) => void;
  onStreamingComplete?: () => void;
  onMessageDisplayAnomaly?: (message: string) => void;
  onDiscardStreamingMessage: () => void;
  onLocalInterception?: (event: LocalInterceptionEvent) => void | Promise<void>;
  onClearStreamingState: () => void;
  onEngineError: (error: Error) => void;
  onLoopError: (error: unknown) => void;
  onCommit: (args: {
    conversation: GroupChat;
    characters: AICharacter[];
    message: Pick<Message, 'content' | 'type' | 'senderId' | 'metadata'> & { interactionHint?: import('../types/runtimeEvent').InteractionEventPayload | null };
    previousAiMessage: Pick<Message, 'senderId'> | null;
    recentMessages?: Message[];
    apiConfig?: APIConfig;
  }) => DriverMessageCommitResult | Promise<DriverMessageCommitResult>;
  upsertMessage: (message: Message) => void;
  updateCharacter: (id: string, patch: Partial<AICharacter>) => Promise<void>;
  updateCharacters?: (patches: Array<{ id: string; patch: Partial<AICharacter> }>) => Promise<void>;
  appendEventMessage: (chatId: string, payload: DriverMessageCommitResult['runtimeEvents'][number]) => Promise<void>;
  appendEventMessages?: (chatId: string, payloads: DriverMessageCommitResult['runtimeEvents'], sourceMessageId?: string) => Promise<void>;
  updateChat: (id: string, patch: Partial<GroupChat>) => Promise<void>;
  applyChatRuntimeDelta?: (id: string, delta: NonNullable<DriverMessageCommitResult['chatRuntimeDelta']>, patch?: Partial<GroupChat>) => Promise<void>;
  recordSpeak: (characterId: string) => void;
  getCooldownMap?: () => Record<string, number>;
  resolveSessionEngine?: SessionEngineResolver;
  random?: () => number;
  signal?: AbortSignal;
}) {
  const random = params.random || Math.random;
  let conversationRunStart: GroupChat | null = null;
  let noSendContextKey: string | null = params.continuation?.noSendContextKey ?? null;
  let externalInputAnchor: ExternalInputAnchor | null = params.continuation?.externalInputAnchor ?? null;
  let anchorBranchName = (params.continuation?.anchorBranchName ?? params.chat.messageBranchState?.activeBranchName) || 'main';
  const getAutonomousContextKey = (chat: GroupChat, messages: Message[]) => {
    const branchName = chat.messageBranchState?.activeBranchName || 'main';
    if (branchName !== anchorBranchName) externalInputAnchor = null;
    anchorBranchName = branchName;
    externalInputAnchor = latestExternalInput(messages, externalInputAnchor);
    return buildNoSendContextKey(chat, messages, externalInputAnchor);
  };
  const consumedSpeakerIds = new Set(params.continuation?.consumedSpeakerIds || []);
  const consumedReplyDebtSpeakerIds = new Set(params.continuation?.consumedReplyDebtSpeakerIds || []);
  const presenceByMemberId = new Map(params.continuation?.presenceByMemberId || []);
  const saveContinuation = async () => {
    await params.onContinuation?.({
      noSendContextKey,
      externalInputAnchor: externalInputAnchor ? {
        id: externalInputAnchor.id,
        timestamp: externalInputAnchor.timestamp,
        type: externalInputAnchor.type,
        senderId: externalInputAnchor.senderId,
        content: externalInputAnchor.content,
        addressedTargetIds: externalInputAnchor.addressedTargetIds,
        replyDebtTargetIds: externalInputAnchor.replyDebtTargetIds,
        metadata: externalInputAnchor.metadata?.withdrawal ? { withdrawal: externalInputAnchor.metadata.withdrawal } : undefined,
      } : null,
      anchorBranchName,
      consumedSpeakerIds: [...consumedSpeakerIds],
      consumedReplyDebtSpeakerIds: [...consumedReplyDebtSpeakerIds],
      presenceByMemberId: [...presenceByMemberId],
    });
  };
  activeSessionLoops.set(params.loopId, {
    chatId: params.chatId,
    startedAt: Date.now(),
    updatedAt: Date.now(),
    iterationCount: 0,
    phase: 'starting',
  });
  try {
    while (shouldContinueLoop(params)) {
      if (params.signal?.aborted) return;
      if (!isActiveLoop(params)) return;
      if (params.isPaused()) {
        if (params.executionMode === 'single_turn') return;
        conversationRunStart = null;
        markSessionLoop(params.loopId, { phase: 'paused' });
        await sleep(120);
        continue;
      }
      if (params.onCommitSettled && !params.onCommitSettled()) {
        if (params.executionMode === 'single_turn') return;
        markSessionLoop(params.loopId, { phase: 'waiting_commit' });
        await sleep(80);
        continue;
      }

      if (consumedSpeakerIds.size) {
        const waitingChat = params.getCurrentChat?.() || params.chat;
        const waitingCharacters = params.getCurrentCharacters?.() || params.characters;
        const waitingMessages = params.getCurrentMessages();
        if (isAutonomousConversation(waitingChat)) {
          refreshMemberOpportunityState(waitingChat, waitingCharacters, consumedSpeakerIds, consumedReplyDebtSpeakerIds, presenceByMemberId);
          const waitingMembers = waitingCharacters.filter((character) => waitingChat.memberIds.includes(character.id));
          const pendingReply = resolvePendingReplyContext(waitingMembers, waitingMessages, waitingChat);
          const hasPendingReply = Boolean(pendingReply?.targetIds.some((id) => !consumedReplyDebtSpeakerIds.has(id)));
          const available = waitingMembers.filter(character =>
            getEffectiveCharacterPresence(character).status !== 'away' && !consumedSpeakerIds.has(character.id));
          const lastTurn = waitingMessages.findLast(m => !m.isDeleted && !m.metadata?.withdrawal?.withdrawn
            && (m.type === 'ai' || m.type === 'user'));
          const alone = allowsQuietPlans(waitingChat) && available.length === 1
            && lastTurn?.type === 'ai' && lastTurn.senderId === available[0].id;
          if (getAutonomousContextKey(waitingChat, waitingMessages) === noSendContextKey
            && !hasPendingReply && (!available.length || alone)) {
            console.info('[chat-run:waiting-input]', alone ? '暂无其他成员参与，群聊已安静。' : '当前可发言角色均已离开或跳过。');
            // The next explicit start opens a fresh conversation. Within the
            // current run, each single-turn handoff still preserves departures.
            if (allowsQuietPlans(waitingChat)) {
              consumedSpeakerIds.clear();
              consumedReplyDebtSpeakerIds.clear();
            }
            await saveContinuation();
            params.onWaitingForInput?.(alone ? 'no_listener' : 'all_passed');
            return;
          }
        }
      }

      try {
      const turnStartedAt = nowMs();
      let roundStreamingMessage: Message | null = null;
      let turnWorkActive = true;
      params.onTurnWorkStarted?.();
      try {
        const nextIterationCount = (activeSessionLoops.get(params.loopId)?.iterationCount || 0) + 1;
        markSessionLoop(params.loopId, {
          phase: 'selecting',
          iterationCount: nextIterationCount,
        });
      const currentMessages = getSessionMessages(params.getCurrentMessages);
      const currentChat = params.getCurrentChat?.() || params.chat;
      conversationRunStart ??= currentChat;
      const currentCharacters = params.getCurrentCharacters?.() || params.characters;
      const inputHold = resolveUserInputHold({
        messages: currentMessages,
        draft: params.getUserDraftActivity?.() || null,
      });
      if (inputHold.shouldHold) {
        logDeveloperDiagnostic('chat-run:input-hold', {
          chatId: params.chatId,
          loopId: params.loopId,
          reason: inputHold.reason,
          delayMs: inputHold.delayMs,
          elapsedMs: Number((nowMs() - turnStartedAt).toFixed(2)),
        }, 'info', 'chat-run');
        turnWorkActive = false;
        params.onTurnWorkFinished?.();
        if (params.executionMode === 'single_turn') {
          params.onWaitingForInput?.('input_hold');
          return;
        }
        markSessionLoop(params.loopId, { phase: 'sleeping' });
        await new Promise((resolve) => setTimeout(resolve, inputHold.delayMs));
        continue;
      }
      if (currentChat.memberIds.length && currentCharacters.length === 0) {
        turnWorkActive = false;
        params.onTurnWorkFinished?.();
        params.onLoopError(new Error('No active character records available for this chat loop'));
        if (params.executionMode === 'single_turn') return;
        await new Promise((resolve) => setTimeout(resolve, getLoopErrorWaitTime()));
        continue;
      }

      const loopCharacters = currentCharacters.filter((character) => currentChat.memberIds.includes(character.id));
      if (currentChat.memberIds.length && loopCharacters.length === 0) {
        turnWorkActive = false;
        params.onTurnWorkFinished?.();
        params.onLoopError(new Error('All selected members are missing from the active character set'));
        if (params.executionMode === 'single_turn') return;
        await new Promise((resolve) => setTimeout(resolve, getLoopErrorWaitTime()));
        continue;
      }

      const members = loopCharacters.length ? loopCharacters : currentCharacters;
      const effectiveCharacters = currentChat.sessionKind?.scenarioId === 'werewolf-classic'
        ? members.filter(member => member.id !== currentChat.scenarioState?.eliminatedActorId) : members;
      if (!effectiveCharacters.length && members.length) {
        params.onIdle?.('当前没有可行动的角色');
        params.pauseLoop?.();
        return;
      }
      const roundContextKey = getAutonomousContextKey(currentChat, currentMessages);
      const reservePersonalTime = async (speakerId: string, days: number, afterSend: boolean) => {
        if (!isActiveLoop(params) || params.signal?.aborted || currentChat.scenarioState?.allowQuietPlans !== 'follow') return;
        const room = params.getCurrentChat ? params.getCurrentChat() : currentChat;
        if (!room || room.id !== currentChat.id || (!afterSend && room.lastMessageAt !== currentChat.lastMessageAt)
          || getAutonomousContextKey(room, params.getCurrentMessages()) !== roundContextKey) return;
        const patch = requestPersonalTime(room, speakerId, days, Date.now(), uuid());
        if (patch) await params.updateChat(room.id, patch);
      };
      if (roundContextKey !== noSendContextKey) {
        consumedSpeakerIds.clear();
        consumedReplyDebtSpeakerIds.clear();
        noSendContextKey = roundContextKey;
      }
      if (isAutonomousConversation(currentChat)) {
        refreshMemberOpportunityState(currentChat, effectiveCharacters, consumedSpeakerIds, consumedReplyDebtSpeakerIds, presenceByMemberId);
      }
      const engine = await getSessionEngine(currentChat, params.resolveSessionEngine);
      const generationContext = buildEngineGenerationContext(currentChat, effectiveCharacters, currentMessages);
      const rawLoopDecision = resolveEngineLoopDecision(engine, currentChat, effectiveCharacters, currentMessages);
      const analysisRunPolicy = applyAnalysisRunPolicy({
        chat: currentChat,
        messages: currentMessages,
        iterationCount: nextIterationCount,
        rawDecision: rawLoopDecision,
        manualStart: params.manualStart ?? params.executionMode !== 'single_turn',
      });
      const loopDecision = analysisRunPolicy.decision;
      logDeveloperDiagnostic('chat-run:turn-selected', {
        chatId: params.chatId,
        loopId: params.loopId,
        messageCount: currentMessages.length,
        characterCount: effectiveCharacters.length,
        phase: currentChat.scenarioState?.phase || null,
        loopDecision,
        rawLoopDecision,
        analysisRunPolicy: analysisRunPolicy.trace,
        elapsedMs: Number((nowMs() - turnStartedAt).toFixed(2)),
      }, 'debug', 'chat-run');
      if (!loopDecision.canRun || !loopDecision.runChat) {
        console.warn('[chat-run:turn-blocked-reason]', JSON.stringify({
          chatId: params.chatId,
          canRun: loopDecision.canRun,
          runChat: loopDecision.runChat,
          actionFirst: loopDecision.actionFirst,
          rawRunChat: rawLoopDecision.runChat,
          rawRunAction: rawLoopDecision.runAction,
          latestType: currentMessages.at(-1)?.type || null,
          latestSenderId: currentMessages.at(-1)?.senderId || null,
          phase: currentChat.scenarioState?.phase || null,
        }));
        logDeveloperDiagnostic('chat-run:turn-blocked', {
          chatId: params.chatId,
          loopId: params.loopId,
          messageCount: currentMessages.length,
          latestMessage: currentMessages.at(-1) ? {
            type: currentMessages.at(-1)?.type,
            senderId: currentMessages.at(-1)?.senderId,
          } : null,
          canRun: loopDecision.canRun,
          runChat: loopDecision.runChat,
          actionFirst: loopDecision.actionFirst,
          rawRunChat: rawLoopDecision.runChat,
          rawRunAction: rawLoopDecision.runAction,
          analysisStopReason: analysisRunPolicy.trace?.reason || null,
          rawDecision: rawLoopDecision,
          loopDecision,
          phase: currentChat.scenarioState?.phase || null,
        }, 'warn', 'chat-run');
      }

      if (loopDecision.runAction && !loopDecision.runChat && currentChat.sessionKind?.scenarioId === 'werewolf-classic') {
        const { chooseNightAction } = await import('./sessionScenarios/nightChoice');
        const current = () => isActiveLoop(params) && params.isRunning() && !params.isPaused()
          ? (params.getCurrentChat ? params.getCurrentChat() : currentChat) : undefined;
        if (!current()) return;
        const action = await chooseNightAction(currentChat, effectiveCharacters, resolveCommitApiConfig(params.api), current, params.signal);
        if (action?.chatPatch && current()) {
          await params.updateChat(currentChat.id, action.chatPatch);
          for (const event of action.runtimeEvents || []) await params.appendEventMessage(currentChat.id, event);
          params.onActionCommitted?.();
          turnWorkActive = false;
          params.onTurnWorkFinished?.();
          await saveContinuation();
          if (params.executionMode === 'single_turn') return;
          continue;
        }
      }

      if (loopDecision.canRun && loopDecision.actionFirst) {
        const handled = await maybeRunNonChatAction(engine, currentChat, params.updateChat, params.appendEventMessage, random);
        if (handled) {
          params.onActionCommitted?.();
          turnWorkActive = false;
          params.onTurnWorkFinished?.();
          await saveContinuation();
          if (params.executionMode === 'single_turn') return;
          if (params.isRunning() && !params.isPaused() && shouldWaitAfterSessionTick()) {
            await new Promise((resolve) => setTimeout(resolve, getLoopWaitTime(currentChat, random)));
          }
          continue;
        }
      }

      if (!loopDecision.canRun) {
        turnWorkActive = false;
        params.onTurnWorkFinished?.();
        const analysisStopEvent = buildAnalysisRunPolicyEvent(analysisRunPolicy.trace);
        if (analysisStopEvent) await params.appendEventMessage(params.chatId, analysisStopEvent);
        const sessionFamily = resolveSessionFamilyKey(currentChat);
        if (sessionFamily !== 'analysis' && sessionFamily !== 'study') params.onIdle?.('当前阶段没有需要自动执行的回合');
        params.pauseLoop?.();
        if (params.executionMode === 'single_turn') return;
        await new Promise((resolve) => setTimeout(resolve, getLoopWaitTime(currentChat, random)));
        continue;
      }

      if (!loopDecision.runChat) {
        turnWorkActive = false;
        params.onTurnWorkFinished?.();
        const analysisStopEvent = buildAnalysisRunPolicyEvent(analysisRunPolicy.trace);
        if (analysisStopEvent) await params.appendEventMessage(params.chatId, analysisStopEvent);
        const sessionFamily = resolveSessionFamilyKey(currentChat);
        if (sessionFamily !== 'analysis' && sessionFamily !== 'study') params.onIdle?.('当前阶段没有需要自动发言的角色');
        params.pauseLoop?.();
        if (params.executionMode === 'single_turn') return;
        await new Promise((resolve) => setTimeout(resolve, getLoopWaitTime(currentChat, random)));
        continue;
      }

      markSessionLoop(params.loopId, { phase: 'running_round' });
      logDeveloperDiagnostic('chat-run:request-dispatch', {
        chatId: params.chatId,
        loopId: params.loopId,
        messageCount: currentMessages.length,
        characterCount: effectiveCharacters.length,
        speakerIds: effectiveCharacters.map((character) => character.id),
      }, 'info', 'chat-run');
      const roundStartedAt = nowMs();
      logDeveloperDiagnostic('chat-run:round-start', {
        chatId: params.chatId,
        loopId: params.loopId,
        messageCount: currentMessages.length,
        characterCount: effectiveCharacters.length,
        elapsedMs: Number((roundStartedAt - turnStartedAt).toFixed(2)),
      }, 'info', 'chat-run');
      const pendingReplyTargetIdsForRound = new Set(
        (isAutonomousConversation(currentChat)
          ? resolvePendingReplyContext(effectiveCharacters, currentMessages, currentChat)?.targetIds
          : []) || [],
      );
      let firstChunkLogged = false;
      let previewContentLength = 0;
      const reportDiscardedPreview = (reason: 'output_retry' | 'speaker_reselected' | 'idle_after_preview'
        | 'quiet_after_preview' | 'no_send_after_preview' | 'generation_failed', error?: Error, detail?: string) => {
        if (!previewContentLength) return;
        console.warn('[chat-run:stream-preview-discarded]', {
          chatId: params.chatId,
          loopId: params.loopId,
          speakerId: roundStreamingMessage?.senderId || null,
          previewContentLength,
          reason,
          detail: detail || null,
          errorName: error?.name || null,
          errorMessage: error?.message || null,
          protocolReason: error instanceof Error && 'protocolReason' in error ? error.protocolReason : null,
        });
        previewContentLength = 0;
        // Terminal generation failures already notify through onEngineError.
        if (reason !== 'generation_failed') {
          const explanations = {
            output_retry: '刚才显示的回复未通过格式检查，正在重新生成。',
            speaker_reselected: '本轮重新选择了发言角色，上一段预览未发送。',
            idle_after_preview: '房间已进入等待状态，但生成过程中出现了文字预览，这段文字未发送。',
            quiet_after_preview: '本轮最终返回静默结果，与已显示的文字不一致，这段预览未发送。',
            no_send_after_preview: '角色最终选择了不发言，与已显示的文字不一致，这段预览未发送。',
          };
          params.onMessageDisplayAnomaly?.(explanations[reason]);
        }
      };
      const { runOneRound } = await import('./chatEngine');
      const reading = currentChat.sessionKind?.scenarioId === 'roundtable-review'
        ? (await import('./roundtableReading')).currentReading(currentChat) : undefined;
      const signal = reading ? params.signal ? AbortSignal.any([params.signal, reading.signal]) : reading.signal : params.signal;
      let releaseSpeaker: (() => void) | undefined;
      // Selection may rotate after an empty reply. Never hold two people or
      // reserve someone merely because the room is waiting for input.
      const prepareSpeaker = async (id: string) => {
        releaseSpeaker?.();
        releaseSpeaker = undefined;
        if (currentChat.memberIds.includes(id)) {
          releaseSpeaker = tryBeginCharacterWork(id);
          while (!releaseSpeaker) {
            await waitForCharacterWork(id, signal);
            const room = params.getCurrentChat ? params.getCurrentChat() : currentChat;
            const actor = (params.getCurrentCharacters?.() ?? currentCharacters).find(person => person.id === id);
            if (signal?.aborted || !isActiveLoop(params) || !params.isRunning() || params.isPaused()
              || !room || room.deletedAt != null || room.id !== currentChat.id || !room.memberIds.includes(id)
              || room.updatedAt !== currentChat.updatedAt || room.isActive !== currentChat.isActive
              || getAutonomousContextKey(room, params.getCurrentMessages()) !== roundContextKey
              || !actor || actor.deletedAt != null || !isCharacterAvailableForScheduling(actor)) {
              throw new GenerationCancelledError();
            }
            releaseSpeaker = tryBeginCharacterWork(id);
          }
        }
        return params.ensureCharacterDetail?.(id);
      };
      await runOneRound(
        currentChat,
        effectiveCharacters,
        currentMessages,
        params.api,
        {
          onSpeakerSelected: (charId, speaker) => {
            if (!isActiveLoop(params)) return;
            reportDiscardedPreview('speaker_reselected');
            logDeveloperDiagnostic('chat-run:speaker-selected', {
              chatId: params.chatId,
              loopId: params.loopId,
              speakerId: charId,
              speakerName: speaker?.name || null,
              elapsedMs: Number((nowMs() - roundStartedAt).toFixed(2)),
            }, 'debug', 'chat-run');
            params.onSpeakerSelected(charId, speaker);
            roundStreamingMessage = params.getStreamingMessage?.() || null;
          },
          ensureSpeakerDetail: prepareSpeaker,
          onMessageChunk: (content) => {
            if (!isActiveLoop(params)) return;
            if (!content) reportDiscardedPreview('output_retry');
            if (content.trim()) previewContentLength = content.length;
            if (!firstChunkLogged) {
              firstChunkLogged = true;
              logDeveloperDiagnostic('chat-run:first-chunk', {
                chatId: params.chatId,
                loopId: params.loopId,
                speakerId: roundStreamingMessage?.senderId || null,
                contentLength: content.length,
                elapsedMs: Number((nowMs() - roundStartedAt).toFixed(2)),
              }, 'info', 'chat-run');
            }
            params.onMessageChunk(content);
          },
          onLocalInterception: async (event) => {
            if (!isActiveLoop(params)) return;
            await params.onLocalInterception?.(event);
          },
          onIdle: (reason) => {
            if (!isActiveLoop(params)) return;
            reportDiscardedPreview('idle_after_preview', undefined, reason);
            params.onIdle?.(reason);
          },
          onQuiet: () => {
            if (!isActiveLoop(params)) return;
            reportDiscardedPreview('quiet_after_preview');
            params.onQuiet?.();
          },
          onNoSend: async ({ speakerId, privateTimeDays }) => {
            if (!isActiveLoop(params) || params.signal?.aborted) return;
            params.onNoSendDecision?.();
            const speakerName = effectiveCharacters.find((character) => character.id === speakerId)?.name || '未命名角色';
            console.info('[chat-run:no-send]', { speakerName, delivery: 'no_send' });
            reportDiscardedPreview('no_send_after_preview');
            const latestChat = params.getCurrentChat?.() || currentChat;
            const latestKey = getAutonomousContextKey(latestChat, params.getCurrentMessages());
            if (latestKey === roundContextKey && isAutonomousConversation(latestChat)) consumedSpeakerIds.add(speakerId);
            if (latestKey === roundContextKey && isAutonomousConversation(latestChat)
              && pendingReplyTargetIdsForRound.has(speakerId)) consumedReplyDebtSpeakerIds.add(speakerId);
            logDeveloperDiagnostic('chat-run:no-send', {
              chatId: params.chatId, loopId: params.loopId, speakerId,
              contextChanged: latestKey !== roundContextKey,
              consumedSpeakerCount: consumedSpeakerIds.size,
            }, 'info', 'chat-run');
            params.onDiscardStreamingMessage();
            if (privateTimeDays) await reservePersonalTime(speakerId, privateTimeDays, false);
          },
          onMessageComplete: async (message) => {
            if (reading && !reading.current()) throw new GenerationCancelledError();
            if (!isActiveLoop(params)) return;
            logDeveloperDiagnostic('chat-run:message-complete', {
              chatId: params.chatId,
              loopId: params.loopId,
              speakerId: message.senderId,
              contentLength: message.content.length,
              elapsedMs: Number((nowMs() - roundStartedAt).toFixed(2)),
            }, 'info', 'chat-run');
            // From here the commit pipeline owns the visual reveal. Leaving
            // the model-stream timer alive lets it overwrite later bubbles.
            params.onStreamingComplete?.();
            params.onCommitStarted?.();
            const commitStartedAt = nowMs();
            const previewMessage = roundStreamingMessage;
            const hadVisiblePreview = Boolean(previewMessage && params.getCurrentMessages()
              .some((item) => messagesShareIdentity(item, previewMessage)));
            try {
              const committedTurn = await commitGeneratedMessageTurn({
                api: resolveCommitApiConfig(params.api),
                chatId: params.chatId,
                chat: currentChat,
                characters: currentCharacters,
                message: params.replyToUserMessageId || params.groupTurnTaskId
                  ? { ...message, metadata: { ...message.metadata,
                    ...(params.replyToUserMessageId ? { directReplyToUserMessageId: params.replyToUserMessageId } : {}),
                    ...(params.groupTurnTaskId ? { groupTurnTaskId: params.groupTurnTaskId } : {}),
                  } }
                  : message,
                streamingMessage: params.getDisplayedStreamingMessage?.() || roundStreamingMessage || params.getStreamingMessage?.() || null,
                currentMessages: params.getCurrentMessages(),
                onCommit: params.onCommit,
                upsertMessage: params.upsertMessage,
                updateCharacter: params.updateCharacter,
                updateCharacters: params.updateCharacters,
                appendEventMessage: params.appendEventMessage,
                appendEventMessages: params.appendEventMessages,
                updateChat: params.updateChat,
                applyChatRuntimeDelta: params.applyChatRuntimeDelta,
                recordSpeak: params.recordSpeak,
                aiProfiles: Array.isArray(params.api) ? params.api : undefined,
                getCurrentChat: params.getCurrentChat,
                getCurrentCharacters: params.getCurrentCharacters,
                shouldContinue: () => isActiveLoop(params) && (!reading || reading.current()),
              });
              previewContentLength = 0;
              for (const result of committedTurn.results) params.onCommittedMessage?.(result.persistedMessage);
              if (hadVisiblePreview) {
                const projected = params.getCurrentMessages();
                const missing = committedTurn.results
                  .map((result) => result.persistedMessage)
                  .filter((item) => !item.isDeleted && !item.metadata?.withdrawal?.withdrawn
                    && !projected.some((visible) => !visible.isDeleted && messagesShareIdentity(visible, item)));
                if (missing.length) {
                  const projectedChat = params.getCurrentChat?.() || currentChat;
                  console.error('[chat-run:committed-message-not-projected]', {
                    chatId: params.chatId,
                    loopId: params.loopId,
                    missingMessageIds: missing.map((item) => item.id),
                    committedCount: committedTurn.results.length,
                    projectedCount: projected.length,
                    activeBranchName: projectedChat.messageBranchState?.activeBranchName || null,
                    activeLeafNodeId: projectedChat.messageBranchState?.activeLeafNodeId || null,
                  });
                  params.onMessageDisplayAnomaly?.('回复已保存，但未能显示在当前对话中，请重新进入查看。');
                }
              }
              const latestChat = params.getCurrentChat?.() || currentChat;
              const latestKey = getAutonomousContextKey(latestChat, params.getCurrentMessages());
              if (latestKey === roundContextKey && isAutonomousConversation(latestChat)
                && committedTurn.results.length > 0) {
                // In an opted-in room, another person's send does not cancel
                // a choice to leave. Explicit questions still reach the addressee.
                if (allowsQuietPlans(latestChat)) {
                  if ((message.revisit || committedTurn.results.some(r => r.persistedMessage.metadata?.conversationUpdate?.items?.length))
                    && params.applyChatRuntimeDelta && isActiveLoop(params)) {
                    const delta = rememberInterest(latestChat, message.senderId,
                      committedTurn.results.map(result => result.persistedMessage), message.revisit, message.inspiration, params.getCurrentMessages());
                    if (delta) await params.applyChatRuntimeDelta(latestChat.id, delta);
                  }
                  if (message.leaveAfterSend && committedTurn.results.some(({ persistedMessage: m }) =>
                    !m.isDeleted && !m.metadata?.withdrawal?.withdrawn && m.senderId === message.senderId)) {
                    consumedSpeakerIds.add(message.senderId);
                    if (message.privateTimeDays) await reservePersonalTime(message.senderId, message.privateTimeDays, true);
                  } else consumedSpeakerIds.delete(message.senderId);
                  // Only a fresh request reopens a question someone declined.
                  for (const { persistedMessage: sent } of committedTurn.results) {
                    if (sent.isDeleted || sent.isStreaming || sent.metadata?.withdrawal?.withdrawn) continue;
                    for (const target of getExplicitReplyTargetIds(sent)) consumedReplyDebtSpeakerIds.delete(target);
                  }
                } else {
                  consumedSpeakerIds.clear();
                  consumedReplyDebtSpeakerIds.clear();
                }
              }
            } catch (error) {
              if (isGenerationCancelledError(error) || !isActiveLoop(params)) return;
              params.onLoopError(error);
              if (isActiveLoop(params)) {
                await appendRecoverableRuntimeError({
                  chatId: params.chatId,
                  error,
                  title: '提交失败',
                  sourceMessageId: roundStreamingMessage?.id,
                  appendEventMessage: params.appendEventMessage,
                  onLoopError: params.onLoopError,
                });
                if (isActiveLoop(params)) params.pauseLoop?.();
              }
            } finally {
              logDeveloperDiagnostic('chat-run:commit-finished', {
                chatId: params.chatId,
                loopId: params.loopId,
                speakerId: message.senderId,
                elapsedMs: Number((nowMs() - commitStartedAt).toFixed(2)),
              }, 'info', 'chat-run');
              params.onCommitFinished?.();
              if (isActiveLoop(params)) {
                params.onClearStreamingState();
              }
            }
          },
          onError: (error) => {
            if (reading && !reading.current()) throw new GenerationCancelledError();
            if (!isActiveLoop(params)) return;
            reportDiscardedPreview('generation_failed', error);
            params.onEngineError(error);
          },
          reading,
          signal,
        },
        undefined,
        engine.buildGenerationPromptContext
          ? {
              sessionEngine: engine,
              allowNoSend: true,
              consumedSpeakerIds,
              consumedReplyDebtSpeakerIds,
              knownConversations: params.getKnownConversations?.(),
              buildPromptContext: (speaker) => engine.buildGenerationPromptContext?.({
                ...generationContext,
                speaker,
              }) || null,
            }
          : { sessionEngine: engine, knownConversations: params.getKnownConversations?.(), allowNoSend: true, consumedSpeakerIds, consumedReplyDebtSpeakerIds },
        params.getCooldownMap?.()
      ).finally(() => releaseSpeaker?.());

      turnWorkActive = false;
      params.onTurnWorkFinished?.();
      logDeveloperDiagnostic('chat-run:turn-finished', {
        chatId: params.chatId,
        loopId: params.loopId,
        elapsedMs: Number((nowMs() - turnStartedAt).toFixed(2)),
      }, 'info', 'chat-run');

      // Study rooms are strictly learner-triggered: one user message unlocks
      // one teacher turn. Pause immediately after the turn so a stale message
      // snapshot cannot launch a duplicate second generation.
      if (resolveSessionFamilyKey(currentChat) === 'study' || currentChat.type === 'direct' || currentChat.type === 'ai_direct') {
        params.pauseLoop?.();
      }
      const committedChat = params.getCurrentChat?.();
      const latestCharacters = params.getCurrentCharacters?.() || params.characters;
      const latestMessages = getSessionMessages(params.getCurrentMessages);
      const shouldPauseSettled = Boolean(committedChat && shouldPauseSettledConversation(
        conversationRunStart, committedChat, latestCharacters, latestMessages));
      if (shouldPauseSettled && committedChat) {
        const continuity = committedChat.worldState.conversationContinuity;
        const pendingReply = resolvePendingReplyContext(latestCharacters, latestMessages, committedChat);
        const source = latestMessages.find((message) => message.id === continuity?.settledSourceMessageId);
        const speaker = latestCharacters.find((character) => character.id === source?.senderId);
        const pauseDetails = {
          reason: 'room_conversation_settled',
          stoppedBy: 'sessionRunner',
          requestedBySpeakerId: source?.senderId || null,
          requestedBySpeakerName: speaker?.name || source?.senderName || null,
          chatId: params.chatId,
          loopId: params.loopId,
          settledAt: continuity?.settledAt || null,
          settledScope: continuity?.settledScope,
          evidenceText: continuity?.settledEvidenceText,
          sourceMessageId: continuity?.settledSourceMessageId,
          previousSettledAt: conversationRunStart?.worldState.conversationContinuity?.settledAt || null,
          pendingReplyTargetIds: pendingReply?.targetIds || [],
          pendingReplySourceMessageId: pendingReply?.sourceMessageId || null,
          lastAiSpeakerId: [...latestMessages].reverse().find((message) => message.type === 'ai' && !message.isDeleted)?.senderId || null,
          activeContinuityItemCount: continuity?.items?.length || 0,
        };
        logDeveloperDiagnostic('chat-run:settled-pause-evaluated', pauseDetails, 'info', 'chat-run');
        if (!isDeveloperDiagnosticScopeEnabled('chat-run')) {
          console.info('[chat-run:settled-pause-evaluated]', pauseDetails);
        }
        params.pauseLoop?.('settled');
        conversationRunStart = null;
        await params.appendEventMessage(params.chatId, {
          eventType: 'conversation_paused',
          title: '群聊自动暂停',
          summary: '群聊已自动暂停',
          eventClass: 'phase', visibilityScope: 'public', channelId: 'public',
        });
      }

      await saveContinuation();

      if (params.executionMode === 'single_turn') return;

      if (params.isRunning() && !params.isPaused() && shouldWaitAfterSessionTick()) {
        markSessionLoop(params.loopId, { phase: 'sleeping' });
        await new Promise((resolve) => setTimeout(resolve, getLoopWaitTime(currentChat, random)));
      }
      } finally {
        if (turnWorkActive) params.onTurnWorkFinished?.();
      }
      } catch (error) {
        if (isGenerationCancelledError(error) || params.signal?.aborted) {
          if (isActiveLoop(params)) {
            params.onClearStreamingState();
            params.pauseLoop?.();
          }
          return;
        }
        if (typeof console !== 'undefined' && typeof console.error === 'function') {
          console.error('[session-runner:loop-error]', {
            error,
            chatId: params.chatId,
            loopId: params.loopId,
            phase: activeSessionLoops.get(params.loopId)?.phase,
            running: params.isRunning(),
            paused: params.isPaused(),
            streamingMessage: params.getStreamingMessage?.() || null,
          });
        }
        params.onLoopError(error);
        if (!isActiveLoop(params)) return;
        await appendRecoverableRuntimeError({
          chatId: params.chatId,
          error,
          title: '运行异常',
          sourceMessageId: params.getStreamingMessage?.()?.id,
          appendEventMessage: params.appendEventMessage,
          onLoopError: params.onLoopError,
        });
        if (isActiveLoop(params)) params.pauseLoop?.();
        return;
      }
    }
  } finally {
    activeSessionLoops.delete(params.loopId);
  }
}
