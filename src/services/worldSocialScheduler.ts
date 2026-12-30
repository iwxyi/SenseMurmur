import { waitForCharacterWork } from './characterAvailability';
import { isOrdinarySocialGroup } from './recallScope';
import { currentQuietWake, canResumeQuietQueue, quietReviewTime, quietDueAt } from './quietReviewSchedule';
import type { GroupChat } from '../types/chat';

const AUTO_SOCIAL_EVENT_KINDS = new Set([
  'pair_private_thread',
  'post_moment',
  'status_update',
  'check_in',
  'react_to_moment',
  'social_outing',
  'gift_exchange',
  'conflict_expression',
]);

const PENDING_AUTO_SOCIAL_DELAY_MS = 8_000;
const WORLD_SOCIAL_TICK_MIN_IDLE_MS = 2 * 60 * 60_000;
const WORLD_SOCIAL_TICK_READY_DELAY_MS = 12_000;
const AUTO_SOCIAL_RETRY_DELAYS_MS = [30_000, 120_000];

export interface SocialScheduleInput {
  chat: GroupChat | undefined;
  runQuietPlan?: (chat: GroupChat) => Promise<void | 'busy'>;
  runAutoSocialEventFlow: (chat: GroupChat) => Promise<unknown>;
  onError: (error: unknown) => void;
}

export function hasPendingAutoSocialEventCandidate(chat: GroupChat) {
  return getPendingCandidateIds(chat).length > 0;
}

function getPendingCandidateIds(chat: GroupChat) {
  const events = chat.runtimeEventsV2 || [];
  const handledPrefix = 'handled_social_event:';
  const handled = new Set<string>();
  for (const event of events) {
    if (event.kind === 'artifact' && event.summary?.startsWith(handledPrefix)) handled.add(event.summary.slice(handledPrefix.length));
  }
  return events.filter((event) => {
    if (event.kind !== 'event_candidate' || !event.id || handled.has(event.id)) return false;
    const eventKind = (event.payload as { eventKind?: unknown } | null | undefined)?.eventKind;
    return typeof eventKind === 'string' && AUTO_SOCIAL_EVENT_KINDS.has(eventKind);
  }).map((event) => event.id);
}

export function getAutoSocialFlowDelayMs(chat: GroupChat, now = Date.now()) {
  if (hasPendingAutoSocialEventCandidate(chat)) return PENDING_AUTO_SOCIAL_DELAY_MS;
  const updatedAt = typeof chat.updatedAt === 'number' ? chat.updatedAt : now;
  const idleMs = Math.max(0, now - updatedAt);
  if (idleMs >= WORLD_SOCIAL_TICK_MIN_IDLE_MS) return WORLD_SOCIAL_TICK_READY_DELAY_MS;
  return WORLD_SOCIAL_TICK_MIN_IDLE_MS - idleMs;
}

function getSchedule(chat: GroupChat | undefined, now: number, nextWorldAt?: number, skipCandidates = false) {
  if (!chat || chat.deletedAt != null || !isOrdinarySocialGroup(chat)) return null;
  const pendingIds = getPendingCandidateIds(chat);
  if (pendingIds.length && !skipCandidates) {
    return { mode: 'candidate', key: JSON.stringify([chat.id, pendingIds]), delayMs: PENDING_AUTO_SOCIAL_DELAY_MS };
  }
  if (!chat.isActive) return null;
  return { mode: 'world', key: JSON.stringify([chat.id, nextWorldAt ?? 0]),
    delayMs: nextWorldAt === undefined ? WORLD_SOCIAL_TICK_READY_DELAY_MS : Math.max(0, nextWorldAt - now) };
}

export function selectSocialSchedule(chat: GroupChat | undefined, now: number, quietEnabled: boolean,
  nextWorldAt?: number, lastAttemptKey?: string, lastPersonalKey?: string) {
  const plan = getSchedule(chat, now, nextWorldAt);
  const wake = chat && quietEnabled && currentQuietWake(chat);
  if (wake && (!wake.claimed || canResumeQuietQueue(wake)) && (quietDueAt(wake) <= now || !plan || plan.key === lastAttemptKey)) {
    const key = JSON.stringify([chat?.id, 'personal', wake.actorId, wake.planId, wake.at, wake.notBefore, wake.sourceAt, wake.practiceSourceId, wake.followUpId, !!wake.claimed]);
    const due = wake.claimed ? now : quietReviewTime(Math.max(now, quietDueAt(wake)));
    if (key !== lastPersonalKey) return { mode: 'personal', key, delayMs: due - now };
  }
  return plan?.mode === 'candidate' && plan.key === lastAttemptKey
    ? getSchedule(chat, now, nextWorldAt, true) : plan;
}

function scheduleTimer(callback: () => Promise<void>, delay: number) {
  const timer = setTimeout(() => { void callback(); }, delay);
  return () => clearTimeout(timer);
}

