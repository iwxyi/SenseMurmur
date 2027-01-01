import { reportRecoverableWarning } from './diagnostics';
import type { AICharacter } from '../types/character';
import type { GroupChat } from '../types/chat';
import type { MediaGenerationDecision, Message, MessageActivityUpdate, MessagePresenceUpdate, StudyTurnUpdate } from '../types/message';
import { canUpdateSpeakerActivity, normalizeActivityUpdate, normalizePresenceUpdate } from './characterPresence';
import type { AddressedTargetHintEnvelope, ConflictFocusPayload, InteractionHintCollection, InteractionHintEnvelope, RecentSocialEventSummary, ReplyDebtTargetHintEnvelope, SocialEventHintEnvelope } from '../types/runtimeEvent';
import { normalizeSocialEventHints } from '../types/runtimeEvent';
import type { TurnPlan } from './turnPlanner';
import type { RichDeliveryPolicy } from './styleProfileRegistry';
import { hasVisibleStoryEvents, normalizeStoryEvents, resolveStoryBeatPlan } from './narrativeRuntime';
import { resolveStoryReaderRole } from './storyChoices';
import { resolveSessionFamilyKey } from './sessionEngineKeys';
import { isHumanDirectedMessage } from './chatMessageSemantics';
import { buildConversationContinuityContext, normalizeConversationUpdate, usesConversationContinuity } from './conversationContinuity';
import type { ConversationUpdate } from '../types/conversationContinuity';
import { sanitizeUserFacingText } from './displayTextSanitizer';
import { safeExcerpt } from './memoryHistory';
import { currentGroupCalendar, dormantSoloActivity } from './worldEventPrompt';
import { projectWorldCalendar } from './worldRuntimeProjection';
import { buildPendingSocialIntentContext } from './socialIntentArtifact';
import { chatVoicePrompt, messagePerformance } from './speechPerformance';
import { voiceDirectionPrompt, describeCallDelivery, isSharedAvatarCallMessage, avatarCallExpressionPrompt, avatarCallSpeakingBoundaryPrompt, avatarCallVisualEffectPrompt, avatarCallVoiceDeliveryPrompt } from './avatarCall';

export interface InlineStoryChoice {
  label: string;
  prompt?: string | null;
  intent?: string | null;
  risk?: string | null;
  reward?: string | null;
}

export type InlineStoryEventKind = 'narration' | 'speech' | 'choice_point' | 'chapter_update';

export interface InlineStoryEvent {
  type: InlineStoryEventKind;
  actorId?: string | null;
  actorName?: string | null;
  text?: string | null;
  choices?: InlineStoryChoice[] | null;
  title?: string | null;
  summary?: string | null;
  status?: 'active' | 'completed' | null;
  startNewChapter?: boolean | null;
  keyChoices?: string[] | null;
}

export interface InlineStoryBlock {
  actorId: string;
  actorName?: string | null;
  kind: 'prose' | 'dialogue';
  text: string;
}

export interface InlineStoryAssets {
  currentScene?: {
    location?: string | null;
    time?: string | null;
    presentActorIds?: string[] | null;
    visibleThreat?: string | null;
    summary?: string | null;
  } | null;
  openQuestions?: string[] | null;
  clues?: string[] | null;
  stakes?: string[] | null;
  relationshipShifts?: string[] | null;
  chapterMemory?: string | null;
  storyGoal?: string | null;
  storySituation?: string | null;
}

export interface InlineDeliberationArtifacts {
  claims?: Array<{
    text: string;
    stance?: 'support' | 'oppose' | 'neutral' | 'review' | 'inquiry';
    reason?: string;
    confidence?: number;
  }>;
  evidence?: Array<{
    text: string;
    reason?: string;
    confidence?: number;
  }>;
  issues?: Array<{
    text: string;
    targetActorId?: string | null;
    reason?: string;
    confidence?: number;
  }>;
  verdicts?: Array<{
    text: string;
    tendency?: 'support' | 'oppose' | 'mixed' | 'undecided';
    reason?: string;
    confidence?: number;
  }>;
  summary?: {
    text: string;
    reason?: string;
    confidence?: number;
  } | null;
  overallReason?: string | null;
}

export interface InlineInteractionEnvelope {
  groupText?: unknown;
  attention?: 'stay' | 'leave';
  revisit?: string;
  inspiredBy?: unknown;
  privateTimeDays?: number;
  careFollowUpQuote?: string | null;
  avatarPerformance?: unknown;
  reactionOnly?: boolean;
  delivery?: 'send' | 'no_send';
  conversationUpdate?: ConversationUpdate | null;
  content: string;
  messages?: Array<{
    content: string;
    tone?: string;
    sendAs?: 'text' | 'voice' | 'requested_voice';
    voiceDelivery?: NonNullable<MediaGenerationDecision['audio']>['voiceDelivery'];
    mediaDecision?: MediaGenerationDecision | null;
    addressedTargets?: AddressedTargetHintEnvelope | null;
    replyDebtTargets?: ReplyDebtTargetHintEnvelope | null;
  }> | null;
  narrativeText?: string | null;
  storyEvents?: InlineStoryEvent[] | null;
  storyAssets?: InlineStoryAssets | null;
  narrativeBlocks?: InlineStoryBlock[] | null;
  extraMessages?: string[] | null;
  intentionalRepeat?: boolean | null;
  interactionHints?: InteractionHintCollection | null;
  incomingImpact?: InteractionHintEnvelope | null;
  addressedTargets?: AddressedTargetHintEnvelope | null;
  replyDebtTargets?: ReplyDebtTargetHintEnvelope | null;
  socialEventHints?: SocialEventHintEnvelope[] | null;
  outingAttendance?: { key: string; evidenceText: string } | null;
  conflictFocus?: ConflictFocusPayload | null;
  mediaDecision?: MediaGenerationDecision | null;
  storyChoices?: InlineStoryChoice[] | null;
  deliberationArtifacts?: InlineDeliberationArtifacts | null;
  presenceUpdate?: MessagePresenceUpdate | null;
  activityUpdate?: MessageActivityUpdate | null;
  studyUpdate?: StudyTurnUpdate | null;
  toolRequest?: {
    type: 'web_search';
    query: string;
    reason?: string | null;
  } | null;
}

function cleanJsonLikeText(value: string) {
  return value
    .replace(/^```(?:json)?/i, '')
    .replace(/```$/i, '')
    .trim();
}

function unescapeJsonStringContent(value: string) {
  return value
    .replace(/\\"/g, '"')
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\\\/g, '\\')
    .trim();
}

function extractJsonStringField(raw: string, fieldName: string) {
  const cleaned = cleanJsonLikeText(raw);
  const fieldPattern = new RegExp(`"${fieldName}"\\s*:\\s*"`);
  const fieldMatch = fieldPattern.exec(cleaned);
  if (!fieldMatch) return null;
  let index = fieldMatch.index + fieldMatch[0].length;
  let escaped = false;
  let value = '';
  while (index < cleaned.length) {
    const char = cleaned[index];
    if (escaped) {
      value += `\\${char}`;
      escaped = false;
      index += 1;
      continue;
    }
    if (char === '\\') {
      escaped = true;
      index += 1;
      continue;
    }
    if (char === '"') break;
    value += char;
    index += 1;
  }
  return value ? unescapeJsonStringContent(value) : null;
}

function salvageContentFromMalformedEnvelope(raw: string): InlineInteractionEnvelope | null {
  const content = extractJsonStringField(raw, 'content');
  return content ? { content, interactionHints: null, socialEventHints: null, conflictFocus: null } : null;
}

function isContractPlaceholderText(value: unknown) {
  return typeof value === 'string'
    && /(write a fresh one-sentence summary|explain the actual contradiction|placeholder|字段占位符|member-id|speaker-id|根据证据新写|当前请求自然作答)/i.test(value);
}

function sanitizeConflictFocus(conflictFocus: ConflictFocusPayload | null | undefined) {
  if (!conflictFocus) return conflictFocus ?? null;
  if (isContractPlaceholderText(conflictFocus.summary) || isContractPlaceholderText(conflictFocus.why)) return null;
  return conflictFocus;
}

function normalizeConfidence(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.min(1, value))
    : undefined;
}

function cleanArtifactText(value: unknown, max = 180) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (!trimmed || isContractPlaceholderText(trimmed)) return undefined;
  return trimmed.length > max ? `${trimmed.slice(0, max - 1).trimEnd()}…` : trimmed;
}

function normalizeArtifactList<T extends Record<string, unknown>>(
  value: unknown,
  map: (item: Record<string, unknown>) => T | null,
  limit = 3,
) {
  if (!Array.isArray(value)) return undefined;
  const normalized = value
    .map((item) => (item && typeof item === 'object') ? map(item as Record<string, unknown>) : null)
    .filter(Boolean) as T[];
  return normalized.length ? normalized.slice(0, limit) : undefined;
}

function sanitizeDeliberationArtifacts(value: InlineDeliberationArtifacts | null | undefined): InlineDeliberationArtifacts | null {
  if (!value || typeof value !== 'object') return null;
  const claims = normalizeArtifactList(value.claims, (item) => {
    const text = cleanArtifactText(item.text);
    if (!text) return null;
    const stance = ['support', 'oppose', 'neutral', 'review', 'inquiry'].includes(String(item.stance)) ? item.stance as NonNullable<NonNullable<InlineDeliberationArtifacts['claims']>[number]['stance']> : 'neutral';
    return { text, stance, reason: cleanArtifactText(item.reason, 100), confidence: normalizeConfidence(item.confidence) };
  });
  const evidence = normalizeArtifactList(value.evidence, (item) => {
    const text = cleanArtifactText(item.text);
    return text ? { text, reason: cleanArtifactText(item.reason, 100), confidence: normalizeConfidence(item.confidence) } : null;
  });
  const issues = normalizeArtifactList(value.issues, (item) => {
    const text = cleanArtifactText(item.text);
    return text ? {
      text,
      targetActorId: typeof item.targetActorId === 'string' ? item.targetActorId : null,
      reason: cleanArtifactText(item.reason, 100),
      confidence: normalizeConfidence(item.confidence),
    } : null;
  });
  const verdicts = normalizeArtifactList(value.verdicts, (item) => {
    const text = cleanArtifactText(item.text);
    if (!text) return null;
    const tendency = ['support', 'oppose', 'mixed', 'undecided'].includes(String(item.tendency)) ? item.tendency as NonNullable<NonNullable<InlineDeliberationArtifacts['verdicts']>[number]['tendency']> : 'mixed';
    return { text, tendency, reason: cleanArtifactText(item.reason, 100), confidence: normalizeConfidence(item.confidence) };
  });
  const summaryText = cleanArtifactText(value.summary?.text, 220);
  const summary = summaryText ? {
    text: summaryText,
    reason: cleanArtifactText(value.summary?.reason, 100),
    confidence: normalizeConfidence(value.summary?.confidence),
  } : null;
  const overallReason = cleanArtifactText(value.overallReason, 140) || null;
  if (!claims && !evidence && !issues && !verdicts && !summary && !overallReason) return null;
  return { claims, evidence, issues, verdicts, summary, overallReason };
}

function sanitizePresenceUpdate(value: MessagePresenceUpdate | null | undefined): MessagePresenceUpdate | null {
  return normalizePresenceUpdate(value);
}

