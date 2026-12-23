import { answeringCare, careAssessmentContext, CARE_TIMING, careDueAt, isCareWindow } from './careFollowUp';
import type { AICharacter } from '../types/character';
import type { GroupChat } from '../types/chat';
import type { CompanionshipCareTopicEventPayload, PendingCareTopic } from '../types/companionship';
import type { Message } from '../types/message';
import type { RuntimeEventV2 } from '../types/runtimeEvent';
import type { APIConfig } from '../types/settings';
import { generateJsonResponse } from './aiClient';
import { reportRecoverableWarning } from './diagnostics';

const USER_ACTOR_ID = 'user';

function compactText(text: string | undefined | null, max = 140) {
  const normalized = (text || '').replace(/\s+/g, ' ').trim();
  return normalized.length > max ? `${normalized.slice(0, max)}...` : normalized;
}

function stableEventSeed(parts: Array<string | number | undefined>) {
  const joined = parts.filter((item) => item !== undefined && item !== null && String(item).length > 0).join('|');
  let hash = 0;
  for (let index = 0; index < joined.length; index += 1) {
    hash = (hash * 31 + joined.charCodeAt(index)) >>> 0;
  }
  return hash.toString(36);
}

function cleanJsonCandidate(raw: string) {
  const text = raw.trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) return fenced[1].trim();
  const object = text.match(/\{[\s\S]*\}/);
  return object?.[0] || text;
}

export function parseCompanionshipDecision(raw: string): Record<string, unknown> {
  const candidate = cleanJsonCandidate(raw);
  let result: unknown;
  try {
    result = JSON.parse(candidate);
  } catch (error) {
    // Some providers append a second closing brace. Accept only if dropping
    // exactly that one character yields one complete, strictly valid object.
    if (!candidate.endsWith('}')) throw error;
    result = JSON.parse(candidate.slice(0, -1));
    reportRecoverableWarning({ location: 'companionship:trailing-brace', message: '陪伴评估末尾有一个多余的右括号，已重新校验。' });
  }
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('INVALID_COMPANIONSHIP_DECISION');
  return result as Record<string, unknown>;
}

function createCareTopicRuntimeEvent(params: {
  chat: GroupChat;
  character: AICharacter;
  message: Message;
  payload: CompanionshipCareTopicEventPayload;
  summary: string;
}): RuntimeEventV2 {
  const createdAt = params.message.timestamp || Date.now();
  const seed = stableEventSeed([
    params.chat.id,
    params.payload.eventType,
    params.payload.topicId,
    params.payload.action,
    params.message.id,
  ]);
  return {
    id: `evt_${createdAt}_${seed}`,
    conversationId: params.chat.id,
    kind: 'artifact',
    createdAt,
    actorIds: [USER_ACTOR_ID],
    targetIds: [params.character.id],
    evidenceMessageIds: [params.message.id],
    summary: params.summary,
    channelId: 'pair-private',
    eventClass: 'artifact',
    visibility: 'pair_private',
    visibleToIds: [USER_ACTOR_ID, params.character.id],
    payload: params.payload,
  };
}

function isDirectUserMessage(chat: GroupChat, message: Message) {
  return chat.type === 'direct' && !message.isDeleted && !message.metadata?.withdrawal?.withdrawn && (message.senderId === USER_ACTOR_ID || message.type === 'user' || message.type === 'god');
}

function detectCareDomain(text: string) {
  if (/面试/.test(text)) return 'interview';
  if (/考试|考完/.test(text)) return 'exam';
  if (/生病|不舒服|难受|失眠|好多了|不难受了/.test(text)) return 'health';
  if (/加班/.test(text)) return 'overtime';
  if (/ddl|截止/.test(text)) return 'deadline';
  if (/生日|纪念日/.test(text)) return 'important_date';
  if (/周末|今晚|明天|后天|要去|打算|计划|约定|准备/.test(text)) return 'plan';
  if (/压力|焦虑|紧张|委屈|低落/.test(text)) return 'emotion';
  return 'general';
}

