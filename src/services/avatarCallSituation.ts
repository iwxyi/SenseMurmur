import type { AICharacter } from '../types/character';
import type { GroupChat } from '../types/chat';
import type { Message } from '../types/message';
import type { RuntimeEventV2 } from '../types/runtimeEvent';
import { expressionLabel } from './callExpression';
import { isSharedAvatarCallMessage } from './avatarCall';
import { buildCharacterRelationshipStance } from './characterMindProjection';
import { buildCompanionshipRelationshipDelta } from './companionshipLedgerBackflow';
import { buildConversationTimeContext } from './conversationTimeContext';
import { getEffectiveCharacterPresence } from './characterPresence';
import { sanitizeUserFacingText } from './displayTextSanitizer';
import { collectActiveBranchEvidence, isMessageBranchingEnabled } from './messageBranching';
import type { MemoryItem } from './memoryTypes';
import { applyDriftToBehavior, formatEmotionStateLabel, formatLocalizedDriftSummary, getEmotionalBaseline } from './personalityDrift';
import { buildCrossModeMemoryPrompt } from './promptBuilder';
import { buildWorldEventContext } from './worldEventPrompt';

function evidenceIds(message: Message) {
  return [message.id, message.clientKey, message.serverId, message.metadata?.branching?.nodeId]
    .filter((id): id is string => Boolean(id));
}

function describeCallAffect(emotionalState: AICharacter['emotionalState']) {
  const axes = Object.keys(getEmotionalBaseline()) as Array<keyof NonNullable<AICharacter['emotionalState']>>;
  return axes.flatMap((axis) => {
    const intensity = emotionalState?.[axis] ?? 0;
    return intensity >= 28 ? [formatEmotionStateLabel(axis, intensity, 'zh')] : [];
  });
}

function rejectCachedMessageEvidence(messages: Message[], rejected: Set<string>, activeBranchIds?: Set<string>) {
  for (const message of messages) {
    const ids = evidenceIds(message);
    if (!isSharedAvatarCallMessage(message) || (activeBranchIds && !ids.some((id) => activeBranchIds.has(id)))) {
      ids.forEach((id) => rejected.add(id));
    }
  }
}

function hasVisibleEventEvidence(event: RuntimeEventV2, hidden: Set<string>, visible?: Set<string>) {
  const payload = event.payload as Record<string, unknown> | undefined;
  const itemSources = Array.isArray(payload?.items) ? payload.items.flatMap((item: unknown) =>
    item && typeof item === 'object' && 'sourceMessageIds' in item && Array.isArray(item.sourceMessageIds) ? item.sourceMessageIds : []) : [];
  const sources: unknown[] = [
    ...event.evidenceMessageIds || [],
    ...(Array.isArray(payload?.sourceMessageIds) ? payload.sourceMessageIds : []),
    ...itemSources,
  ];
  return sources.every((id) => typeof id !== 'string' || !id.trim() || (!hidden.has(id) && (!visible || visible.has(id))));
}

function relationshipPairForEvent(event: RuntimeEventV2) {
  const delta = buildCompanionshipRelationshipDelta(event);
  if (delta) return `${delta.actorId}->${delta.targetId}`;
  if (event.kind !== 'relationship_delta') return;
  const payload = event.payload as Record<string, unknown> | undefined;
  const actor = typeof payload?.actorId === 'string' ? payload.actorId : event.actorIds?.[0];
  const target = typeof payload?.targetId === 'string' ? payload.targetId : event.targetIds?.[0];
  if (actor && target) return `${actor}->${target}`;
}

function excludeDerivedMemoryEvidence(memories: MemoryItem[], rejected: Set<string>) {
  const dependents = new Map<string, Set<string>>();
  for (const memory of memories) {
    const evidence = [
      ...memory.sourceEventIds || [],
      ...memory.distilledFromIds || [],
      ...(memory.evidenceTrail || []).flatMap((entry) => entry.sourceEventIds || []),
    ];
    for (const source of evidence) {
      const descendants = dependents.get(source) ?? new Set<string>();
      descendants.add(memory.id);
      dependents.set(source, descendants);
    }
  }
  // The iterator also visits newly excluded summaries, so an older source
  // remains excluded after several rounds of merging or memory distillation.
  for (const source of rejected) {
    dependents.get(source)?.forEach((id) => rejected.add(id));
  }
}

