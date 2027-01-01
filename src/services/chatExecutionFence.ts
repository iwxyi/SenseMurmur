export interface ChatExecutionFence {
  ownerId: string;
  generation: number;
}

const activeFences = new Map<string, ChatExecutionFence>();

export function setChatExecutionFence(chatId: string, fence: ChatExecutionFence) {
  activeFences.set(chatId, fence);
}

export function clearChatExecutionFence(chatId: string, fence: ChatExecutionFence) {
  const current = activeFences.get(chatId);
  if (current?.ownerId === fence.ownerId && current.generation === fence.generation) activeFences.delete(chatId);
}

export function getChatExecutionFence(chatId: string) {
  const fence = activeFences.get(chatId);
  return fence ? { ...fence } : undefined;
}

// Only wait for acquisition, never for the work that may itself flush patches.
const acquisitions = new Map<string, Set<Promise<void>>>();

export function beginFenceAcquisition(chatId: string) {
  const pending = acquisitions.get(chatId) ?? new Set<Promise<void>>();
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  pending.add(ready);
  acquisitions.set(chatId, pending);
  return () => {
    pending.delete(ready);
    if (!pending.size) acquisitions.delete(chatId);
    release();
  };
}

export function pendingFenceAcquisition(chatId: string) {
  const pending = acquisitions.get(chatId);
  return pending && !activeFences.has(chatId) ? Promise.all(pending) : undefined;
}
