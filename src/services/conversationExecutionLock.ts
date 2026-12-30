import { ChatExecutionLeaseOwnedError, runWithChatExecutionLease } from './chatExecutionLease';

export function conversationExecutionLockName(scope: string, chatId: string) {
  return `pneumata-conversation-${scope}\n${chatId}`;
}

/** Keep the lock across generation, commit and continuation writes. */
export async function runWithConversationExecutionLock<T>(
  scope: string,
  chatId: string,
  work: (signal: AbortSignal, quietDeferredUntil?: number) => Promise<T>,
  signal?: AbortSignal,
  quietActorId?: string,
): Promise<T> {
  if (!navigator.locks?.request) throw new Error('此浏览器不支持安全的多标签页会话运行');
  return navigator.locks.request(conversationExecutionLockName(scope, chatId), { ifAvailable: true }, async (lock) => {
    if (!lock) throw new ChatExecutionLeaseOwnedError('此会话已在另一个标签页运行');
    if (quietActorId === undefined) return runWithChatExecutionLease(chatId, work, signal);
    return navigator.locks.request(`pneumata-quiet-actor-${scope}\n${quietActorId}`, { ifAvailable: true }, async actor => {
      if (!actor) throw new ChatExecutionLeaseOwnedError('该角色正在另一个标签页处理预约');
      return runWithChatExecutionLease(chatId, work, signal, quietActorId);
    });
  });
}
