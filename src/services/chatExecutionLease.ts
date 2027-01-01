import type { GroupChat } from '../types/chat';
import { sameQuietCheckpoint } from './quietReviewSchedule';
import { commitBufferedPersistenceWrites } from '../stores/storePersistenceScope';
import { scopedStorageKey } from '../constants/brand';
import { getLocalDataUserId } from './authStorageScope';
import { v4 as createLeaseOwnerId } from 'uuid';
import { readAuthSnapshot } from './authSnapshot';
import { isCloudSyncEnabled } from './cloudSyncPreference';
import { api, ApiError } from './api';
import { isNetworkError } from './apiErrorMessage';
import { beginFenceAcquisition, clearChatExecutionFence, getChatExecutionFence, setChatExecutionFence, type ChatExecutionFence } from './chatExecutionFence';
import { canAttemptOnlineSync, getCloudSyncSkipDiagnostics } from '../stores/storeSyncHelpers';

const LEASE_RENEW_INTERVAL_MS = 15_000;
const LEASE_OWNED_RETRY_MS = 5_000;
const FENCED_WRITE_CONFIRM_TIMEOUT_MS = 45_000;
const lostLeases = new Map<string, Error>();
const activeLeaseRefreshers = new Map<string, { fence: ChatExecutionFence; refresh: () => Promise<void> }>();

function leaseKey(chatId: string, fence: ChatExecutionFence) {
  return `${chatId}:${fence.ownerId}:${fence.generation}`;
}

function abortAsCancellation(controller: AbortController, reason: unknown) {
  if (controller.signal.aborted) return;
  const message = reason instanceof Error ? reason.message : '会话运行权已丢失';
  controller.abort(new DOMException(message, 'AbortError'));
}

async function confirmFencedWrites(chatId: string, fence: ChatExecutionFence, signal?: AbortSignal) {
  const [{ useMessageStore }, { useChatStore }] = await Promise.all([
    import('../stores/useMessageStore'), import('../stores/useChatStore'),
  ]);
  const belongsToChat = (op: { chatId: string } | { entityId: string }) =>
    ('chatId' in op ? op.chatId : op.entityId) === chatId;
  const readPending = () => [...useMessageStore.getState().pendingOperations, ...useChatStore.getState().pendingOperations]
    .filter(op => belongsToChat(op) && op.executionFence?.ownerId === fence.ownerId && op.executionFence.generation === fence.generation);
  let pending = readPending();
  if (!pending.length) return;
  if (typeof navigator !== 'undefined' && !navigator.onLine) throw new Error('本次会话仍有待同步结果；联网后请核对同步状态');
  if (!canAttemptOnlineSync()) {
    const reasons = getCloudSyncSkipDiagnostics().reasons;
    throw new Error(`本次会话仍有待同步结果：云同步暂不可用（${reasons.join('、') || '工作区未就绪'}）`);
  }
  // Each store flushes at most three operations. Keep draining while the
  // current lease owns the writes, including parent messages and chat patches.
  const deadline = Date.now() + FENCED_WRITE_CONFIRM_TIMEOUT_MS;
  let rounds = 0;
  while (pending.length && Date.now() < deadline && rounds < 12) {
    signal?.throwIfAborted();
    if (pending.some(op => op.status === 'pending')) {
      // A message can enqueue another chat edit. Recheck each queue without flushing unrelated work.
      for (const store of [useChatStore, useMessageStore, useChatStore]) {
        const { pendingOperations, flushPendingOperations } = store.getState();
        if (!pendingOperations.some(op => op.status === 'pending' && belongsToChat(op))) continue;
        await flushPendingOperations();
        signal?.throwIfAborted();
      }
      pending = readPending();
    }
    if (!pending.length || pending.some(op => op.status === 'failed')) break;
    // An upload already owned by a background worker only needs its acknowledgement.
    const syncing = pending.some(op => op.status === 'syncing');
    if (!syncing) rounds += 1;
    const retryTimes = pending.filter(op => op.status === 'pending' && op.retryAt).map(op => op.retryAt!);
    if (!syncing && !retryTimes.length) continue;
    const remaining = deadline - Date.now();
    const delay = retryTimes.length ? Math.max(50, Math.min(5_000, Math.min(...retryTimes) - Date.now())) : remaining;
    await new Promise<void>((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer);
        unsubscribeMessages?.();
        unsubscribeChats?.();
        signal?.removeEventListener('abort', finish);
        if (signal?.aborted) reject(signal.reason);
        else resolve();
      };
      const changed = (state: { pendingOperations: unknown[] }, previous: typeof state) => {
        if (state.pendingOperations === previous.pendingOperations) return;
        const next = readPending();
        if (next.length !== pending.length || next.some((op, i) => op !== pending[i])) finish();
      };
      const timer = setTimeout(finish, Math.min(delay, remaining));
      const unsubscribeMessages = syncing ? useMessageStore.subscribe(changed) : undefined;
      const unsubscribeChats = syncing ? useChatStore.subscribe(changed) : undefined;
      signal?.addEventListener('abort', finish, { once: true });
    });
    pending = readPending();
  }
  if (pending.length) {
    const reason = pending.find((operation) => operation.lastError)?.lastError;
    const summary = pending.map((operation) => {
      const kind = 'kind' in operation ? String(operation.kind) : '更新';
      const label = 'targetLabel' in operation && operation.targetLabel ? `「${operation.targetLabel}」` : '';
      const attempts = 'attemptCount' in operation ? `，尝试 ${operation.attemptCount}` : '';
      return `${kind}${label}（${operation.status}${attempts}）`;
    }).join('、');
    throw new Error(`本次会话仍有待同步结果${reason ? `：${reason}` : `；未确认操作：${summary || '状态未知'}`}`);
  }
}

