import { pendingImageUpload } from './referenceImageCache';
import type { Message } from '../types/message';
import { useChatStore } from '../stores/useChatStore';
import { useMessageStore } from '../stores/useMessageStore';
import { useSettingsStore } from '../stores/useSettingsStore';
import { getRichMediaQueueSnapshot, processRichMessageMedia } from './richMessageMedia';
import { readAuthSnapshot } from './authSnapshot';
import { isCloudSyncEnabled } from './cloudSyncPreference';
import { getWorkspaceSignal } from './workspaceLifecycle';
import { isRecoverableMediaAttachment } from './recoverableMediaTask';

const RECOVERY_RECHECK_MS = 60_000;
let recoveryWatcher: { signal: AbortSignal; unsubscribe: () => void } | null = null;
const scheduledTasks = new Map<string, number>();

function mediaTaskKeys(message: Message) {
  return (message.metadata?.attachments || []).filter(isRecoverableMediaAttachment)
    .map((attachment) => `${message.id}:${attachment.id}:${attachment.mediaTaskId || attachment.generationJobId}`);
}

function canAffectMediaRecovery(message: Message) {
  return message.isDeleted || Boolean(message.metadata?.attachments?.length);
}

export function findPendingVideoMessages(messages: Message[], activeChatIds: Set<string>, requiresServerId: boolean) {
  const latest = new Map<string, Message>();
  for (const message of messages) {
    const previous = latest.get(message.id);
    if (previous?.isDeleted) continue;
    if (message.isDeleted) {
      latest.set(message.id, message);
      continue;
    }
    if (previous) {
      const attachments = new Map((previous.metadata?.attachments || []).map((attachment) => [attachment.id, attachment]));
      for (const attachment of message.metadata?.attachments || []) {
        const prior = attachments.get(attachment.id);
        if (!prior || attachment.updatedAt >= prior.updatedAt) attachments.set(attachment.id, attachment);
      }
      const previousUpdatedAt = Math.max(0, ...(previous.metadata?.attachments || []).map((attachment) => attachment.updatedAt || 0));
      const updatedAt = Math.max(0, ...(message.metadata?.attachments || []).map((attachment) => attachment.updatedAt || 0));
      const preferred = updatedAt > previousUpdatedAt || (updatedAt === previousUpdatedAt && !previous.serverId && message.serverId)
        ? message : previous;
      latest.set(message.id, { ...preferred, metadata: { ...preferred.metadata, attachments: [...attachments.values()] } });
      continue;
    }
    latest.set(message.id, message);
  }
  return [...latest.values()].filter((message) => !message.isDeleted && activeChatIds.has(message.chatId)
    && (!requiresServerId || Boolean(message.serverId))
    && (message.metadata?.attachments?.some(isRecoverableMediaAttachment) || false));
}

/** Reconcile submitted media by its saved request key, then resume accepted tasks. */
export async function recoverBackgroundVideoTasks() {
  const workspaceSignal = getWorkspaceSignal();
  await Promise.all([
    useChatStore.persist.hasHydrated() ? Promise.resolve() : useChatStore.persist.rehydrate(),
    useMessageStore.persist.hasHydrated() ? Promise.resolve() : useMessageStore.persist.rehydrate(),
    useSettingsStore.persist.hasHydrated() ? Promise.resolve() : useSettingsStore.persist.rehydrate(),
  ]);
  if (workspaceSignal.aborted || getWorkspaceSignal() !== workspaceSignal) return 0;
  if (recoveryWatcher?.signal === workspaceSignal) return 0;
  recoveryWatcher?.unsubscribe();
  scheduledTasks.clear();
  const scan = () => {
    if (workspaceSignal.aborted || getWorkspaceSignal() !== workspaceSignal) return 0;
    const state = useMessageStore.getState();
    const activeChatIds = new Set(useChatStore.getState().chats.filter((chat) => chat.deletedAt == null).map((chat) => chat.id));
    const requiresServerId = readAuthSnapshot().mode === 'cloud' && isCloudSyncEnabled();
    const messages = findPendingVideoMessages([
      ...state.messages,
      ...Object.values(state.messageWindowsByChatId).flatMap((window) => window.messages),
    ], activeChatIds, requiresServerId);
    const active = new Set(getRichMediaQueueSnapshot().map((entry) => `${entry.messageId}:${entry.attachmentId}`));
    const now = Date.now();
    let dispatched = 0;
    for (const message of messages) {
      const keys = mediaTaskKeys(message);
      const fresh = keys.filter((key) => {
        const lastScheduled = scheduledTasks.get(key);
        return ![...active].some((entryKey) => key.startsWith(`${entryKey}:`))
          && (lastScheduled === undefined || now - lastScheduled >= RECOVERY_RECHECK_MS);
      });
      if (!fresh.length) continue;
      fresh.forEach((key) => scheduledTasks.set(key, now));
      dispatched += fresh.length;
      const candidates = message.metadata?.attachments?.filter(attachment => isRecoverableMediaAttachment(attachment)
        && fresh.includes(`${message.id}:${attachment.id}:${attachment.mediaTaskId || attachment.generationJobId}`)) || [];
      const resume = async () => {
        const ids: string[] = [];
        for (const item of candidates) {
          if (item.pendingImageUpload) {
            if (!requiresServerId || !item.generationJobId || (typeof navigator !== 'undefined' && navigator.onLine === false)) continue;
            // Other devices see the pending marker but do not own the bytes.
            if (!await pendingImageUpload(message.chatId, item.id, item.generationJobId)) continue;
            const current = useMessageStore.getState();
            if (workspaceSignal.aborted || !isCloudSyncEnabled() || current.messages !== state.messages
              || current.messageWindowsByChatId !== state.messageWindowsByChatId) return;
          }
          ids.push(item.id);
        }
        if (!ids.length) return;
        await processRichMessageMedia({
          message, attachmentIds: ids,
          aiProfiles: useSettingsStore.getState().aiProfiles,
          upsertMessage: (next) => useMessageStore.getState().upsertMessage(next),
        });
      };
      void resume().catch((error) => {
        console.error('[media-task:recovery-processing-failed]', error);
      });
    }
    return dispatched;
  };
  let pending = false;
  const unsubscribe = useMessageStore.subscribe((next, previous) => {
    if (pending) return;
    if (next.messageWindowsByChatId === previous.messageWindowsByChatId) {
      if (next.messages === previous.messages) return;
      // Plain text updates cannot add, supersede, or hide a recoverable attachment.
      if (!next.messages.some(canAffectMediaRecovery) && !previous.messages.some(canAffectMediaRecovery)) return;
    }
    pending = true;
    queueMicrotask(() => { pending = false; scan(); });
  });
  const timer = setInterval(scan, RECOVERY_RECHECK_MS);
  const reconnect = () => { scheduledTasks.clear(); scan(); };
  if (typeof window !== 'undefined') window.addEventListener('online', reconnect);
  const cleanup = () => {
    clearInterval(timer);
    if (typeof window !== 'undefined') window.removeEventListener('online', reconnect);
    unsubscribe();
    workspaceSignal.removeEventListener('abort', cleanup);
    if (recoveryWatcher?.signal === workspaceSignal) recoveryWatcher = null;
    scheduledTasks.clear();
  };
  workspaceSignal.addEventListener('abort', cleanup, { once: true });
  recoveryWatcher = { signal: workspaceSignal, unsubscribe: cleanup };
  return scan();
}
