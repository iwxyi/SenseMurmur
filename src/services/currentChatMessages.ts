import type { Message } from '../types/message';
import type { GroupChat } from '../types/chat';
import { buildMessageIdentityKeys, getMessageRenderIdentity, messagesShareIdentity } from './messageIdentity';
import { isMessageBranchingEnabled, projectActiveBranchMessageViews } from './messageBranching';

export interface MessageWindowLike {
  messages?: Message[];
  activeLimit?: number;
  preserveBranchContext?: boolean;
}

export function pendingAgentTeamMediaMessages(chatId: string, sources: Message[]) {
  const latest = new Map<string, Message>();
  for (const message of sources) {
    if (message.chatId !== chatId || message.isDeleted || !message.metadata?.agentTeamMedia) continue;
    const attachment = message.metadata.attachments?.find((item) => item.kind === 'image');
    if (!attachment || !['queued', 'generating', 'ready', 'failed'].includes(attachment.status)) continue;
    const identity = getMessageRenderIdentity(message);
    const previous = latest.get(identity);
    const updatedAt = Math.max(0, ...message.metadata.attachments!.map((item) => item.updatedAt || 0));
    const previousUpdatedAt = previous
      ? Math.max(0, ...(previous.metadata?.attachments || []).map((item) => item.updatedAt || 0)) : -1;
    if (!previous || updatedAt >= previousUpdatedAt) latest.set(identity, message);
  }
  return [...latest.values()].sort(compareByTimeline);
}

function shouldKeepExistingMessage(existing: Message, incoming: Message) {
  return Boolean(incoming.isStreaming && !existing.isStreaming && messagesShareIdentity(existing, incoming));
}

function mergeProjectedMessage(existing: Message, incoming: Message) {
  if (shouldKeepExistingMessage(existing, incoming)) return existing;
  const nextMetadata = incoming.metadata && Object.keys(incoming.metadata).length
    ? {
        ...(existing.metadata || {}),
        ...incoming.metadata,
      }
    : existing.metadata;
  return {
    ...existing,
    ...incoming,
    id: existing.clientKey ? existing.id : incoming.id || existing.id,
    clientKey: existing.clientKey || incoming.clientKey,
    serverId: incoming.serverId || existing.serverId,
    metadata: nextMetadata,
    timestamp: existing.clientKey ? existing.timestamp : incoming.timestamp,
  };
}

function compareByTimeline(left: Message, right: Message) {
  if (left.timestamp !== right.timestamp) return left.timestamp - right.timestamp;
  if (left.type === 'event' && right.type !== 'event') return 1;
  if (left.type !== 'event' && right.type === 'event') return -1;
  return 0;
}

function normalizeContentForSignature(content: string) {
  return content.trim().replace(/\s+/g, ' ');
}

function buildSemanticMessageSignature(message: Message) {
  const content = normalizeContentForSignature(message.content);
  if (!content) return null;
  const narrativeTurnId = message.metadata?.narrativeTurn?.turnId || '';
  return JSON.stringify([message.type, message.senderId, narrativeTurnId, content]);
}

function hasMatchingNeighbor(params: {
  cachedMessages: Message[];
  activeMessages: Message[];
  cachedIndex: number;
  activeIndex: number;
}) {
  const previousCached = params.cachedMessages[params.cachedIndex - 1];
  const previousActive = params.activeMessages[params.activeIndex - 1];
  if (
    previousCached
    && previousActive
    && buildSemanticMessageSignature(previousCached) === buildSemanticMessageSignature(previousActive)
  ) return true;

  const nextCached = params.cachedMessages[params.cachedIndex + 1];
  const nextActive = params.activeMessages[params.activeIndex + 1];
  return Boolean(
    nextCached
    && nextActive
    && buildSemanticMessageSignature(nextCached) === buildSemanticMessageSignature(nextActive)
  );
}