function topicIdFor(characterId: string, text: string) {
  const domain = detectCareDomain(text);
  const normalized = compactText(text.replace(/[，。！？!?、\s]/g, ''), 36);
  return `care-${characterId}-${domain}-${stableEventSeed([normalized])}`;
}

function isCareUrgency(value: unknown): value is PendingCareTopic['urgency'] {
  return value === 'low' || value === 'medium' || value === 'high';
}

function carePayloadOf(event: RuntimeEventV2): CompanionshipCareTopicEventPayload | null {
  const payload = event.payload as Partial<CompanionshipCareTopicEventPayload> | undefined;
  if (!payload || payload.eventType !== 'companionship_care_topic' || !payload.topicId || !payload.topicText || !payload.action) return null;
  return payload as CompanionshipCareTopicEventPayload;
}

type CareTopicDecisionSource = 'model';
export type CompanionshipCareTopicDecision = Pick<PendingCareTopic, 'ongoing' | 'feedback'> & {
  reaction?: 'engaged' | 'deferred';
  welcomeQuote?: string;
  action: 'opened' | 'closed' | 'blocked';
  topicText: string;
  topicId?: string;
  urgency: PendingCareTopic['urgency'];
  reason: string;
  evidence: string;
  confidence: number;
  dueAt?: number;
  decisionSource: CareTopicDecisionSource;
};

export function normalizeModelCareDecision(raw: unknown, userContent: string, createdAt: number): CompanionshipCareTopicDecision | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const shouldCreate = value.shouldCreate === true;
  const action = typeof value.action === 'string' ? value.action : '';
  if (!shouldCreate || action === 'none') return null;
  if (action !== 'opened' && action !== 'closed' && action !== 'blocked') return null;
  const confidence = typeof value.confidence === 'number' && Number.isFinite(value.confidence)
    ? Math.max(0, Math.min(1, value.confidence > 1 ? value.confidence / 100 : value.confidence))
    : 0;
  if (confidence < 0.68) return null;
  const topicText = compactText(typeof value.topicText === 'string' ? value.topicText : userContent, 140);
  if (!topicText) return null;
  const grounded = typeof value.evidence === 'string' && value.evidence.trim().length >= 2
    && userContent.includes(value.evidence.trim());
  if (action === 'opened' && value.ongoing === true && value.existingTopicId && !grounded) return null;
  const quoted = confidence >= 0.8 && grounded;
  return {
    action,
    topicText,
    topicId: typeof value.existingTopicId === 'string' && value.existingTopicId.trim() ? value.existingTopicId.trim() : undefined,
    urgency: isCareUrgency(value.urgency) ? value.urgency : 'low',
    reason: compactText(typeof value.reason === 'string' ? value.reason : '模型判断用户消息形成了关心事项事件。', 160),
    evidence: compactText(typeof value.evidence === 'string' ? value.evidence : userContent, 160),
    confidence,
    ongoing: value.ongoing === true || undefined,
    welcomeQuote: quoted && value.feedback === 'welcome' && typeof value.welcomeQuote === 'string'
      && value.welcomeQuote.trim().length >= 2 && userContent.includes(value.welcomeQuote.trim()) ? value.welcomeQuote.trim() : undefined,
    feedback: quoted && (value.feedback === 'space' || value.feedback === 'welcome') ? value.feedback : undefined,
    reaction: quoted && (value.reaction === 'engaged' || value.reaction === 'deferred') ? value.reaction : undefined,
    dueAt: careDueAt(value, createdAt),
    decisionSource: 'model',
  };
}

function findMatchingActiveTopic(activeTopics: PendingCareTopic[], decision: Pick<CompanionshipCareTopicDecision, 'topicId' | 'topicText'>) {
  if (decision.topicId && /^c\d+$/.test(decision.topicId)) return activeTopics[Number(decision.topicId.slice(1))];
  if (decision.topicId) return activeTopics.find(topic => topic.id === decision.topicId);
  return activeTopics.find(topic => topic.text === decision.topicText);
}

