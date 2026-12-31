import type { CallInference } from './avatarCallInference';
import type { PrepareCallVoice } from './avatarCallSpeechPrefix';
import type { APIConfig, AIModelProfile } from '../types/settings';
import type { AICharacter } from '../types/character';
import type { DriverMessageCommitResult, GroupChat } from '../types/chat';
import type { Message } from '../types/message';
import type { AvatarCallReplyDelivery, AvatarCallReplyReviewer } from './avatarCall';
import { decayEmotionalState, getEmotionalBaseline } from './personalityDrift';
import { retainRuntimeEvents } from './runtimeEventRetention';
import { updateCharacterLayeredMemories } from './characterLayeredMemory';
import { accumulateCharacterRuntime } from './characterRuntime';
import { getCharacterGroupLabel } from '../types/character';
import { projectCurrentChatMessages } from './currentChatMessages';
import { messagesShareIdentity } from './messageIdentity';
import { historyTerms } from './memoryHistory';
import { collectActiveBranchEvidence, isMessageBranchingEnabled } from './messageBranching';
import { useMessageStore } from '../stores/useMessageStore';
import { useChatStore } from '../stores/useChatStore';
import { useCharacterStore } from '../stores/useCharacterStore';
import { useSettingsStore } from '../stores/useSettingsStore';
import type { LocalInterceptionEvent } from './chatEngine';
import { resolveDirectCompanionshipAssessmentEvents } from './directCompanionshipAssessment';
import { buildSharedPhraseEventsFromCompanionshipEvents } from './companionshipSharedPhraseBackflow';
import { reportRecoverableError } from './diagnostics';
import { GenerationCancelledError } from './generationCancellation';
import { logDeveloperDiagnostic } from './developerDiagnostics';
import { reduceRelationshipLedgerWithCompanionshipEvent } from './companionshipLedgerBackflow';

function ensureDirectReplyStillCurrent(params: { signal?: AbortSignal; shouldContinue?: () => boolean }) {
  if (params.signal?.aborted) throw new GenerationCancelledError();
  if (params.shouldContinue && !params.shouldContinue()) throw new GenerationCancelledError('单聊回复所属分支已切换');
}

