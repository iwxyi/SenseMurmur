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
