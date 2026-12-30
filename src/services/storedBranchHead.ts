import type { MessageBranchState } from '../types/chat';

export function normalizeId(value: unknown) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function storedBranchHead(state: MessageBranchState | null | undefined) {
  const ref = state?.refs?.[state.activeBranchName || 'main'];
  return ref ? normalizeId(ref.headNodeId) : normalizeId(state?.activeLeafNodeId);
}