export function buildCompanionshipCareTopicEventsFromDecision(params: {
  chat: GroupChat;
  character: AICharacter;
  message: Message;
  decision: CompanionshipCareTopicDecision;
  activeTopics: PendingCareTopic[];
  recentMessages?: Message[];
}): RuntimeEventV2[] {
  if (params.decision.action === 'opened') {
    const existing = findMatchingActiveTopic(params.activeTopics, params.decision);
    if (params.decision.topicId && !existing) return [];
    const ongoing = params.decision.ongoing || existing?.ongoing;
    // A report of progress can update the plan without withdrawing a
    // previous boundary. Reopening questions needs its own quoted invitation.
    const reopening = existing?.feedback === 'space' && params.decision.feedback === 'welcome';
    const feedback = reopening && !params.decision.welcomeQuote ? 'space' : params.decision.feedback || existing?.feedback;
    const previous = answeringCare(params.recentMessages || [], params.message, params.character.id);
    const reaction = previous && previous.topicId === existing?.id && previous.openedAt === existing.updatedAt
      ? params.decision.reaction : undefined;
    const reception = reaction ? Math.max(-2, Math.min(2, (existing?.reception || 0) + (reaction === 'engaged' ? 1 : -1))) : existing?.reception;
    const dueAt = params.decision.dueAt ?? (existing?.dueAt && existing.dueAt > params.message.timestamp
      && (params.decision.feedback || reaction) ? existing.dueAt : undefined);
    const topicId = existing?.id || topicIdFor(params.character.id, params.decision.topicText);
    if (existing ? existing.text === params.decision.topicText && existing.dueAt === dueAt && existing.feedback === feedback && existing.ongoing === ongoing && existing.reception === reception
      : params.activeTopics.some(topic => topic.id === topicId)) return [];
    return [createCareTopicRuntimeEvent({
      chat: params.chat,
      character: params.character,
      message: params.message,
      summary: `${params.character.name} 记录了一个需要后续关心的用户事项`,
      payload: {
        eventType: 'companionship_care_topic',
        characterId: params.character.id,
        userId: USER_ACTOR_ID,
        topicId,
        topicText: params.decision.topicText,
        action: 'opened',
        urgency: params.decision.urgency,
        reason: params.decision.reason,
        evidence: params.decision.evidence,
        sourceMessageIds: params.message.id ? [params.message.id] : [],
        dueAt, ongoing, feedback, reception,
        confidence: params.decision.confidence,
        decisionSource: params.decision.decisionSource,
      },
    })];
  }
  const topic = findMatchingActiveTopic(params.activeTopics, params.decision);
  if (!topic) return [];
  return [createCareTopicRuntimeEvent({
    chat: params.chat,
    character: params.character,
    message: params.message,
    summary: params.decision.action === 'blocked'
      ? `${params.character.name} 记录用户关闭了一个关心事项提醒`
      : `${params.character.name} 记录用户完成了一个关心事项`,
    payload: {
      eventType: 'companionship_care_topic',
      characterId: params.character.id,
      userId: USER_ACTOR_ID,
      topicId: topic.id,
      topicText: topic.text,
      action: params.decision.action,
      urgency: topic.urgency,
      reason: params.decision.reason,
      evidence: params.decision.evidence,
      sourceMessageIds: params.message.id ? [params.message.id] : [],
      confidence: params.decision.confidence,
      decisionSource: params.decision.decisionSource,
    },
  })];
}

