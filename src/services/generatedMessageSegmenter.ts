import type { GeneratedRoundMessage } from './chatEngine';
import type { ConversationUpdate } from '../types/conversationContinuity';
import type { SocialEventHintEnvelope } from '../types/runtimeEvent';

function stateUpdateForSegment<T extends { evidenceText?: string }>(update: T | undefined, parts: string[], index: number) {
  if (!update) return undefined;
  const owner = update.evidenceText ? parts.findIndex((part) => part.includes(update.evidenceText!)) : 0;
  return owner === index ? update : undefined;
}

function continuityForSegment(update: ConversationUpdate | undefined, parts: string[], index: number) {
  if (!update) return undefined;
  const owns = (evidence: string) => parts[index].includes(evidence) && !parts.slice(0, index).some((part) => part.includes(evidence));
  const items = update.items.filter((item) => owns(item.evidenceText));
  const room = update.room && owns(update.room.evidenceText) ? update.room : undefined;
  const settled = update.settled && owns(update.settled.evidenceText) ? update.settled : undefined;
  return items.length || room || settled ? { items, ...(room ? { room } : {}), ...(settled ? { settled } : {}) } : undefined;
}

function interactionsForSegment(message: GeneratedRoundMessage, parts: string[], index: number) {
  const interactions = message.interactionHints?.length
    ? message.interactionHints
    : message.interactionHint ? [message.interactionHint] : [];
  const owned = interactions.filter((interaction) => Boolean(interaction.evidenceText)
    && parts.findIndex((part) => part.includes(interaction.evidenceText)) === index);
  return { interactionHint: owned[0] || null, interactionHints: owned.length ? owned : null };
}

function socialEventsForSegment(hints: SocialEventHintEnvelope[] | null | undefined, parts: string[], index: number) {
  const owned = (hints || []).filter((hint) => {
    const quote = hint.evidenceText;
    return quote ? parts.findIndex((part) => part.includes(quote)) === index
      : parts.length === 1 && index === 0;
  });
  return owned.length ? owned : null;
}

// Compatibility-only protection for legacy extraMessages. The model-facing
// room limit is deliberately softer and may be exceeded when meaning requires it.
const MAX_EXTRA_MESSAGES = 7;

function normalizeModelExtraMessages(extraMessages: unknown) {
  if (!Array.isArray(extraMessages)) return [];
  const cleaned = extraMessages
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter(Boolean);
  if (cleaned.length <= MAX_EXTRA_MESSAGES) return cleaned;
  return [
    ...cleaned.slice(0, MAX_EXTRA_MESSAGES - 1),
    cleaned.slice(MAX_EXTRA_MESSAGES - 1).join('\n'),
  ];
}

function withoutTransientExtras(message: GeneratedRoundMessage): GeneratedRoundMessage {
  if (message.leaveAfterSend === undefined && message.privateTimeDays === undefined
    && message.revisit === undefined && message.inspiration === undefined && message.extraMessages == null && message.messageParts == null) return message;
  const rest = { ...message };
  delete rest.leaveAfterSend;
  delete rest.privateTimeDays;
  delete rest.revisit;
  delete rest.inspiration;
  delete rest.extraMessages;
  delete rest.messageParts;
  return rest;
}

function getVisibleTurnParts(message: GeneratedRoundMessage) {
  if (Array.isArray(message.messageParts) && message.messageParts.length) {
    return message.messageParts.map((part) => part.content).filter(Boolean);
  }
  return [message.content, ...normalizeModelExtraMessages(message.extraMessages)].filter(Boolean);
}

export function buildGeneratedTurnContent(message: GeneratedRoundMessage) {
  return getVisibleTurnParts(message).join('\n');
}

export function splitGeneratedMessageText(content: string, requestedCount = 1) {
  void requestedCount;
  return content ? [content] : [];
}

