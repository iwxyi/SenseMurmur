import { useChatStore } from '../stores/useChatStore';
import { useCharacterStore } from '../stores/useCharacterStore';
import { useSettingsStore } from '../stores/useSettingsStore';
import { useMessageStore } from '../stores/useMessageStore';
import { isAIProfileUsable } from '../types/settings';
import { getBackgroundExecutionPreferences } from './backgroundExecutionPreferences';
import { getCompanionshipRuntimeConfig } from './companionshipRuntimeConfig';
import { scheduleBackgroundExecution } from './backgroundExecutionScheduler';
import { runWithConversationExecutionLock } from './conversationExecutionLock';
import { messagesForDirectChat, directCommitOps, isDirectBackgroundActive } from './directBackgroundReply';
import { currentActivityMessages } from './factualMemory';
import { hasMultipleOpeningQuestions, planProactiveOpening, supportedShare } from './proactiveOpening';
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
  if (!actor || actor.characterDetailLoaded === false || !isAIProfileUsable(resolveTextProfileForCharacter(actor, useSettingsStore.getState().aiProfiles))) return;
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
    || !getCompanionshipRuntimeConfig().enableProactiveCare || !getBackgroundExecutionPreferences().maxActiveConversations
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
  const { isCharacterFeatureEnabled } = await import('./characterGenerationPolicy');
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
