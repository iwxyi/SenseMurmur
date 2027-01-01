import type { Message, NarrativeBlock } from '../../types/message';
import { buildMessageIdentityKeys } from '../../services/messageIdentity';
import { collectActiveBranchEvidence, isMessageBranchingEnabled, projectActiveBranchMessages } from '../../services/messageBranching';
import { mergeMessages } from '../../stores/messageStoreMerge';
import { buildStoryNodeProgress } from '../../services/storyNodeProgress';
import { buildChatRenderItems, type ChatRenderItem } from './chatRenderModel';
import { shouldRenderEventMessage, type EventRenderFlags } from './eventMessagePresentation';
import type { NarrativeStoryChoiceOption } from './messageBubblePresentation';
import { getVisibleNarrativeDisplayBlocks } from './messageListPresentation';

export type MessageListRenderKind =
  | ChatRenderItem['renderKind']
  | 'narrative-block'
  | 'narrative-progress'
  | 'avatar-call'
  | 'story-choice';

export type CompletedAvatarCall = { id: string; startedAt: number; endedAt: number; estimated?: boolean; mode?: 'voice' | 'video'; videoSessionIds?: string[] };

export function getAvatarCallBranchEvidence(
  chat: Parameters<typeof projectActiveBranchMessages>[0],
  messages: Message[],
) {
  const state = chat?.messageBranchState;
  const head = state?.refs?.[state.activeBranchName || 'main']?.headNodeId || state?.activeLeafNodeId;
  if (!chat || !head || !isMessageBranchingEnabled(chat) ||
    !Object.values(state?.refs || {}).some((ref) => ref.headNodeId && ref.headNodeId !== head) ||
    !messages.some((message) => message.metadata?.avatarCall)) return undefined;
  return collectActiveBranchEvidence(chat, messages, (message) => Boolean(message.metadata?.avatarCall));
}

export function isVerifiedAvatarCallMessage(message: Message, evidence?: ReadonlySet<string>) {
  const node = message.metadata?.branching;
  return !evidence || !node || [node.nodeId, message.id, message.clientKey, message.serverId]
    .some((id) => id !== undefined && evidence.has(id));
}

export function mergeAvatarCallHistory(
  callId: string,
  history: Message[],
  context: { chat: Parameters<typeof projectActiveBranchMessages>[0]; messages: Message[] },
  visible: ChatRenderItem[],
) {
  const merged = mergeMessages(history, context.messages);
  const projected = projectActiveBranchMessages(context.chat, merged);
  const evidence = getAvatarCallBranchEvidence(context.chat, merged);
  const visibleByIdentity = new Map(visible.flatMap((entry) =>
    buildMessageIdentityKeys(entry.message).map((identity) => [identity, entry] as const),
  ));
  const transcript = projected.filter((message) =>
    message.metadata?.avatarCall?.id === callId && (message.type === 'user' || message.type === 'ai') &&
    isVerifiedAvatarCallMessage(message, evidence)
  );
  return buildChatRenderItems(transcript).map((entry) =>
    buildMessageIdentityKeys(entry.message).map((identity) => visibleByIdentity.get(identity)).find(Boolean) ?? entry,
  );
}

export interface MessageListRenderItem {
  key: string;
  message: Message;
  sourceItem: ChatRenderItem;
  pending: boolean;
  renderKind: MessageListRenderKind;
  block?: NarrativeBlock;
  blockIndex?: number;
  completeNarrativeReveal?: boolean;
  callMessages?: ChatRenderItem[];
  callRecord?: CompletedAvatarCall;
}

const serverAvatarCallId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function callSettlementIds(call: CompletedAvatarCall) {
  // Older video calls used the room UUID itself as their timeline ID.
  const ids = Array.isArray(call.videoSessionIds) ? call.videoSessionIds : call.mode === 'voice' ? [] : [call.id];
  return [...new Set(ids.filter(id => typeof id === 'string' && serverAvatarCallId.test(id)))];
}

export function getUnfinishedAvatarCallIds(messages: Message[]) {
  const unfinished = new Set<string>();
  const finished = new Set<string>();
  for (const message of messages) {
    const call = message.metadata?.avatarCall;
    // The records endpoint only accepts server room IDs. Locally completed legacy calls can still render below.
    if (!call || typeof call.id !== 'string' || !serverAvatarCallId.test(call.id) || message.isDeleted || message.isStreaming) continue;
    if (message.type === 'system' && Number.isFinite(call.endedAt)) finished.add(call.id);
    else if (message.type === 'system' || message.type === 'user' || message.type === 'ai') unfinished.add(call.id);
  }
  return [...unfinished].filter((id) => !finished.has(id));
}

