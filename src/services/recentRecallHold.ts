import type { Message } from '../types/message';
import { messagesShareIdentity } from './messageIdentity';
import { getWorkspaceSignal } from './workspaceLifecycle';

// No event, archive entry or profile. Scope the hint to the assessed turn;
// a late assessment cannot affect a newer user message or another workspace.
type Hint = Pick<Message, 'id' | 'chatId' | 'clientKey' | 'serverId' | 'content'>;
const holds = new WeakMap<AbortSignal, Map<string, Hint>>();

export function rememberRecallHold(actor: string, message: Message, hold: boolean, signal: AbortSignal) {
  if (signal.aborted) return;
  const entries = holds.get(signal) ?? new Map<string, Hint>();
  const key = JSON.stringify([message.chatId, actor, message.timestamp]);
  entries.delete(key);
  if (hold) {
    const { id, chatId, clientKey, serverId, content } = message;
    entries.set(key, { id, chatId, clientKey, serverId, content });
    const first = entries.keys().next();
    if (entries.size > 48 && !first.done) entries.delete(first.value);
  }
  holds.set(signal, entries);
}

export function hasRecallHold(actor: string, message: Message) {
  const saved = holds.get(getWorkspaceSignal())?.get(JSON.stringify([message.chatId, actor, message.timestamp]));
  return Boolean(saved && saved.content === message.content && messagesShareIdentity(saved, message));
}
