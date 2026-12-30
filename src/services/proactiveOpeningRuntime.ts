import { afterQuietExchange } from './quietReviewSchedule';
import { characterVoice } from './personalityDrift';
import { semanticText } from './memoryHistory';
import { isChatMemberMuted } from './scheduler';
import { allowsQuietOpening, allowsQuietReply, quietOpening, type OpeningBlock, type QuietPlanWake } from './personalActivity';
import { tryBeginCharacterWork } from './characterAvailability';
import { isCharacterAvailableForScheduling } from './characterPresence';
import { useChatStore } from '../stores/useChatStore';
import { useCharacterStore } from '../stores/useCharacterStore';
import { useSettingsStore } from '../stores/useSettingsStore';
import { useMessageStore } from '../stores/useMessageStore';
import { isAIProfileUsable } from '../types/settings';
import { getBackgroundExecutionPreferences } from './backgroundExecutionPreferences';
import { isCharacterFeatureEnabled } from './characterGenerationPolicy';
import { scheduleBackgroundExecution } from './backgroundExecutionScheduler';
import { runWithConversationExecutionLock } from './conversationExecutionLock';
import { messagesForDirectChat, directCommitOps, isDirectBackgroundActive } from './directBackgroundReply';
import { currentActivityMessages } from './factualMemory';
import { discussionBoundary, hasMultipleOpeningQuestions, planProactiveOpening, supportedShare } from './proactiveOpening';
import { currentWorkflowScope } from './workflowRunRuntime';
import { getWorkspaceSignal } from './workspaceLifecycle';
import { splitGeneratedRoundMessage } from './generatedMessageSegmenter';
import { generateSpeakerMessage, resolveTextProfileForCharacter } from './chatEngine';
import { commitGeneratedMessageTurn } from './generatedMessageTurnCommit';
import { resolveSessionEngine } from './sessionEngineRegistry';

const lifeAttempts = new WeakMap<AbortSignal, Map<string, number>>();
const attempts = new WeakMap<AbortSignal, Map<string, number>>();
const hour = 3600000;

function candidate(id: string) {
  const state = useChatStore.getState();
  const chat = state.getChat(id);
  if (!chat || chat.type !== 'direct' || chat.deletedAt || chat.runtimeDetailLoaded === false
    || state.currentChatId === id || isDirectBackgroundActive(id) || chat.isActive) return;
  const actor = useCharacterStore.getState().characters.find(c => c.id === chat.memberIds[0]);
  if (!actor || actor.characterDetailLoaded === false || !isCharacterFeatureEnabled(actor, 'companionship') ||
    !isAIProfileUsable(resolveTextProfileForCharacter(actor, useSettingsStore.getState().aiProfiles))) return;
  // Runtime events can advance lastMessageAt after the final spoken turn.
  // Check window completeness separately from the dialogue's quiet time.
  const window = useMessageStore.getState().messageWindowsByChatId[id];
  if (!window || window.remoteNewerExhausted === false) return;
  const messages = messagesForDirectChat(id);
  const opening = planProactiveOpening(chat, actor, messages, state.chats, Date.now(),
    () => currentActivityMessages(chat, actor.id, Date.now()));
  if (opening) return { chat, actor, messages, opening };
}