function sanitizeStudyTurnUpdate(value: StudyTurnUpdate | null | undefined): StudyTurnUpdate | null {
  if (!value || typeof value !== 'object') return null;
  const allowedStatuses = new Set(['unknown', 'exposed', 'learning', 'practicing', 'usable', 'verified', 'stale']);
  const observations = Array.isArray(value.knowledgeObservations)
    ? value.knowledgeObservations.flatMap((item) => {
        if (!item || typeof item !== 'object') return [];
        const title = cleanArtifactText(item.title, 80);
        const knowledgeItemId = cleanArtifactText(item.knowledgeItemId, 100) || null;
        if (!title || !allowedStatuses.has(item.status)) return [];
        const evidenceSummary = cleanArtifactText(item.evidenceSummary, 240);
        const confidence = typeof item.confidence === 'number' && Number.isFinite(item.confidence)
          ? Math.max(0, Math.min(1, item.confidence))
          : undefined;
        return [{ knowledgeItemId, title, status: item.status, evidenceSummary: evidenceSummary || null, confidence }];
      }).slice(0, 12)
    : [];
  const phase = value.phase === 'mapping' || value.phase === 'learning' || value.phase === 'review' ? value.phase : null;
  return phase || observations.length ? { phase, knowledgeObservations: observations } : null;
}

function sanitizeEnvelope(envelope: InlineInteractionEnvelope): InlineInteractionEnvelope {
  const cleanMessages = Array.isArray(envelope.messages)
    ? envelope.messages
      .filter((part): part is NonNullable<InlineInteractionEnvelope['messages']>[number] => Boolean(part && typeof part === 'object' && typeof part.content === 'string' && part.content.trim()))
      .map((part) => ({
        content: part.content.trim(),
        ...(typeof part.tone === 'string' && part.tone.trim() ? { tone: part.tone.trim().slice(0, 180) } : {}),
        ...(['text', 'voice', 'requested_voice'].includes(part.sendAs || '') ? { sendAs: part.sendAs } : {}),
        ...(part.voiceDelivery ? { voiceDelivery: part.voiceDelivery } : {}),
        mediaDecision: part.mediaDecision && typeof part.mediaDecision === 'object' ? part.mediaDecision : null,
        ...(Object.hasOwn(part, 'addressedTargets') ? { addressedTargets: part.addressedTargets } : {}),
        ...(Object.hasOwn(part, 'replyDebtTargets') ? { replyDebtTargets: part.replyDebtTargets } : {}),
      }))
    : null;
  // The room policy is a soft norm for the model. This is only a defensive
  // transport cap for malformed/runaway output; overflow text remains visible.
  const messages = cleanMessages && cleanMessages.length > 8
    && !cleanMessages.some((part) => Object.hasOwn(part, 'addressedTargets') || Object.hasOwn(part, 'replyDebtTargets'))
    && !cleanMessages.slice(7).some((part) => part.mediaDecision || part.sendAs || part.tone)
    ? [
        ...cleanMessages.slice(0, 7),
        {
          content: cleanMessages.slice(7).map((part) => part.content).join('\n'),
          mediaDecision: cleanMessages[7]?.mediaDecision || null,
        },
      ]
    : cleanMessages;
  return {
    ...envelope,
    ...(envelope.reactionOnly !== undefined ? { reactionOnly: envelope.reactionOnly === true } : {}),
    content: messages?.[0]?.content || (typeof envelope.content === 'string' ? envelope.content : ''),
    messages,
    socialEventHints: normalizeSocialEventHints(envelope.socialEventHints),
    outingAttendance: typeof envelope.outingAttendance?.key === 'string' && typeof envelope.outingAttendance.evidenceText === 'string'
      && envelope.outingAttendance.evidenceText.trim() && envelope.outingAttendance.key.trim()
      ? { key: envelope.outingAttendance.key.trim(), evidenceText: envelope.outingAttendance.evidenceText.trim() } : null,
    conflictFocus: sanitizeConflictFocus(envelope.conflictFocus),
    conversationUpdate: normalizeConversationUpdate(envelope.conversationUpdate),
    storyEvents: normalizeStoryEvents(envelope.storyEvents),
    deliberationArtifacts: sanitizeDeliberationArtifacts(envelope.deliberationArtifacts),
    presenceUpdate: sanitizePresenceUpdate(envelope.presenceUpdate),
    activityUpdate: normalizeActivityUpdate(envelope.activityUpdate),
    studyUpdate: sanitizeStudyTurnUpdate(envelope.studyUpdate),
  };
}

function hasVisibleEnvelopeContent(envelope: InlineInteractionEnvelope) {
  if (typeof envelope.content === 'string' && envelope.content.trim()) return true;
  if (Array.isArray(envelope.messages) && envelope.messages.some((item) => item && typeof item.content === 'string' && item.content.trim())) return true;
  if (typeof envelope.narrativeText === 'string' && envelope.narrativeText.trim()) return true;
  if (Array.isArray(envelope.extraMessages) && envelope.extraMessages.some((item) => typeof item === 'string' && item.trim())) return true;
  if (Array.isArray(envelope.narrativeBlocks) && envelope.narrativeBlocks.some((item) => item && typeof item === 'object' && typeof item.text === 'string' && item.text.trim())) return true;
  return hasVisibleStoryEvents(envelope.storyEvents);
}

export function invalidStateEvidenceField(envelope: InlineInteractionEnvelope) {
  const parts = envelope.messages?.length
    ? envelope.messages.map(part => part.content)
    : [envelope.content, ...(envelope.extraMessages || [])];
  const missing = (quote?: string | null) => typeof quote === 'string' && quote.length > 0
    && !parts.some(part => typeof part === 'string' && part.includes(quote));
  const update = envelope.conversationUpdate;
  if (update?.items?.some(item => missing(item.evidenceText))) return 'conversationUpdate.items';
  if (missing(update?.room?.evidenceText)) return 'conversationUpdate.room';
  if (missing(update?.settled?.evidenceText)) return 'conversationUpdate.settled';
  for (const field of ['activityUpdate', 'presenceUpdate', 'outingAttendance', 'conflictFocus'] as const) {
    if (missing(envelope[field]?.evidenceText)) return field;
  }
  if (envelope.socialEventHints?.some(hint => missing(hint.evidenceText)
    || (parts.length > 1 && !hint.evidenceText))) return 'socialEventHints';
}

export function hasInvalidStateEvidence(envelope: InlineInteractionEnvelope) {
  return Boolean(invalidStateEvidenceField(envelope));
}

/**
 * Structured continuity updates must not be silently reduced at commit time.
 * Unknown member ids are a protocol error so the same speaker can retry with
 * the member registry that was supplied in the prompt.
 */
export function resolveConversationMemberReferences(
  envelope: InlineInteractionEnvelope,
  memberIds: Iterable<string>,
  characters: Pick<AICharacter, 'id' | 'name'>[],
  speakerId?: string,
) {
  const members = new Set(memberIds);
  const names = new Map<string, Set<string>>();
  for (const character of characters) {
    if (!members.has(character.id)) continue;
    const ids = names.get(character.name) || new Set<string>();
    ids.add(character.id);
    names.set(character.name, ids);
  }
  const resolved = structuredClone(envelope);
  const corrections: Array<{ field: string; value: string; resolvedId: string }> = [];
  const errors: Array<{ field: string; value: string; reason: string }> = [];
  const resolve = (value: string, field: string, outgoing = false) => {
    let id = value;
    if (!members.has(id)) {
      const candidates = names.get(value);
      if (candidates?.size === 1) {
        id = [...candidates][0];
      } else {
        errors.push({ field, value, reason: candidates?.size ? 'ambiguous_member_name' : 'unknown_member_id_or_name' });
        return value;
      }
    }
    if (outgoing && id === speakerId) {
      errors.push({ field, value, reason: 'outgoing_target_is_current_speaker' });
      return value;
    }
    if (id !== value) corrections.push({ field, value, resolvedId: id });
    return id;
  };
  resolved.messages?.forEach((part, index) => {
    for (const key of ['addressedTargets', 'replyDebtTargets'] as const) {
      const routing = part[key];
      if (!routing) continue;
      const path = `messages[${index}].${key}`;
      if (routing.targetIds) routing.targetIds = routing.targetIds.map((id, i) => resolve(id, `${path}.targetIds[${i}]`, true));
      if (routing.primaryTargetId) routing.primaryTargetId = resolve(routing.primaryTargetId, `${path}.primaryTargetId`, true);
    }
  });
  resolved.conversationUpdate?.items.forEach((item, index) => {
    item.participantIds = item.participantIds.map((id, i) => resolve(id, `conversationUpdate.items[${index}].participantIds[${i}]`));
  });
  const room = resolved.conversationUpdate?.room;
  if (room) {
    for (const key of ['addAlliances', 'removeAlliances', 'addConflictPairs', 'removeConflictPairs'] as const) {
      room[key]?.forEach((pair, index) => {
        pair[0] = resolve(pair[0], `conversationUpdate.room.${key}[${index}][0]`);
        pair[1] = resolve(pair[1], `conversationUpdate.room.${key}[${index}][1]`);
      });
    }
    if (room.pileOnTarget) room.pileOnTarget = resolve(room.pileOnTarget, 'conversationUpdate.room.pileOnTarget');
    if (room.silencedActors) room.silencedActors = room.silencedActors.map((id, index) => resolve(id, `conversationUpdate.room.silencedActors[${index}]`));
  }
  return { envelope: resolved, corrections, errors };
}

export function hasInvalidConversationMemberReferences(
  envelope: InlineInteractionEnvelope,
  memberIds: Iterable<string>,
  speakerId?: string,
) {
  const members = new Set(memberIds);
  if (envelope.messages?.some((part) => [part.addressedTargets, part.replyDebtTargets].some((routing) => (
    routing?.targetIds?.some((id) => !members.has(id) || id === speakerId)
    || (routing?.primaryTargetId && (!members.has(routing.primaryTargetId) || routing.primaryTargetId === speakerId))
  )))) return true;
  const update = envelope.conversationUpdate;
  if (!update) return false;
  const valid = (id: string) => members.has(id);
  if (update.items.some((item) => item.participantIds.some((id) => !valid(id)))) return true;
  const room = update.room;
  if (!room) return false;
  const pairs = [
    ...(room.addAlliances || []),
    ...(room.removeAlliances || []),
    ...(room.addConflictPairs || []),
    ...(room.removeConflictPairs || []),
  ];
  if (pairs.some((pair) => pair.some((id) => !valid(id)))) return true;
  if (room.pileOnTarget && !valid(room.pileOnTarget)) return true;
  return Boolean(room.silencedActors?.some((id) => !valid(id)));
}

export function buildMemberReference(params: { chat: GroupChat; characters: AICharacter[]; speakerId?: string }) {
  const memberIds = new Set(params.chat.memberIds);
  const characterLines = params.characters
    .filter((character) => memberIds.has(character.id))
    .map((character) => `- id=${character.id}; name=${character.name}; aliases=${[character.name, character.group || ''].filter(Boolean).join(', ')}${character.id === params.speakerId ? '; current speaker: valid participant, never an outgoing interaction or reply target' : ''}`);
  const userLine = params.chat.memberIds.includes('user')
    ? ['- id=user; name=用户/我; aliases=用户,我']
    : ['- The human is not a member of this chat. Never use user as a member id or response target.'];
  return [...characterLines, ...userLine].join('\n') || '- No valid targets.';
}

