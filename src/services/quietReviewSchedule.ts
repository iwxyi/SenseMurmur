import { workflowJsonDigest } from './workflowToolRequest';
import type { GroupChat, PersonalTimeRequest } from '../types/chat';
import type { Message } from '../types/message';
import { isOutsideGroupGuide } from './chatMessageSemantics';
import { storedBranchHead } from './storedBranchHead';

const day = 86400000;
export const quietPeriod = 18 * 60000;

// One quiet opportunity per outstanding solo plan. A generated reflection
// never becomes a calendar patch and therefore cannot schedule itself.
export type QuietPlanWake = NonNullable<NonNullable<GroupChat['scenarioState']>['quietPlanWake']>;

export function allowsQuietReply(chat?: GroupChat) {
  const mode = chat?.scenarioState?.allowQuietPlans;
  return mode === 'exchange' || mode === 'follow';
}

export function allowsIndividualReviews(chat: GroupChat) {
  return chat.scenarioState?.allowQuietPlans === 'each' || allowsQuietReply(chat);
}

export function allowsQuietOpening(chat: GroupChat | undefined) {
  return !!chat && (chat.scenarioState?.allowQuietPlans === 'offer' || allowsIndividualReviews(chat));
}

export function allowsQuietPlans(chat: GroupChat) {
  return chat.type === 'group' && chat.mode === 'open_chat' && chat.deletedAt == null
    && chat.sessionKind?.scenarioId === 'open-chat' && chat.sessionKind.family === 'conversation'
    && (chat.scenarioState?.allowQuietPlans === true || allowsQuietOpening(chat));
}

// In-session attention never grants permission to schedule work after the chat.
export function canChooseGroupAttention(chat: GroupChat) {
  return isOutsideGroupGuide(chat) || allowsQuietPlans(chat);
}

export function validPersonalTime(chat: GroupChat, request: PersonalTimeRequest, now: number) {
  return allowsQuietPlans(chat) && chat.scenarioState?.allowQuietPlans === 'follow'
    && chat.memberIds.includes(request.actorId) && request.actorId !== 'user' && !!request.id
    && request.branchName === (chat.messageBranchState?.activeBranchName || 'main')
    && Number.isSafeInteger(request.requestedAt) && request.requestedAt <= now && now - request.requestedAt <= 14 * day
    && Number.isInteger(request.days) && request.days >= 2 && request.days <= 12;
}

// A private time request contains no generated prose and no inferred assignment.
export function requestPersonalTime(chat: GroupChat, actorId: string, days: number, now: number, id: string) {
  const request = { id, actorId, days, requestedAt: now, branchName: chat.messageBranchState?.activeBranchName || 'main' };
  if (!chat.isActive || !validPersonalTime(chat, request, now)) return;
  const pending = chat.scenarioState?.personalTimeRequests || [];
  if (pending.some(item => item.actorId === actorId)) return;
  return { scenarioState: { ...chat.scenarioState, personalTimeRequests: [...pending, request] } };
}

export function sameQuietReview(a: QuietPlanWake, b: QuietPlanWake) {
  return a.notBefore === b.notBefore && a.planId === b.planId && a.actorId === b.actorId && a.sourceAt === b.sourceAt && a.at === b.at
    && a.followUpId === b.followUpId && a.exchangeDigest === b.exchangeDigest && a.practiceSourceId === b.practiceSourceId
    && a.personalTime?.id === b.personalTime?.id && a.personalTime?.days === b.personalTime?.days
    && a.personalTime?.requestedAt === b.personalTime?.requestedAt && a.personalTime?.actorId === b.personalTime?.actorId
    && a.personalTime?.branchName === b.personalTime?.branchName
    && (a.branchName ?? 'main') === (b.branchName ?? 'main') && (a.branchHead ?? null) === (b.branchHead ?? null);
}