export async function runDirectUserReplyFlow(params: {
  api: APIConfig | APIConfig[];
  aiProfiles: AIModelProfile[];
  chatId: string;
  chat: GroupChat;
  userMessage: Message;
  content: string;
  characters: AICharacter[];
  updateCharacter: (id: string, patch: Partial<AICharacter>) => Promise<void>;
  updateCharacters: (patches: Array<{ id: string; updates: Partial<AICharacter> }>) => Promise<void>;
  upsertMessage: (message: Message) => void;
  appendEventMessage: (chatId: string, payload: DriverMessageCommitResult['runtimeEvents'][number]) => Promise<void>;
  appendEventMessages?: (chatId: string, payloads: DriverMessageCommitResult['runtimeEvents'], sourceMessageId?: string) => Promise<void>;
  updateChat: (id: string, patch: Partial<GroupChat>) => Promise<void>;
  applyChatRuntimeDelta?: (id: string, delta: NonNullable<DriverMessageCommitResult['chatRuntimeDelta']>, patch?: Partial<GroupChat>) => Promise<void>;
  recordSpeak: (characterId: string) => void;
  onLocalInterception?: (event: LocalInterceptionEvent) => void | Promise<void>;
  signal?: AbortSignal;
  shouldContinue?: () => boolean;
  deferRuntimePersistenceUntilCommit?: boolean;
  historyCutoffTimestamp?: number;
  voiceCall?: boolean;
  onVoiceReply?: (text: string, delivery?: AvatarCallReplyDelivery) => void;
  onAvatarPerformance?: (value: unknown, sceneStillCurrent?: () => boolean) => void;
  callInference?: CallInference;
  prepareCallVoice?: PrepareCallVoice;
  avatarSceneContext?: string;
  previousTone?: string;
}) {
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const elapsed = () => Number(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt).toFixed(2));
  logDeveloperDiagnostic('direct-reply:start', {
    chatId: params.chatId,
    userMessageId: params.userMessage.id,
    branchNodeId: params.userMessage.metadata?.branching?.nodeId || null,
  }, 'info', 'chat-run');
  ensureDirectReplyStillCurrent(params);
  const directCharacterId = params.chat.memberIds[0];
  const cachedDirectCharacter = params.characters.find((item) => item.id === directCharacterId);
  const characterLoadStartedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const directCharacter = (cachedDirectCharacter?.characterDetailLoaded === false
    ? await useCharacterStore.getState().loadCharacter(directCharacterId)
    : cachedDirectCharacter) || cachedDirectCharacter;
  logDeveloperDiagnostic('direct-reply:character-ready', {
    chatId: params.chatId,
    characterId: directCharacterId,
    loadedDetail: cachedDirectCharacter?.characterDetailLoaded === false,
    elapsedMs: Number(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - characterLoadStartedAt).toFixed(2)),
    totalElapsedMs: elapsed(),
  }, 'info', 'chat-run');
  if (!directCharacter) return;
  ensureDirectReplyStillCurrent(params);
  const generationCharacters = useCharacterStore.getState().characters.length
    ? useCharacterStore.getState().characters
    : params.characters;
  const getProjectedMessages = () => projectCurrentChatMessages({
    chatId: params.chatId,
    chat: useChatStore.getState().chats.find((item) => item.id === params.chat.id) || params.chat,
    activeMessages: useMessageStore.getState().messages,
    cachedWindow: useMessageStore.getState().messageWindowsByChatId[params.chatId],
  });
  const textApiConfig = Array.isArray(params.api) ? params.api[0] : params.api;
  const scheduleDirectRuntimeAssessment = (turnChat: GroupChat, recentMessages: Message[], committedMessages: Message[]) => {
    const readAssessmentChat = () => {
      if (params.signal?.aborted || (params.shouldContinue && !params.shouldContinue())) return;
      const current = useChatStore.getState().chats.find((item) => item.id === params.chat.id);
      if (!current || current.deletedAt != null || current.type !== 'direct' || current.memberIds[0] !== directCharacter.id ||
        (current.messageBranchState?.activeBranchName ?? 'main') !== startingBranch) return;
      if (isMessageBranchingEnabled(current) || params.userMessage.metadata?.branching) {
        const visible = getProjectedMessages();
        const sources = [params.userMessage, ...committedMessages];
        const stillVisible = sources.every((source) => visible.some((message) =>
          !message.isDeleted && !message.isStreaming && !message.metadata?.withdrawal?.withdrawn &&
          messagesShareIdentity(message, source) && message.content === source.content));
        if (!stillVisible) return;
      }
      return current;
    };
    void (async () => {
      if (!readAssessmentChat()) return;
      const latestCharacter = useCharacterStore.getState().characters.find((item) => item.id === directCharacter.id) || directCharacter;
      const baseCompanionshipEvents = await resolveDirectCompanionshipAssessmentEvents({
        chat: turnChat,
        character: latestCharacter,
        message: params.userMessage,
        textApiConfig,
        recentMessages,
      });
      if (!readAssessmentChat()) return;
      const sharedPhraseEvents = buildSharedPhraseEventsFromCompanionshipEvents({
        chat: turnChat,
        character: latestCharacter,
        events: baseCompanionshipEvents,
      });
      const companionshipEvents = [...baseCompanionshipEvents, ...sharedPhraseEvents];
      if (!companionshipEvents.length) return;
      const currentChat = readAssessmentChat();
      if (!currentChat) return;
      const runtimeEventsV2 = retainRuntimeEvents([
        ...(currentChat.runtimeEventsV2 || []).filter((event) => !event.evidenceMessageIds?.includes(params.userMessage.id)),
        ...companionshipEvents,
      ], 160);
      const relationshipLedger = companionshipEvents.reduce(
        (entries, event) => reduceRelationshipLedgerWithCompanionshipEvent(entries, event),
        currentChat.relationshipLedger || [],
      );
      await params.updateChat(params.chat.id, { runtimeEventsV2, relationshipLedger });
    })();
  };

  const { emotion, directRuntimePatch } = directTurnState(directCharacter, params.content);
  const directCharacterForGeneration = { ...directCharacter, ...directRuntimePatch };
  const generationCharactersForTurn = generationCharacters.map((character) =>
    character.id === directCharacter.id ? { ...character, ...directRuntimePatch } : character
  );
  const readCurrentCharacters = () => {
    const characters = useCharacterStore.getState().characters;
    return characters.length ? characters : generationCharactersForTurn;
  };
  const persistDirectRuntimePatch = () => {
    void params.updateCharacter(directCharacter.id, directRuntimePatch).catch((error) => {
      reportRecoverableError({
        location: 'direct-user-reply.runtime-persist',
        error,
        userMessage: '单聊运行态保存失败，当前回复不受影响。',
        extra: { chatId: params.chatId, characterId: directCharacter.id },
      });
    });
  };
  if (!params.deferRuntimePersistenceUntilCommit) persistDirectRuntimePatch();

  const [{ generateAndCommitAiMessage }, { resolveSessionEngine }, callContext] = await Promise.all([
    import('./aiMessageOrchestrator'),
    import('./sessionEngineRegistry'),
    params.voiceCall ? import('./avatarCallSituation') : undefined,
  ]);
  logDeveloperDiagnostic('direct-reply:modules-ready', {
    chatId: params.chatId,
    totalElapsedMs: elapsed(),
  }, 'debug', 'chat-run');
  ensureDirectReplyStillCurrent(params);
  const chatForGeneration = useChatStore.getState().chats.find((item) => item.id === params.chatId) || params.chat;
  const sessionEngine = resolveSessionEngine(chatForGeneration);
  const projectedMessagesForGeneration = getProjectedMessages().filter((message) =>
    params.historyCutoffTimestamp === undefined || message.timestamp <= params.historyCutoffTimestamp
  );
  let chatForEvidence = chatForGeneration;
  if (isMessageBranchingEnabled(chatForGeneration) && chatForGeneration.runtimeEventsV2?.length) {
    const store = useMessageStore.getState();
    const branchMessages = [
      ...(store.messageWindowsByChatId[params.chatId]?.messages || []),
      ...store.messages.filter((message) => message.chatId === params.chatId),
    ];
    const evidence = collectActiveBranchEvidence(chatForGeneration, branchMessages, (message) =>
      !message.isDeleted && !message.isStreaming && !message.metadata?.withdrawal?.withdrawn &&
      (params.historyCutoffTimestamp === undefined || message.timestamp <= params.historyCutoffTimestamp));
    const excluded = new Set<string>();
    const runtimeEventsV2 = chatForGeneration.runtimeEventsV2.filter((event) => {
      const visible = !event.evidenceMessageIds?.length || event.evidenceMessageIds.every((id) => evidence.has(id));
      if (!visible) excluded.add(event.id);
      return visible;
    });
    chatForEvidence = {
      ...chatForGeneration, runtimeEventsV2,
      relationshipLedger: chatForGeneration.relationshipLedger?.filter((entry) =>
        !entry.recentEvents?.some((event) => excluded.has(event.id))),
    };
  }
  const readMessagesThroughCallerTurn = (messages: Message[]) => {
    const index = messages.findIndex((message) => !message.isDeleted && !message.metadata?.withdrawal?.withdrawn &&
      messagesShareIdentity(message, params.userMessage) && message.content === params.userMessage.content);
    return index >= 0 ? messages.slice(0, index + 1) : undefined;
  };
  const callSituation = callContext?.buildAvatarCallSituation({
    chat: chatForGeneration, character: directCharacterForGeneration, characters: generationCharactersForTurn,
    messages: readMessagesThroughCallerTurn(projectedMessagesForGeneration) ?? projectedMessagesForGeneration,
    knownConversations: useChatStore.getState().chats,
    knownMessageWindows: useMessageStore.getState().messageWindowsByChatId,
  });
  const startingBranch = chatForGeneration.messageBranchState?.activeBranchName ?? 'main';
  const startingReactionKey = callSituation?.reactionKeyForEmotionalState(directCharacter.emotionalState);
  // Committing this reply releases the speaker's fast affect even without a new stimulus.
  const spokenReactionKey = callSituation?.reactionKeyForEmotionalState(decayEmotionalState(emotion, 'speaker'));
  const readCurrentCallSituation = callSituation && callContext ? () => {
    const knownConversations = useChatStore.getState().chats;
    const currentChat = knownConversations.find((item) => item.id === params.chatId);
    if (!currentChat || currentChat.deletedAt != null || currentChat.memberIds[0] !== directCharacter.id) return;
    if ((currentChat.messageBranchState?.activeBranchName ?? 'main') !== startingBranch) return;
    const messages = readMessagesThroughCallerTurn(getProjectedMessages());
    if (!messages) return;
    const characters = useCharacterStore.getState().characters;
    const character = characters.find((item) => item.id === directCharacter.id) || directCharacterForGeneration;
    return callContext.buildAvatarCallSituation({ chat: currentChat, character, characters, knownConversations, messages,
      knownMessageWindows: useMessageStore.getState().messageWindowsByChatId,
    });
  } : undefined;
  const sceneStillCurrent = callSituation && readCurrentCallSituation
    ? (current = readCurrentCallSituation()) =>
      Boolean(current && current.activityKey === callSituation.activityKey && current.dialogueKey === callSituation.dialogueKey &&
        (current.reactionKey === callSituation.reactionKey || current.reactionKey === startingReactionKey ||
          current.reactionKey === spokenReactionKey)) : undefined;
  const onAvatarPerformance = params.onAvatarPerformance;
  let readRecalled: (() => string[]) | undefined;
  const withHistory = (situation: NonNullable<typeof callSituation>) => {
    const recalled = readRecalled?.() || [];
    return recalled.length ? { ...situation, memoryEvidence: [...situation.memoryEvidence, ...recalled] } : situation;
  };
  let reviewedDialogueKey = callSituation?.dialogueKey;
  let reviewedSharingBoundary = callSituation?.callerRelationshipNote;
  let reviewedEvidence: Awaited<ReturnType<AvatarCallReplyReviewer>>;
  logDeveloperDiagnostic('direct-reply:generation-start', {
    chatId: params.chatId,
    characterId: directCharacter.id,
    projectedMessages: projectedMessagesForGeneration.length,
    totalElapsedMs: elapsed(),
  }, 'info', 'chat-run');

  const mentionsScene = (draft: string, situation: NonNullable<typeof callSituation>) => {
    const { currentPresence, latestRecordedActivity } = situation.scene;
    const line = draft.toLowerCase();
    return [currentPresence.location, latestRecordedActivity?.location, currentPresence.activity, latestRecordedActivity?.title]
      .some(text => text && (line.includes(text.toLowerCase()) || historyTerms(text, false, true).some(term => line.includes(term))));
  };
  const committedTurn = await generateAndCommitAiMessage({
    callInference: params.callInference,
    prepareCallVoice: params.prepareCallVoice && callSituation && !callSituation.callerRelationshipNote && sceneStillCurrent
      ? (draft, tone) => {
        if (params.signal?.aborted || params.shouldContinue?.() === false || mentionsScene(draft, callSituation) || !sceneStillCurrent()) return;
        params.prepareCallVoice?.(draft, tone);
      } : undefined,
    directReplyToUserMessageId: params.userMessage.id,
    avatarCall: params.userMessage.metadata?.avatarCall,
    audioOnlyCall: Boolean(params.voiceCall && !params.avatarSceneContext),
    onAvatarPerformance: onAvatarPerformance ? (value) => onAvatarPerformance(value, sceneStillCurrent) : undefined,
    reviewAvatarSpeech: callSituation && readCurrentCallSituation ? async ({ recalled, reactionOnly, ...reply }) => {
      readRecalled = recalled;
      const readSpeechSituation = (pending?: typeof reviewedEvidence) => {
        const current = readCurrentCallSituation();
        if (!current) {
          pending?.takeReviewedAction?.();
          throw new GenerationCancelledError('当前用户发言已不在通话分支');
        }
        return withHistory(current);
      };
      let situation = readSpeechSituation();
      const { currentPresence, latestRecordedActivity } = situation.scene;
      const sameScene = sceneStillCurrent?.(situation);
      const canUseDraft = sameScene && !situation.callerRelationshipNote && !(reactionOnly && mentionsScene(reply.draft, situation));
      const legacyFirstExchange = reactionOnly === undefined && !situation.memoryEvidence.length && !latestRecordedActivity &&
        !currentPresence.activity && !currentPresence.location &&
        !situation.generationInputs.messages.some((message) => message.type === 'ai');
      if (canUseDraft && reactionOnly && reply.action && reply.actionScope === 'self') return { actionAllowed: true };
      if (canUseDraft && !reply.action && (reactionOnly || legacyFirstExchange)) return;
      const { reviewAvatarCallReply } = await import('./avatarCallScene');
      const reviewOptions = { ...reply, renderContext: params.avatarSceneContext,
        language: useSettingsStore.getState().language, callerTurn: params.userMessage };
      for (let attempt = 0; attempt < 2; attempt++) {
        // A changed context needs a fresh line check. The old gesture has already missed its turn.
        const action = attempt === 0 && sameScene ? reply.action : undefined;
        const reviewed = await reviewAvatarCallReply({ ...reviewOptions, situation, action,
          reactionOnly: attempt === 0 && canUseDraft && reactionOnly });
        const latest = readSpeechSituation(reviewed);
        if (latest.activityKey === situation.activityKey && latest.reactionKey === situation.reactionKey &&
          latest.dialogueKey === situation.dialogueKey && reviewed?.citedMemoryStillSupported?.(latest) !== false) {
          reviewedDialogueKey = latest.dialogueKey;
          reviewedSharingBoundary = latest.callerRelationshipNote;
          reviewedEvidence = reviewed;
          return reply.action && !action ? { ...reviewed, actionAllowed: false } : reviewed;
        }
        reviewed?.takeReviewedAction?.();
        logDeveloperDiagnostic('avatar-call:reply-review-context-changed', {}, 'debug', 'avatar-call');
        situation = latest;
      }
      throw new Error('角色处境在回复前再次发生变化，请再试一次。');
    } : undefined,
    api: textApiConfig,
    aiProfiles: params.aiProfiles,
    chatId: params.chatId,
    chat: chatForGeneration,
    speaker: directCharacterForGeneration,
    characters: generationCharactersForTurn,
    timestamp: params.userMessage.timestamp + 1,
    currentMessages: projectedMessagesForGeneration,
    onLocalInterception: params.onLocalInterception,
    generationInputs: callSituation?.generationInputs ?? {
      chat: chatForEvidence, speaker: directCharacterForGeneration,
      characters: generationCharactersForTurn, messages: projectedMessagesForGeneration,
    },
    signal: params.signal,
    shouldContinue: params.shouldContinue,
    generationContext: {
      knownConversations: callSituation?.knownConversations ?? useChatStore.getState().chats,
      buildPromptContext: (speaker) => {
        const context = sessionEngine.buildGenerationPromptContext?.({
          conversation: callSituation?.generationInputs.chat ?? chatForEvidence,
          characters: callSituation?.generationInputs.characters ?? generationCharactersForTurn,
          messages: callSituation?.generationInputs.messages ?? projectedMessagesForGeneration,
          speaker,
        });
        if (!params.voiceCall) return context || null;
        return {
          ...context,
          additionalConstraints: [...(context?.additionalConstraints || []), ...callConstraints(callSituation, params)],
        };
      },
    },
    onCommit: async (args) => await (sessionEngine.onMessageCommitted as (commitArgs: {
      conversation: GroupChat;
      characters: AICharacter[];
      message: Pick<Message, 'content' | 'type' | 'senderId'>;
      previousAiMessage: Pick<Message, 'senderId'> | null;
      recentMessages?: Message[];
      apiConfig?: APIConfig;
    }) => DriverMessageCommitResult | Promise<DriverMessageCommitResult>)(
      // The call may have received a live character update while waiting for the model.
      params.voiceCall ? { ...args, characters: readCurrentCharacters() } : args,
    ),
    upsertMessage: params.upsertMessage,
    updateCharacter: params.updateCharacter,
    updateCharacters: async (patches) => params.updateCharacters(patches.map((patch) => ({ id: patch.id, updates: patch.patch }))),
    appendEventMessage: params.appendEventMessage,
    appendEventMessages: params.appendEventMessages,
    updateChat: params.updateChat,
    applyChatRuntimeDelta: params.applyChatRuntimeDelta,
    recordSpeak: params.recordSpeak,
    getCurrentChat: (chatId) => useChatStore.getState().chats.find((item) => item.id === chatId),
    getCurrentCharacters: params.voiceCall ? readCurrentCharacters : () =>
      readCurrentCharacters().map((character) =>
        character.id === directCharacter.id ? { ...character, ...directRuntimePatch } : character
      ),
  });
  ensureDirectReplyStillCurrent(params);
  const committedMessages = committedTurn?.results?.map(({ persistedMessage }) => persistedMessage) ?? [];
  if (params.onVoiceReply && committedMessages.length) {
    const delivery = readCurrentCallSituation && reviewedDialogueKey !== undefined ? {
      stillCurrent: () => {
        const current = readCurrentCallSituation();
        return Boolean(current && current.dialogueKey === reviewedDialogueKey &&
          current.callerRelationshipNote === reviewedSharingBoundary &&
          reviewedEvidence?.currentActivityStillSupported?.(current) !== false &&
          reviewedEvidence?.citedMemoryStillSupported?.(withHistory(current)) !== false);
      },
      voiceStillCurrent: sceneStillCurrent,
      withdrawUnplayedReply: async () => {
        await Promise.all(committedMessages.map(({ id }) => useMessageStore.getState().withdrawMessage(id)));
      },
    } : undefined;
    params.onVoiceReply(committedMessages.map(({ content }) => content).filter(Boolean).join('\n'), delivery);
  }
  if (params.deferRuntimePersistenceUntilCommit) persistDirectRuntimePatch();
  logDeveloperDiagnostic('direct-reply:finished', {
    chatId: params.chatId,
    characterId: directCharacter.id,
    totalElapsedMs: elapsed(),
  }, 'info', 'chat-run');
  scheduleDirectRuntimeAssessment(callSituation?.generationInputs.chat ?? chatForEvidence,
    [...projectedMessagesForGeneration, ...committedMessages], committedMessages);
  return committedMessages.at(-1)?.id;
}

