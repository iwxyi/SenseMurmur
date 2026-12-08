import { create } from 'zustand';
import type { AssistantSkillPermission } from './assistantSkills';
import { getWorkspaceSignal } from './workspaceLifecycle';

type Decision = 'once' | 'always' | 'deny';
type PermissionResult = Decision | 'timeout' | 'cancelled' | 'busy';
interface PermissionRequest {
  id: string;
  permission: AssistantSkillPermission;
  detail: string;
  allowAlways: boolean;
  decide: (decision: Decision) => void;
  cancel: () => void;
}

export const useAssistantPermissionRequests = create<Record<string, PermissionRequest | undefined>>(() => ({}));
let nextPermissionRequestId = 0;

export function requestAssistantPermission(
  chatId: string, permission: AssistantSkillPermission, detail: string, signal?: AbortSignal, allowAlways = true,
) {
  const workspaceSignal = getWorkspaceSignal();
  signal = signal ? AbortSignal.any([signal, workspaceSignal]) : workspaceSignal;
  if (signal.aborted) return Promise.resolve<PermissionResult>('cancelled');
  if (useAssistantPermissionRequests.getState()[chatId]) return Promise.resolve<PermissionResult>('busy');
  return new Promise<PermissionResult>((resolve) => {
    const abort = () => finish('cancelled');
    const decide = (decision: Decision) => finish(decision === 'always' && !allowAlways ? 'deny' : decision);
    const finish = (result: PermissionResult) => {
      if (useAssistantPermissionRequests.getState()[chatId]?.decide !== decide) return;
      signal?.removeEventListener('abort', abort);
      clearTimeout(timeout);
      useAssistantPermissionRequests.setState((state) => {
        const next = { ...state };
        delete next[chatId];
        return next;
      }, true);
      resolve(result);
    };
    const timeout = setTimeout(() => finish('timeout'), 120_000);
    signal?.addEventListener('abort', abort, { once: true });
    useAssistantPermissionRequests.setState({
      [chatId]: { id: `agent-permission-${++nextPermissionRequestId}`, permission, detail, allowAlways, decide, cancel: abort },
    });
  });
}
