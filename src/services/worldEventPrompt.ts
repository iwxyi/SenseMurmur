import { recallScope } from './recallScope';
import type { GroupChat } from '../types/chat';
import type { AICharacter } from '../types/character';
import { sanitizeUserFacingText } from './displayTextSanitizer';
import { projectWorldAttentionStates, projectWorldCalendar, projectWorldMoments, type WorldCalendarItem } from './worldRuntimeProjection';

// A past solo activity stays searchable without becoming a permanent
// suggestion for what the character must be doing today.
export function dormantSoloActivity(item: WorldCalendarItem, now: number) {
  return item.participantIds.length === 1 && !item.derivedFromItemId
    && Math.max(item.updatedAt, item.startAt || 0, item.endAt || 0)
      < now - (item.status === 'in_progress' && activityWindowEnded(item, now) ? 1 : 14) * 86400000;
}

// Calendar projections are also used by the UI. Limit stale relative
// dates only in model context, without changing the stored appointment.
export function currentGroupCalendar(items: WorldCalendarItem[], now: number) {
  return items.flatMap(item => {
    if (item.participantIds.length < 2 || item.startAt != null && item.startAt >= now) return [item];
    if (Math.max(item.updatedAt,item.endAt || 0,item.startAt || 0) < now - 14 * 86400000) return [];
    if (!item.timeHint || !/今天|今晚|今早|明天|明早|明晚|后天|这周|下周|本周/.test(item.timeHint)
      || new Date(item.updatedAt).toDateString() === new Date(now).toDateString()) return [item];
    return [{...item,timeHint:null}];
  });
}

function activityWindowEnded(item: WorldCalendarItem, now: number) {
  return item.endAt != null && item.endAt <= now && !item.durationEstimated;
}

function isCurrentSpeakerActivity(item: WorldCalendarItem, speakerId: string, now: number) {
  const participation = item.participantStates[speakerId];
  return item.status === 'in_progress' && !item.derivedFromItemId
    && item.participantIds.includes(speakerId)
    && (participation === 'going' || participation === 'mentioned')
    && (item.startAt == null || item.startAt <= now) && !activityWindowEnded(item, now);
}