function buildRecentSocialEventContext(chat: GroupChat, limit = 4): RecentSocialEventSummary[] {
  return (chat.runtimeEventsV2 || [])
    .filter((event) => event.kind === 'event_candidate' || event.kind === 'artifact')
    .slice(-24)
    .reverse()
    .flatMap<RecentSocialEventSummary>((event) => {
      const payload = event.payload as Record<string, unknown>;
      const eventKind = typeof payload.eventKind === 'string' ? payload.eventKind : null;
      if (!eventKind) return [];
      return [{
        eventKind: eventKind as RecentSocialEventSummary['eventKind'],
        title: typeof payload.title === 'string' ? payload.title : undefined,
        activityType: typeof payload.activityType === 'string' ? payload.activityType : undefined,
        participantIds: Array.isArray(payload.participantIds) ? payload.participantIds.filter((id): id is string => typeof id === 'string') : undefined,
        targetIds: Array.isArray(event.targetIds) ? event.targetIds : undefined,
        createdAt: event.createdAt,
        summary: event.summary,
      }];
    })
    .slice(0, limit);
}

function buildImageReferenceRegistry(messages: Message[]) {
  const latestImageMessageId = messages
    .filter((message) => !message.isDeleted && message.type !== 'system' && message.type !== 'event')
    .filter((message) => message.metadata?.attachments?.some((attachment) => attachment.kind === 'image' && attachment.status === 'ready' && Boolean(attachment.url)))
    .sort((left, right) => right.timestamp - left.timestamp)[0]?.id;
  return messages
    .filter((message) => !message.isDeleted && message.type !== 'system' && message.type !== 'event')
    .sort((left, right) => right.timestamp - left.timestamp)
    .flatMap((message) => (message.metadata?.attachments || [])
      .filter((attachment) => attachment.kind === 'image' && attachment.status === 'ready' && Boolean(attachment.url))
      .slice(0, 6)
      .map((attachment) => ({
        refId: `${message.id}:${attachment.id}`,
        messageId: message.id,
        messageRole: message.type === 'ai' ? 'assistant' : isHumanDirectedMessage(message) ? 'user' : 'other',
        senderName: message.senderName,
        altText: attachment.altText,
        caption: attachment.caption || '',
        promptText: message.id === latestImageMessageId ? attachment.promptText?.trim().slice(0, 800) || '' : '',
        semanticSummary: attachment.semanticSummary?.trim().slice(0, 800) || '',
        messageContentPreview: message.content.trim().slice(0, 180),
        messageTimestamp: message.timestamp,
      })))
    .slice(0, 36);
}

type InteractionContractParams = {
  chat: GroupChat;
  speaker: AICharacter;
  characters: AICharacter[];
  recentMessages: Message[];
  turnPlan?: TurnPlan | null;
  mediaCapabilities?: {
    image: boolean;
    audio: boolean;
    sticker?: boolean;
  };
  richDelivery?: RichDeliveryPolicy;
  mediaRequested?: boolean;
  webSearchEnabled?: boolean;
  webSearchResultInjected?: boolean;
  allowNoSend?: boolean;
  allowPrivateTime?: boolean;
  avatarCall?: boolean | 'voice';
  shareRecentActivity?: boolean;
};

export function buildInlineInteractionContract(params: InteractionContractParams) {
  const { prefix, contract } = buildInlineInteractionSections(params);
  return prefix + contract;
}

