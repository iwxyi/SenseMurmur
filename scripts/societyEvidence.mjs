import { quietDueAt } from '../src/services/quietReviewSchedule';
import { validInterestExcerpt } from '../src/services/personalActivity';
import { invalidStateEvidenceField, parseInlineInteractionEnvelope } from '../src/services/inlineInteractionHint';

// An output check, not proof of a committed message or a calendar change.
export function inspectProposals(raw) {
  let failure;
  const reply = parseInlineInteractionEnvelope(raw, {
    allowNoSend: true, allowPrivateTime: true, validateActivityUpdate: true, allowContentSalvage: false,
    onFailure: error => { failure = error.stage; },
  });
  const excerpt = typeof reply?.revisit === 'string' ? reply.revisit.trim() : '';
  const revisitProposal = !reply ? 'unreadable_envelope' : reply.revisit == null ? 'none'
    : reply.activityUpdate ? 'calendar_priority' : !validInterestExcerpt(excerpt) ? 'invalid_excerpt'
    : (reply.messages ?? [reply]).some(part => part.content.includes(excerpt)) ? 'matched' : 'unmatched_quote';
  return { activityProposal: activityStatus(reply, failure), revisitProposal };
}

function activityStatus(reply, failure) {
  if (!reply) return failure === 'activity_update' ? 'invalid_activity' : 'unreadable_envelope';
  if (!reply.activityUpdate) return 'none';
  const { content, messages, extraMessages, activityUpdate } = reply;
  if (invalidStateEvidenceField({ content, messages, extraMessages, activityUpdate })) return 'unmatched_quote';
  return reply.activityUpdate.status;
}

// Synthetic trials only. Public message ordinals link the steps without exporting
// private text, database keys, hidden actors or the model's internal reasoning.
export function createReviewAudit() {
  const messages = new Map();
  const inspiration = event => event.payload?.inspirationDigest
    ? { inspiration: messages.get(event.evidenceMessageIds?.[1]) ?? null }
    : event.payload?.earlierQuoteDigest ? { earlierQuote: messages.get(event.evidenceMessageIds?.[1]) ?? null } : {};
  const attempts = [];
  let queue = [];
  let sources = [];
  let captured = false;
  return {
    commit(message) {
      if (messages.has(message.id)) return;
      messages.set(message.id, messages.size + 1);
      return messages.size;
    },
    freeze(room) {
      captured = true;
      const wake = room.scenarioState?.quietPlanWake;
      const reviews = wake ? [wake, ...wake.remaining || []] : [];
      queue = reviews.map(item => item.planId);
      sources = (room.runtimeEventsV2 || []).flatMap(event => {
        const pair = reviews.find(item => item.planId === event.id)?.practiceSourceId;
        const kind = pair ? 'practice' : event.payload?.artifactType === 'personal_interest' ? (event.payload.commitmentKey ? 'commitment' : 'interest')
          : event.kind === 'calendar_item_patch' && event.payload?.source === 'actor_activity'
            && event.payload.status === 'planned' ? 'plan' : null;
        if (!kind) return [];
        const index = queue.indexOf(event.id);
        const earlier = pair && room.runtimeEventsV2.find(e => e.id === pair);
        return [{ kind, ...inspiration(event), ...(pair ? { earlierMessage: messages.get(earlier?.evidenceMessageIds?.[0]) ?? null } : {}), message: messages.get(event.evidenceMessageIds?.[0]) ?? null, slot: index < 0 ? null : index + 1 }];
      });
      for (const [index, review] of reviews.entries()) {
        if (review.personalTime) sources.push({ kind: 'personal_time', message: null, slot: index + 1 });
      }
    },
    start(wake, sourceLoaded, eligible) {
      const attempt = { slot: queue.indexOf(wake.planId) + 1, sourceLoaded, eligible, ...(wake.followUpId ? { followUp: true } : {}), outcome: 'interrupted' };
      attempts.push(attempt);
      return room => {
        const event = room.runtimeEventsV2?.findLast(e => e.payload?.artifactType === 'life_step'
          && e.payload.followUpId === wake.followUpId && (!wake.followUpId || e.createdAt >= wake.at)
          && e.payload.planId === wake.planId && e.actorIds?.[0] === wake.actorId);
        attempt.outcome = !event ? 'no_commit' : ['skip', 'action', 'plan', 'draft', 'rejected'].includes(event.payload.choice)
          ? event.payload.choice : 'unknown';
        if (event?.payload.reviewAt) attempt.returnRequested = true;
        if (wake.followUpId && wake.exchangeDigest) attempt.exchangeMatched = event?.payload.exchangeDigest === wake.exchangeDigest;
        attempt.evidence = event?.evidenceMessageIds?.map(id => messages.get(id) ?? null) || [];
      };
    },
    opening(wake, turn, stage) {
      const attempt = attempts.at(-1);
      if (!attempt || attempt.slot !== queue.indexOf(wake.planId) + 1) throw Error('Unexpected review slot');
      (attempt.opening ??= []).push({ turn, stage });
    },
    // Compare the persisted queue with the actual timer at the observation boundary.
    pending(wake, start, alarmAt) {
      const entries = wake ? [...(wake.claimed ? [] : [wake]), ...wake.remaining || []] : [];
      return { alarmMs: alarmAt === undefined ? null : alarmAt - start,
        reviews: entries.map(item => ({
          slot: queue.indexOf(item.planId) + 1 || null, dueMs: quietDueAt(item) - start,
          followUp: Boolean(item.followUpId), exchange: Boolean(item.exchangeDigest),
        })) };
    },
    report(room) {
      // A trial can end while discussion is active. Observe persisted
      // intentions without manufacturing a stop, queue or decision.
      if (!captured && room) {
        const retained = (room.runtimeEventsV2 ?? []).flatMap(e => {
          if (e.conversationId !== room.id || e.visibility !== 'role_private'
            || e.kind !== 'artifact' || e.payload?.artifactType !== 'personal_interest') return [];
          return [{ ...inspiration(e), kind: e.payload.commitmentKey ? 'commitment' : 'interest',
            message: messages.get(e.evidenceMessageIds?.[0]) ?? null }];
        });
        return { stage: 'no_natural_stop', retained, personalRequests: room.scenarioState?.personalTimeRequests?.length ?? 0,
          scheduled: null, attempts };
      }
      const stage = !captured ? 'no_natural_stop' : !sources.length ? 'no_source' : !queue.length ? 'not_scheduled'
        : !attempts.length ? 'not_triggered' : attempts.some(a => ['plan','action','draft','skip'].includes(a.outcome))
          ? 'decision' : 'no_valid_decision';
      return { stage, sources, scheduled: queue.length, attempts };
    },
  };
}