async function judgeCareTopicWithModel(params: {
  config: APIConfig;
  chat: GroupChat;
  character: AICharacter;
  message: Message;
  activeTopics: PendingCareTopic[];
  recentMessages?: Message[];
}): Promise<CompanionshipCareTopicDecision | null> {
  const recentTranscript = (params.recentMessages || [])
    .filter((item) => !item.isDeleted && !item.metadata?.withdrawal?.withdrawn && item.type !== 'system' && item.type !== 'event')
    .slice(-8)
    .map((item) => `${item.senderName || item.senderId}: ${compactText(item.content, 160)}`)
    .join('\n');
  const systemPrompt = [
    CARE_TIMING,
    '你是亲密陪伴运行时的关心事项裁决器。',
    '任务：只判断“用户这一条新消息”是否应该创建或关闭一个后续关心事项。',
    'opened：用户明确提到自己的计划、重要日期、健康/情绪压力、未完成约定，并且之后适合低压力地关心后续。低压力只约束语气和时机，不代表必须短回复。',
    'closed：用户明确说某个已有事项结束、搞定、好多了、已经完成。',
    'blocked：用户明确永久禁止再问此事。',
    'none：玩笑、比喻、泛泛表达、影视/游戏/别人经历、压力锅/紧张刺激等非用户真实后续事项，或信息不足。',
    '必须保守：拿不准就 none 或 confidence<0.68。',
    '返回 JSON: {"shouldCreate":boolean,"action":"opened|closed|blocked|none","existingTopicId":"可选，关闭已有事项时使用","topicText":"...","urgency":"low|medium|high","ongoing":boolean,"reaction":"engaged|deferred"|null,"feedback":"welcome|space"|null,"followUpLocal":"YYYY-MM-DD HH:mm"|null,"dueInHours":number|null,"confidence":number,"reason":"...","evidence":"..."}',
  ].join('\n');
  const payload = {
    chatName: params.chat.name,
    character: {
      name: params.character.name,
      background: compactText(params.character.background, 480),
      speakingStyle: compactText(params.character.speakingStyle, 240),
    },
    ...careAssessmentContext(params.activeTopics, params.recentMessages || [], params.message, params.character.id),
    recentTranscript,
    userMessage: params.message.content,
  };
  const raw = await generateJsonResponse(params.config, systemPrompt, [{ role: 'user', content: JSON.stringify(payload) }], {
    aiUsage: { type: 'companionship_care', label: '陪伴关怀分析', scope: 'chat', resourceId: params.chat.id },
  });
  return normalizeModelCareDecision(parseCompanionshipDecision(raw), params.message.content, params.message.timestamp || Date.now());
}

function latestCareEvents(chat: GroupChat, characterId: string) {
  const byId = new Map<string, { event: RuntimeEventV2; payload: CompanionshipCareTopicEventPayload }>();
  for (const event of chat.runtimeEventsV2 || []) {
    if (event.kind !== 'artifact' || event.conversationId !== chat.id) continue;
    const payload = carePayloadOf(event);
    if (!payload || payload.characterId !== characterId || (payload.userId || USER_ACTOR_ID) !== USER_ACTOR_ID) continue;
    const previous = byId.get(payload.topicId);
    if (!previous || event.createdAt >= previous.event.createdAt) byId.set(payload.topicId, { event, payload });
  }
  return Array.from(byId.values());
}

function openCareTopics(chat: GroupChat, characterId: string, now: number) {
  return latestCareEvents(chat, characterId).flatMap(({ event, payload }): PendingCareTopic[] => {
    if (payload.action !== 'opened' || event.createdAt > now) return [];
    const stale = payload.ongoing ? now - (payload.dueAt || event.createdAt) > 180 * 86_400_000
      : typeof payload.dueAt === 'number' && now - payload.dueAt > (payload.urgency === 'high' ? 7 : 14) * 86_400_000;
    return [{
      id: payload.topicId, text: compactText(payload.topicText, 140), source: 'runtime_event',
      ongoing: payload.ongoing, feedback: payload.feedback, reception: payload.reception,
      urgency: payload.urgency, dueAt: payload.dueAt, status: stale ? 'stale' : 'active',
      restraintReason: stale ? 'care topic is past its useful follow-up window' : undefined,
      evidence: payload.evidence || event.summary,
      sourceMessageIds: [...new Set([...(Array.isArray(payload.sourceMessageIds) ? payload.sourceMessageIds : []),
        ...(event.evidenceMessageIds || [])].filter(id => typeof id === 'string' && id.trim()))].slice(0, 8),
      updatedAt: event.createdAt,
    }];
  });
}