export function buildWorldEventContext(input: {
  chat: GroupChat;
  speaker: AICharacter;
  members: AICharacter[];
  knownConversations?: GroupChat[];
  includeActivitySummaries?: boolean;
  now?: number;
}) {
  const now = input.now ?? Date.now();
  const attention = projectWorldAttentionStates([input.chat], input.members, { now })
    .find((item) => item.actorId === input.speaker.id)
    || null;
  const calendar = currentGroupCalendar(projectWorldCalendar([input.chat], input.members, { now, inferTemporalStatus: false, publicOnly: true }).items, now);
  const otherCalendar = projectWorldCalendar((input.knownConversations || [])
    .filter((chat) => chat.id !== input.chat.id && chat.deletedAt == null && chat.memberIds.includes(input.speaker.id)
      && chat.type === 'group' && recallScope(chat) === 'history' && recallScope(input.chat) === 'history')
    .map((chat) => ({ ...chat, runtimeEventsV2: (chat.runtimeEventsV2 || [])
      .filter((event) => !event.visibleToIds?.length && !event.visibleToRoles?.length) })),
  input.members, { now, inferTemporalStatus: false, publicOnly: true }).items;
  const ownOtherCalendar = currentGroupCalendar(otherCalendar, now)
    .filter((item) => !item.derivedFromItemId && item.participantIds.includes(input.speaker.id)
      && item.participantStates[input.speaker.id] === 'going');
  const ownOtherActivities = ownOtherCalendar
    .filter(item => !dormantSoloActivity(item, now))
    .filter((item) => item.status === 'in_progress' || ((item.status === 'planned' || item.status === 'confirmed')
      && item.startAt != null && item.startAt >= now && item.startAt - now <= 48 * 60 * 60_000))
    .sort((a, b) => Number(isCurrentSpeakerActivity(b, input.speaker.id, now)) -
      Number(isCurrentSpeakerActivity(a, input.speaker.id, now)) || b.updatedAt - a.updatedAt)
    .slice(0, 2);
  const upcomingCalendar = calendar
    .filter(item => !dormantSoloActivity(item, now))
    .filter((item) => item.status !== 'cancelled' && item.status !== 'completed' && item.participantIds.includes(input.speaker.id))
    .filter((item) => {
      const startAt = item.startAt ?? null;
      return item.status === 'in_progress' || startAt == null
        || (startAt >= now && startAt - now <= 48 * 60 * 60_000);
    })
    .sort((a, b) => Number(b.status === 'in_progress') - Number(a.status === 'in_progress')
      || (a.startAt ?? Number.MAX_SAFE_INTEGER) - (b.startAt ?? Number.MAX_SAFE_INTEGER))
    .slice(0, 2);
  const publicActivities = input.chat.type === 'group' ? calendar
    .filter(item => !dormantSoloActivity(item, now))
    .filter((item) => !item.derivedFromItemId && !item.participantIds.includes(input.speaker.id)
      && item.participantIds.some((id) => input.members.some((member) => member.id === id)))
    .filter((item) => item.status === 'in_progress'
      || ((item.status === 'completed' || item.status === 'cancelled') && now - item.updatedAt <= 24 * 60 * 60_000)
      || (!['completed', 'cancelled'].includes(item.status)
        && (item.startAt == null || (item.startAt >= now && item.startAt - now <= 48 * 60 * 60_000))))
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 2) : [];
  const recentMoments = projectWorldMoments([input.chat], input.members)
    .filter((item) => item.actorId !== input.speaker.id)
    .filter((item) => now - item.createdAt <= 24 * 60 * 60_000)
    .slice(0, 2);
  const knownActivities = [...calendar, ...ownOtherCalendar].filter(item => !dormantSoloActivity(item, now));
  const activity = knownActivities
    .filter((item) => isCurrentSpeakerActivity(item, input.speaker.id, now))
    .sort((a, b) => b.updatedAt - a.updatedAt)[0];
  const linkedActivityId = input.speaker.presence?.calendarItemId;
  const linkedPresenceActivityCurrent = linkedActivityId ? knownActivities.some((item) =>
    (item.id === linkedActivityId || item.mergedItemIds?.includes(linkedActivityId))
    && isCurrentSpeakerActivity(item, input.speaker.id, now)) : undefined;
  const latestActivity = activity ? {
    title: activity.title,
    location: activity.locationHint,
    recordedAt: activity.updatedAt,
    summary: sanitizeUserFacingText(activity.summary, input.members).slice(0, 300) || undefined,
  } : undefined;
  const recentCompletedActivities = knownActivities
    .filter((item) => item.status === 'completed' && !item.derivedFromItemId &&
      item.participantIds.includes(input.speaker.id) &&
      (item.participantStates[input.speaker.id] === 'going' || item.participantStates[input.speaker.id] === 'mentioned') &&
      item.updatedAt <= now && now - item.updatedAt <= 24 * 60 * 60_000)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 4)
    .map((item) => ({
      title: sanitizeUserFacingText(item.title, input.members).slice(0, 160),
      summary: sanitizeUserFacingText(item.summary, input.members).slice(0, 300) || undefined,
      recordedAt: item.updatedAt,
    }));
  const activityDetails = (item: WorldCalendarItem) => {
    if (!input.includeActivitySummaries) return '';
    const summary = sanitizeUserFacingText(item.summary, input.members).slice(0, 240);
    return summary && summary !== item.title ? ` Recorded details: ${summary}` : '';
  };
  const lines: string[] = [];
  if (attention) {
    const targetName = attention.targetId === 'user'
      ? '用户'
      : input.members.find((member) => member.id === attention.targetId)?.name || '相关成员';
    lines.push(`- Attention context: You previously paid attention to ${targetName}. This records past attention, not a new request or a need to speak.${attention.restraint >= 0.72 ? ' Keep pressure low; do not repeatedly prompt them.' : ''}`);
  }
  upcomingCalendar.forEach((item) => {
    const current = isCurrentSpeakerActivity(item, input.speaker.id, now);
    const recorded = item.status === 'in_progress' && !current;
    const timing = current ? 'Last recorded ongoing activity' : recorded ? 'Recorded activity, current attendance or timing unconfirmed'
      : item.startAt == null ? 'Schedule with unconfirmed time' : 'Upcoming schedule';
    lines.push(`- ${timing}: ${item.title}${item.timeHint ? ` @ ${item.timeHint}` : ''}${!recorded && item.locationHint ? ` at ${item.locationHint}` : ''}.${!current && !recorded ? activityDetails(item) : ''}`);
  });
  ownOtherActivities.forEach((item) => {
    const historic = item.status === 'in_progress' && !isCurrentSpeakerActivity(item, input.speaker.id, now);
    lines.push(`- Your public activity recorded elsewhere (context only; update in its source conversation): ${item.title}; ${historic ? 'current attendance or timing unconfirmed' : `recorded status: ${item.status}`}${item.timeHint ? ` @ ${item.timeHint}` : ''}${!historic && item.locationHint ? ` at ${item.locationHint}` : ''}.${!historic ? activityDetails(item) : ''} Do not attribute this knowledge to the people here.`);
  });
  publicActivities.forEach((item) => {
    const participants = item.participantIds.map((id) => {
      const name = id === 'user' ? '用户' : input.members.find((member) => member.id === id)?.name;
      if (!name) return null;
      const state = item.participantStates[id];
      const participation = state === 'going' ? 'participating'
        : state === 'invited' ? 'invited'
          : state === 'late' ? 'late'
            : state === 'declined' ? 'declined'
              : state === 'withdrawn' || state === 'left_early' ? 'left'
                : state === 'no_show' ? 'absent'
                  : state === 'cancelled_by_dependency' ? 'participation cancelled'
                    : 'participation unconfirmed';
      return `${name} (${participation})`;
    }).filter(Boolean).join(', ');
    lines.push(`- Known public activity: ${item.title}; ${participants}; recorded status: ${item.status}${item.timeHint ? ` @ ${item.timeHint}` : ''}${item.locationHint ? ` at ${item.locationHint}` : ''}.`);
  });
  recentMoments.forEach((item) => {
    lines.push(`- Recent social signal: ${item.actorName} posted "${item.title}" (${item.kind}).`);
  });
  const prompt = lines.length ? `\n\nWorld event context:\n${lines.join('\n')}\n- Calendar entries are last recorded facts. Explicit current circumstances or newer visible progress can supersede their location/status; do not invent a different location or progress.\n- Let these signals subtly shape tone and priorities, but do not quote this block directly.` : '';
  return { prompt, latestActivity, recentCompletedActivities, linkedPresenceActivityCurrent };
}

export function buildWorldEventContextPrompt(input: Parameters<typeof buildWorldEventContext>[0]) {
  return buildWorldEventContext(input).prompt;
}