// A proposal is not a contribution. Match the exact request, reply, committed
// bubble and still-readable revision. Only public ordinals leave this audit.
export function createTextAudit() {
  const frames = [];
  const ordinals = new Map();
  let active;
  return {
    select() { active = undefined; },
    begin(actor, request, offered, messages) {
      const frame = { request, shown: offered.length, outcome: 'no_response' };
      const attempt = { frame, actor };
      frames.push(attempt);
      active = attempt;
      return (proposed, bound, parsed = true) => {
        if (!parsed) { frame.outcome = 'unparsed_response'; return; }
        frame.outcome = !proposed ? 'no_proposal' : !bound ? 'invalid_version_or_text' : 'not_committed';
        if (!bound) return;
        attempt.bound = bound;
        frame.base = bound.baseVersion;
        if (!bound.parent) return;
        const work = offered.find(w => w.title === bound.title);
        const parent = work?.versions.at(-1);
        if (!parent || parent.id !== bound.parent) {
          frame.outcome = 'unverified_parent';
          attempt.bound = undefined;
          return;
        }
        const previous = work.versions.at(-2);
        const added = parent.content.slice(previous ? previous.content.length + 1 : 0);
        frame.parent = ordinals.get(parent.sourceMessageId) ?? null;
        frame.differentAuthor = actor !== parent.author;
        frame.parentAlsoInMessages = messages.some(m => typeof m.content === 'string' && m.content.includes(added));
        attempt.parentAt = parent.createdAt;
      };
    },
    commit(message) {
      if (!ordinals.has(message.id)) ordinals.set(message.id, ordinals.size + 1);
      const part = message.metadata?.groupText;
      if (!active?.bound || !part || active.actor !== message.senderId || active.source
        || !['title','baseVersion','parent','parentDigest','evidenceText'].every(k => active.bound[k] === part[k])
        || !message.content.includes(part.evidenceText)) return;
      active.source = message.id;
      active.frame.message = ordinals.get(message.id);
      if (active.parentAt !== undefined) active.frame.elapsed = message.timestamp - active.parentAt;
    },
    report(works) {
      return frames.map(({ frame, bound, source, actor }) => {
        if (!source) return { ...frame };
        const version = works.find(w => w.title === bound.title)?.versions[bound.baseVersion];
        const visible = version?.sourceMessageId === source && version.author === actor
          && version.baseVersionId === bound.parent && version.content.endsWith(bound.evidenceText);
        return { ...frame, outcome: visible ? 'visible_version' : 'not_visible' };
      });
    },
  };
}