export function buildInlineInteractionSections(params: InteractionContractParams) {
  const isStoryReader = params.chat.sessionKind?.scenarioId === 'story-reader';
  const storyBeatPlan = isStoryReader ? resolveStoryBeatPlan(params.chat) : null;
  const storyReaderRole = isStoryReader ? resolveStoryReaderRole(params.chat) : null;
  const isAnalysisRoom = resolveSessionFamilyKey(params.chat) === 'analysis';
  const isStudyRoom = resolveSessionFamilyKey(params.chat) === 'study';
  const isOrdinaryConversation = resolveSessionFamilyKey(params.chat) === 'conversation'
    && !isStoryReader
    && !isAnalysisRoom
    && !isStudyRoom;
  const mediaCapabilities = params.mediaCapabilities || { image: false, audio: false };
  const richDelivery = params.richDelivery;
  const shouldIncludeMediaDecision = Boolean(!isStoryReader && (mediaCapabilities.image || mediaCapabilities.audio || mediaCapabilities.sticker));
  const transcriptScope = 'Recorded sends are context, not output examples. Judge interaction fields from the supplied turns only.';
  const imageReferenceRegistry = shouldIncludeMediaDecision && mediaCapabilities.image
    ? buildImageReferenceRegistry(params.recentMessages)
    : [];
  const recentSocialEvents = buildRecentSocialEventContext(params.chat)
    .map((event) => `- ${event.eventKind}${event.title ? ` / ${event.title}` : ''}${event.activityType ? ` / ${event.activityType}` : ''}: ${event.summary}`)
    .join('\n');

  const directSpeech = isOrdinaryConversation && params.chat.type === 'direct' && mediaCapabilities.audio && !params.avatarCall;
  const mediaExampleFields = [
    mediaCapabilities.image ? `"images": [{"shouldGenerate": false, "reason": "只有当这条消息确实需要视觉补充时才为 true", "prompt": null, "altText": null, "aspectRatio": null, "imageSize": null, "targetImageIds": [], "referenceImageIds": [], "styleImageIds": []}]` : '',
    mediaCapabilities.audio && !directSpeech ? `"audio": {"shouldGenerate": false, "reason": "只有当这条消息特别适合语音播放时才为 true", "text": null, "voiceProfileId": null, "style": null, "voiceDelivery": null}` : '',
    mediaCapabilities.sticker ? `"sticker": {"shouldSend": false, "keyword": null, "altText": null}` : '',
  ].filter(Boolean);
  const sparseGroup = isOrdinaryConversation && params.chat.type === 'group' && !params.avatarCall;
  const mediaExample = shouldIncludeMediaDecision && mediaExampleFields.length
    ? sparseGroup
      ? ',"mediaDecision":{' + [
        mediaCapabilities.image && '"images":[{"shouldGenerate":false,"prompt":null,"altText":null}]',
        mediaCapabilities.audio && '"audio":{"shouldGenerate":false,"text":null,"style":null,"voiceDelivery":null}',
        mediaCapabilities.sticker && '"sticker":{"shouldSend":false,"keyword":null}',
      ].filter(Boolean).join(',') + '}'
      : `,\n  "mediaDecision": {${mediaExampleFields.map((field) => `\n    ${field}`).join(',')}\n  }`
    : '';
  const deliberationExample = isAnalysisRoom
    ? `,\n  "deliberationArtifacts": {"claims":[{"text":"从本条可见回复中抽取的论点","stance":"review","reason":"这条可见回复为什么支持该论点","confidence":0.8}]}`
    : '';
  const studyUpdateExample = isStudyRoom
    ? ',"studyUpdate":{"phase":"learning","knowledgeObservations":[{"knowledgeItemId":null,"title":"本轮实际涉及的知识点","status":"exposed","evidenceSummary":"本轮可见对话中支持这一判断的事实","confidence":0.8}]}'
    : '';
  const toolRequestExample = params.webSearchEnabled && !params.webSearchResultInjected && !isStoryReader
    ? ', "toolRequest": null'
    : '';
  const mediaCapabilityInstruction = shouldIncludeMediaDecision
    ? `\n\nAvailable delivery capabilities for this turn: ${[mediaCapabilities.image ? 'image generation' : '', mediaCapabilities.audio ? 'voice synthesis' : '', mediaCapabilities.sticker ? 'keyword meme sticker search' : ''].filter(Boolean).join(' + ')}. These are real runtime capabilities. When the user explicitly asks for a meme/sticker, set mediaDecision.sticker.shouldSend=true and use a short concrete search keyword; do not use it for ordinary image requests.\n`
    : '';

  const deliveryPolicyRules = richDelivery && (shouldIncludeMediaDecision || !isOrdinaryConversation || params.chat.type !== 'group')
    ? `\nDelivery policy for this room: ${isOrdinaryConversation && params.chat.type === 'group' ? '' : `later text sends=${richDelivery.multiBubble.proactivity}; organization=${richDelivery.multiBubble.organization || 'balanced'}; `}${shouldIncludeMediaDecision ? `image=${richDelivery.image.proactivity}; audio=${richDelivery.audio.proactivity}; sticker=${richDelivery.sticker.proactivity}.` : ''} Willingness only, not a quota or target. “off” allows explicit requests only.`
    : '';
  const mediaRules = (shouldIncludeMediaDecision
    ? `\n\nRules for mediaDecision:\n1. Media is optional. Follow this room's delivery policy before deciding; never pretend media was sent when no task is queued.\n${mediaCapabilities.image ? `2. Use images for requested or genuinely useful visual content. Infer the user's actual image goal from the latest message plus recent conversation. images is an array of 1-9 distinct image tasks; use one entry per image, never repeat the same prompt. Each image prompt must be final model-ready text and altText must be concise and specific.\n3. imageReferenceRegistry below lists recent chat images. Use IDs only when the request clearly identifies a reference; never output URLs, base64, or markdown image links.\nImage reference registry:\n${JSON.stringify(imageReferenceRegistry)}\n` : ''}${mediaCapabilities.audio && !directSpeech ? '4. Use audio when the user asks for a voice reply or when the delivery policy permits it and speaking is a natural expression of the character\'s current emotion and relationship context. audio.text is the exact spoken content and must not add facts beyond the visible reply. When audio is selected, keep visible text concise and semantically aligned with the spoken content; do not send a long essay followed by a short unrelated audio clip.\n' : ''}5. Text, audio, and images may be combined in one turn. Each messages[] item has content and its own optional mediaDecision. A voice item must be a standalone bubble; text and images may be combined or sent separately when there are distinct communicative acts.`
    : '');
  const recentDelivery = (mediaCapabilities.audio || params.avatarCall) ? params.recentMessages.slice(-8)
    .filter(message => message.type === 'ai' && message.senderId === params.speaker.id && message.chatId === params.chat.id
      && isSharedAvatarCallMessage(message))
    .map(message => describeCallDelivery(messagePerformance(message))).filter(Boolean).slice(-2) : [];
  const speechDirection = mediaCapabilities.audio && !params.avatarCall
    ? '\n' + (directSpeech ? voiceDirectionPrompt('tone') : chatVoicePrompt) + (recentDelivery.length ? ' 此前说话方式，仅供衔接：' + recentDelivery.join(' → ') : '') : '';
  const expressiveAudioOverride = directSpeech
    ? '\n每条先写 content。按最新请求和上下文选择 sendAs：普通聊天、只要文字或只是谈及语音选 text；对方明确想听这次回复时，对应一条必须选 requested_voice；角色主动发语音选 voice。语音直接读 content，不重复发文字或填 mediaDecision.audio。若对方指定逐字朗读，原样保留指定台词，不加开场白，演绎只写进 tone 和 voiceDelivery。tone 是私下的演绎提示，不能写入正文。文字只用几个字概括语气供以后点读，不发音频；发送语音才展开设计句中变化，可另填 voiceDelivery。'
    : mediaCapabilities.audio
    ? '\n\nAudio policy clarification: decide from the user\'s actual intent and the character\'s situation, not from a local keyword rule. If the latest user request explicitly asks to hear the reply, speak, sing, or send a voice message, audio is required when TTS is available. Character identity, habitual voice-message preference, affection, urgency, teasing, singing, crying, anger, or an emotionally important scene may also justify proactive audio. Consecutive audio turns are allowed when natural for the scene; do not suppress them merely because the previous turn also used audio. Keep each spoken text aligned with its visible message.\n'
    : '';

  const turnPlanMaxBubbles = Math.max(2, params.richDelivery?.multiBubble.maxBubbles || params.turnPlan?.maxBubbleCount || 1);
  const messageOrganization = richDelivery?.multiBubble.organization || 'balanced';
  const organizationRule = messageOrganization === 'conversational'
    ? 'In conversational chat, a turn is a contribution to an ongoing exchange, not a complete answer to everything. A brief reaction can be enough; when there is more to say, bubbles can follow the natural rhythm of thought, feeling, or addressing different people.'
    : messageOrganization === 'structured'
      ? 'For structured answers, keep connected reasoning or steps together with paragraphs or lists; separate sends are available when the interaction calls for them.'
      : 'Let the exchange decide whether this is a brief reaction, a developed answer, or several conversational beats.';
  const sendBoundaryRule = params.turnPlan?.allowExtraMessages === false
    ? '\nSend boundaries: this turn uses one bubble; paragraphs may organize related thoughts within it.'
    : isOrdinaryConversation && params.chat.type === 'group'
      ? '\nSend boundaries: messages[] contains this person\'s actual sends. One thought may be enough, or more may follow. Earlier sends and their topics are room context, not a checklist or a pattern for how many sends to make now.'
      : `\nSend boundaries: ${organizationRule} Use messages[] for the sends this person would actually make; their boundaries may be semantic, expressive, or temporal. A shift from speaking to one person to speaking to another can be a separate send; connected reasoning can stay in one send. Neither one send nor several is the default target. The room's soft ceiling is ${turnPlanMaxBubbles}, not a target or hard limit. Honor explicit multi-message requests and preserve meaningful sends rather than splitting mechanically.`;
  const aiDirectInteractionRules = params.chat.type === 'ai_direct'
    ? '\n8. In AI direct chats, target the other participant when the turn clearly supports, challenges, probes, defends, mocks, or dismisses them; do not target the speaker or the user unless the user is an actual participant.'
    : '';
  const toolRule = params.webSearchEnabled && !params.webSearchResultInjected
    ? 'toolRequest: always null when search results or a search failure are supplied. Otherwise null unless current external facts are genuinely required; then return a short in-character waiting line and {"type":"web_search","query":"specific query","reason":"why live facts are needed"}.'
    : params.webSearchResultInjected
      ? 'Search results are already supplied. Use them when relevant and keep toolRequest=null.'
      : '';
  // Shorten semantic guidance, not the shared wire format.
  const compactInteractionRule = `Write what this person actually wants to say in this exchange, then report only effects supported by a short exact evidenceText quote from that visible reply. Do not add an agreement, concession, apology, or named preface to make a metadata kind easy to report. A clear shift in stance can be shown through the actual decision or objection without announcing receipt of the previous line.
Interaction shape: {"targetId":"member-id","kind":"support|challenge|mock|dismiss|defend|evade|probe|pile_on|redirect|apologize|concede|take_responsibility|include|exclude|boundary","tone":"warm|annoyed|defensive|excited|sarcastic|cold","intensity":1,"confidence":0.8,"evidenceText":"exact quote","immediateImpact":{},"relationship":null}.
interactionHints is {"primary":interaction,"secondary":[]} when this reply clearly affects a member; otherwise null. incomingImpact uses the same shape for a clear latest user/director effect on this speaker, quoting that incoming turn rather than this reply.
immediateImpact accepts speakerEmotionDelta/targetEmotionDelta axes irritation, affection, insecurity, excitement, embarrassment (signed integers -40..40), and roomDelta axes heat, cohesion, topicDrift (-20..20). Positive raises, negative releases. incomingImpact uses targetEmotionDelta for this speaker. Put speaker release and room changes on primary only; secondary contains only its own target effect.
Short-term emotion is not a lasting relationship change. Set relationship=null unless the turn establishes one; then use {"delta":{"warmth":0,"competence":0,"trust":0,"threat":0,"attachment":0,"deference":0},"labels":[],"stance":""}; attachment/deference are slow, within -2..2. These are optional diagnostics, not goals for the dialogue.`;
  const storyNarrativeRules = isStoryReader
    ? `\n\nRules for story event DSL:
1. Story-reader turns must use storyEvents as the authoritative visible story body. Do not copy the JSON shape with storyEvents=null for a normal story turn.
2. storyEvents must be an ordered array for every normal story-reader turn and must include at least one visible narration or speech event. Do not set storyEvents=null; even a single spoken line must be represented as a speech event. Use as many narration and speech events as the current story beat needs; suggested event counts are guidance, not enforcement. Do not pad, truncate, or stop early just to fit a fixed count. Each event is one of:
   - {"type":"narration","actorId":"narrator","text":"brief external scene action or visible consequence"}
   - {"type":"speech","actorId":"character-id-or-null","actorName":"exact display name or null","text":"spoken line only"}
   ${storyBeatPlan?.choicePolicy === 'forbid' ? '' : `- {"type":"choice_point","choices":[{"label":"具体行动主体做具体动作","prompt":"选择后要推进的具体后果","intent":"选择的戏剧功能","risk":"可能付出的代价","reward":"可能获得的信息或关系推进"}]}`}
   - {"type":"chapter_update","title":"4-10 Chinese characters, concrete and memorable","summary":"optional short recap","status":"active or completed","startNewChapter":false}
3. narration carries action, movement, consequences, inner pressure, scene changes, clue reveals, and time jumps. Narration renders as正文段落.
4. speech is optional. Use it only for words actually spoken aloud by a character; every speech event must include either a valid actorId or an exact actorName. Never use actorId="narrator" or actorName="旁白" for a character's line; narrator is reserved for narration.
5. A whole turn may contain only narration. This is valid when the beat needs setting, consequence, or pressure more than dialogue.
6. Speech text must be chat-like. A common speech event is 1-3 sentences, but scene and character pressure decide the actual size: it can be terse, interrupted, or more developed when needed. No camera direction, omniscient analysis, private inner monologue, or describing the whole room's reaction.
7. Do not let one character inherit another character's private object, gesture, memory, clothing detail, wording, or sensory detail unless that detail was explicitly spoken aloud or publicly visible.
8. Put each narration and each character line in its own event, preserving story order. Do not merge narration and speech into one event.
9. Do not output alternate rewrites of the same moment. If you revise a narration or spoken line, keep only the final version; do not include both drafts in storyEvents.
10. ${storyBeatPlan?.choicePolicy === 'forbid' ? 'This beat forbids choice_point. Do not emit one anywhere in storyEvents.' : storyBeatPlan?.choicePolicy === 'require' ? 'This beat requires exactly one choice_point after the visible pressure has landed.' : 'choice_point appears only at a genuine decision point. Never add choices on a fixed cadence.'}
11. Put user decision pauses in a choice_point event. Do not render choices in any top-level field outside storyEvents or in a separate visible prose block.
12. Write visible scene execution, not author notes, beat analysis, future outline, or summaries like "接下来剧情将". If the user just chose a branch, first show what immediately changes on screen: a cost, clue, relationship shift, danger, or opportunity.
13. For non-choice beats, write a satisfying readable section rather than a minimal stub. Let the scene breathe with consequences, sensory detail, movement, and dialogue when useful. Stop only when the beat naturally lands on a hook or a genuine choice point.
14. chapter_update is structured metadata for the chapter sidebar. It is not visible body text. Use it when opening a new chapter, renaming the current chapter, or settling a chapter; do not invent a generic title such as "阶段回顾".
15. Do not put visible story prose or dialogue in any top-level field outside storyEvents.`
    : '';
  const storyChoiceRules = isStoryReader
    ? `\n\nRules for story choice points:
1. The authoritative runtime policy for this beat is choicePolicy=${storyBeatPlan?.choicePolicy || 'allow'} (${storyBeatPlan?.reason || 'scene-dependent'}).
2. ${storyBeatPlan?.choicePolicy === 'forbid' ? 'Do not output a choice_point in this beat.' : storyBeatPlan?.choicePolicy === 'require' ? 'Output exactly one storyEvents choice_point with 2-4 options after showing the decision pressure.' : 'Add exactly one storyEvents choice_point with 2-4 options only when user participation would improve the story.'}
3. Do not ask for choices just because a fixed number of turns passed. There is no fixed cadence.
4. It is allowed to ask again soon if the scene truly demands it, but the room must not remain in a constant choose-operate loop.
5. Each option must read like a concrete character action: name who does what to whom or what object/place. Avoid abstract plot directions such as investigate clues, deepen emotion, advance plot, face the key person, continue the branch.
6. Each choice_point option must be shaped as {"label":"具体行动主体做具体动作","prompt":"选择后要推进的具体后果","intent":"选择的戏剧功能","risk":"可能代价","reward":"可能收益"}. ${storyReaderRole === 'participant' ? 'The user is a participant: every label uses “我” as its action subject.' : 'The user directs the cast: every label begins with the exact acting character name; do not phrase it as “让某人…”.'}
7. Do not output top-level storyChoices for the primary path. storyEvents.choice_point is the source of truth. If a legacy storyChoices field is emitted for compatibility, it must exactly mirror the choice_point options and will have lower priority than storyEvents.`
    : '';
  if (isStoryReader) {
    return { prefix: '', contract: `\n\nOutput contract:
Return one valid JSON object only. This is the required shape for story-reader turns:
{
      "storyEvents": [
    { "type": "chapter_update", "title": "短章节名", "summary": "可选章节摘要", "status": "active" },
    { "type": "narration", "actorId": "narrator", "text": "写一段当前场景中可见的动作或后果。" },
    { "type": "speech", "actorId": "member-id", "actorName": "角色显示名", "text": "写一句角色真正说出口的话。" }
  ],
  "intentionalRepeat": false,
  "storyAssets": {"currentScene": null, "openQuestions": [], "clues": [], "stakes": [], "relationshipShifts": [], "chapterMemory": null, "storyGoal": null, "storySituation": null}${mediaExample},
  "conflictFocus": null,
  "interactionHints": null,
  "socialEventHints": null
}

JSON validity rules:
1. The response must be parseable by JSON.parse.
2. Do not output TypeScript syntax such as string | null, undefined, comments, or trailing commas.
3. Use null for absent optional fields. Never use undefined.
4. Escape ASCII double quote characters inside string values with a backslash. Prefer Chinese quotes inside Chinese text.
5. intensity must be an integer from 1 to 5 if emitted inside optional diagnostic fields. confidence must be a decimal from 0 to 1, not 0 to 100.
6. The example values above are structural placeholders, not dialogue content, conflict content, or memory.${storyNarrativeRules}${storyChoiceRules}${mediaRules}${speechDirection}${expressiveAudioOverride}

Story-reader visible body rule:
1. storyEvents is the only visible story body.
2. Never put story prose or dialogue in markdown, plain text outside JSON, or any top-level field outside storyEvents.
3. Every normal story turn needs at least one storyEvents narration or speech event, even if it also contains a chapter_update or choice_point.
4. interactionHints, conflictFocus, and socialEventHints are optional diagnostics; keep them null unless the current story event itself provides specific evidence.
5. storyAssets is required for story-reader turns. It is the authoritative structured reading of this turn: include only assets actually established or changed on screen, and use empty arrays/null when there is no new item. Do not copy visible prose wholesale into every field.

social_outing diagnostics:
socialEventHints is the model-authored source for shared social outing creation and updates; the runtime will not invent or patch a social_outing from local keyword matching. When the visible storyEvents clearly propose, arrange, update, or commit to a shared concrete activity, socialEventHints must include one object with eventKind="social_outing" (required), participantIds/targetIds as member ids, confidence 0-1, urgency, seedIntent, visibilityPlan, expectedArtifacts, title, activityType, timeHint, locationHint, dedupeKey, evidenceText, and optional participantStates. evidenceText must be an exact quote from one visible event in this response; never join quotes across events. Use participantStates values mentioned/invited/interested/maybe/going/declined/withdrawn. Include "user" when the user is invited or participating.
Valid member ids:
${buildMemberReference({ chat: params.chat, characters: params.characters })}

Recent transcript scope:
${transcriptScope}${recentSocialEvents ? `\n\nRecent social events to avoid duplicating:\n${recentSocialEvents}` : ''}` };
  }
  const deliberationRules = isAnalysisRoom
    ? `\n\nRules for deliberationArtifacts:
1. In analysis rooms, visible content must either make a deliberative move or plainly say that no new deliberation point follows.
2. If content or extraMessages add a claim, evidence check, unresolved issue, counterexample, boundary, tradeoff, interim verdict, or synthesis, deliberationArtifacts must be a non-null object extracting only that same visible material.
3. Do not copy the example text. Replace it with material from your own visible reply.
4. Use deliberationArtifacts=null only when the visible response is explicitly a transition/clarification/no-new-point statement and contains no durable deliberation material. Null is the exception, not the default.
5. Do not create fake artifacts. If there is no deliberative content, still return valid JSON: content should be a short spoken room message such as "我这轮没有新的审议点，先停在这里。", and deliberationArtifacts should be null. Never write bracketed metadata or English protocol explanations in content.
6. Extract only from your own visible content plus extraMessages in this same response, not from hidden reasoning or earlier turns.
7. Each emitted item must include a concise reason explaining why the visible reply supports that extraction, and confidence as a decimal from 0 to 1.
8. claims are new or materially advanced positions. evidence is facts, cases, examples, materials, testimony, data, or verifiable grounds. issues are unresolved questions, weak links, boundaries, contradictions, or things another member should answer. verdicts are interim judgments, tendencies, tradeoffs, or decisions.
9. If targetActorId is used, it must come from the member list. Otherwise use null.
10. These fields are not visible chat content. Never mention JSON, artifacts, extraction, confidence, or this contract in content.`
    : '';

  const interactionKinds = 'support|challenge|mock|dismiss|defend|evade|probe|pile_on|redirect|apologize|concede|take_responsibility|include|exclude|boundary|side_comment';
  const continuityEnabled = usesConversationContinuity(params.chat);
  const continuityContext = continuityEnabled ? buildConversationContinuityContext(params.chat, params.characters) : '';
  const updateShape = '{"items":[{"key":"short-stable-key","kind":"issue|commitment|decision|condition","status":"open|established|resolved|retracted","summary":"the actual issue, promise, decision or condition","participantIds":[],"evidenceText":"short exact quote from this turn"}],"room":null,"settled":null}';
  const participantRule = 'include the speaker for their own promise. Every participantIds entry must be an exact id from Valid member ids below, never a display name, nickname or alias.';
  const continuityRule = !continuityEnabled ? '' : (continuityContext ? `\nconversationUpdate reports durable changes in this speaker's visible sends. For a visible send with known items, this top-level field is required: check them, then return null for no change or ${updateShape}. Omission is not a no-change judgement.
Reuse the known key when updating an item. Omitted items remain unchanged. Record an issue or unmet condition as open; an explicitly accepted decision or promise as established. Resolve only the actual issue addressed, retract only a visibly withdrawn promise or decision. A role assignment is not permission to start a battle; agreement about one part does not settle unspoken prerequisites. Do not invent obstacles, deadlines, motives or conflict. Extract what is said, including a concrete unanswered point or commitment, without requiring one every turn. Empty participantIds means a roomwide issue. Never use hidden/private material as public evidence.
Keep each item atomic: its exact quote must support the whole summary, not just one part. participantIds identifies the people responsible for or directly involved in that item; ${participantRule} This also applies when known continuity context labels participants by name. Assigning a task to someone else is an open proposal until that person accepts it; the assignment alone cannot establish their commitment. A speaker's own explicit promise can be established immediately. Track a new concrete promise even if the same turn also confirms an older decision; reuse a key only for the same obligation. An open proposal may become an established decision under the same key, with an explicit kind/status update. A partial acceptance must preserve who has not yet accepted; it cannot establish everyone's commitment.
An established commitment means accepted, not completed. When this turn explicitly reports its fulfillment or confirms the actual result, update that same key to resolved with evidence supporting completion. Work in progress stays established; accepting a task or announcing a future action is not fulfillment. A withdrawn commitment is retracted. Keep any separate unanswered issue open; completing one obligation does not complete other obligations.
Before choosing null, compare known open items with the newer visible exchange and this turn. If this speaker accepts a pending proposal or explicitly confirms that the involved people have accepted it, update that same key with the exact supporting quote. Keep partial acceptance open with an accurate summary of what remains. A recorded summary may lag behind the transcript; do not ask again merely because it still says open. Never fabricate a spoken confirmation just to update bookkeeping.
Known public continuity (keys are only for writeback):\n${continuityContext}` : `
No prior public items. For new durable changes use conversationUpdate=${updateShape}. Otherwise null.
Record concrete unanswered issues, unmet conditions and proposals as open. An assignment needs the assignee's acceptance. Establish only the speaker's own promise or an explicitly accepted decision. Partial agreement leaves the rest open. Acceptance is not completion. Resolve only actual fulfillment, retract only a visible withdrawal. Use [] for roomwide; ${participantRule} Never infer private facts or invent tasks.`);
  const roomRules = !continuityEnabled ? '' : `
room optionally reports explicit structural changes: {"addAlliances":[],"removeAlliances":[],"addConflictPairs":[],"removeConflictPairs":[],"pileOnTarget":null,"silencedActors":[],"evidenceText":"short exact quote from this turn"}. Pairs use two valid member ids. Omit unchanged fields; null pileOnTarget explicitly clears it. Agreement alone does not form an alliance; disagreement alone does not form a lasting opposition.
settled={"scope":"room","evidenceText":"short exact quote from this turn"} stops ALL members, only for a visible ending or deferral of the whole room's conversation, with no answer still requested. Finishing an instruction, agreeing on one item or finishing your own turn is not a room ending: use null and let others speak or choose delivery=no_send. Do not manufacture farewells, reconfirm settled decisions or invent issues for airtime. Unfinished matters may remain for later. Protocol fields are never dialogue.`;
  const interactionRule = isOrdinaryConversation
    ? `${compactInteractionRule}${aiDirectInteractionRules}`
    : `Before writing, appraise the latest visible human turn's immediate effect on the current speaker. If that latest turn is from the user or director and it clearly warms, needles, embarrasses, pressures, reassures, alarms, or excites this speaker, emit incomingImpact as {"kind":"${interactionKinds}","tone":"warm|annoyed|defensive|excited|sarcastic|cold","intensity":3,"confidence":0.86,"evidenceText":"exact short quote from the human turn","reason":"why that quote has this effect","immediateImpact":{"targetEmotionDelta":{"irritation":8,"insecurity":4}}}; otherwise incomingImpact is null. The incoming targetEmotionDelta is the immediate effect on the current speaker, not a relationship change. Write the visible reply from this person's reaction first, then classify only the effect actually visible in it. Never insert an agreement, concession, apology, or named preface just to make an interaction kind or evidenceText easy to report. interactionHints is the outgoing fast-affect channel: emit it whenever the speaker's own words clearly land on a particular member by warming them, needling them, embarrassing them, putting them on the spot, defending them, dismissing them, apologizing or conceding to them, taking responsibility toward them, including or excluding them, setting a boundary, making them wary, or making them excited. Do not omit a hint merely because the exchange is ordinary or because the slow relationship does not change. Use null only when no member-specific emotional effect is visible. When used, targetId must be a member id: {"primary":{"targetId":"member-id","kind":"${interactionKinds}","tone":"warm|annoyed|defensive|excited|sarcastic|cold","intensity":3,"confidence":0.86,"evidenceText":"exact short quote from this reply","reason":"why the quote has this effect","immediateImpact":{"speakerEmotionDelta":{"irritation":-8},"targetEmotionDelta":{"insecurity":12},"roomDelta":{"heat":5,"cohesion":-2,"topicDrift":0}},"relationship":null},"secondary":[]}. immediateImpact is your semantic judgement of this visible line, not a local keyword score: use signed integer deltas, emotion axes within -40..40 and room axes within -20..20. Positive raises an axis and negative releases it. Put the whole-turn speaker release and room effect on primary only; secondary hints contain only their own targetEmotionDelta so effects are not duplicated. Omit zero axes. evidenceText is required, must be a short exact substring of the visible source turn, and must support the chosen kind, tone, and impact by itself; never use the whole reply as evidence. Classify what the quoted words actually do, not their hoped-for outcome: admitting fault is apologize or take_responsibility, yielding a point is concede, and naming who was left out is exclude rather than support. intensity is the immediate spike (1-5), not a permanent score: one sharp line may be 4-5, a small sting or warmth 1-2. The interaction event may exist without any lasting relationship change. Include relationship only when this turn itself gives evidence for a slow relationship update: {"delta":{"warmth":0,"competence":0,"trust":0,"threat":0,"attachment":0,"deference":0},"labels":["meaning"],"stance":"stance"}. attachment and deference are especially slow axes: omit them or keep them within -2..2 unless this turn contains a real turning point. Omit uncertain hints.${aiDirectInteractionRules}`;
  const ordinaryDirect = isOrdinaryConversation && params.chat.type === 'direct';
  const humanOnly = ordinaryDirect && params.chat.memberIds.every(id => id === params.speaker.id);
  const addressedTargetRule = humanOnly
    ? 'This is a direct exchange with the human. Leave addressedTargets, replyDebtTargets and outgoing interactionHints null. No other registered member is available for routing.'
    : ordinaryDirect && params.chat.memberIds.includes('user')
      ? 'Per send, addressedTargets and replyDebtTargets are null or {"targetIds":["user"],"primaryTargetId":"user","confidence":0.9,"reason":"why"}. Use addressedTargets for a direct address, replyDebtTargets only when expecting an answer. Leave both null for a personal aside.'
      : `Each messages[] item has its own addressedTargets and replyDebtTargets; use null when absent. addressedTargets records who this send is actually directed to, even without expecting an answer: {"targetIds":["member-id"],"primaryTargetId":"member-id","confidence":0.9,"reason":"why this send is directed to this member"}. Include primaryTargetId in targetIds. Merely mentioning or affecting someone is not addressing them. replyDebtTargets uses the same shape only when this send actually expects that member to answer next; agreement, a brief reaction, or a goodbye alone need not create a debt. Use valid member ids below, never the speaker. Personal expression may have both fields null. Top-level routing is legacy only; leave null.`;
  const now = Date.now();
  const speakerCalendar = currentGroupCalendar(projectWorldCalendar([params.chat], params.characters, { publicOnly: true }).items, now)
    .filter((item) => !item.derivedFromItemId && item.participantIds.includes(params.speaker.id))
    .filter(item => !ordinaryDirect || !dormantSoloActivity(item, now)
      || item.id === params.speaker.presence?.calendarItemId
      || params.recentMessages.at(-1)?.content.includes(item.title)
      || /你.{0,10}那[个件幅本张首盆次场趟]|你.{0,6}(后来|进展|怎么样了|想不想)/.test(params.recentMessages.at(-1)?.content || ''))
    .slice(0, 8);
  // Calls already get completed activities in their scene. A title alone can leave chat guessing what happened.
  const recent = params.shareRecentActivity && speakerCalendar.find(item => item.participantIds.length === 1 &&
    item.status === 'completed' && item.updatedAt <= now && now - item.updatedAt <= 86_400_000 &&
    item.summary && item.summary !== item.title && canUpdateSpeakerActivity(params.chat, params.speaker, item.id));
  const detail = recent && safeExcerpt(sanitizeUserFacingText(recent.summary, params.characters)).slice(0, 160);
  const ownActivityContext = speakerCalendar.map((item) => ({
      calendarItemId: item.id,
      writebackChannel: canUpdateSpeakerActivity(params.chat, params.speaker, item.id) ? 'activityUpdate' : 'socialEventHints',
      title: item.title,
      kind: item.kind,
      status: item.status,
      ...(item === recent && detail ? { detail } : {}),
      ...(isOrdinaryConversation && item.participantIds.length === 1 ? { lastReport: new Date(item.updatedAt).toLocaleDateString('zh-CN') } : {}),
      startAt: item.startAt ?? null,
      endAt: item.endAt ?? null,
      timeHint: item.timeHint ?? null,
      locationHint: item.locationHint ?? null,
      participantStates: item.participantStates,
    }));
  const hasGroupPeers = isOrdinaryConversation && params.chat.type === 'group'
    && params.chat.memberIds.some(id => id !== 'user' && id !== params.speaker.id);
  const latestInvite = hasGroupPeers
    ? params.recentMessages.findLast(m => {
      const r = m.metadata?.outingReport;
      return Array.isArray(r?.invited) && r.invited.length && typeof r.key === 'string' && r.key.length <= 128
        && m.chatId === params.chat.id && m.timestamp <= Date.now() && Date.now() - m.timestamp < 14 * 86400000
        && !m.isDeleted && !m.metadata?.withdrawal?.withdrawn && (!m.metadata?.visibility || m.metadata.visibility === 'public')
        && (!m.metadata?.memoryAudience || ['user', ...params.chat.memberIds].every(id => m.metadata?.memoryAudience?.includes(id)))
        && typeof r.quote === 'string' && !!r.quote && m.content.includes(r.quote)
        && (m.senderId === params.speaker.id || r.invited.includes(params.speaker.id));
    })?.metadata?.outingReport : undefined;
  const attendanceKey = latestInvite?.key ?? (hasGroupPeers
    ? speakerCalendar.find(item => item.participantIds.length > 1 && item.status !== 'cancelled'
      && item.status !== 'completed' && Date.now() - item.updatedAt < 14 * 86400000)?.id : undefined);
  const pendingSocialIntents = isOrdinaryConversation ? buildPendingSocialIntentContext(params.chat, params.speaker.id) : '';
  const outingRule = `socialEventHints reports either changes to a concrete shared social event OR the result of a known pending social intention below. Use null only when neither changes. Every hint needs evidenceText copied exactly from one visible send in this turn, so it takes effect only when that send is committed. For a shared outing, use [{"eventKind":"social_outing","evidenceText":"short exact quote from one visible send","title":"actual activity","activityType":"actual type","participantIds":["member-id"],"targetIds":["member-id"],"timeHint":"time as stated","locationHint":"place as stated","participantStates":{"member-id":"invited"},"dedupeKey":"stable-activity-key","confidence":0.9}]. eventKind is REQUIRED. Reuse the existing dedupeKey when updating. Participant states: mentioned, invited, interested, maybe, going, declined, withdrawn. Include "user" when invited or participating. For the speaker's own actual activity or departure use activityUpdate; never emit both channels for the same activity.`;
  const pendingRule = pendingSocialIntents ? `Your pending social intentions (optional attention, never a speech quota):\n${pendingSocialIntents}\nChoose dialogue freely. Then compare what you actually said with these intentions. When this turn delivers the intended expression, return [{"eventKind":"matching kind","intentId":"known intentId","outcome":"completed","evidenceText":"exact quote from this send"}]. For example, a pending check_in to ask about rest is completed by actually asking about rest; no recipient answer is needed. Explicit abandonment uses outcome="cancelled". Otherwise leave it pending. Completion means only the speaker's delivered expression or own visible report; it does not prove another person's acceptance, an external like/comment, or delivery of a private message. Do not recite these internal records or invent an action to clear them.` : '';
  const compactCalendar = !params.speaker.presence?.calendarItemId && (hasGroupPeers
    || (ordinaryDirect && ownActivityContext.every(item => item.writebackChannel === 'activityUpdate' && item.lastReport)));
  const lastTurn = params.recentMessages.at(-1);
  const ongoing = ordinaryDirect && compactCalendar && ownActivityContext.length === 1 && lastTurn?.type === 'user'
    && /你.{0,12}(打算|想不想|接下来|进展|后来|继续|怎么样了)/.test(lastTurn.content)
    && ownActivityContext.find(item => item.status === 'in_progress' || item.status === 'planned');
  const calendarGuide = `activityUpdate=null unless this send establishes an actual arrangement or ongoing activity. When making, changing or ending a personal plan, fill {"title":"short title","kind":"activity","status":"in_progress","evidenceText":"exact quote"}. kind=activity|travel|rest|preparation|blocked_time|reminder, status=planned|in_progress|completed|cancelled. Optional participantIds (solo [], only participants/invitees, never mere listeners), timeHint, locationHint, startAt (known Unix ms only), durationMinutes (remaining, 3..43200). Do not invent timing. startsNow=true only when starting now. Record ongoing activity even online. availability changes ONLY this speaker: away only when leaving now (unknown absence 30 min); future plans are planned and never set current availability. Do not duplicate presenceUpdate or socialEventHints.`;
  const activityRule = compactCalendar
    ? `Known speaker activity records: ${JSON.stringify(ownActivityContext)}. ${ownActivityContext.length ? 'Use the exact known calendarItemId for a new step. A choice stays planned. Starting now means in_progress and startsNow=true. Keep prior progress separate. Keep title and kind. Use null for unchanged facts or unrelated talk. Never infer completion from time.' : ''}${hasGroupPeers && ownActivityContext.length ? ' Follow writebackChannel. For socialEventHints use calendarItemId as dedupeKey. Only the organizer updates shared lifecycle. Keep individual decisions. Omit unchanged optional timing and participants. Even online, a visible report of a changed location, status or remaining duration updates that same activity.' : ''}`
    : `activityUpdate records an actual calendar arrangement, including solo activities: {"title":"actual activity","kind":"activity|travel|rest|preparation|blocked_time|reminder","status":"planned|in_progress|completed|cancelled","participantIds":["member-id"],"startsNow":true,"startAt":null,"durationMinutes":60,"timeHint":"time as spoken","locationHint":"place as spoken","availability":"away|online","calendarItemId":null,"evidenceText":"short exact quote from one visible send"}. Use null when nothing changes. Describe only what this turn actually establishes. Other participants are invited, never forced offline. availability changes ONLY this speaker and is optional: doing an activity may still allow chatting. Use away when actually leaving now; a goodbye may still address someone, but with no expected immediate reply it has replyDebtTargets=null. Do not keep saying goodbye to someone who has left. startsNow is true only for actually starting now; future plans are planned and never set current availability. startAt is Unix milliseconds only when an exact real-world time is known, otherwise omit it and keep timeHint; never convert a fictional historical date to today's date. Duration is minutes, 3..43200, default away duration 30 when unknown. A three-day report interval is not a three-day absence: set 4320 only if the absence itself lasts three days. For returning or cancelling use the known calendarItemId, completed/cancelled; presenceUpdate online also ends the linked absence. Current speaker activity key: ${params.speaker.presence?.calendarItemId || '(none)'}. Do not expose these internal fields in dialogue.
For activityUpdate, participantIds means people doing or explicitly invited to THIS activity, never the people receiving this message. Solo activity uses [] or only the speaker id. People staying behind, seeing the speaker off, waiting for a report, or merely addressed are not participants. Being in the same room is not participation. An activity already in progress uses status=in_progress even when its original start time is unknown; the runtime records it from now, without inventing elapsed time. First revealing a concrete ongoing activity in this turn is a calendar change even if the speaker can keep chatting; record it with availability=online when stated. Unknown time, duration or place may be omitted; do not invent them or require them before recording the activity. durationMinutes is the remaining planned duration, not how long the speaker has already been doing it. Use the exact known calendarItemId for updates, not a newly invented key. Known speaker activity records: ${JSON.stringify(ownActivityContext)}.
Every non-null activityUpdate requires title, kind, status and evidenceText. Known activities are last recorded facts: a visible report of a changed location, status or remaining duration updates that same activity even when it is still in progress and the speaker stays online. Reuse calendarItemId and unchanged title/kind, with an exact quote supporting the change; null means this turn establishes no activity change. Follow explicit current circumstances and newer visible progress rather than restating an older record or inventing a different place. Use its writebackChannel; socialEventHints uses the calendarItemId as dedupeKey. Only the original organizer may use activityUpdate for a shared event's lifecycle; participation alone grants no such authority. Omit unchanged optional timing and participants; the runtime preserves them. The record-from-now rule and unknown-away default apply when first recording an activity or establishing an absence without a known end, not on every location or title update. Do not resend a default duration as though it were a newly stated remaining duration. Existing participants retain their individual accepted or declined states.`;
  const conflicts = params.chat.worldState?.conflictState;
  const compactConflict = isOrdinaryConversation && !conflicts?.primaryConflict && !conflicts?.activeConflicts?.length;
  const conflictRule = compactConflict
    ? `conflictFocus=null unless a concrete contradiction becomes live in this send. For a new dispute use {"present":true,"conflictId":null,"type":"goal_conflict","severity":0.6,"stage":"open","summary":"specific issue","participantIds":[],"primaryTargetIds":[],"nextPressure":"stabilize","developmentHooks":[],"why":"visible grounds","evidenceText":"exact quote from this send"}. Include only involved people.`
    : `conflictFocus tracks the current live contradiction, not only brand-new conflicts. Use {"present":true,"conflictId":null,"type":"goal_conflict","severity":0.6,"stage":"open","summary":"concrete contradiction","participantIds":[],"primaryTargetIds":[],"nextPressure":"stabilize","developmentHooks":[],"why":"visible grounds","evidenceText":"short exact quote from one visible send"}. Valid stages: latent, emerging, open, escalating, fragmented, cooling, resolved. Use the existing conflictId to update, cool or resolve the same contradiction. Lower severity is allowed for an existing conflict; cooling is not resolution. Null means no update, never resolution. The quote must support the change in this contradiction, including any cooling or resolution; why explains the judgement and does not replace spoken evidence. Include only directly involved people, not everyone present. Do not invent a contradiction merely to add drama.
Resolution concerns this specific contradiction, not a perfectly repaired relationship. When an apology or correction has been accepted and this turn acknowledges that the specific dispute is over, use resolved with a quote from this turn's acknowledgement. Residual personality differences, caution, or future boundaries do not by themselves keep that dispute cooling. Use cooling when this specific point remains contested despite reduced pressure. Prior transcript provides context, but its words cannot serve as this turn's evidenceText; do not invent fresh distrust or demand another acceptance to keep a resolved dispute alive.
Known conflicts for writeback: ${JSON.stringify(Array.from(new Map([
    ...(params.chat.worldState?.conflictState?.primaryConflict ? [params.chat.worldState.conflictState.primaryConflict] : []),
    ...(params.chat.worldState?.conflictState?.activeConflicts || []),
  ].map((conflict) => [conflict.id, conflict])).values()).map((conflict) => ({ conflictId: conflict.id, summary: sanitizeUserFacingText(conflict.summary, params.characters), stage: conflict.stage })))}.`;
  const presenceRule = `intentionalRepeat is false unless repeating wording, cadence, or a marker is the deliberate social move; do not use it to excuse template drift. presenceUpdate is null unless the speaker explicitly goes away, returns, or states an actual availability change. Its shape is {"status":"away|online","activity":"what the speaker does","reason":"visible grounds","durationMinutes":30,"evidenceText":"short exact quote from one visible send"}. Prefer activityUpdate when the activity has calendar details; do not duplicate presenceUpdate for that activity.`;
  // Only reusable protocol rules precede the character. No member list,
  // calendar record, pending intention or retrieved evidence is cached here.
  const split = isOrdinaryConversation && (ordinaryDirect || params.chat.type === 'group');
  const prefix = split ? [
    '## Chat protocol',
    humanOnly
      ? 'incomingImpact=null unless the latest human turn clearly affects you. Use {"kind":"support|challenge|mock|dismiss|defend|evade|probe|pile_on|redirect|apologize|concede|take_responsibility|include|exclude|boundary","tone":"warm|annoyed|defensive|excited|sarcastic|cold","intensity":1,"confidence":0.8,"evidenceText":"exact short user quote","immediateImpact":{"targetEmotionDelta":{}}}. Intensity 1-5. Signed changes to irritation, affection, insecurity, excitement, embarrassment within -40..40. Omit zero axes.'
      : interactionRule,
    addressedTargetRule, presenceRule, outingRule,
    compactCalendar ? calendarGuide : '',
    compactConflict ? conflictRule : '',
    roomRules,
    continuityContext ? '' : continuityRule,
  ].filter(Boolean).join('\n') + '\n\n' : '';
  const callRules = `${params.avatarCall ? avatarCallSpeakingBoundaryPrompt + ' 写完后只看整段台词判断 reactionOnly，不看对方的意图或另填的表情动作。只有纯问候、倾听、当下感受或不预设事实的追问才填 reactionOnly:true。哪怕只顺带一句提到地点、手头的事、回忆、约定、隐私或其他事实，也填 false。不确定填 false。' : ''}
${params.avatarCall === true ? '先判断动作是在回应哪一刻。对刚听到的内容有反应、表达自己的话或应对方要求做动作，都随台词，actionTiming 留空。只有你明确让对方接着讲、想安静听下文，才用 "actionTiming":"listening"，在自己说完、把话交给对方时切换到倾听。此时 action 写一次把注意力交还对方的自然变化，按取景选择可见部位。半身可让肩颈和上身联动，全身可调整重心，手已在画面内才可用手势。让动作落稳，不预判下文。两种时机只选一次，也可以不动。' : ''}
${params.avatarCall === 'voice' ? avatarCallVoiceDeliveryPrompt : params.avatarCall ? 'avatarPerformance is optional and independent of spoken words. For a visible response or a suitable gesture requested by the caller, use action. Keep the action out of content. ' + avatarCallExpressionPrompt + ' voiceStyle describes speech delivery. If a current activity or an explicit agreement makes a visible change appropriate, use scene for a short description of what to show and referenceKind for background, garment, object, or appearance. Use appearance only for a reason to change the same character’s full visual appearance. For an agreed introduction clip, describe it with the appearance intent. The application selects the files separately; do not output asset or transition numbers. If there is no reason to change what is shown, leave scene and referenceKind empty. Do not say a new image or clip is already visible. If the action needs the proposed image, set actionRequiresScene to true. All fields can be null. ' + avatarCallVoiceDeliveryPrompt + ' ' + avatarCallVisualEffectPrompt : ''}`;
  if (ordinaryDirect && params.avatarCall && !params.allowNoSend) {
    const performance = params.avatarCall === 'voice'
      ? '{"voiceStyle":null,"voiceDelivery":null}'
      : '{"voiceStyle":null,"voiceDelivery":null,"action":null,"actionTiming":null,"actionScope":null,"actionRequiresScene":null,"scene":null,"referenceKind":null,"visualEffect":null}';
    return { prefix: '', contract: [
      '## Output Contract',
      '实时通话，只返回一个 JSON 对象。先写一段能直接说出口的台词，按人物的说话习惯自然停顿，不写旁白、动作或解释。依次写 messages、reactionOnly、avatarPerformance。先写 voiceStyle 和 voiceDelivery，两项没变化也写 null，再写动作等其余字段。其余空值省略，不生成聊天附件。',
      `{"messages":[{"content":"台词"}],"reactionOnly":false,"avatarPerformance":${performance},"delivery":"send"}`,
      callRules, recentDelivery.length ? '此前说话方式，仅供衔接：' + recentDelivery.join(' → ') : '',
      '刻意复述才填 intentionalRepeat:true。根据实际变化按需填写 presenceUpdate、incomingImpact、conflictFocus、socialEventHints、conversationUpdate。不得把猜测写成记忆或替人答应。',
      ownActivityContext.length ? activityRule : '确实建立个人安排才填 activityUpdate，含 title、kind、status 和台词原文 evidenceText。',
      compactConflict ? '' : conflictRule, continuityContext ? continuityRule : '', pendingRule, recentSocialEvents, toolRule,
    ].filter(Boolean).join('\n') };
  }
  const omitEmpty = sparseGroup || directSpeech;
  const contract = `${mediaCapabilityInstruction}\n## Output Contract
Return exactly one JSON object. It must be parseable. messages is the ordered list of this speaker's visible sends, including a single send; ${omitEmpty ? 'omit unchanged optional top-level fields such as "presenceUpdate":null and "conflictFocus":null. Keep both per-send routing fields and never expose protocol text' : 'use null for absent fields and never expose protocol text'}.
{"messages":[{"content":"visible send"${directSpeech ? ',"sendAs":"text","tone":"语气"' : ''},"addressedTargets":null,"replyDebtTargets":null${mediaExample}}],"delivery":"send"${omitEmpty ? '' : ',"intentionalRepeat":false'}${deliberationExample}${studyUpdateExample}${omitEmpty ? '' : ',"presenceUpdate":null'},${attendanceKey ? '"outingAttendance":null,' : ''}"activityUpdate":${ongoing ? JSON.stringify({ calendarItemId: ongoing.calendarItemId, title: ongoing.title, kind: ongoing.kind, status: 'planned', evidenceText: 'exact words establishing next step' }) : 'null'}${omitEmpty ? '' : ',"conflictFocus":null,"incomingImpact":null,"interactionHints":null'}${directSpeech ? '' : ',"socialEventHints":null'}${continuityEnabled ? ',"conversationUpdate":null' : ''}${toolRequestExample}${params.avatarCall ? ',"reactionOnly":false' : ''}${params.avatarCall === 'voice' ? ',"avatarPerformance":{"voiceStyle":null,"voiceDelivery":null}' : params.avatarCall ? ',"avatarPerformance":{"action":null,"actionTiming":null,"actionScope":null,"actionRequiresScene":null,"voiceStyle":null,"voiceDelivery":null,"scene":null,"referenceKind":null,"visualEffect":null}' : ''}}

${params.allowNoSend && params.allowPrivateTime
  ? '愿意发言用 send。说完就离开（attention 为 leave）时，可在顶层用 privateTimeDays 选择几天后再想想 revisit 里的话题。没选话题时，这段时间留给自己自由安排，不用告诉群友。只离开就省略它。不发消息也不安排时只返回 {"delivery":"no_send","messages":[]}。不发消息但想给自己留时间时只返回 {"delivery":"private_time","messages":[],"privateTimeDays":N}，两种留时间的方式都用自己选择的天数（2 至 12 之间的整数）替换 N 或填写 privateTimeDays。两种不发言的选择都不附带理由或其他字段。下文只约束 send。'
  : params.allowNoSend ? 'This is an autonomous opportunity to speak, not an obligation. If you have nothing you want to express now, return exactly {"delivery":"no_send","messages":[]}. This sends nothing and changes no state; it does not mean leaving or ending the room. Otherwise use delivery="send" and the contract below.' : 'This turn requires a delivered reply. Use delivery="send"; delivery="no_send" is not available.'}

One speaker. Each send needs non-empty content. No duplicate top-level content or extraMessages is needed. Audio must be the only media in its item. Unless a formal deliverable is requested, this is chat even when the topic is serious: punctuation follows the voice and moment.${sendBoundaryRule}${deliveryPolicyRules}

${split ? '' : presenceRule}
${activityRule}
${sparseGroup && params.allowNoSend
  ? '只核对自己这次实际说的话。个人安排用 activityUpdate；共同出行用 socialEventHints，首次建活动需有本人之外的明确参与者或受邀者，用成员表里的 id，不替人答应。向全群征集、还没确定人选的具体提议用 conversationUpdate 的 open issue，自己明确答应做的事记为 established commitment。泛泛感兴趣不算承诺，日历过期不代表完成。'
  : isOrdinaryConversation ? '闲聊时可以有自己的兴趣和新打算。说出实际变化就填 activityUpdate。日历仅供核对，过期不代表现在。' : ''}
${split ? '' : interactionRule}
Address people naturally from context. No forced names, @ mentions or invented familiarity.
${split ? '' : addressedTargetRule}
${callRules}
${split && !continuityContext ? '' : continuityRule}${split ? '' : roomRules}
${split ? '' : outingRule}
${pendingRule}
${hasGroupPeers ? '普通群里可以自己约合得来的人做具体的事，也可以拒绝、退出，不替别人决定。每次新约用新的 dedupeKey，后续沿用同一个。邀请、答应、拒绝、退出分别在 social_outing 的 participantStates 记 invited（被邀者）、going、declined、withdrawn（本人）。不能替别人确认到场。' : ''}
${latestInvite?.invited.includes(params.speaker.id) ? `你是受邀者。若本轮答应、婉拒或退出，socialEventHints 必须给出 eventKind="social_outing"、dedupeKey=${JSON.stringify(latestInvite.key)}、participantStates 中你自己的 going、declined 或 withdrawn，以及本轮单条发言里的原话 evidenceText。婉拒也是状态变化。未表态不填，不代答。` : ''}
${attendanceKey ? `本轮到场时用 outingAttendance={"key":${JSON.stringify(attendanceKey)},"evidenceText":"本人本轮现场原话"}。把到场和亲手做的事放在同一条消息里，禁止复制上轮到场证据。只要你明确说自己已到场、正在参加或刚在现场做了什么，顶层 outingAttendance 必须填写原活动 key 和逐字摘自这条气泡的完整现场细节 evidenceText（直接复制单个 content 中连续的原话，不拼接、不改标点）。即使活动已经开始或日程未变也填。仅约定、拒绝、在路上、回忆旧事或无关就填 null。此字段独立于日历，不改动他人的安排。` : ''}
${isStudyRoom ? 'studyUpdate is required for every learning-progress reply: this is the teacher\'s explicit judgement of the most recent learner turn, not optional bookkeeping. Return a non-null object with phase and knowledgeObservations. Record only knowledge actually introduced, practiced, demonstrated, corrected, or checked in the visible exchange. For the same underlying knowledge point already in the known learning map, copy its exact knowledgeItemId as one ID token even if you phrase its title differently; never shorten the ID or append the title to it. Use null only for a genuinely new point. Use exposed for newly introduced material, practicing when the learner attempts it, usable when they apply it successfully with some support, and verified only after clear independent evidence. If the learner gives no assessable answer, still return knowledgeObservations:[] with the phase; never use null merely because the turn is conversational. Never infer mastery from encouragement, topic mention, or one untested explanation. evidenceSummary must point to the exact learner attempt or the concrete material just taught.' : ''}
Valid member ids:
${buildMemberReference({ chat: params.chat, characters: params.characters, speakerId: params.speaker.id })}
${split && compactConflict ? '' : conflictRule}${mediaRules}${speechDirection}${expressiveAudioOverride}${deliberationRules}
${toolRule}
Recent transcript scope: ${transcriptScope}${recentSocialEvents ? `\nRecent social events: ${recentSocialEvents}` : ''}`;
  return { prefix, contract };
}

