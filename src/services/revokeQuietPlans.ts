import type { GroupChat } from '../types/chat';
import { useChatStore } from '../stores/useChatStore';
import { allowsQuietPlans } from './personalActivity';

export async function revokeQuietPlans(chat: GroupChat, workspace: AbortSignal) {
  return useChatStore.getState().applyChatRuntimePatch(chat.id, latest => {
    if (workspace.aborted || !allowsQuietPlans(latest) || latest.runtimeDetailLoaded === false
      || latest.scenarioState?.allowQuietPlans !== chat.scenarioState?.allowQuietPlans) return null;
    return { scenarioState: { ...latest.scenarioState, allowQuietPlans: false, personalTimeRequests: undefined, quietPlanWake: null } };
  });
}