export function buildMessageListRenderItems(params: {
  messages: Message[];
  eventRenderFlags: EventRenderFlags;
  showDeveloperDetails: boolean;
  storyChoiceMessageId?: string | null;
  storyChoiceOptions?: NarrativeStoryChoiceOption[];
  recoveredCalls?: CompletedAvatarCall[];
}): MessageListRenderItem[] {
  const baseItems = buildChatRenderItems(params.messages)
    .filter((item) => item.renderKind !== 'event' || shouldRenderEventMessage(item.message, params.eventRenderFlags));
  const flattened: MessageListRenderItem[] = [];
  const callEnds = new Map<string, ChatRenderItem>();
  const callAnchors = new Map<string, ChatRenderItem>();
  const callMessages = new Map<string, ChatRenderItem[]>();
  for (const item of baseItems) {
    const call = item.message.metadata?.avatarCall;
    if (!call) continue;
    if (item.message.type === 'system' && Number.isFinite(call.endedAt)) callEnds.set(call.id, item);
    if (item.message.type === 'system' || item.message.type === 'user' || item.message.type === 'ai') callAnchors.set(call.id, item);
    if (item.message.type === 'user' || item.message.type === 'ai') {
      const entries = callMessages.get(call.id) || [];
      entries.push(item);
      callMessages.set(call.id, entries);
    }
  }
  const recovered = new Map(params.recoveredCalls?.map((call) => [call.id, call]));

  for (const item of baseItems) {
    const call = item.message.metadata?.avatarCall;
    if (call) {
      const canonicalEnd = callEnds.get(call.id);
      const actual = canonicalEnd?.message.metadata?.avatarCall;
      const record = actual?.endedAt !== undefined ? { ...actual, endedAt: actual.endedAt } : recovered.get(call.id);
      const anchor = canonicalEnd ?? callAnchors.get(call.id);
      if (record && anchor === item) {
        const key = `avatar-call-${call.id}`;
        const message: Message = canonicalEnd ? item.message : {
          ...item.message, id: key, clientKey: undefined, serverId: undefined, type: 'system', timestamp: record.endedAt,
        };
        flattened.push({ key, message, sourceItem: item, pending: false, renderKind: 'avatar-call',
          callMessages: callMessages.get(call.id) || [], callRecord: record });
        continue;
      }
      if (item.message.type === 'system' || (record && (item.message.type === 'user' || item.message.type === 'ai'))) continue;
    }
    if (item.renderKind !== 'narrative') {
      flattened.push({
        key: item.key,
        message: item.message,
        sourceItem: item,
        pending: item.pending,
        renderKind: item.renderKind,
      });
      continue;
    }

    const showStoryChoices = item.message.id === params.storyChoiceMessageId
      && (params.storyChoiceOptions?.length ?? 0) > 0;
    const blocks = getVisibleNarrativeDisplayBlocks(item.message, params.showDeveloperDetails);
    if (!blocks.length) {
      if (showStoryChoices) {
        flattened.push({
          key: `${item.key}:story-choice`,
          message: item.message,
          sourceItem: item,
          pending: item.pending,
          renderKind: 'story-choice',
        });
      }
      continue;
    }

    blocks.forEach((block, index) => {
      const blockKey = `${item.key}:block:${block.id || index}`;
      flattened.push({
        key: blockKey,
        message: item.message,
        sourceItem: item,
        pending: item.pending,
        renderKind: 'narrative-block',
        block,
        blockIndex: index,
        completeNarrativeReveal: index === 0,
      });
    });
    if (buildStoryNodeProgress(item.message)) {
      flattened.push({
        key: `${item.key}:story-progress`,
        message: item.message,
        sourceItem: item,
        pending: item.pending,
        renderKind: 'narrative-progress',
      });
    }
    if (showStoryChoices) {
      flattened.push({
        key: `${item.key}:story-choice`,
        message: item.message,
        sourceItem: item,
        pending: item.pending,
        renderKind: 'story-choice',
      });
    }
  }

  return flattened;
}