export function buildAvatarCallSituation(params: {
  chat: GroupChat;
  character: AICharacter;
  characters: AICharacter[];
  messages: Message[];
  knownConversations: GroupChat[];
  knownMessageWindows?: Readonly<Record<string, { messages: Message[] }>>;
  /** The proactive line already recorded by the reaction being revalidated. */
  ownSpeechClientKey?: string;
  now?: number;
}) {
  const now = params.now ?? Date.now();
  const { character } = params;
  const conversationMessages = params.messages.filter((message) => message.chatId === params.chat.id);
  const branch = params.chat.messageBranchState;
  const branched = isMessageBranchingEnabled(params.chat);
  const hasBranchHead = branched && Boolean(branch?.refs?.[branch.activeBranchName || 'main']?.headNodeId || branch?.activeLeafNodeId);
  const cached = params.knownMessageWindows?.[params.chat.id]?.messages || [];
  const hiddenMessageIds = new Set<string>();
  const visibleMessageIds = branched
    ? collectActiveBranchEvidence(params.chat, [...cached, ...conversationMessages], isSharedAvatarCallMessage, hiddenMessageIds)
    : new Set<string>();
  const messages = conversationMessages.filter((message) => isSharedAvatarCallMessage(message)
    && (!hasBranchHead || !message.metadata?.branching || evidenceIds(message).some((id) => visibleMessageIds.has(id)))
    && (message.type === 'user' || (message.senderId === character.id &&
      (!params.ownSpeechClientKey || message.clientKey !== params.ownSpeechClientKey))));
  messages.forEach((message) => evidenceIds(message).forEach((id) => visibleMessageIds.add(id)));
  rejectCachedMessageEvidence([...cached, ...conversationMessages], hiddenMessageIds, branched ? visibleMessageIds : undefined);
  const events = params.chat.runtimeEventsV2 || [];
  const runtimeEventsV2 = events.filter((event) => {
    const audience = event.visibleToIds;
    if (event.visibility === 'moderator_only' || event.visibleToRoles?.length ||
      (audience?.length && !(audience.includes(character.id) && audience.includes('user')))) return false;
    if ((event.visibility === 'pair_private' || event.visibility === 'role_private') && !audience?.length) return false;
    return hasVisibleEventEvidence(event, hiddenMessageIds, branched ? visibleMessageIds : undefined);
  });
  const includedEventIds = new Set(runtimeEventsV2.map((event) => event.id));
  const excludedEvents = events.filter((event) => !includedEventIds.has(event.id));
  const excludedEventIds = new Set(excludedEvents.map((event) => event.id));
  // A room's relationship scores still include events older than its recent list.
  const excludedRelationshipPairs = new Set(excludedEvents.map(relationshipPairForEvent));
  const presenceSource = character.presence?.sourceMessageId;
  let presenceSourceVisibleElsewhere = false;
  const knownConversations = params.knownConversations
    .filter((item) => item.id !== params.chat.id && item.deletedAt == null && item.memberIds.includes(character.id))
    .map((item) => {
      const cached = params.knownMessageWindows?.[item.id]?.messages || [];
      const hidden = new Set<string>();
      const evidence = isMessageBranchingEnabled(item) ? collectActiveBranchEvidence(item, cached, isSharedAvatarCallMessage, hidden) : undefined;
      rejectCachedMessageEvidence(cached, hidden, evidence);
      if (presenceSource && !hidden.has(presenceSource) && (evidence?.has(presenceSource) ?? true)) {
        presenceSourceVisibleElsewhere ||= cached.some((message) => message.chatId === item.id && message.type === 'ai'
          && message.senderId === character.id && isSharedAvatarCallMessage(message) && evidenceIds(message).includes(presenceSource));
      }
      hidden.forEach((id) => hiddenMessageIds.add(id));
      return { ...item, runtimeEventsV2: (item.runtimeEventsV2 || []).filter((event) => {
        const include = (!event.visibility || event.visibility === 'public' || event.visibility === 'derived_public')
          && !event.visibleToIds?.length && !event.visibleToRoles?.length
          && hasVisibleEventEvidence(event, hidden, evidence);
        if (!include) excludedEventIds.add(event.id);
        return include;
      }) };
    });
  const rejectedMemorySources = new Set([...hiddenMessageIds, ...excludedEventIds]);
  excludeDerivedMemoryEvidence([
    ...params.chat.layeredMemories || [],
    ...character.layeredMemories || [],
  ], rejectedMemorySources);
  const chat = {
    ...params.chat,
    runtimeEventsV2,
    relationshipLedger: params.chat.relationshipLedger?.filter((entry) =>
      !excludedRelationshipPairs.has(`${entry.actorId}->${entry.targetId}`) &&
      !entry.recentEvents?.some((event) => excludedEventIds.has(event.id))),
    layeredMemories: params.chat.layeredMemories?.filter((memory) => !rejectedMemorySources.has(memory.id)),
  };
  const scopedCharacter: AICharacter = {
    ...character,
    presence: presenceSource && (hiddenMessageIds.has(presenceSource)
      || (branched && !visibleMessageIds.has(presenceSource) && !presenceSourceVisibleElsewhere))
      ? undefined : character.presence,
    layeredMemories: character.layeredMemories?.filter((memory) => !rejectedMemorySources.has(memory.id)),
  };
  const characters = new Map(params.characters.map((item) => [item.id, item]));
  characters.set(character.id, scopedCharacter);
  const scopedCharacters = [...characters.values()];
  const recalledMemories = [
    ...scopedCharacter.memory?.longTerm?.slice(-6) || [],
    ...scopedCharacter.memory?.userMemories?.slice(-6) || [],
    ...[...chat.layeredMemories || [], ...scopedCharacter.layeredMemories || []]
      .filter((memory) => {
        const sharedRelationship = memory.scope === 'relationship' && [character.id, 'user'].every((actor) =>
          memory.ownerId === actor || memory.subjectIds?.includes(actor));
        const sharedConversation = memory.scope === 'conversation' && memory.relatedConversationId === chat.id;
        return (memory.ownerId === character.id || memory.ownerId === 'user') && (sharedRelationship || sharedConversation) &&
          (memory.visibility === 'pair_private' || memory.visibility === 'public_safe') &&
          (memory.validity === undefined || memory.validity === 'active') &&
          !memory.archivedAt && memory.sourceType !== 'joke' && memory.sourceType !== 'test' && memory.sourceType !== 'temporary';
      })
      .sort((left, right) => right.updatedAt - left.updatedAt)
      .slice(0, 8)
      .map((memory) => memory.text),
  ];
  const privateSeeds = scopedCharacter.memory?.secrets || [];
  const memoryEvidence = [...new Set(recalledMemories.filter((text) =>
    !privateSeeds.some((secret) => secret.trim().length > 0 && text.includes(secret.trim())))
    .map((text) => sanitizeUserFacingText(text, scopedCharacters).slice(0, 360))
    .filter(Boolean))];
  const callerRelationshipNote = sanitizeUserFacingText(
    character.relationships?.find(({ characterId }) => characterId === 'user')?.note,
    scopedCharacters,
  ).slice(0, 480);
  const callerRelationshipStance = buildCharacterRelationshipStance(scopedCharacter, chat, 'user');
  const roleBackground = sanitizeUserFacingText(character.background, scopedCharacters).slice(0, 600);
  const currentAffect = describeCallAffect(character.emotionalState);
  const describeHabits = (habits: string[] | undefined) => habits?.slice(0, 4)
    .map((habit) => sanitizeUserFacingText(habit, scopedCharacters).slice(0, 120)).filter(Boolean);
  const expressionProfile = {
    behavior: applyDriftToBehavior(character),
    speakingStyle: sanitizeUserFacingText(character.speakingStyle, scopedCharacters).slice(0, 240),
    interactionHabits: describeHabits(character.coreProfile?.interactionHabits),
    expressionHabits: describeHabits(character.coreProfile?.expressionHabits),
    learnedTendencies: formatLocalizedDriftSummary(character.personalityDrift || {}, 'zh', 2, 6) || undefined,
  };
  // Inner-life values move during the reply itself. They inform delivery without
  // invalidating a reviewed gesture or changing the physical activity key.
  const soul = scopedCharacter.soulState;
  const engagement = soul && Number.isFinite(soul.energy) && Number.isFinite(soul.attention)
    ? { energy: Math.round(soul.energy), attention: Math.round(soul.attention) } : undefined;
  const callExpression = { ...expressionProfile, currentAffect: currentAffect.length ? currentAffect : undefined,
    relationship: callerRelationshipStance.join('') || undefined, engagement };
  const reactionKeyForEmotionalState = (emotionalState: AICharacter['emotionalState']) => JSON.stringify([
    describeCallAffect(emotionalState), callerRelationshipStance, callerRelationshipNote, character.personality, expressionProfile, roleBackground, memoryEvidence,
  ]);
  const { prompt: world, latestActivity, recentCompletedActivities, linkedPresenceActivityCurrent } = buildWorldEventContext({ chat, speaker: scopedCharacter, members: scopedCharacters,
    knownConversations, includeActivitySummaries: true, now });
  const storedPresence = scopedCharacter.presence;
  if (linkedPresenceActivityCurrent === false || (storedPresence?.status === 'away'
    && storedPresence.unavailableUntil != null && storedPresence.unavailableUntil <= now)) {
    scopedCharacter.presence = undefined;
  }
  const presence = scopedCharacter.presence?.status === 'online' ? scopedCharacter.presence : getEffectiveCharacterPresence(scopedCharacter, now);
  const newestRoleDialogueAt = messages.reduce((mostRecent, message) =>
    message.type === 'ai' ? Math.max(mostRecent, message.timestamp) : mostRecent, 0);
  const observedPresenceAt = presence.locationHint || presence.activity ? presence.updatedAt : 0;
  const recordedActivityAt = latestActivity?.recordedAt ?? 0;
  const groundingMessages = messages.map((message) => {
    const attachments = message.metadata?.attachments;
    if (!attachments?.some((attachment) => attachment.kind === 'image' || attachment.kind === 'video')) return message;
    return { ...message, metadata: { ...message.metadata,
      attachments: attachments.filter((attachment) => attachment.kind !== 'image' && attachment.kind !== 'video'),
    } };
  });
  // Reconsider the scene when the more recent source changes, even if both descriptions stay the same.
  const evidenceOrder = Math.sign(recordedActivityAt - observedPresenceAt);
  const sceneKey = JSON.stringify([presence.locationHint, presence.activity, latestActivity?.title, latestActivity?.location, latestActivity?.summary, evidenceOrder]);
  const recentDialogue = messages.slice(-12).map(message => {
    const { type, content, timestamp } = message;
    const expression = expressionLabel(message);
    return { ...(expression ? { expression } : {}),
      who: type === 'user' ? '来电者' : '角色', text: content.slice(0, 600), timestamp };
  });
  return {
    sceneKey,
    recentDialogue,
    dialogueKey: JSON.stringify(recentDialogue),
    reactionKey: reactionKeyForEmotionalState(character.emotionalState),
    reactionKeyForEmotionalState,
    expressionProfile: callExpression,
    callerRelationshipNote,
    memoryEvidence,
    sceneMessages: messages,
    activityKey: JSON.stringify([sceneKey, world, recentCompletedActivities]),
    generationInputs: { chat, speaker: scopedCharacter, characters: scopedCharacters, messages: groundingMessages },
    knownConversations,
    scene: {
      time: buildConversationTimeContext(messages, now),
      currentPresence: { location: presence.locationHint, activity: presence.activity, observedAt: presence.updatedAt },
      currentActivityEvidenceAt: Math.max(observedPresenceAt, recordedActivityAt),
      latestRecordedActivity: latestActivity ? { ...latestActivity,
        newerThanPresenceAndRoleDialogue: latestActivity.recordedAt > Math.max(observedPresenceAt, newestRoleDialogueAt),
      } : undefined,
      recentCompletedActivities,
      world,
    },
    openingContext: () => ({
      character: {
        name: character.name, personality: character.personality,
        ...callExpression,
        background: roleBackground || undefined,
      },
      callerRelationshipNote: callerRelationshipNote || undefined,
      continuity: buildCrossModeMemoryPrompt(scopedCharacter, chat, messages, characters),
      recentDialogue,
    }),
  };
}