export function assertChatExecutionLease(chatId: string) {
  const auth = readAuthSnapshot();
  if (auth.mode !== 'cloud' || !auth.token || !isCloudSyncEnabled()) return;
  const fence = getChatExecutionFence(chatId);
  if (!fence) return;
  const error = lostLeases.get(leaseKey(chatId, fence));
  if (error) throw error;
}

export async function refreshChatExecutionLeaseBeforeWrite(chatId: string) {
  const active = activeLeaseRefreshers.get(chatId);
  if (active) await active.refresh();
  assertChatExecutionLease(chatId);
}

// A paid action must not race the buffered local snapshot or the cloud
// acknowledgement of its claim. The caller holds the conversation lock.
export async function commitChatExecutionCheckpoint(chatId: string, signal: AbortSignal,
  expected?: { room: GroupChat; addedEventIds: string[] }) {
  signal.throwIfAborted();
  const user = getLocalDataUserId();
  const session = readAuthSnapshot();
  const fence = getChatExecutionFence(chatId);
  const check = () => {
    signal.throwIfAborted();
    const current = getChatExecutionFence(chatId);
    const auth = readAuthSnapshot();
    if (user !== getLocalDataUserId() || auth.generation !== session.generation || auth.mode !== session.mode
      || Boolean(auth.token) !== Boolean(session.token) || current?.ownerId !== fence?.ownerId || current?.generation !== fence?.generation
      || (!fence && auth.mode === 'cloud' && auth.token && isCloudSyncEnabled())) {
      throw new Error('会话执行环境已变更，请核对当前进度');
    }
    assertChatExecutionLease(chatId);
  };
  check();
  await commitBufferedPersistenceWrites([scopedStorageKey(`chats-${user}`)]);
  check();
  if (fence) {
    await confirmFencedWrites(chatId, fence, signal);
    check();
  }
  // A successful sync response can still omit fields rejected by the
  // timestamp merge. Verify the actual claim before any paid continuation.
  if (expected) {
    const { readCommittedChatForExecution, useChatStore } = await import('../stores/useChatStore');
    check();
    const saved = await readCommittedChatForExecution(chatId);
    check();
    const current = useChatStore.getState().getChat(chatId);
    if (!saved || !current || !sameQuietCheckpoint(expected.room, saved) || !sameQuietCheckpoint(expected.room, current)
      || expected.addedEventIds.some(id => !saved.runtimeEventsV2?.some(event => event.id === id))) {
      throw new Error('未能确认个人预约和结果已保存，请同步后核对');
    }
  }
  if (fence) {
    await refreshChatExecutionLeaseBeforeWrite(chatId);
    check();
  }
}

export class ChatExecutionLeaseOwnedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChatExecutionLeaseOwnedError';
  }
}