// Only inspect already loaded conversations. Never switch the user's active
// window, synthesize a human turn or wake a dormant account to make a prompt.
export async function runOpeningTick(signal: AbortSignal) {
  const workspace = getWorkspaceSignal();
  const scope = currentWorkflowScope();
  const stopped = AbortSignal.any([workspace, signal]);
  if (stopped.aborted || !navigator.locks?.request || !navigator.onLine || document.hidden
    || !getBackgroundExecutionPreferences().maxActiveConversations
    || !useMessageStore.persist.hasHydrated() || !useSettingsStore.persist.hasHydrated()) return;
  const recent = attempts.get(workspace) ?? new Map<string, number>();
  attempts.set(workspace, recent);
  const now = Date.now();
  const rooms = useChatStore.getState().chats.filter(c => c.type === 'direct' && !c.deletedAt
    && now - c.lastMessageAt >= 2 * hour && now - c.lastMessageAt <= 30 * 24 * hour
    && now - (recent.get(c.id) || 0) >= 24 * hour && useMessageStore.getState().hasMessageWindow(c.id));
  const next = rooms.sort((a,b) => b.lastMessageAt - a.lastMessageAt).map(c => c.id).find(id => candidate(id));
  if (!next) return;
  await scheduleBackgroundExecution(next, () => runWithConversationExecutionLock(scope, next, async lease => {
    if (Date.now() - (recent.get(next) || 0) < 24 * hour) return;
    const current = candidate(next);
    if (!current || scope !== currentWorkflowScope() || stopped.aborted || document.hidden) return;
    const { chat, actor, messages, opening } = current;
    const profiles = useSettingsStore.getState().aiProfiles;
    const api = resolveTextProfileForCharacter(actor, profiles);
    if (!api) return;
    recent.set(next, Date.now());
    const engine = resolveSessionEngine(chat);
    const characters = [actor];
    const valid = () => !stopped.aborted && !lease.aborted && currentWorkflowScope() === scope
      && useChatStore.getState().currentChatId !== next && !isDirectBackgroundActive(next)
      && useChatStore.getState().getChat(next)?.memberIds[0] === actor.id
      && !useChatStore.getState().getChat(next)?.deletedAt;
    const deadline = AbortSignal.any([stopped, lease, AbortSignal.timeout(60000)]);
    const reply = await generateSpeakerMessage({
      chat, characters, speaker: actor, messages, apiConfig: profiles, profiles, opening, allowNoSend: true,
      signal: deadline,
      generationContext: { promptContext: engine.buildGenerationPromptContext?.({ conversation: chat, characters, messages, speaker: actor }) },
    });
    if ('delivery' in reply || !valid() || document.hidden) return;
    const segments = splitGeneratedRoundMessage(reply);
    if (segments.length !== 1 || segments[0].metadata?.attachments?.length) return;
    if (opening.topic && hasMultipleOpeningQuestions(segments[0].content)) return;
    if (opening.post && !await supportedShare(api, next, opening.post, segments[0].content, deadline)) return;
    if (!valid() || document.hidden || deadline.aborted) return;
    const fresh = candidate(next);
    if (!fresh || fresh.actor !== actor || fresh.chat !== chat || fresh.opening.key !== opening.key
      || fresh.messages.at(-1)?.id !== messages.at(-1)?.id || fresh.opening.instruction !== opening.instruction) return;
    const first = reply.messageParts?.[0] ?? reply;
    if (opening.topic && !first.metadata?.careFollowUp?.asked) return;
    first.metadata = { ...first.metadata, proactiveOpening: true };
    const ops = directCommitOps();
    await commitGeneratedMessageTurn({
      ...ops, chatId: next, chat, api, aiProfiles: profiles, characters, message: reply, currentMessages: messages,
      onCommit: args => engine.onMessageCommitted(args),
      updateCharacters: patches => ops.updateCharacters(patches.map(p => ({ id: p.id, updates: p.patch }))),
      getCurrentChat: id => useChatStore.getState().getChat(id),
      getCurrentCharacters: () => useCharacterStore.getState().characters,
      shouldContinue: () => valid() && !messagesForDirectChat(next).some(m => m.type === 'user' && m.timestamp > (messages.at(-1)?.timestamp ?? chat.lastMessageAt)),
    });
  }, stopped), stopped);
}