export function currentQuietWake(chat: GroupChat) {
  const wake = chat.scenarioState?.quietPlanWake;
  if (!wake || !allowsQuietPlans(chat) || ((wake.personalTime || wake.followUpId || wake.practiceSourceId) && chat.scenarioState?.allowQuietPlans !== 'follow') || chat.isActive || !chat.memberIds.includes(wake.actorId)
    || (wake.branchName ?? 'main') !== (chat.messageBranchState?.activeBranchName || 'main')
    || (wake.branchHead ?? null) !== storedBranchHead(chat.messageBranchState)
    || (wake.notBefore !== undefined && (!Number.isSafeInteger(wake.notBefore) || wake.notBefore < wake.at
      || wake.notBefore > wake.at + 14 * day))
    || !Number.isSafeInteger(wake.at) || chat.lastMessageAt !== wake.sourceAt) return;
  return wake;
}

// Only the private stage is known not to have attempted a public send.
// Older claims and interrupted openings stay closed until the outcome is known.
export function canResumeQuietQueue(wake: QuietPlanWake) {
  return wake.claimed && wake.claimStage === 'private' && !!wake.remaining?.length;
}

export function nextQuietReview(room: GroupChat, wake: QuietPlanWake,
  expectedStage: 'private' | 'opening' = 'private'): Partial<GroupChat> | null {
  const done = currentQuietWake(room);
  if (!allowsIndividualReviews(room) || !done?.claimed || done.claimStage !== expectedStage
    || !sameQuietReview(done, wake) || (wake.claimed && !canResumeQuietQueue(done))) return null;
  const [next, ...remaining] = (done.remaining || []).filter(item => room.memberIds.includes(item.actorId)
    && item.sourceAt === done.sourceAt && (item.actorId !== wake.actorId
      || (item.followUpId && !wake.followUpId && item.planId === wake.planId)));
  if (!next) return null;
  return { scenarioState: { ...room.scenarioState, quietPlanWake: { ...next, remaining } } };
}

export function clearQuietWake(chat: GroupChat | undefined): Partial<GroupChat> {
  return chat?.scenarioState?.quietPlanWake || chat?.scenarioState?.personalTimeRequests?.length
    ? { scenarioState: { ...chat.scenarioState, quietPlanWake: null, personalTimeRequests: undefined } } : {};
}

// The same local daylight rule applies both when booking and after sleep.
export function quietReviewTime(timestamp: number) {
  const due = new Date(timestamp);
  if (due.getHours() >= 22) due.setDate(due.getDate() + 1);
  if (due.getHours() < 8 || due.getHours() >= 22) due.setHours(8, 0, 0, 0);
  return due.getTime();
}

export function quietDueAt(wake: QuietPlanWake) {
  return wake.notBefore ?? wake.at;
}

export function deferQuietReview(room: GroupChat, wake: QuietPlanWake, until: number, now: number): Partial<GroupChat> | null {
  const current = currentQuietWake(room);
  const notBefore = quietReviewTime(until);
  if (!current || current.claimed || !sameQuietReview(current, wake) || quietDueAt(current) > now
    || !Number.isSafeInteger(notBefore) || notBefore <= now || notBefore > current.at + 14 * day) return null;
  const { remaining = [], ...head } = current;
  const queue = allowsIndividualReviews(room) ? remaining.filter(item => item.sourceAt === head.sourceAt
    && room.memberIds.includes(item.actorId) && item.actorId !== head.actorId) : [];
  const [next, ...tail] = [...queue, { ...head, notBefore }].sort((a, b) => quietDueAt(a) - quietDueAt(b));
  return { scenarioState: { ...room.scenarioState, quietPlanWake: { ...next, remaining: tail } } };
}

// The same appointment can already have been consumed by the previous owner.
// Compare its entire queue and authority, not just the identity of the head.
export function sameQuietCheckpoint(room: GroupChat, saved: GroupChat) {
  const a = currentQuietWake(room);
  const b = currentQuietWake(saved);
  return !!a && !!b && sameQueue(room, saved, a, b);
}