function removeHydratedCacheDuplicates(cachedMessages: Message[], activeMessages: Message[], activeIdentityKeys: Set<string>) {
  if (!activeMessages.length || !cachedMessages.length) return cachedMessages;

  const activeBySignature = new Map<string, {
    identityKeys: Set<string>;
    branchIdentityKeys: Set<string>;
    legacyIndexes: number[];
  }>();
  activeMessages.forEach((message, index) => {
    if (message.isStreaming) return;
    const signature = buildSemanticMessageSignature(message);
    if (!signature) return;
    const matches = activeBySignature.get(signature) || {
      identityKeys: new Set<string>(), branchIdentityKeys: new Set<string>(), legacyIndexes: [],
    };
    for (const key of buildMessageIdentityKeys(message)) {
      matches.identityKeys.add(key);
      if (message.metadata?.branching) matches.branchIdentityKeys.add(key);
    }
    if (!message.metadata?.branching) matches.legacyIndexes.push(index);
    activeBySignature.set(signature, matches);
  });

  return cachedMessages.filter((message, cachedIndex) => {
    if (message.isStreaming) return true;
    // Most retained branch nodes are outside the active window. Skip content
    // normalization for those nodes since identity cannot match anyway.
    if (message.metadata?.branching && !sharesIdentityWithAnyActiveMessage(message, activeIdentityKeys)) return true;
    const signature = buildSemanticMessageSignature(message);
    if (!signature) return true;
    const matches = activeBySignature.get(signature);
    if (!matches) return true;
    // Text similarity is a legacy hydration aid. Branch nodes also require
    // a shared identity, even when many active messages have the same text.
    const identities = message.metadata?.branching ? matches.identityKeys : matches.branchIdentityKeys;
    if (identities.size && sharesIdentityWithAnyActiveMessage(message, identities)) return false;
    if (message.metadata?.branching) return true;
    return !matches.legacyIndexes.some((activeIndex) => {
      const activeMessage = activeMessages[activeIndex];
      return activeMessage.timestamp === message.timestamp || hasMatchingNeighbor({
        cachedMessages,
        activeMessages,
        cachedIndex,
        activeIndex,
      });
    });
  });
}

function buildMessageIdentitySet(messages: Message[]) {
  const keys = new Set<string>();
  for (const message of messages) {
    for (const key of buildMessageIdentityKeys(message)) keys.add(key);
  }
  return keys;
}

function sharesIdentityWithAnyActiveMessage(message: Message, activeIdentityKeys: Set<string>) {
  const keys = buildMessageIdentityKeys(message);
  if (!keys.length) return false;
  return keys.some((key) => activeIdentityKeys.has(key));
}

function getMessageRange(messages: Message[]) {
  if (!messages.length) return null;
  return messages.reduce((range, message) => ({
    min: Math.min(range.min, message.timestamp),
    max: Math.max(range.max, message.timestamp),
  }), { min: messages[0]?.timestamp ?? 0, max: messages[0]?.timestamp ?? 0 });
}

function shouldUseCachedWindowBase(cachedMessages: Message[], activeMessages: Message[]) {
  if (!cachedMessages.length) return false;
  if (!activeMessages.length) return true;
  if (cachedMessages.length <= activeMessages.length) return false;
  const cachedRange = getMessageRange(cachedMessages);
  const activeRange = getMessageRange(activeMessages);
  if (!cachedRange || !activeRange) return false;
  return activeRange.max >= cachedRange.min;
}

