import type { Message } from '../types/message';

export function isChatPreviewMessage(message: Message | null | undefined): message is Message {
  return Boolean(message && !message.isDeleted && message.type !== 'system' && message.type !== 'event' &&
    !(message.metadata?.avatarCall && message.metadata.withdrawal?.withdrawn));
}

export function sanitizeChatLatestMessage(message: Message | null | undefined): Message | null {
  return isChatPreviewMessage(message) ? message : null;
}

export function getLatestChatPreviewMessage(messages: ReadonlyArray<Message | null | undefined>): Message | null {
  let latest: Message | null = null;
  for (const message of messages) {
    if (isChatPreviewMessage(message) && (!latest || message.timestamp > latest.timestamp)) {
      latest = message;
    }
  }
  return latest;
}
