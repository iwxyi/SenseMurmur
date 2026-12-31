import { expect, it } from 'vitest';
import { inspectProposals, createTextAudit, createReviewAudit } from './societyEvidence.mjs';

it('distinguishes no source, no wake, interruption and a private decision with public references', () => {
  const audit = createReviewAudit();
  expect(audit.report().stage).toBe('no_natural_stop');
  audit.freeze({});
  expect(audit.report().stage).toBe('no_source');
  const wake = { planId: 'hidden-key', actorId: 'hidden-actor' };
  const room = { runtimeEventsV2: [{ id: wake.planId, evidenceMessageIds: ['hidden-msg'],
    payload: { artifactType: 'personal_interest', excerpt: 'hidden-interest' } }] };
  audit.commit({ id: 'hidden-msg' });
  expect(audit.commit({ id: 'hidden-reply' })).toBe(2);
  expect(audit.commit({ id: 'hidden-reply' })).toBeUndefined();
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
  const next = { ...wake, followUpId: first.id, at: 30, exchangeDigest: 'hidden-version' };
  audit.commit({ id: 'hidden-invitation' });
  audit.commit({ id: 'hidden-invitation' });
  audit.commit({ id: 'hidden-response' });
  const draft = { actorIds: ['a'], createdAt: 31, payload: { artifactType: 'life_step', planId: 'p', followUpId: 'other', choice: 'draft', text: 'hidden-text' } };
  room.runtimeEventsV2.push(draft);
  audit.start(next, true, true)(room);
  draft.payload.followUpId = first.id;
  draft.payload.exchangeDigest = next.exchangeDigest;
  draft.evidenceMessageIds = ['hidden-invitation','hidden-response'];
  audit.start(next, true, true)(room);
  expect(audit.report().attempts).toMatchObject([{ outcome: 'plan', returnRequested: true },
    { followUp: true, outcome: 'no_commit', exchangeMatched: false }, { followUp: true, outcome: 'draft', exchangeMatched: true, evidence: [1,2] }]);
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

it('links an exact public revision to its exposure and drops withdrawn or uncommitted results', () => {
  const audit = createTextAudit();
  const part = { title: 'secret-title', evidenceText: 'secret-addition', baseVersion: 1,
    parent: 'secret-node', parentDigest: 'secret-digest' };
  const original = { id: part.parent, sourceMessageId: 'secret-first', author: 'secret-a',
    createdAt: 1, content: 'secret-source' };
  const work = { title: part.title, versions: [original] };
  audit.commit({ id: original.sourceMessageId });
  audit.begin('secret-b', 1, [work], []);
  audit.begin('secret-b', 2, [work], [])(undefined);
  audit.begin('secret-b', 3, [work], [])(part, undefined);
  audit.begin('secret-b', 4, [work], [])(part, part);
  audit.select();
  audit.begin('secret-b', 5, [work], [{ content: original.content }])(part, part);
  const bubble = { senderId: 'secret-b', id: 'secret-second', metadata: { groupText: part },
    content: part.evidenceText, timestamp: 1000 };
  audit.commit(bubble);
  audit.commit(bubble);
  const second = { sourceMessageId: bubble.id, author: bubble.senderId, baseVersionId: original.id,
    content: original.content + '\n' + bubble.content };
  const report = audit.report([{ ...work, versions: [original, second] }]);
  expect(report.map(r => r.outcome)).toEqual(['no_response', 'no_proposal', 'invalid_version_or_text', 'not_committed', 'visible_version']);
  expect(report[4]).toMatchObject({ request: 5, parent: 1, message: 2, differentAuthor: true, parentAlsoInMessages: true, elapsed: 999 });
  expect(report[3].parentAlsoInMessages).toBe(false);
  expect(audit.report([work])[4].outcome).toBe('not_visible');
  expect(JSON.stringify(report)).not.toContain('secret');
});

it('observes retained interests at a budget cutoff without treating them as scheduled actions', () => {
  const audit = createReviewAudit();
  audit.commit({ id: 'private-key' });
  const interest = { conversationId: 'private-room', visibility: 'role_private', kind: 'artifact',
    evidenceMessageIds: ['private-key'], payload: { artifactType: 'personal_interest', excerpt: 'private-words' } };
  const room = { id: 'private-room', isActive: true, scenarioState: { personalTimeRequests: [{ actorId: 'private-role' }] },
    runtimeEventsV2: [interest, { ...interest, conversationId: 'elsewhere' }, { ...interest, visibility: 'public' }] };
  const report = audit.report(room);
  expect(report).toEqual({ stage: 'no_natural_stop', retained: [{ kind: 'interest', message: 1 }],
    personalRequests: 1, scheduled: null, attempts: [] });
  expect(JSON.stringify(report)).not.toContain('private');
  expect(room.isActive).toBe(true);
  expect(room.scenarioState.quietPlanWake).toBeUndefined();
  expect(audit.report().stage).toBe('no_natural_stop');
});

it('separates an unreadable answer from a deliberate omission', () => {
  const audit = createTextAudit();
  audit.begin('person', 1, [], [])(undefined, undefined, false);
  expect(audit.report([])[0].outcome).toBe('unparsed_response');
});

it('distinguishes an omitted activity from an invalid proposal without returning model text', () => {
  const activityProposal = raw => inspectProposals(raw).activityProposal;
  const content = '明天我去修伞。';
  const proposal = { title: '修伞', kind: 'activity', status: 'planned', evidenceText: content };
  const read = activityUpdate => activityProposal(JSON.stringify({ delivery: 'send', messages: [{ content }], activityUpdate }));
  expect(read(undefined)).toBe('none');
  expect(read(null)).toBe('none');
  expect(read({ ...proposal, status: 'untrusted' })).toBe('invalid_activity');
  expect(read({ ...proposal, evidenceText: '另一条原话' })).toBe('unmatched_quote');
  expect(read(proposal)).toBe('planned');
  expect(inspectProposals(JSON.stringify({ delivery: 'send', messages: [{ content }], activityUpdate: proposal,
    revisit: '修伞' }))).toEqual({ activityProposal: 'planned', revisitProposal: 'calendar_priority' });
  expect(activityProposal('not JSON')).toBe('unreadable_envelope');
  expect(activityProposal('{"delivery":"private_time","privateTimeDays":3,"messages":[]}')).toBe('none');
});

it('checks the chosen excerpt against one send without exporting it or joining separate messages', () => {
  const inspect = revisit => inspectProposals(JSON.stringify({ delivery: 'send', revisit,
    messages: [{ content: '修车铺' }, { content: '气泵的节奏挺稳。' }] }));
  expect(inspect(null).revisitProposal).toBe('none');
  expect(inspect('气泵的节奏')).toEqual({ activityProposal: 'none', revisitProposal: 'matched' });
  expect(inspect('修车铺气泵').revisitProposal).toBe('unmatched_quote');
  expect(inspect('修车铺的气泵').revisitProposal).toBe('unmatched_quote');
  expect(inspect('12345678').revisitProposal).toBe('invalid_excerpt');
  expect(inspectProposals('not JSON').revisitProposal).toBe('unreadable_envelope');
});

it('distinguishes a later appointment from the last decision and from the scheduler timer', () => {
  const audit = createReviewAudit();
  const first = { planId: 'hidden-first', actorId: 'hidden-speaker', at: 110 };
  const second = { planId: 'hidden-second', actorId: 'hidden-author', at: 120 };
  audit.freeze({ scenarioState: { quietPlanWake: { ...first, remaining: [second] } } });
  const later = { ...second, followUpId: 'hidden-parent', exchangeDigest: 'hidden-pair', notBefore: 180 };
  const pending = audit.pending({ ...first, claimed: true, remaining: [later] }, 100, 185);
  expect(pending).toEqual({ alarmMs: 85, reviews: [{ slot: 2, dueMs: 80, followUp: true, exchange: true }] });
  expect(audit.pending(later, 100).reviews).toEqual(pending.reviews);
  expect(audit.pending({ ...later, claimed: true }, 100)).toEqual({ alarmMs: null, reviews: [] });
  expect(audit.pending(undefined, 100, 200)).toEqual({ alarmMs: 100, reviews: [] });
});
