// A single cold start. No stores, credentials, callbacks or timers.
import { readFileSync } from 'node:fs';
import { selectSocialSchedule } from '../src/services/worldSocialScheduler.ts';
import { currentQuietWake, allowsQuietPlans } from '../src/services/quietReviewSchedule.ts';
import { getEffectiveCharacterPresence, resolveOverrideEnabled } from '../src/services/characterAvailability.ts';
import { isOrdinarySocialGroup } from '../src/services/recallScope.ts';

function indexed(rows) {
  if (!Array.isArray(rows)) throw new Error('rows');
  const items = new Map();
  for (const item of rows) {
    if (typeof item.id !== 'string' || !item.id || items.has(item.id)) throw new Error('identity');
    items.set(item.id, item);
  }
  return items;
}

function inspect({ version, timeZone, now, chats, characters, enableDiaries }) {
  if (version !== 1 || timeZone !== Intl.DateTimeFormat().resolvedOptions().timeZone
    || !Number.isSafeInteger(now) || !Number.isFinite(new Date(now).getTime())
    || typeof enableDiaries !== 'boolean') throw new Error('header');
  const actors = indexed(characters);
  return Array.from(indexed(chats).values(), (chat, index) => {
    const room = index + 1;
    if (chat.deletedAt != null || !isOrdinarySocialGroup(chat)) return { room, state: 'excluded' };
    if (!Array.isArray(chat.memberIds) || typeof chat.isActive !== 'boolean') throw new Error('room');
    const plan = selectSocialSchedule(chat, now, true);
    const wake = currentQuietWake(chat);
    if (!plan) {
      const state = wake?.claimed ? (wake.claimStage === 'private' ? 'consumed' : 'outcome_unknown')
        : !chat.scenarioState?.quietPlanWake ? 'idle' : allowsQuietPlans(chat) ? 'invalidated' : 'disabled';
      return { room, state };
    }
    const dueAt = now + plan.delayMs;
    if (!Number.isSafeInteger(dueAt)) throw new Error('deadline');
    if (plan.mode !== 'personal') return { room, state: plan.mode, dueAt };
    if (wake.claimed) return { room, state: 'resume_tail', dueAt };
    const actor = actors.get(wake.actorId);
    const availability = !actor || actor.deletedAt != null ? 'missing'
      : !resolveOverrideEnabled(actor.generationPreferences?.diaries, enableDiaries) ? 'disabled'
      : getEffectiveCharacterPresence(actor, now).status;
    return { room, state: 'personal', dueAt, member: chat.memberIds.indexOf(wake.actorId) + 1, availability };
  });
}

try {
  console.log(JSON.stringify(inspect(JSON.parse(readFileSync(0, 'utf8')))));
} catch {
  console.error('无法读取调度快照，请检查格式、版本和本地时区。');
  process.exitCode = 1;
}