function activityUpdateInputFailure(update: InlineInteractionEnvelope['activityUpdate']): InlineEnvelopeParseFailure | null {
  const invalid = (field: string, expected: string): InlineEnvelopeParseFailure => ({
    stage: 'activity_update', field: `activityUpdate${field ? `.${field}` : ''}`, message: `Expected ${expected}. Inspect this field in rawResponse.`,
  });
  if (update == null) return null;
  if (typeof update !== 'object' || Array.isArray(update)) return invalid('', 'null or an activity object');
  for (const field of ['title', 'evidenceText'] as const) {
    if (typeof update[field] !== 'string' || !update[field].trim()) return invalid(field, 'a non-empty string');
  }
  if (!['activity', 'travel', 'rest', 'preparation', 'blocked_time', 'reminder'].includes(update.kind)) return invalid('kind', 'activity|travel|rest|preparation|blocked_time|reminder');
  if (!['planned', 'in_progress', 'completed', 'cancelled'].includes(update.status)) return invalid('status', 'planned|in_progress|completed|cancelled');
  if (!normalizeActivityUpdate(update)) return invalid('', 'an activity accepted by normalizeActivityUpdate (including a valid title)');
  if (update.availability != null && update.availability !== 'away' && update.availability !== 'online') return invalid('availability', 'away|online');
  if (update.startsNow != null && typeof update.startsNow !== 'boolean') return invalid('startsNow', 'a boolean');
  if (update.startAt != null && (typeof update.startAt !== 'number' || !Number.isFinite(update.startAt) || update.startAt < 0)) return invalid('startAt', 'a finite non-negative number');
  if (update.durationMinutes != null && (typeof update.durationMinutes !== 'number' || !Number.isFinite(update.durationMinutes) || update.durationMinutes <= 0)) return invalid('durationMinutes', 'a finite positive number');
  if (update.participantIds != null && (!Array.isArray(update.participantIds)
    || update.participantIds.some((id) => typeof id !== 'string' || !id.trim()))) return invalid('participantIds', 'an array of non-empty strings');
  for (const field of ['calendarItemId', 'timeHint', 'locationHint'] as const) {
    if (update[field] != null && typeof update[field] !== 'string') return invalid(field, 'a string');
  }
  return null;
}