export function createChatAutoSocialScheduler(schedule = scheduleTimer) {
  let latest: SocialScheduleInput | undefined;
  let cancelTimer: (() => void) | undefined;
  let scheduled: { chatId: string; mode: string; key: string } | undefined;
  let lastAttemptKey: string | undefined;
  let lastPersonalKey: string | undefined;
  let failure: { key: string; count: number; retryAt: number } | undefined;
  let running = false;
  let disposed = false;
  let nextWorldAt: number | undefined;

  const clearTimer = () => {
    cancelTimer?.();
    cancelTimer = undefined;
    scheduled = undefined;
  };

  const currentPlan = (chat: GroupChat | undefined) =>
    selectSocialSchedule(chat, Date.now(), !!latest?.runQuietPlan, nextWorldAt, lastAttemptKey, lastPersonalKey);

  const reconcile = () => {
    const chat = latest?.chat;
    const plan = currentPlan(chat);
    if (disposed || !chat || !plan || plan.key === lastAttemptKey) {
      clearTimer();
      return;
    }
    if (running) return;
    // Keep the pending candidate deadline while messages and callbacks change.
    if (scheduled && scheduled.chatId === chat.id && scheduled.mode === plan.mode
      && (plan.mode === 'candidate' || scheduled.key === plan.key)) return;
    clearTimer();
    scheduled = { chatId: chat.id, mode: plan.mode, key: plan.key };
    const delayMs = failure?.key === plan.key
      ? Math.max(0, failure.retryAt - Date.now())
      : plan.delayMs;
    cancelTimer = schedule(run, delayMs);
  };

  const run = async () => {
    clearTimer();
    const current = latest;
    const plan = currentPlan(current?.chat);
    if (disposed || running || !current?.chat || !plan || plan.key === lastAttemptKey) return;
    // A suspended device may deliver a daytime timer in the middle of the night.
    if (plan.mode === 'personal') {
      if (plan.delayMs > 0) return reconcile();
      // Wait outside the execution queue and leases. Removal or a different
      // appointment replaces this slot before the other room finishes.
      const wake = currentQuietWake(current.chat);
      const work = wake && !wake.claimed && waitForCharacterWork(wake.actorId);
      if (work) {
        const waiting = { chatId: current.chat.id, mode: plan.mode, key: plan.key };
        scheduled = waiting;
        void work.then(() => {
          if (scheduled !== waiting) return;
          clearTimer();
          reconcile();
        });
        return;
      }
    }
    running = true;
    try {
      if (plan.mode === 'personal') {
        lastPersonalKey = plan.key;
        // Retry only an explicit refusal before the model could run. Never
        // replay an attempted choice whose billing outcome may be unknown.
        const outcome = await current.runQuietPlan?.(current.chat);
        if (outcome === 'busy') {
          const count = failure?.key === plan.key ? failure.count + 1 : 1;
          const delay = AUTO_SOCIAL_RETRY_DELAYS_MS[count - 1];
          if (delay !== undefined) {
            failure = { key: plan.key, count, retryAt: Date.now() + delay };
            lastPersonalKey = undefined;
            return;
          }
          current.onError(new Error('角色仍在其他会话中，预约尚未处理'));
        }
        failure = undefined;
        return;
      }
      const result = await current.runAutoSocialEventFlow(current.chat);
      const hintedAt = result && typeof result === 'object' && 'nextCheckAt' in result
        && typeof result.nextCheckAt === 'number' && Number.isFinite(result.nextCheckAt)
        && result.nextCheckAt > Date.now() ? result.nextCheckAt : undefined;
      if (plan.mode === 'world') nextWorldAt = Math.min(Date.now() + WORLD_SOCIAL_TICK_MIN_IDLE_MS,
        hintedAt ?? Infinity);
      else {
        lastAttemptKey = plan.key;
        nextWorldAt = Math.min(nextWorldAt ?? Infinity, Date.now() + WORLD_SOCIAL_TICK_MIN_IDLE_MS,
          hintedAt ?? Infinity);
      }
      failure = undefined;
    } catch (error) {
      if (plan.mode === 'personal') {
        current.onError(error);
        return;
      }
      const count = failure?.key === plan.key ? failure.count + 1 : 1;
      const delayMs = AUTO_SOCIAL_RETRY_DELAYS_MS[count - 1];
      if (delayMs === undefined) {
        if (plan.mode === 'world') nextWorldAt = Date.now() + WORLD_SOCIAL_TICK_MIN_IDLE_MS;
        else {
          lastAttemptKey = plan.key;
          nextWorldAt ??= Date.now() + WORLD_SOCIAL_TICK_MIN_IDLE_MS;
        }
        failure = undefined;
      } else {
        failure = { key: plan.key, count, retryAt: Date.now() + delayMs };
      }
      current.onError(error);
    } finally {
      running = false;
      reconcile();
    }
  };

  return {
    update(params: SocialScheduleInput) {
      latest = params;
      reconcile();
    },
    dispose() {
      disposed = true;
      clearTimer();
    },
  };
}

export function createApplicationSocialScheduler() {
  const schedulers = new Map<string, ReturnType<typeof createChatAutoSocialScheduler>>();
  return {
    update(chats: GroupChat[], run: (chat: GroupChat) => Promise<unknown>, onError: (error: unknown) => void, runQuietPlan?: (chat: GroupChat) => Promise<void | 'busy'>) {
      const available = chats.filter((chat) => isOrdinarySocialGroup(chat) && chat.deletedAt == null);
      const ids = new Set(available.map((chat) => chat.id));
      for (const [id, scheduler] of schedulers) {
        if (!ids.has(id)) {
          scheduler.dispose();
          schedulers.delete(id);
        }
      }
      for (const chat of available) {
        let scheduler = schedulers.get(chat.id);
        if (!scheduler) {
          scheduler = createChatAutoSocialScheduler();
          schedulers.set(chat.id, scheduler);
        }
        scheduler.update({ chat, runAutoSocialEventFlow: run, onError, runQuietPlan });
      }
    },
    dispose() {
      schedulers.forEach((scheduler) => scheduler.dispose());
      schedulers.clear();
    },
  };
}