function waitForLeaseRetry(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason || new Error('任务已取消'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

function leaseConnectionFailed(error: unknown) {
  return (error instanceof TypeError && isNetworkError(error)) ||
    (error instanceof ApiError && [500, 502, 503, 504].includes(error.status ?? 0));
}

export async function runWithChatExecutionLease<T>(chatId: string, work: (signal: AbortSignal, quietDeferredUntil?: number) => Promise<T>, externalSignal?: AbortSignal, quietActorId?: string): Promise<T> {
  if (externalSignal?.aborted) throw externalSignal.reason || new Error('任务已取消');
  const auth = readAuthSnapshot();
  if (auth.mode !== 'cloud' || !auth.token || !isCloudSyncEnabled()) {
    const controller = new AbortController();
    const onAbort = () => abortAsCancellation(controller, externalSignal?.reason);
    externalSignal?.addEventListener('abort', onAbort, { once: true });
    try {
      const result = await work(controller.signal);
      if (controller.signal.aborted) throw controller.signal.reason;
      return result;
    }
    finally { externalSignal?.removeEventListener('abort', onAbort); }
  }

  const ownerId = createLeaseOwnerId();
  const acquire = () => api.acquireChatExecutionLease(chatId, ownerId, quietActorId);
  let lease: Awaited<ReturnType<typeof api.acquireChatExecutionLease>>;
  const acquired = beginFenceAcquisition(chatId);
  try {
    // A lost response may already have granted this owner the lease. Only retry acquisition, before any work starts.
    lease = await acquire().catch(async (error: unknown) => {
      if (!leaseConnectionFailed(error)) throw error;
      await waitForLeaseRetry(600, externalSignal);
      if (readAuthSnapshot().generation !== auth.generation) throw new DOMException('登录状态已变更', 'AbortError');
      return acquire();
    });
  } catch (error) {
    acquired();
    if (error instanceof ApiError && error.code === 'CHAT_EXECUTION_OWNED') {
      throw new ChatExecutionLeaseOwnedError(error.message);
    }
    if (leaseConnectionFailed(error)) throw new Error('暂时无法连接服务器，请检查网络后重试。', { cause: error });
    throw error;
  }
  const checkActor = (result: { quietActorLocked?: boolean }) => {
    if (quietActorId !== undefined && !result.quietActorLocked) throw new Error('服务器未确认角色运行权，请更新服务后再试');
  };
  const fence: ChatExecutionFence = { ownerId, generation: lease.generation };
  const leaseRequest = quietActorId === undefined ? fence : { ...fence, quietActorId };
  lostLeases.delete(leaseKey(chatId, fence));
  setChatExecutionFence(chatId, fence);
  acquired();
  let leaseError: Error | null = null;
  let pendingRenewal: Promise<void> | null = null;
  let expiresAt = lease.expiresAt;
  const controller = new AbortController();
  const onExternalAbort = () => abortAsCancellation(controller, externalSignal?.reason);
  if (externalSignal?.aborted) onExternalAbort();
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
  const renew = () => {
    if (leaseError) return Promise.reject(leaseError);
    if (pendingRenewal) return pendingRenewal;
    const renewal = api.renewChatExecutionLease(chatId, leaseRequest).then((result) => {
      checkActor(result);
      expiresAt = result.expiresAt;
    }).catch((error: unknown) => {
      leaseError = error instanceof ApiError ? error
        : new Error(`会话运行权续期请求失败：${error instanceof Error ? error.message : '连接或服务异常'}。当前步骤结果尚未确认，请核对后继续`);
      lostLeases.set(leaseKey(chatId, fence), leaseError);
      abortAsCancellation(controller, leaseError);
    });
    pendingRenewal = renewal;
    void renewal.finally(() => {
      if (pendingRenewal === renewal) pendingRenewal = null;
    });
    return renewal;
  };
  const refresh = async () => {
    if (leaseError) throw leaseError;
    if (pendingRenewal) await pendingRenewal;
    if (Date.now() >= expiresAt - LEASE_RENEW_INTERVAL_MS) await renew();
    if (leaseError) throw leaseError;
  };
  activeLeaseRefreshers.set(chatId, { fence, refresh });
  const renewTimer = window.setInterval(() => { void renew(); }, LEASE_RENEW_INTERVAL_MS);
  const onVisible = () => { if (document.visibilityState === 'visible') void renew(); };
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);

  let confirmationAttempted = false;
  try {
    checkActor(lease);
    const result = quietActorId === undefined ? await work(controller.signal)
      : await work(controller.signal, lease.quietDeferredUntil);
    if (externalSignal?.aborted) throw externalSignal.reason || new Error('任务已取消');
    confirmationAttempted = true;
    await confirmFencedWrites(chatId, fence, controller.signal);
    if (pendingRenewal) await pendingRenewal;
    if (leaseError) throw leaseError;
    return result;
  } finally {
    externalSignal?.removeEventListener('abort', onExternalAbort);
    window.clearInterval(renewTimer);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
    if (activeLeaseRefreshers.get(chatId)?.fence.ownerId === fence.ownerId) activeLeaseRefreshers.delete(chatId);
    if (pendingRenewal) await pendingRenewal;
    if (!confirmationAttempted && !leaseError) {
      try {
        await confirmFencedWrites(chatId, fence, controller.signal);
      } catch {
        // The original task error remains authoritative; the outbox retains
        // its own visible sync failure for the user to inspect.
      }
    }
    try {
      await api.releaseChatExecutionLease(chatId, leaseRequest);
    } catch {
      console.warn('[chat-execution-lease:release-failed]');
    } finally {
      clearChatExecutionFence(chatId, fence);
      lostLeases.delete(leaseKey(chatId, fence));
    }
  }
}

export async function runWithChatExecutionLeaseWhenAvailable<T>(
  chatId: string,
  work: (signal: AbortSignal) => Promise<T>,
  externalSignal?: AbortSignal,
): Promise<T> {
  while (true) {
    if (externalSignal?.aborted) throw externalSignal.reason || new Error('任务已取消');
    try {
      return await runWithChatExecutionLease(chatId, work, externalSignal);
    } catch (error) {
      if (!(error instanceof ChatExecutionLeaseOwnedError)) throw error;
      await waitForLeaseRetry(LEASE_OWNED_RETRY_MS, externalSignal);
    }
  }
}
