// Differential execution for synthetic rooms. The parent alone owns the
// provider, budget and live store. No second model call, even on mismatch.
import { spawnSync } from 'node:child_process';
import { DEFAULT_PERSONALITY, DEFAULT_EMOTIONAL_STATE } from '../src/types/character.ts';
import { isDeepStrictEqual } from 'node:util';
import { currentQuietWake, sameQuietCheckpoint, visibleExchange } from '../src/services/quietReviewSchedule.ts';
import { quietPlan, interestContext, replyTargets } from '../src/services/personalActivity.ts';
import { processQuietGroupPlan, otherRoomDecisionUntil } from '../src/services/quietDecision.ts';
import { storedBranchHead } from '../src/services/storedBranchHead.ts';

const pick = (object, keys) => Object.fromEntries(keys.filter(key => object?.[key] !== undefined).map(key => [key, object[key]]));
function actorWake(wake) {
  if (!wake) return;
  const fields = pick(wake, ['actorId','planId','sourceAt','at','branchName','branchHead','notBefore','practiceSourceId',
    'followUpId','exchangeDigest','claimed','claimStage']);
  if (wake.personalTime) fields.personalTime = pick(wake.personalTime, ['actorId','id','days','requestedAt','branchName']);
  return fields;
}

const axes = ['warmth','competence','trust','threat','attachment','deference'];
const wire = value => JSON.parse(JSON.stringify(value));

// Keep only evidence already selected from the active, visible branch.
// Do not transfer history, other characters' records or the model settings.
export function decisionSnapshot(room, actor, ops, now) {
  const claim = currentQuietWake(room);
  if (!claim?.claimed || claim.claimStage !== 'private' || claim.actorId !== actor.id
    || !ops.diariesEnabled(actor) || otherRoomDecisionUntil(ops.getChats(), room.id, actor.id, now)) return;
  const visible = new Map();
  const read = (peers, source) => {
    const rows = ops.read(room, actor.id, now + 1, peers, source);
    for (const row of rows) visible.set(row.id, row);
    return rows;
  };
  const plan = quietPlan(room, actor.id, now, source => read(false, source), claim);
  if (!plan) return;
  const context = plan.reviewKind && interestContext(room, actor.id, plan, read(true, plan), ops.readContinuation);
  if (plan.reviewKind && !context) return;
  const continuation = context?.continuation;
  const ids = [plan.messageId, plan.earlierPractice?.messageId, continuation ? undefined : context?.replyId].filter(Boolean);
  const rows = ids.map(id => {
    const source = visible.get(id);
    const row = pick(source, ['id','chatId','type','senderId','timestamp','content']);
    if (id === context?.replyId) {
      const targets = replyTargets(source);
      if (targets.length === 1 && targets[0] === actor.id) row.primaryAddressedTargetId = actor.id;
    }
    return row;
  });
  if (continuation) rows[0].content = plan.quote;
  if (claim.exchangeDigest) {
    const pair = visibleExchange(room, actor.id, claim.exchangeDigest, read(true, plan));
    if (!pair) return;
    for (const message of pair) rows.push({
      ...pick(message, ['id','chatId','type','senderId','timestamp','content']),
      metadata: { proactiveOpening: true, branching: pick(message.metadata.branching, ['nodeId','parentNodeId']) },
    });
  }
  const selected = new Set([claim.planId, claim.followUpId, claim.practiceSourceId].filter(Boolean));
  const events = room.runtimeEventsV2 ?? [];
  const calendar = new Set(events.filter(e => e.kind === 'calendar_item_patch' && selected.has(e.id))
    .map(e => e.payload.calendarItemId));
  const runtimeEventsV2 = events.flatMap(e => {
    if (e.conversationId !== room.id || e.actorIds?.length !== 1 || e.actorIds[0] !== actor.id) return [];
    const base = pick(e, ['id','conversationId','kind','actorIds','createdAt','visibility','evidenceMessageIds']);
    if (e.kind === 'calendar_item_patch' && calendar.has(e.payload.calendarItemId) && e.visibility === 'public'
      && !e.visibleToIds?.length && !e.visibleToRoles?.length && e.payload.source === 'actor_activity')
      return [{ ...base, payload: pick(e.payload, ['calendarItemId','deleted','source','participantIds','addParticipantIds',
        'status','title','evidenceText','kind','reviewAt','startAt']) }];
    if (e.kind !== 'artifact' || e.visibility !== 'role_private' || !selected.has(e.id)
      || !['life_step','personal_interest'].includes(e.payload.artifactType)) return [];
    return [{ ...base, payload: pick(e.payload, ['artifactType','excerpt','inspirationDigest','earlierQuoteDigest','continuationDigest','commitmentKey','reviewAt','planId','choice','text','personalTime',
      ...(claim.personalTime ? ['branchName','requestedAt'] : [])]) }];
  });
  const items = (room.worldState?.conversationContinuity?.items ?? []).filter(item => plan.reviewKind === 'commitment'
    && item.kind === 'commitment' && item.sourceMessageIds.at(-1) === plan.messageId && item.participantIds.length === 1
    && item.participantIds[0] === actor.id).map(item => pick(item, ['kind','key','status','sourceMessageIds','participantIds','evidenceText']));
  const relationshipLedger = (room.relationshipLedger ?? []).filter(e => e.actorId === actor.id && e.targetId === context?.sender)
    .map(e => ({ actorId: e.actorId, targetId: e.targetId, current: pick(e.current, axes),
      baseline: e.baseline && pick(e.baseline, axes), adjustment: e.adjustment && pick(e.adjustment, axes) }));
  return wire({ now, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, rows, continuation,
    members: ops.getCharacters().filter(c => c.id !== actor.id && room.memberIds.includes(c.id)).map(c => pick(c, ['id','name'])),
    actor: { ...pick(actor, ['id','name','background','deletedAt']),
      presence: pick(actor.presence, ['status','unavailableUntil']), generationPreferences: { diaries: 'on' },
      personality: pick(actor.personality, Object.keys(DEFAULT_PERSONALITY)),
      personalityDrift: pick(actor.personalityDrift, Object.keys(DEFAULT_PERSONALITY)),
      emotionalState: pick(actor.emotionalState, Object.keys(DEFAULT_EMOTIONAL_STATE)),
      coreProfile: pick(actor.coreProfile, actor.coreProfile?.valuePriority?.length ? ['valuePriority'] : ['values']),
      relationships: (actor.relationships ?? []).filter(r => r.characterId === context?.sender)
        .map(r => pick(r, ['characterId', ...axes])) },
    room: { ...pick(room, ['id','type','mode','memberIds','lastMessageAt','isActive']),
      sessionKind: pick(room.sessionKind, ['family','scenarioId']),
      messageBranchState: { activeBranchName: room.messageBranchState?.activeBranchName || 'main', activeLeafNodeId: storedBranchHead(room.messageBranchState) },
      scenarioState: { allowQuietPlans: room.scenarioState.allowQuietPlans, quietPlanWake: actorWake(claim) },
      worldState: { conversationContinuity: { items } }, relationshipLedger, runtimeEventsV2 },
  });
}