// A private reflection can run without enabling unsolicited messages. Only
// use a settled local window, never open a conversation to obtain evidence.
export async function runDirectLifeTick(signal: AbortSignal) {
  const workspace = getWorkspaceSignal();
  const stopped = AbortSignal.any([workspace, signal]);
  if (stopped.aborted || !navigator.locks?.request || !navigator.onLine || document.hidden
    || !getBackgroundExecutionPreferences().maxActiveConversations
    || !useMessageStore.persist.hasHydrated() || !useSettingsStore.persist.hasHydrated()) return;
  const now = Date.now();
  if (new Date(now).getHours() < 8 || new Date(now).getHours() >= 22) return;
  const scope = currentWorkflowScope();
  const recent = lifeAttempts.get(workspace) ?? new Map<string, number>();
  lifeAttempts.set(workspace, recent);
  const { quietPlan } = await import('./personalActivity');
  const available = (id: string) => {
    const state = useChatStore.getState();
    const chat = state.getChat(id);
    const window = useMessageStore.getState().messageWindowsByChatId[id];
    return !stopped.aborted && !document.hidden && scope === currentWorkflowScope()
      && chat?.type === 'direct' && !chat.deletedAt && !chat.isActive && chat.runtimeDetailLoaded !== false
      && state.currentChatId !== id && !isDirectBackgroundActive(id) && window && window.remoteNewerExhausted !== false;
  };
  for (const chat of useChatStore.getState().chats) {
    if (chat.type !== 'direct' || now - (recent.get(chat.id) ?? 0) < 2 * hour || !chat.runtimeEventsV2?.length || !available(chat.id)) continue;
    const actor = useCharacterStore.getState().characters.find(c => c.id === chat.memberIds[0]);
    if (!actor || actor.deletedAt || actor.characterDetailLoaded === false || !isCharacterFeatureEnabled(actor, 'diaries')
      || !quietPlan(chat, actor.id, now, () => currentActivityMessages(chat, actor.id, now + 1))) continue;
    const { runDirectLife } = await import('./dailyMomentRuntime');
    await scheduleBackgroundExecution(chat.id, () => runWithConversationExecutionLock(scope, chat.id, async lease => {
      if (!available(chat.id) || useChatStore.getState().getChat(chat.id) !== chat) return;
      recent.set(chat.id, Date.now());
      await runDirectLife(chat, actor, {
        isCurrentSource: () => Boolean(available(chat.id)) && !lease.aborted,
        getChats: () => useChatStore.getState().chats,
        getCharacters: () => useCharacterStore.getState().characters,
        getProfiles: () => useSettingsStore.getState().aiProfiles,
        applyChatRuntimePatch: useChatStore.getState().applyChatRuntimePatch,
      }, AbortSignal.any([stopped, lease]));
    }, stopped), stopped);
    return;
  }
}

type OpeningStage = OpeningBlock | 'busy' | 'ineligible' | 'no_profile' | 'generating' | 'no_send' | 'invalid_message'
  | 'stale' | 'checking' | 'unsupported' | 'committing' | 'not_persisted' | 'persisted';