function directTurnState(directCharacter: AICharacter, content: string) {
  const drift = directCharacter.personalityDrift || {};
  // The user's words are already visible to the generation model. Do not run a
  // second, local keyword interpretation before the reply; model-authored
  // interaction assessment persists the semantic after-effect asynchronously.
  const emotion = decayEmotionalState(directCharacter.emotionalState || getEmotionalBaseline(), 'target');
  const directRuntimePatch: Partial<AICharacter> = {
    personalityDrift: drift,
    emotionalState: emotion,
    layeredMemories: updateCharacterLayeredMemories({
      character: { ...directCharacter, emotionalState: emotion },
      content: content,
      personalityDrift: drift,
      sourceEventTag: 'direct_user_message',
    }),
    runtimeTimeline: accumulateCharacterRuntime(directCharacter, {
      type: 'memory',
      text: `${getCharacterGroupLabel(directCharacter.group) || '单聊'}中与用户互动：${content.slice(0, 48)}`,
    }).concat(
      Object.keys(drift).length ? [{ type: 'drift' as const, text: '与用户互动后产生性格漂移', createdAt: Date.now() }] : []
    ).slice(-24),
  };
  return { emotion, directRuntimePatch };
}

type Situation = typeof import('./avatarCallSituation').buildAvatarCallSituation;
function callConstraints(callSituation: ReturnType<Situation> | undefined, params: { previousTone?: string; avatarSceneContext?: string }) {
  return [
    '这轮回复会在通话中朗读。用一个气泡自然接住对方刚说的话，通常一到两句，需要细节时再展开。',
    '来电者只提供语音或文字。没有对方摄像头画面，不说看到了对方、对方的画面或表情。',
    params.avatarSceneContext ? '安静交流是合理选择，避免重复动作。保持角色当前场景，在活动或视角确实发生变化时才建议换景。'
      : '这轮是语音通话。台词只写角色说的话，语气、语速和音量另填 avatarPerformance。',
    '性格、关系、共同记忆和处境可以只体现在语气和神态里。打招呼、听对方倾诉时不必顺带交代地点和手头的事。想分享自己的生活，就聊自己在意的细节。可以当场拿主意，已有安排的时间只说到确定的程度。',
    '来电者问你刚才说过什么时，先找可见聊天里相关的原话并按当时的处境回答。日程和背景可以补充说明，不能充作你刚才说过的内容。',
    ...(callSituation ? [`通话此刻的处境（以最新的有效记录为准）：${JSON.stringify(callSituation.scene)}`] : []),
    ...(callSituation ? [`角色在通话中的表达习惯、行为倾向和当前情绪：${JSON.stringify(callSituation.expressionProfile)}。结合本轮关系与处境决定台词、声音和动作；这些线索不规定固定表现。`] : []),
    ...(callSituation?.callerRelationshipNote ? [`角色和这位来电者的具体相处记录：${JSON.stringify(callSituation.callerRelationshipNote)}。结合最新对话判断是否仍适用，尤其留意记录里已有的分享意愿。`] : []),
    ...(params.previousTone ? ['上一轮已播语气，仅供衔接，根据新对话自然变化。' + params.previousTone] : []),
    ...(params.avatarSceneContext ? [params.avatarSceneContext] : []),
    '给对方看眼前的事物或聊你正在做什么时，先以最新有效的在场活动和之后由角色明确确认的进展为依据。来电者的提问或猜测不能改变角色自己所在的地点或正在做的事。画面可能比实际进展晚，素材目录也包含未使用的旧图。不要从图片标签、过往场景或现有画面推断角色现在做过什么或清点了多少。若想聊过去或之后的安排，清楚说出时间或地点的转换。',
  ];
}