export interface InlineEnvelopeParseFailure {
  stage: 'json_extraction' | 'json_parse' | 'delivery' | 'message_routing' | 'visible_content' | 'activity_update' | 'conversation_update' | 'state_evidence' | 'normalization';
  message: string;
  field?: string;
  receivedKeys?: string[];
}

export function parseInlineInteractionEnvelope(raw: string, options: {
  allowContentSalvage?: boolean;
  allowRedundantClosing?: boolean;
  requireConversationUpdate?: boolean;
  validateActivityUpdate?: boolean;
  allowNoSend?: boolean;
  allowPrivateTime?: boolean;
  onFailure?: (failure: InlineEnvelopeParseFailure) => void;
} = {}): InlineInteractionEnvelope | null {
  let stage: InlineEnvelopeParseFailure['stage'] = 'json_extraction';
  let receivedKeys: string[] | undefined;
  const reject = (failure: InlineEnvelopeParseFailure) => {
    options.onFailure?.({ ...failure, receivedKeys });
    return null;
  };
  try {
    const jsonMatch = cleanJsonLikeText(raw).match(/\{[\s\S]*\}/);
    if (!jsonMatch) return reject({ stage, message: raw.trim()
      ? 'No complete {...} JSON object found. The response may be prose or truncated.'
      : 'The model returned empty or whitespace-only text.' });
    stage = 'json_parse';
    const candidate = jsonMatch[0];
    let parsed: InlineInteractionEnvelope;
    try {
      parsed = JSON.parse(candidate);
    } catch (error) {
      // Some group invitations end with a second array/object close. Only
      // accept an already complete object, never reconstruct missing state.
      if (!options.allowRedundantClosing || raw.trim() !== candidate || !(candidate.endsWith('}]}') || candidate.endsWith('}}'))) throw error;
      const suffix = candidate.endsWith('}]}') ? 2 : 1;
      parsed = JSON.parse(candidate.slice(0, -suffix));
      reportRecoverableWarning({ location: 'chat:redundant-closing', message: '群聊回复末尾有多余括号，已重新解析完整对象。' });
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return reject({ stage, message: 'Expected a JSON object.' });
    receivedKeys = Object.keys(parsed);
    stage = 'delivery';
    const delivery: unknown = parsed.delivery;
    const days = parsed.privateTimeDays;
    if (delivery === 'private_time' || days != null) {
      if (!options.allowNoSend || !options.allowPrivateTime || typeof days !== 'number'
        || !Number.isInteger(days) || days < 2 || days > 12) {
        return reject({ stage, field: 'privateTimeDays', message: 'Invalid private time request.' });
      }
      if (delivery === 'private_time') {
        if (!Array.isArray(parsed.messages) || parsed.messages.length
          || receivedKeys.some(key => !['delivery', 'messages', 'privateTimeDays'].includes(key))) {
          return reject({ stage, field: 'delivery', message: 'Private time alone requires an empty message list and no other changes.' });
        }
        return { delivery: 'no_send', messages: [], content: '', privateTimeDays: days };
      }
      if (delivery !== 'send' || parsed.attention !== 'leave') {
        return reject({ stage, field: 'privateTimeDays', message: 'A visible send can reserve time only when leaving.' });
      }
    }
    if (Object.hasOwn(parsed, 'delivery') && parsed.delivery !== 'send' && parsed.delivery !== 'no_send') {
      return reject({ stage, field: 'delivery', message: 'Expected delivery=send|no_send, or a legacy reply with delivery omitted.' });
    }
    if (parsed.delivery === 'no_send') {
      if (!options.allowNoSend) return reject({ stage, field: 'delivery', message: 'This generation requires a delivered reply; no_send is not permitted.' });
      if (!Array.isArray(parsed.messages) || parsed.messages.length) return reject({ stage, field: 'messages', message: 'no_send requires messages=[].' });
      const unexpectedField = receivedKeys.find((key) => key !== 'delivery' && key !== 'messages'
        && parsed[key as keyof InlineInteractionEnvelope] != null
        && !(key === 'intentionalRepeat' && parsed.intentionalRepeat === false));
      if (unexpectedField) return reject({ stage, field: unexpectedField, message: 'no_send cannot include content, routing, tools or state updates. Omit this field or use null.' });
      return { delivery: 'no_send', messages: [], content: '' };
    }
    stage = 'message_routing';
    if (Array.isArray(parsed.messages)) {
      for (const [index, part] of parsed.messages.entries()) {
        if (!part || typeof part !== 'object') continue;
        for (const field of ['addressedTargets', 'replyDebtTargets'] as const) {
          if (!Object.hasOwn(part, field)) continue;
          if (typeof part.content !== 'string' || !part.content.trim()) return reject({ stage,
            field: `messages[${index}].content`, message: 'A routed send requires non-empty visible content.' });
          if (part[field] === null) continue;
          const routing = part[field];
          const path = `messages[${index}].${field}`;
          if (!routing || typeof routing !== 'object' || Array.isArray(routing)
            || !Array.isArray(routing.targetIds)
            || routing.targetIds.some((id) => typeof id !== 'string' || !id.trim())) return reject({
            stage, field: path, message: 'Expected null or a routing object with targetIds containing non-empty member id strings.',
          });
          if (routing.primaryTargetId != null && typeof routing.primaryTargetId !== 'string') return reject({
            stage, field: `${path}.primaryTargetId`, message: 'primaryTargetId must be null or a member id string included in targetIds.',
          });
          // The primary recipient is necessarily one of the targets. Models
          // sometimes omit it from targetIds despite naming it explicitly;
          // canonicalize that redundant list before strict member validation.
          if (routing.primaryTargetId && !routing.targetIds.includes(routing.primaryTargetId)) {
            routing.targetIds.unshift(routing.primaryTargetId);
          }
        }
      }
    }
    stage = 'visible_content';
    if (!parsed || !hasVisibleEnvelopeContent(parsed)) return reject({ stage,
      message: 'No non-empty visible content found in messages[].content or supported legacy/story fields.', field: 'messages' });
    const activityFailure = options.validateActivityUpdate ? activityUpdateInputFailure(parsed.activityUpdate) : null;
    if (activityFailure) return reject(activityFailure);
    if (options.requireConversationUpdate && (!Object.hasOwn(parsed, 'conversationUpdate')
      || (parsed.conversationUpdate !== null && (!parsed.conversationUpdate
        || !Array.isArray(parsed.conversationUpdate.items))))) return reject({
      stage: 'conversation_update', field: 'conversationUpdate', message: Object.hasOwn(parsed, 'conversationUpdate')
        ? 'Expected conversationUpdate=null or an object with an items array.'
        : 'Required top-level conversationUpdate is missing. Use null when no known public item changes.',
    });
    stage = 'normalization';
    return sanitizeEnvelope(parsed);
  } catch (error) {
    options.onFailure?.({ stage, receivedKeys, message: error instanceof Error ? error.message : String(error) });
    if (options.allowContentSalvage === false || options.requireConversationUpdate || options.validateActivityUpdate) return null;
    const salvaged = salvageContentFromMalformedEnvelope(raw);
    return salvaged ? sanitizeEnvelope(salvaged) : null;
  }
}