export function computeInProcess(snapshot) {
  const child = spawnSync(process.execPath, ['--import','tsx','scripts/quietDecisionWorker.mjs'], {
    input: JSON.stringify(snapshot), stdio: ['pipe','ignore','pipe','pipe'], encoding: 'utf8', timeout: 12000, env: { TZ: snapshot.timeZone },
  });
  if (child.status !== 0) throw Error('独立决策进程未完成');
  return JSON.parse(child.output[3]);
}

export async function compareQuietDecision(source, ops, signal, onWilling) {
  const now = ops.now();
  const eventId = ops.createEventId();
  let proposal;
  let permit;
  const current = () => !signal.aborted && ops.isCurrentSource() && (!permit || permit.active());
  let calls = 0;
  const revoke = () => permit?.revoke();
  signal.addEventListener('abort', revoke, { once: true });
  await processQuietGroupPlan(source, {
    ...ops,
    isCurrentSource: current,
    now: () => now,
    createEventId: () => eventId,
    infer: async (actorId, request) => {
      const room = ops.getChats().find(c => c.id === source.id);
      const actor = ops.getCharacters().find(c => c.id === actorId);
      const input = room && actor && decisionSnapshot(room, actor, ops, now);
      if (!input || calls) throw Error('独处证据缺失或重复请求');
      permit = ops.authorizeDecision?.(room.id, input.room.scenarioState.quietPlanWake);
      const prompt = wire({ systemPrompt: request.systemPrompt, messages: request.messages });
      const independent = computeInProcess(input).prompt;
      if (!isDeepStrictEqual(independent, prompt)) throw Error('独处决策输入不一致');
      if (!current() || request.signal.aborted) return;
      // Snapshot creation and process startup may straddle a change of authority
      // or evidence. Check again immediately before handing off to the transport.
      const live = ops.getChats().find(c => c.id === source.id);
      const person = ops.getCharacters().find(c => c.id === actorId);
      if (!live || !person || !isDeepStrictEqual(input, decisionSnapshot(live, person, ops, now)))
        throw Error('独处决策材料已变化');
      calls++;
      const answer = await ops.infer(actorId, { ...independent, signal: request.signal }, permit);
      if (answer === undefined || !current() || request.signal.aborted) return;
      if (permit && !permit.settled()) throw Error('独处决策缺少有效费用回执');
      const computed = computeInProcess({ ...input, eventId, answer });
      if (!isDeepStrictEqual(computed.prompt, prompt) || !computed.result?.event) throw Error('独处决定无法重放');
      if (!current() || request.signal.aborted) return;
      proposal = { room, result: computed.result };
      return answer;
    },
    applyChatRuntimePatch: (id, build) => ops.applyChatRuntimePatch(id, room => {
      const patch = build(room);
      if (!patch?.runtimeEventsV2) return patch;
      const event = patch.runtimeEventsV2.find(e => e.id === eventId);
      const updated = patch.scenarioState?.quietPlanWake;
      const wake = actorWake(updated);
      if (wake && updated.remaining?.some(item => item.followUpId === eventId)) {
        wake.remaining = updated.remaining.filter(item => item.followUpId === eventId).map(actorWake);
      }
      if (!proposal || !event || !sameQuietCheckpoint(room, proposal.room)
        || !isDeepStrictEqual(proposal.result, wire({ event, wake })))
        throw Error('独处决定与应用结果不一致');
      return patch;
    }),
  }, signal, onWilling).finally(() => signal.removeEventListener('abort', revoke));
  return calls;
}