// Build the same projected turn in memory. This path has no store setters,
// execution queue, message commit, speech callbacks or action callbacks.
export async function previewDirectCall(input: Parameters<Situation>[0], profiles: AIModelProfile[],
  call: NonNullable<Message['metadata']>['avatarCall'], candidate: CallInference['candidate'],
  avatarSceneContext?: string, previousTone?: string, callExpression?: NonNullable<Message['metadata']>['callExpression']) {
  if (input.chat.type !== 'direct' || input.character.characterDetailLoaded === false || !profiles.length) return;
  const [{ buildAvatarCallSituation }, { resolveSessionEngine }, { generateSpeakerMessage }, { useAuthStore }] = await Promise.all([
    import('./avatarCallSituation'), import('./sessionEngineRegistry'), import('./chatEngine'), import('../stores/useAuthStore'),
  ]);
  candidate.signal.throwIfAborted();
  const { directRuntimePatch } = directTurnState(input.character, candidate.text);
  const character = { ...input.character, ...directRuntimePatch };
  const user: Message = { chatId: input.chat.id, id: crypto.randomUUID(), type: 'user', senderId: 'user',
    senderName: useAuthStore.getState().user?.nickname?.trim() || '我', content: candidate.text,
    metadata: { avatarCall: call, callExpression }, timestamp: Date.now(), isDeleted: false, emotion: 0 };
  const situation = buildAvatarCallSituation({ ...input, character,
    characters: input.characters.map(item => item.id === character.id ? character : item),
    messages: [...input.messages, user] });
  if (situation.callerRelationshipNote || situation.generationInputs.messages.at(-1) !== user) return;
  const { chat, characters, messages } = situation.generationInputs;
  const engine = resolveSessionEngine(chat);
  await generateSpeakerMessage({
    ...situation.generationInputs, apiConfig: profiles, profiles, signal: candidate.signal,
    voiceCall: true, audioOnlyCall: !avatarSceneContext, callInference: { candidate, phase: 'preview' },
    generationContext: {
      knownConversations: situation.knownConversations,
      buildPromptContext(speaker) {
        const context = engine.buildGenerationPromptContext?.({ conversation: chat, characters, messages, speaker });
        return { ...context, additionalConstraints: [
          ...(context?.additionalConstraints || []), ...callConstraints(situation, { previousTone, avatarSceneContext }),
        ] };
      },
    },
  });
}
