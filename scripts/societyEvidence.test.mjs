import { expect, it } from 'vitest';
import { createReviewAudit } from './societyEvidence.mjs';

it('distinguishes no source, no wake, interruption and a private decision with public references', () => {
  const audit = createReviewAudit();
  expect(audit.report().stage).toBe('no_natural_stop');
  audit.freeze({});
  expect(audit.report().stage).toBe('no_source');
  const wake = { planId: 'hidden-key', actorId: 'hidden-actor' };
  const room = { runtimeEventsV2: [{ id: wake.planId, evidenceMessageIds: ['hidden-msg'],
    payload: { artifactType: 'personal_interest', excerpt: 'hidden-interest' } }] };
  audit.commit({ id: 'hidden-msg' });
  audit.commit({ id: 'hidden-reply' });
  audit.freeze(room);
  expect(audit.report().stage).toBe('not_scheduled');
  audit.freeze({ ...room, scenarioState: { quietPlanWake: wake } });
  expect(audit.report().stage).toBe('not_triggered');
  const finish = audit.start(wake, false, true);
  expect(audit.report().attempts[0].outcome).toBe('interrupted');
  room.runtimeEventsV2.push({ actorIds: [wake.actorId], evidenceMessageIds: ['hidden-msg','hidden-reply'],
    payload: { artifactType: 'life_step', planId: wake.planId, choice: 'plan', text: 'hidden-choice' } });
  audit.opening(wake, 'invitation', 'generating');
  audit.opening(wake, 'invitation', 'persisted');
  audit.opening(wake, 'response', 'no_send');
  finish(room);
  expect(audit.report()).toMatchObject({ stage: 'decision', sources: [{ kind: 'interest', slot: 1, message: 1 }],
    attempts: [{ slot: 1, sourceLoaded: false, eligible: true, outcome: 'plan', evidence: [1,2] }] });
  expect(audit.report().attempts[0].opening).toEqual([
    { turn: 'invitation', stage: 'generating' }, { turn: 'invitation', stage: 'persisted' },
    { turn: 'response', stage: 'no_send' },
  ]);
  expect(JSON.stringify(audit.report())).not.toContain('hidden');
});

it('attributes a return only to its exact parent and omits private writing', () => {
  const audit = createReviewAudit();
  const wake = { planId: 'p', actorId: 'a' };
  const first = { id: 'hidden-parent', actorIds: ['a'], payload: { artifactType: 'life_step', planId: 'p', choice: 'plan', reviewAt: 30 } };
  const room = { scenarioState: { quietPlanWake: wake }, runtimeEventsV2: [first] };
  audit.freeze(room);
  audit.start(wake, true, true)(room);
  const next = { ...wake, followUpId: first.id, at: 30 };
  const draft = { actorIds: ['a'], createdAt: 31, payload: { artifactType: 'life_step', planId: 'p', followUpId: 'other', choice: 'draft', text: 'hidden-text' } };
  room.runtimeEventsV2.push(draft);
  audit.start(next, true, true)(room);
  draft.payload.followUpId = first.id;
  audit.start(next, true, true)(room);
  expect(audit.report().attempts).toMatchObject([{ outcome: 'plan', returnRequested: true },
    { followUp: true, outcome: 'no_commit' }, { followUp: true, outcome: 'draft' }]);
  expect(JSON.stringify(audit.report())).not.toContain('hidden');
});

it('identifies both public reports underpinning a private practice review', () => {
  const audit = createReviewAudit();
  audit.commit({ id: 'first' });
  audit.commit({ id: 'latest' });
  const wake = { planId: 'hidden-new', practiceSourceId: 'hidden-old', actorId: 'hidden-actor' };
  audit.freeze({ scenarioState: { quietPlanWake: wake }, runtimeEventsV2: [
    { id: 'hidden-old', evidenceMessageIds: ['first'] }, { id: 'hidden-new', evidenceMessageIds: ['latest'] },
  ] });
  expect(audit.report().sources).toEqual([{ kind: 'practice', earlierMessage: 1, message: 2, slot: 1 }]);
  expect(JSON.stringify(audit.report())).not.toContain('hidden');
});