export function projectMergedChatMessages(params: {
  chatId: string;
  activeMessages: Message[];
  cachedWindow?: MessageWindowLike | null;
}) {
  const byId = new Map<string, Message>();
  const identityIndex = new Map<string, string>();
  const indexMessage = (identity: string, keys: string[]) => {
    for (const key of keys) identityIndex.set(key, identity);
  };
  const activeMessages = params.activeMessages.filter((message) => message.chatId === params.chatId);
  const cachedWindowLimit = params.cachedWindow?.activeLimit && params.cachedWindow.activeLimit > 0
    ? params.cachedWindow.activeLimit
    : 40;
  const preserveBranchContext = params.cachedWindow?.preserveBranchContext
    || params.cachedWindow?.messages?.some((message) => message.chatId === params.chatId && Boolean(message.metadata?.branching));
  const cachedWindowMessages = (params.cachedWindow?.messages || [])
    .filter((message) => message.chatId === params.chatId)
    .slice(preserveBranchContext ? undefined : -cachedWindowLimit);
  const activeIdentityKeys = buildMessageIdentitySet(activeMessages);
  const cachedMessages = removeHydratedCacheDuplicates(
    preserveBranchContext || shouldUseCachedWindowBase(cachedWindowMessages, activeMessages)
      ? cachedWindowMessages
      : cachedWindowMessages.filter((message) => sharesIdentityWithAnyActiveMessage(message, activeIdentityKeys)),
    activeMessages,
    activeIdentityKeys,
  );
  const candidates = [
    ...cachedMessages,
    ...activeMessages,
  ];

  for (const message of candidates) {
    const keys = buildMessageIdentityKeys(message);
    let identity: string | undefined;
    for (const key of keys) {
      identity = identityIndex.get(key);
      if (identity) break;
    }
    const existing = identity ? byId.get(identity) || null : null;

    if (!existing || !identity) {
      const nextIdentity = getMessageRenderIdentity(message);
      byId.set(nextIdentity, message);
      indexMessage(nextIdentity, keys);
      continue;
    }

    const merged = mergeProjectedMessage(existing, message);
    const nextIdentity = getMessageRenderIdentity(merged);
    if (nextIdentity !== identity) byId.delete(identity);
    byId.set(nextIdentity, merged);
    indexMessage(nextIdentity, buildMessageIdentityKeys(merged));
  }

  return Array.from(byId.values()).sort(compareByTimeline);
}

interface ChatMessageProjectionParams {
  chatId: string;
  chat?: Pick<GroupChat, 'sessionKind' | 'messageBranchState'> & Partial<Pick<GroupChat, 'mode'>> | null;
  activeMessages: Message[];
  cachedWindow?: MessageWindowLike | null;
  fallbackMessages?: Message[];
}

export function projectChatMessageViews(params: ChatMessageProjectionParams) {
  const branching = isMessageBranchingEnabled(params.chat);
  const mergedMessages = projectMergedChatMessages({
    ...params,
    cachedWindow: branching && params.cachedWindow
      ? { ...params.cachedWindow, preserveBranchContext: true }
      : params.cachedWindow,
  });
  if (!branching) {
    return { mergedMessages, loadedBranchMessages: mergedMessages, currentMessages: mergedMessages };
  }
  const branch = projectActiveBranchMessageViews(params.chat, mergedMessages, { fallbackMessages: params.fallbackMessages });
  const activeChatMessages = params.activeMessages.filter((message) => message.chatId === params.chatId);
  const activeRange = getMessageRange(activeChatMessages);
  // Branch selection needs the complete retained cache, but rendering should
  // stay within the store's current paging window. Use the active window's
  // timestamp range as the stable viewport boundary after projection.
  const branchIdentityKeys = buildMessageIdentitySet(branch.messages);
  const newestActiveMessage = activeChatMessages.at(-1);
  const activeWindowBelongsToBranch = Boolean(newestActiveMessage
    && sharesIdentityWithAnyActiveMessage(newestActiveMessage, branchIdentityKeys));
  const visibleBranchMessages = activeWindowBelongsToBranch && activeRange
    ? branch.messages.filter((message) => {
    if (message.timestamp >= activeRange.min && message.timestamp <= activeRange.max) return true;
    // Team media are durable task deliverables. Keep them visible on the
    // selected branch even after later review and delivery messages move the
    // paged viewport past them.
    return Boolean(message.metadata?.agentTeamMedia);
  })
    : branch.messages.slice(-Math.max(1, params.cachedWindow?.activeLimit || activeChatMessages.length || 40));
  const currentMessages = visibleBranchMessages;
  return { mergedMessages, loadedBranchMessages: branch.loadedMessages, currentMessages };
}

export function projectCurrentChatMessages(params: ChatMessageProjectionParams) {
  return projectChatMessageViews(params).currentMessages;
}