export function readActiveCompanionshipCareTopicsFromEvents(chat: GroupChat, characterId: string, now = Date.now()) {
  const topics = openCareTopics(chat, characterId, now);
  const recent = topics.filter(topic => topic.status === 'active')
    .sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 4);
  // The assessment must be able to close every topic the reply can ask about.
  return [...new Set([...recent, ...dueCareTopics(topics, now), ...ongoingTopics(topics)])];
}

function ongoingTopics(topics: PendingCareTopic[]) {
  return topics.filter(t => t.ongoing && t.status === 'active').sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 3);
}

export function readChatCareTopics(chat: GroupChat, characterId: string, now: number) {
  const topics = openCareTopics(chat, characterId, now);
  return [...new Set([...dueCareTopics(topics, now), ...ongoingTopics(topics)])];
}

export function readSuppressedCompanionshipCareTopicTextsFromEvents(chat: GroupChat, characterId: string): string[] {
  return latestCareEvents(chat, characterId).filter(({ payload }) => payload.action !== 'opened')
    .map(({ payload }) => compactText(payload.topicText, 140)).filter(Boolean);
}

export function readDueCompanionshipCareTopicsFromEvents(chat: GroupChat, characterId: string, now = Date.now()) {
  return dueCareTopics(openCareTopics(chat, characterId, now), now);
}

function dueCareTopics(topics: PendingCareTopic[], now: number) {
  return topics.filter(topic => topic.status === 'active' && isCareWindow(topic, now))
    .sort((a, b) => Number(a.dueAt) - Number(b.dueAt)).slice(0, 4);
}

export function readStaleCompanionshipCareTopicsFromEvents(chat: GroupChat, characterId: string, now = Date.now()) {
  return openCareTopics(chat, characterId, now).filter(topic => topic.status === 'stale')
    .sort((a, b) => Number(a.dueAt) - Number(b.dueAt)).slice(0, 4);
}

export function buildCompanionshipCareTopicEventsFromDirectUserMessage(params: {
  chat: GroupChat;
  character: AICharacter;
  message: Message;
  now?: number;
}): RuntimeEventV2[] {
  void params;
  return [];
}

export async function resolveCompanionshipCareTopicEventsFromDirectUserMessage(params: {
  chat: GroupChat;
  character: AICharacter;
  message: Message;
  textApiConfig?: APIConfig | null;
  recentMessages?: Message[];
  now?: number;
}): Promise<RuntimeEventV2[]> {
  if (!isDirectUserMessage(params.chat, params.message)) return [];
  const now = params.now || params.message.timestamp || Date.now();
  const activeTopics = readActiveCompanionshipCareTopicsFromEvents(params.chat, params.character.id, now);
  if (params.textApiConfig) {
    try {
      const decision = await judgeCareTopicWithModel({
        config: params.textApiConfig,
        chat: params.chat,
        character: params.character,
        message: params.message,
        activeTopics,
        recentMessages: params.recentMessages,
      });
      if (!decision) return [];
      return buildCompanionshipCareTopicEventsFromDecision({
        chat: params.chat,
        character: params.character,
        message: params.message,
        decision,
        activeTopics, recentMessages: params.recentMessages,
      });
    } catch (error) {
      reportRecoverableWarning({
        location: 'companionship:care-topic-model',
        error,
        message: '关心事项模型裁决失败，已跳过本轮关心事项写入。',
        extra: {
          chatId: params.chat.id,
          characterId: params.character.id,
          messageId: params.message.id,
          messagePreview: compactText(params.message.content, 80),
        },
      });
      return [];
    }
  }
  return [];
}