// Called once by the worker that claimed a private plan, inside its existing
// lease. A public opening never turns the continuous conversation loop back on.
export async function offerQuietGroupMessage(chatId: string, wake: QuietPlanWake, signal: AbortSignal, isCurrent: () => boolean,
  observe?: (turn: 'invitation' | 'response', stage: OpeningStage) => void) {
  const profiles = useSettingsStore.getState().aiProfiles;
  const source = (invitation?: { message: import('../types/message').Message; peerId: string; peerMessageId: string;
    discussion?: NonNullable<ReturnType<typeof quietOpening>>['discussion'] }, onBlocked?: (reason: OpeningBlock) => void) => {
    const state = useChatStore.getState();
    const chat = state.getChat(chatId);
    if (signal.aborted || !isCurrent() || !chat || state.currentChatId === chatId || chat.isActive
      || !allowsQuietOpening(chat) || chat.runtimeDetailLoaded === false
      || useMessageStore.getState().messageWindowsByChatId[chatId]?.remoteNewerExhausted === false) return;
    const characters = useCharacterStore.getState().characters.filter(c => chat.memberIds.includes(c.id) && !c.deletedAt);
    const actor = characters.find(c => c.id === (invitation?.peerId ?? wake.actorId));
    if (!actor || actor.characterDetailLoaded === false || !isCharacterFeatureEnabled(actor, 'diaries')) return;
    const available = new Set(characters.filter(c => isCharacterAvailableForScheduling(c)
      && !isChatMemberMuted(chat, c.id)).map(c => c.id));
    if (!available.has(actor.id)) return;
    const rows = currentActivityMessages(chat, actor.id, Date.now() + 1, true)
      .filter(row => row.type === 'ai' || row.type === 'user').sort((a,b) => a.timestamp - b.timestamp);
    const readDiscussion = () => currentActivityMessages(chat, actor.id, Date.now() + 1, true, 'discussion');
    if (invitation) {
      const evidence = invitation.discussion ? readDiscussion() : rows;
      const claim = chat.scenarioState?.quietPlanWake;
      const last = rows.at(-1);
      if (!allowsQuietReply(chat) || !claim?.claimed || claim.planId !== wake.planId
        || claim.actorId !== wake.actorId || claim.at !== wake.at || claim.sourceAt !== wake.sourceAt
        || !last?.metadata?.proactiveOpening || last.id !== invitation.message.id || last.senderId !== wake.actorId
        || last.content !== invitation.message.content || Date.now() - last.timestamp > 60000
        || !evidence.some(row => row.id === invitation.peerMessageId && row.senderId === actor.id)
        || !available.has(wake.actorId)) return;
      const discussion = invitation.discussion;
      if (discussion && (!evidence.some(row => row.id === discussion.originalId && row.senderId === wake.actorId
        && semanticText(row.content, 200) === discussion.original)
        || !evidence.some(row => row.id === invitation.peerMessageId && row.senderId === actor.id
          && semanticText(row.content, 200) === discussion.comment))) return;
      return { chat, actor, characters, rows, opening: { key: last.id, peerId: actor.id, peerMessageId: invitation.peerMessageId, discussion,
        instruction: discussion
          ? '群友刚邀请你交流看法。original 是对方的原话，comment 是你当时的回应，question 是对方刚发的邀请。可以回应或婉拒。'
          : '群友刚邀请了你。只决定自己是否感兴趣，可以接受、拒绝、提出不同想法或不发。只说当前意愿，不描述自己做过或没做过什么，不假定有人带领、教学或提供工具，不向用户提问。只发一条简短文字或保持沉默。',
        evidence: discussion ? JSON.stringify({ original: discussion.original, comment: discussion.comment, question: last.content }) : last.content } };
    }
    const opening = quietOpening(chat, wake, rows, available, Date.now(), onBlocked, readDiscussion);
    if (opening) return { chat, actor, characters, rows, opening };
  };
  let noAnswer = false;
  const send = async (invitation?: Parameters<typeof source>[0]) => {
    const record = (stage: OpeningStage) => { observe?.(invitation ? 'response' : 'invitation', stage); };
    let blocked: OpeningStage = 'ineligible';
    const ready = source(invitation, reason => { blocked = reason; });
    if (!ready) return record(blocked);
    const { chat, actor, characters, rows, opening } = ready;
    const api = resolveTextProfileForCharacter(actor, profiles);
    if (!isAIProfileUsable(api)) return record('no_profile');
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(60000)]);
    const engine = resolveSessionEngine(chat);
    record('generating');
    const reply = await generateSpeakerMessage({
      chat: { ...chat, runtimeEventsV2: chat.runtimeEventsV2?.filter(e => e.visibility === 'public') },
      characters, speaker: actor, messages: rows, apiConfig: profiles, profiles, allowNoSend: true, signal: timeout,
      opening: opening.discussion ? {
        discussionEvidence: opening.evidence,
        instruction: '你是群聊中的一位成员。' + opening.instruction + discussionBoundary
          + '以下仅用于把握语气，不要复述指标。' + JSON.stringify(characterVoice(actor))
          + '只发一条简短文字，也可以保持沉默。只返回 {"delivery":"send","messages":[{"content":"发言"}],"conversationUpdate":null} 或 {"delivery":"no_send","messages":[],"conversationUpdate":null}。',
      } : { instruction: invitation ? opening.instruction : opening.instruction + '只发一条简短文字或保持沉默。只谈未来的想法和邀请，不谈现在的物品或准备情况。不要续接旧对话，不向用户索取回应。' },
    });
    if (timeout.aborted || !source(invitation)) return record('stale');
    if ('delivery' in reply) {
      noAnswer = reply.delivery === 'no_send';
      return record('no_send');
    }
    const parts = splitGeneratedRoundMessage(reply);
    if (parts.length !== 1 || parts[0].metadata?.attachments?.length || parts[0].metadata?.withdrawal?.withdrawn) return record('invalid_message');
    // A discussion cannot silently create an activity or an agreement through
    // structured fields even if the visible sentence passes the text check.
    if (opening.discussion && [reply, parts[0]].some(part => part.metadata?.activityUpdate
      || part.metadata?.outingReport || part.metadata?.groupText || part.socialEventHints?.length
      || part.metadata?.conversationUpdate?.items?.some(item => item.kind === 'commitment' || item.kind === 'decision')))
      return record('invalid_message');
    record('checking');
    const audience = opening.discussion ? (invitation ? 'discussionAnswer' : 'discussion') : (invitation ? 'answer' : 'group');
    if (!await supportedShare(api, chatId, opening.evidence, parts[0].content, timeout, audience)) return record('unsupported');
    const fresh = source(invitation);
    if (!fresh || fresh.actor !== actor || fresh.chat !== chat || fresh.opening.key !== opening.key || fresh.opening.peerId !== opening.peerId
      || fresh.opening.instruction !== opening.instruction || fresh.opening.evidence !== opening.evidence) return record('stale');
    const first = reply.messageParts?.[0] ?? reply;
    first.metadata = { ...first.metadata, proactiveOpening: true };
    const ops = directCommitOps();
    record('committing');
    const committed = await commitGeneratedMessageTurn({
      ...ops, chatId, chat, api, aiProfiles: profiles, characters, message: reply, currentMessages: rows,
      onCommit: args => engine.onMessageCommitted(args),
      updateCharacters: patches => ops.updateCharacters(patches.map(p => ({ id: p.id, updates: p.patch }))),
      getCurrentChat: id => useChatStore.getState().getChat(id),
      getCurrentCharacters: () => useCharacterStore.getState().characters,
      shouldContinue: () => !timeout.aborted && isCurrent() && useChatStore.getState().currentChatId !== chatId
        && (invitation ? allowsQuietReply(useChatStore.getState().getChat(chatId))
          : allowsQuietOpening(useChatStore.getState().getChat(chatId)))
        && useChatStore.getState().getChat(chatId)?.scenarioState?.quietPlanWake?.planId === wake.planId,
    });
    const message = committed.results[0]?.persistedMessage;
    record(message ? 'persisted' : 'not_persisted');
    if (message) return { message, peerId: opening.peerId, peerMessageId: opening.peerMessageId, discussion: opening.discussion };
  };
  const before = useChatStore.getState().getChat(chatId);
  const sent = await send();
  if (!sent) return;
  let answer: Awaited<ReturnType<typeof send>> = undefined;
  if (allowsQuietReply(useChatStore.getState().getChat(chatId))) {
    // The initiator is already occupied. Never wait on another room while
    // holding that person, or treat an unavailable peer as having declined.
    const finish = tryBeginCharacterWork(sent.peerId);
    if (!finish) {
      noAnswer = true;
      observe?.('response', 'busy');
    } else {
      try { answer = await send(sent); } finally { finish(); }
    }
  }
  if (before && (answer || noAnswer) && !signal.aborted && isCurrent() && useChatStore.getState().currentChatId !== chatId) {
    await useChatStore.getState().applyChatRuntimePatch(chatId, room =>
      afterQuietExchange(before, room, wake, answer ? [sent.message, answer.message] : [sent.message]));
  }
  return true;
}