export function splitGeneratedRoundMessage(message: GeneratedRoundMessage) {
  if (Array.isArray(message.messageParts) && message.messageParts.length) {
    const baseMessage = withoutTransientExtras(message);
    const parts = message.messageParts.filter((part) => Boolean(part.content?.trim()));
    const hasPartRouting = parts.some((part) => Object.hasOwn(part, 'addressedTargetIds') || Object.hasOwn(part, 'replyDebtTargetIds'));
    return parts.map((part, index) => ({
      ...baseMessage,
      content: part.content,
      metadata: {
        ...(part.metadata || {}),
        ...(message.metadata?.simulationMinute !== undefined ? { simulationMinute: message.metadata.simulationMinute } : {}),
        directReplyToUserMessageId: message.metadata?.directReplyToUserMessageId,
        presenceUpdate: stateUpdateForSegment(message.metadata?.presenceUpdate, parts.map((item) => item.content), index),
        ...(message.metadata?.groupText ? {
          groupText: stateUpdateForSegment(message.metadata.groupText, parts.map(item => item.content), index),
          memoryAudience: message.metadata.memoryAudience,
        } : {}),
        activityUpdate: stateUpdateForSegment(message.metadata?.activityUpdate, parts.map((item) => item.content), index),
        conversationUpdate: continuityForSegment(message.metadata?.conversationUpdate, parts.map((item) => item.content), index),
        turnSegment: {
          index,
          count: parts.length,
        },
      },
      ...interactionsForSegment(message, parts.map((item) => item.content), index),
      incomingInteractionHint: index === 0 ? message.incomingInteractionHint : null,
      addressedTargetIds: hasPartRouting ? part.addressedTargetIds ?? null : index === 0 ? message.addressedTargetIds : null,
      primaryAddressedTargetId: hasPartRouting ? part.primaryAddressedTargetId ?? null : index === 0 ? message.primaryAddressedTargetId : null,
      replyDebtTargetIds: hasPartRouting ? part.replyDebtTargetIds ?? null : index === 0 ? message.replyDebtTargetIds : null,
      primaryReplyDebtTargetId: hasPartRouting ? part.primaryReplyDebtTargetId ?? null : index === 0 ? message.primaryReplyDebtTargetId : null,
      socialEventHints: socialEventsForSegment(message.socialEventHints, parts.map((item) => item.content), index),
      outingAttendance: stateUpdateForSegment(message.outingAttendance ?? undefined, parts.map((item) => item.content), index),
      conflictFocus: stateUpdateForSegment(message.conflictFocus || undefined, parts.map((item) => item.content), index) || null,
    }));
  }
  const parts = getVisibleTurnParts(message);
  const baseMessage = withoutTransientExtras(message);
  if (parts.length <= 1) return [baseMessage];

  if (
    message.metadata?.withdrawal?.withdrawn
  ) {
    return [baseMessage];
  }

  if (
    message.metadata?.generationDecision?.image?.shouldGenerate
    || message.metadata?.generationDecision?.audio?.shouldGenerate
    || message.metadata?.format === 'markdown'
  ) {
    return [{
      ...baseMessage,
      content: parts.join('\n'),
    }];
  }

  return parts.map((content, index) => ({
    ...baseMessage,
    content,
    metadata: {
      ...(index === 0 ? baseMessage.metadata : {
        ...(baseMessage.metadata?.simulationMinute !== undefined ? { simulationMinute: baseMessage.metadata.simulationMinute } : {}),
        eventRetelling: baseMessage.metadata?.eventRetelling,
        format: baseMessage.metadata?.format,
        directReplyToUserMessageId: baseMessage.metadata?.directReplyToUserMessageId,
        manualSpeaker: baseMessage.metadata?.manualSpeaker,
        turnParameters: baseMessage.metadata?.turnParameters,
      }),
      conversationUpdate: continuityForSegment(message.metadata?.conversationUpdate, parts, index),
      presenceUpdate: stateUpdateForSegment(message.metadata?.presenceUpdate, parts, index),
      ...(message.metadata?.groupText ? {
        groupText: stateUpdateForSegment(message.metadata.groupText, parts, index),
        memoryAudience: message.metadata.memoryAudience,
      } : {}),
      activityUpdate: stateUpdateForSegment(message.metadata?.activityUpdate, parts, index),
      turnSegment: {
        index,
        count: parts.length,
      },
    },
    ...interactionsForSegment(message, parts, index),
    incomingInteractionHint: index === 0 ? message.incomingInteractionHint : null,
    addressedTargetIds: index === 0 ? message.addressedTargetIds : null,
    primaryAddressedTargetId: index === 0 ? message.primaryAddressedTargetId : null,
    replyDebtTargetIds: index === 0 ? message.replyDebtTargetIds : null,
    primaryReplyDebtTargetId: index === 0 ? message.primaryReplyDebtTargetId : null,
    socialEventHints: socialEventsForSegment(message.socialEventHints, parts, index),
    outingAttendance: stateUpdateForSegment(message.outingAttendance ?? undefined, parts, index),
    conflictFocus: stateUpdateForSegment(message.conflictFocus || undefined, parts, index) || null,
  }));
}