function sameQueue(room: GroupChat, saved: GroupChat, a: QuietPlanWake, b: QuietPlanWake) {
  const tail = b.remaining ?? [];
  return room.id === saved.id && room.scenarioState?.allowQuietPlans === saved.scenarioState?.allowQuietPlans
    && room.memberIds.length === saved.memberIds.length && room.memberIds.every((id, i) => id === saved.memberIds[i])
    && sameQuietReview(a, b) && !!a.claimed === !!b.claimed && a.claimStage === b.claimStage
    && (a.remaining?.length ?? 0) === tail.length && tail.every((item, i) => sameQuietReview(item, a.remaining![i]));
}

// The two texts stay in the message store. Bind the exact public versions to
// the author's existing follow-up, including when both share a timestamp.
function exchangeDigest(pair: Message[]) {
  return workflowJsonDigest(pair.map(m => [m.chatId, m.metadata?.branching?.nodeId, m.senderId, m.timestamp, m.content]));
}

export function visibleExchange(room: GroupChat, actor: string, digest: string, rows: Message[]) {
  const eligible = rows.filter(m => m.chatId === room.id && m.type === 'ai' && m.metadata?.proactiveOpening
    && m.metadata.branching?.nodeId && !m.isDeleted && !m.isStreaming && !m.isOptimistic && !m.metadata.withdrawal?.withdrawn
    && (!m.metadata.visibility || m.metadata.visibility === 'public') && room.memberIds.includes(m.senderId)
    && (!m.metadata.memoryAudience || ['user', ...room.memberIds].every(id => m.metadata?.memoryAudience?.includes(id))));
  const own = new Map(eligible.filter(m => m.senderId === actor).map(m => [m.metadata!.branching!.nodeId, m]));
  for (const answer of eligible) {
    const invitation = own.get(answer.metadata?.branching?.parentNodeId ?? '');
    if (invitation && answer.senderId !== actor && exchangeDigest([invitation, answer]) === digest)
      return [invitation, answer] as const;
  }
}

// Only the live publisher can prove which nodes it appended. A restart or
// unrelated send must never move an old appointment onto a new conversation.
export function afterQuietExchange(before: GroupChat, room: GroupChat, wake: QuietPlanWake, sent: Message[]) {
  const claim = currentQuietWake(before);
  const current = room.scenarioState?.quietPlanWake;
  if (!claim || !current || room.scenarioState?.allowQuietPlans !== 'follow' || room.isActive
    || !sameQueue(room, before, current, claim) || !sent.length
    || (room.messageBranchState?.activeBranchName || 'main') !== (wake.branchName || 'main')) return null;
  const next = nextQuietReview(before, wake, 'opening')?.scenarioState?.quietPlanWake;
  if (!next) return null;
  let head = wake.branchHead;
  for (const message of sent) {
    const edge = message.metadata?.branching;
    if (!head || !edge?.nodeId || edge.parentNodeId !== head || !message.metadata?.proactiveOpening
      || message.chatId !== room.id || message.isDeleted || message.metadata.withdrawal?.withdrawn) return null;
    head = edge.nodeId;
  }
  if (storedBranchHead(room.messageBranchState) !== head || room.lastMessageAt !== sent.at(-1)?.timestamp) return null;
  const { remaining = [], ...first } = next;
  const earliest = quietReviewTime(room.lastMessageAt + quietPeriod);
  const [pending, ...rest] = [first, ...remaining].map(item => ({
    ...item, branchHead: head, sourceAt: room.lastMessageAt,
    ...(sent.length === 2 && item.actorId === wake.actorId && item.followUpId
      ? { exchangeDigest: exchangeDigest(sent) } : {}),
    ...(quietDueAt(item) < earliest ? { notBefore: earliest } : {}),
  }));
  return { scenarioState: { ...room.scenarioState, quietPlanWake: { ...pending, remaining: rest } } };
}
