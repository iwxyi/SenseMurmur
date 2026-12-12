import type { Message } from '../types/message';

export type MessageIdentityLike = Pick<Message, 'id' | 'clientKey' | 'serverId' | 'chatId' | 'metadata'>;

export function isLocalOnlyMessageId(id: string | undefined | null) {
  return Boolean(id && /^local[-_]/i.test(id));
}

export function buildMessageIdentityKeys(message: MessageIdentityLike) {
  const keys: string[] = [];
  const storyChoiceSelection = message.metadata?.storyChoiceSelection;
  if (storyChoiceSelection) {
    const sourceMessageId = storyChoiceSelection.sourceMessageId || 'unknown-source';
    const choiceEpoch = storyChoiceSelection.choiceEpoch || 'unknown-epoch';
    const choiceKey = storyChoiceSelection.branchId || storyChoiceSelection.label || storyChoiceSelection.prompt || '';
    if (choiceKey) keys.push(`story-choice:${sourceMessageId}:${choiceEpoch}:${choiceKey}`);
  }
  if (message.clientKey) keys.push(`client:${message.clientKey}`);
  const serverIdFromMessageId = message.id && !isLocalOnlyMessageId(message.id) ? message.id : undefined;
  if (message.id) {
    keys.push(`id:${message.id}`);
    if (serverIdFromMessageId) keys.push(`server:${serverIdFromMessageId}`);
  }
  if (message.serverId) {
    const serverKey = `server:${message.serverId}`;
    if (keys.at(-1) !== serverKey) keys.push(serverKey);
  }
  return keys;
}

export function messagesShareIdentity(left: MessageIdentityLike, right: MessageIdentityLike) {
  if (left.chatId && right.chatId && left.chatId !== right.chatId) return false;
  const leftKeys = new Set(buildMessageIdentityKeys(left));
  return buildMessageIdentityKeys(right).some((key) => leftKeys.has(key));
}

export function getMessageRenderIdentity(message: MessageIdentityLike) {
  return message.clientKey || message.id || message.serverId || 'message';
}
