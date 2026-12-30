// No application stores, profile, network provider or persistence access.
// A fresh process computes one proposal for the laboratory host.
import { readFileSync, writeFileSync } from 'node:fs';
import { advanceQuietPlan } from '../src/services/quietDecision.ts';
import { resolveOverrideEnabled } from '../src/services/characterAvailability.ts';
import { currentQuietWake } from '../src/services/quietReviewSchedule.ts';

try {
  const { room, actor, members, rows, continuation, now, timeZone, answer, eventId, prepareOnly } = JSON.parse(readFileSync(0, 'utf8'));
  const claim = currentQuietWake(room);
  if (!claim?.claimed || claim.claimStage !== 'private' || claim.actorId !== actor.id
    || timeZone !== Intl.DateTimeFormat().resolvedOptions().timeZone || !Number.isSafeInteger(now)) throw Error('scope');
  const wake = { ...claim, claimed: false };
  let prompt;
  let result;
  await advanceQuietPlan(room, actor, {
    now: () => now,
    isCurrentSource: () => true,
    getChats: () => [room],
    getCharacters: () => [actor, ...members],
    read: (_, id, before, peers) => rows.filter(m => m.timestamp < before && (peers || m.senderId === id)),
    readContinuation: () => continuation,
    diariesEnabled: person => resolveOverrideEnabled(person.generationPreferences?.diaries, false),
    createEventId: () => eventId,
    infer: async (id, { systemPrompt, messages }) => {
      if (id !== actor.id || prompt) throw Error('unexpected inference');
      prompt = { systemPrompt, messages };
      return answer;
    },
    applyChatRuntimePatch: async (id, build) => {
      if (id !== room.id || result || !eventId) throw Error('unexpected write');
      const patch = build(room);
      if (!patch) return false;
      result = { event: patch.runtimeEventsV2.find(e => e.id === eventId), wake: patch.scenarioState?.quietPlanWake };
      return true;
    },
  }, now, new AbortController().signal, wake);
  // Only the parent receives the result through the private pipe.
  writeFileSync(3, prepareOnly ? (prompt ? "ready" : "deferred") : JSON.stringify({ prompt, result }));
} catch {
  console.error('独处决策未通过独立进程校验');
  process.exitCode = 1;
}
