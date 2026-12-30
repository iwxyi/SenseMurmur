// Synthetic trials only. Public message ordinals link the steps without exporting
// private text, database keys, hidden actors or the model's internal reasoning.
export function createReviewAudit() {
  const messages = new Map();
  const attempts = [];
  let queue = [];
  let sources = [];
  let captured = false;
  return {
    commit(message) {
      if (!messages.has(message.id)) messages.set(message.id, messages.size + 1);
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
        return [{ kind, ...(pair ? { earlierMessage: messages.get(earlier?.evidenceMessageIds?.[0]) ?? null } : {}), message: messages.get(event.evidenceMessageIds?.[0]) ?? null, slot: index < 0 ? null : index + 1 }];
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
        attempt.evidence = event?.evidenceMessageIds?.map(id => messages.get(id) ?? null) || [];
      };
    },
    opening(wake, turn, stage) {
      const attempt = attempts.at(-1);
      if (!attempt || attempt.slot !== queue.indexOf(wake.planId) + 1) throw Error('Unexpected review slot');
      (attempt.opening ??= []).push({ turn, stage });
    },
    report() {
      const stage = !captured ? 'no_natural_stop' : !sources.length ? 'no_source' : !queue.length ? 'not_scheduled'
        : !attempts.length ? 'not_triggered' : attempts.some(a => ['plan','action','draft','skip'].includes(a.outcome))
          ? 'decision' : 'no_valid_decision';
      return { stage, sources, scheduled: queue.length, attempts };
    },
  };
}
