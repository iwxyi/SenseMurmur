import { measureModel, observed, replyTrace } from './replyDiagnostics';
import { echoFeedback, mayGiveReplyFeedback, possibleEcho, replyFeedback } from './pairReplyStyle';
import { buildCompanionshipRitualEventsFromDecision, normalizeModelRitualDecision } from './directCompanionshipRitual';
import { getCompanionshipRuntimeConfig } from './companionshipRuntimeConfig';
import { careAssessmentContext, CARE_TIMING } from './careFollowUp';
import { RECALL_ASSESSMENT } from './recallOpportunity';
import { getWorkspaceSignal } from './workspaceLifecycle';
import { rememberRecallHold } from './recentRecallHold';
import type { AICharacter } from '../types/character';
import type { GroupChat } from '../types/chat';
import type { CompanionshipAddressingEventPayload, CompanionshipAttachmentProfileEventPayload, CompanionshipIntimateConflictEventPayload, CompanionshipPromiseEventPayload, CompanionshipRelationshipAssessmentEventPayload, CompanionshipSharedAnchorEventPayload, CompanionshipSharedPhraseEventPayload, CompanionshipSharedSecretEventPayload, CompanionshipStyle, IntimateConflictKind, PendingPromise, SharedMemoryAnchor, SharedPhrase, SharedSecret, UserAttachmentProfile, UserProfileMemoryEventItem, UserProfileMemoryKind } from '../types/companionship';
import type { Message } from '../types/message';
import type { RuntimeEventV2 } from '../types/runtimeEvent';
import type { APIConfig } from '../types/settings';
import { generateJsonResponse } from './aiClient';
import {
  buildCompanionshipCareTopicEventsFromDecision,
  readActiveCompanionshipCareTopicsFromEvents,
  normalizeModelCareDecision,
  parseCompanionshipDecision,
  type CompanionshipCareTopicDecision,
} from './directCompanionshipCare';
import {
  buildCompanionshipPhaseEventFromDecision,
  type CompanionshipPhaseDecision,
} from './directCompanionshipPhase';
import {
  createUserProfileMemoryEvent,
} from './directUserProfileMemory';
import { reportRecoverableWarning } from './diagnostics';

const USER_ACTOR_ID = 'user';
const MEMORY_KINDS: UserProfileMemoryKind[] = [
  'display_name',
  'address_preference',
  'schedule_hint',
  'pressure_source',
  'preference',
  'dislike',
  'boundary',
  'important_date',
  'recent_plan',
  'emotional_pattern',
];
const PHASES: CompanionshipPhaseDecision['phase'][] = ['stranger', 'curious', 'fond', 'ambiguous', 'confessing', 'confirmed', 'passionate', 'deep', 'cooling', 'crisis', 'reconciling'];
const STYLES: CompanionshipStyle[] = ['romantic', 'ambiguous', 'friend', 'family', 'mentor', 'custom'];
const SHARED_PHRASE_KINDS: SharedPhrase['kind'][] = ['pet_name', 'inside_joke', 'promise_line', 'comfort_line', 'confession_line', 'secret_code', 'other'];
const SHARED_PHRASE_VISIBILITIES: SharedPhrase['visibility'][] = ['private', 'between_actors', 'public_hint'];
const SHARED_ANCHOR_KINDS: SharedMemoryAnchor['kind'][] = ['first_time', 'confession', 'conflict', 'repair', 'inside_joke', 'shared_secret', 'promise', 'milestone'];
const SHARED_SECRET_CONSEQUENCES: NonNullable<SharedSecret['consequenceKind']>[] = ['none', 'misunderstanding', 'accidental_leak', 'intentional_breach', 'protective_confession', 'voluntary_confession'];
const INTIMATE_CONFLICT_KINDS: IntimateConflictKind[] = ['cold_war', 'silent_treatment', 'testing', 'accusation', 'withdrawal', 'vulnerability_burst', 'repair_attempt', 'reconciliation'];
const ATTACHMENT_STYLES: UserAttachmentProfile['inferredStyle'][] = ['secure', 'anxious', 'avoidant', 'disorganized'];
const PROMISE_KINDS: PendingPromise['kind'][] = ['shared_activity', 'user_followup', 'emotional_commitment', 'boundary_agreement', 'repair_agreement', 'ritual', 'other'];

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

function normalizeConfidence(value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value > 1 ? value / 100 : value));
}

function isDirectUserMessage(chat: GroupChat, message: Message) {
  return chat.type === 'direct' && !message.isDeleted && !message.metadata?.withdrawal?.withdrawn && (message.senderId === USER_ACTOR_ID || message.type === 'user' || message.type === 'god');
}

function isPhase(value: unknown): value is CompanionshipPhaseDecision['phase'] {
  return typeof value === 'string' && PHASES.includes(value as CompanionshipPhaseDecision['phase']);
}

function isStyle(value: unknown): value is CompanionshipStyle {
  return typeof value === 'string' && STYLES.includes(value as CompanionshipStyle);
}


function isMemoryKind(value: unknown): value is UserProfileMemoryKind {
  return typeof value === 'string' && MEMORY_KINDS.includes(value as UserProfileMemoryKind);
}

function isSharedPhraseKind(value: unknown): value is SharedPhrase['kind'] {
  return typeof value === 'string' && SHARED_PHRASE_KINDS.includes(value as SharedPhrase['kind']);
}

function isSharedPhraseVisibility(value: unknown): value is SharedPhrase['visibility'] {
  return typeof value === 'string' && SHARED_PHRASE_VISIBILITIES.includes(value as SharedPhrase['visibility']);
}

function isSharedAnchorKind(value: unknown): value is SharedMemoryAnchor['kind'] {
  return typeof value === 'string' && SHARED_ANCHOR_KINDS.includes(value as SharedMemoryAnchor['kind']);
}

function isSharedSecretConsequence(value: unknown): value is NonNullable<SharedSecret['consequenceKind']> {
  return typeof value === 'string' && SHARED_SECRET_CONSEQUENCES.includes(value as NonNullable<SharedSecret['consequenceKind']>);
}

function isIntimateConflictKind(value: unknown): value is IntimateConflictKind {
  return typeof value === 'string' && INTIMATE_CONFLICT_KINDS.includes(value as IntimateConflictKind);
}

function isAttachmentStyle(value: unknown): value is UserAttachmentProfile['inferredStyle'] {
  return typeof value === 'string' && ATTACHMENT_STYLES.includes(value as UserAttachmentProfile['inferredStyle']);
}

function isPromiseKind(value: unknown): value is PendingPromise['kind'] {
  return typeof value === 'string' && PROMISE_KINDS.includes(value as PendingPromise['kind']);
}

function buildRecentTranscript(messages: Message[], marked?: Message) {
  return messages
    .filter((item) => !item.isDeleted && !item.metadata?.withdrawal?.withdrawn && item.type !== 'system' && item.type !== 'event')
    .slice(-8)
    .map((item) => `${item === marked ? "★" : ""}${item.senderName || item.senderId}: ${compactText(item.content, 160)}`)
    .join('\n');
}

function normalizePhase(raw: unknown, userContent: string): CompanionshipPhaseDecision | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (value.shouldCreate !== true || !isPhase(value.phase)) return null;
  const confidence = normalizeConfidence(value.confidence);
  if (confidence < 0.7) return null;
  const evidence = Array.isArray(value.evidence)
    ? value.evidence.filter((item): item is string => typeof item === 'string' && Boolean(item.trim())).map((item) => compactText(item, 120)).slice(0, 3)
    : [];
  return {
    phase: value.phase,
    style: isStyle(value.style) ? value.style : undefined,
    reason: compactText(typeof value.reason === 'string' ? value.reason : '模型判断用户明确表达了关系阶段变化。', 160),
    confidence,
    evidence: evidence.length ? evidence : [compactText(userContent, 120)],
    decisionSource: 'model',
  };
}

function normalizeCare(raw: unknown, userContent: string, createdAt: number): CompanionshipCareTopicDecision[] {
  const source = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : [];
  return source
    .map(item => normalizeModelCareDecision(item, userContent, createdAt))
    .filter((item): item is CompanionshipCareTopicDecision => Boolean(item))
    .slice(0, 3);
}

function normalizeProfileItems(raw: unknown, userContent: string): UserProfileMemoryEventItem[] {
  const value = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null;
  if (!value || value.shouldCreate !== true || !Array.isArray(value.items)) return [];
  return value.items
    .map((item): UserProfileMemoryEventItem | null => {
      if (!item || typeof item !== 'object') return null;
      const entry = item as Record<string, unknown>;
      if (!isMemoryKind(entry.kind)) return null;
      const confidence = normalizeConfidence(entry.confidence);
      if (confidence < 0.7) return null;
      const text = compactText(typeof entry.text === 'string' ? entry.text : '', 140);
      if (!text) return null;
      return {
        kind: entry.kind,
        text,
        evidence: compactText(typeof entry.evidence === 'string' ? entry.evidence : userContent, 140),
        confidence,
        sensitive: entry.sensitive === true,
      };
    })
    .filter((item): item is UserProfileMemoryEventItem => Boolean(item))
    .slice(0, 4);
}

type SharedPhraseDecision = {
  action: 'upsert' | 'reused' | 'suppressed';
  text: string;
  kind: SharedPhrase['kind'];
  visibility: SharedPhrase['visibility'];
  firstSaidBy?: string;
  reason: string;
  evidence: string;
  emotionalWeight: number;
  reuseCount: number;
  confidence: number;
  decisionSource: 'model' | 'local_fallback';
};

type SharedAnchorDecision = {
  kind: SharedMemoryAnchor['kind'];
  title: string;
  text: string;
  salience: number;
  reason: string;
  evidence: string;
  confidence: number;
  decisionSource: 'model';
};

type SharedSecretDecision = {
  privateText: string;
  publicMask: string;
  consequenceKind: NonNullable<SharedSecret['consequenceKind']>;
  emotionalWeight: number;
  reason: string;
  evidence: string;
  confidence: number;
  decisionSource: 'model';
};

type IntimateConflictDecision = {
  action: CompanionshipIntimateConflictEventPayload['action'];
  kind: IntimateConflictKind;
  severity: number;
  repairReadiness: number;
  summary: string;
  evidence: string[];
  confidence: number;
  decisionSource: 'model' | 'local_fallback';
};

type AttachmentProfileDecision = {
  inferredStyle: UserAttachmentProfile['inferredStyle'];
  confidence: number;
  evidence: string[];
  adaptations: string[];
  reason: string;
  decisionSource: 'model';
};

type AddressingDecision = {
  action: Extract<CompanionshipAddressingEventPayload['action'], 'set_current' | 'set_private' | 'set_public' | 'forbid' | 'unforbid' | 'revoke'>;
  currentAddress?: string;
  privateAddress?: string;
  publicAddress?: string;
  forbiddenAddresses?: string[];
  reason: string;
  evidence: string;
  confidence: number;
  decisionSource: 'model';
};

type PromiseDecision = {
  action: CompanionshipPromiseEventPayload['action'];
  promiseText: string;
  promiseKind: PendingPromise['kind'];
  relationshipEffects?: CompanionshipPromiseEventPayload['relationshipEffects'];
  dueAt?: number;
  reason: string;
  evidence: string;
  confidence: number;
  decisionSource: 'model';
};

type RelationshipAssessmentDecision = {
  delta: CompanionshipRelationshipAssessmentEventPayload['delta'];
  labels: string[];
  stance: string;
  reason: string;
  evidence: string[];
  confidence: number;
};

function cleanAddressValue(value: unknown) {
  if (typeof value !== 'string') return '';
  const normalized = value.replace(/[“”"']/g, '').replace(/\s+/g, '').trim();
  if (!normalized || normalized.length > 12) return '';
  if (/(用户|我|自己|你自己|随便|不知道|都行)/.test(normalized)) return '';
  return normalized;
}

function cleanAddressList(value: unknown) {
  if (!Array.isArray(value)) return [];
  return Array.from(new Set(value.map(cleanAddressValue).filter(Boolean))).slice(0, 8);
}

function normalizeSharedPhraseDecisions(raw: unknown, userContent: string): SharedPhraseDecision[] {
  const source = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : [];
  return source
    .map((item): SharedPhraseDecision | null => {
      if (!item || typeof item !== 'object') return null;
      const value = item as Record<string, unknown>;
      if (value.shouldCreate !== true) return null;
      const action = value.action;
      if (action !== 'upsert' && action !== 'reused' && action !== 'suppressed') return null;
      const confidence = normalizeConfidence(value.confidence);
      if (confidence < 0.72) return null;
      const text = compactText(typeof value.text === 'string' ? value.text : '', 80);
      if (!text) return null;
      return {
        action,
        text,
        kind: isSharedPhraseKind(value.kind) ? value.kind : 'other',
        visibility: isSharedPhraseVisibility(value.visibility) ? value.visibility : 'between_actors',
        firstSaidBy: typeof value.firstSaidBy === 'string' && value.firstSaidBy.trim() ? value.firstSaidBy.trim() : undefined,
        reason: compactText(typeof value.reason === 'string' ? value.reason : '模型判断用户消息形成了共同话语事件。', 160),
        evidence: compactText(typeof value.evidence === 'string' ? value.evidence : userContent, 160),
        emotionalWeight: Math.max(0, Math.min(100, Math.round(typeof value.emotionalWeight === 'number' && Number.isFinite(value.emotionalWeight) ? value.emotionalWeight : 64))),
        reuseCount: Math.max(1, Math.min(50, Math.round(typeof value.reuseCount === 'number' && Number.isFinite(value.reuseCount) ? value.reuseCount : 1))),
        confidence,
        decisionSource: 'model',
      };
    })
    .filter((item): item is SharedPhraseDecision => Boolean(item))
    .slice(0, 3);
}

function normalizeSharedAnchorDecisions(raw: unknown, userContent: string): SharedAnchorDecision[] {
  const source = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : [];
  return source
    .map((item): SharedAnchorDecision | null => {
      if (!item || typeof item !== 'object') return null;
      const value = item as Record<string, unknown>;
      if (value.shouldCreate !== true || !isSharedAnchorKind(value.kind)) return null;
      const confidence = normalizeConfidence(value.confidence);
      if (confidence < 0.76) return null;
      const title = compactText(typeof value.title === 'string' ? value.title : '', 60);
      const text = compactText(typeof value.text === 'string' ? value.text : '', 180);
      if (!title || !text) return null;
      const salience = typeof value.salience === 'number' && Number.isFinite(value.salience)
        ? Math.max(0, Math.min(100, Math.round(value.salience)))
        : value.kind === 'milestone' || value.kind === 'confession' || value.kind === 'shared_secret' ? 78 : 64;
      return {
        kind: value.kind,
        title,
        text,
        salience,
        reason: compactText(typeof value.reason === 'string' ? value.reason : '模型判断用户明确标记了两人共同记忆锚点。', 160),
        evidence: compactText(typeof value.evidence === 'string' ? value.evidence : userContent, 160),
        confidence,
        decisionSource: 'model',
      };
    })
    .filter((item): item is SharedAnchorDecision => Boolean(item))
    .slice(0, 3);
}

function normalizeSharedSecretDecisions(raw: unknown, userContent: string): SharedSecretDecision[] {
  const source = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : [];
  return source
    .map((item): SharedSecretDecision | null => {
      if (!item || typeof item !== 'object') return null;
      const value = item as Record<string, unknown>;
      if (value.shouldCreate !== true) return null;
      const confidence = normalizeConfidence(value.confidence);
      if (confidence < 0.78) return null;
      const privateText = compactText(typeof value.privateText === 'string' ? value.privateText : '', 180);
      const publicMask = compactText(typeof value.publicMask === 'string' ? value.publicMask : '', 100);
      if (!privateText || !publicMask) return null;
      return {
        privateText,
        publicMask,
        consequenceKind: isSharedSecretConsequence(value.consequenceKind) ? value.consequenceKind : 'none',
        emotionalWeight: Math.max(0, Math.min(100, Math.round(typeof value.emotionalWeight === 'number' && Number.isFinite(value.emotionalWeight) ? value.emotionalWeight : 72))),
        reason: compactText(typeof value.reason === 'string' ? value.reason : '模型判断用户明确把这件事设为两人小秘密。', 160),
        evidence: compactText(typeof value.evidence === 'string' ? value.evidence : userContent, 160),
        confidence,
        decisionSource: 'model',
      };
    })
    .filter((item): item is SharedSecretDecision => Boolean(item))
    .slice(0, 2);
}

function createSharedAnchorRuntimeEvent(params: {
  chat: GroupChat;
  character: AICharacter;
  message: Message;
  decision: SharedAnchorDecision;
}): RuntimeEventV2 {
  const createdAt = params.message.timestamp || Date.now();
  const anchorSeed = stableEventSeed([params.character.id, params.decision.kind, params.decision.title.replace(/\s+/g, ''), params.decision.text.replace(/\s+/g, '')]);
  const anchorId = `anchor-${params.character.id}-${anchorSeed}`;
  const payload: CompanionshipSharedAnchorEventPayload = {
    eventType: 'companionship_shared_anchor',
    characterId: params.character.id,
    userId: USER_ACTOR_ID,
    anchorId,
    action: 'upsert',
    kind: params.decision.kind,
    participantIds: [params.character.id, USER_ACTOR_ID],
    title: params.decision.title,
    text: params.decision.text,
    salience: params.decision.salience,
    confidence: params.decision.confidence,
    evidence: params.decision.evidence,
    sourceMessageIds: [params.message.id],
    reason: params.decision.reason,
    decisionSource: params.decision.decisionSource,
  };
  return {
    id: `evt-companionship-anchor-${params.message.id}-${anchorSeed}`,
    conversationId: params.chat.id,
    kind: 'artifact',
    createdAt,
    actorIds: [USER_ACTOR_ID],
    targetIds: [params.character.id],
    evidenceMessageIds: [params.message.id],
    summary: `${params.character.name} 记录了一个共同记忆锚点`,
    channelId: 'pair-private',
    eventClass: 'artifact',
    visibility: 'pair_private',
    visibleToIds: [USER_ACTOR_ID, params.character.id],
    payload: payload as unknown as Record<string, unknown>,
  };
}

function createSharedSecretRuntimeEvent(params: {
  chat: GroupChat;
  character: AICharacter;
  message: Message;
  decision: SharedSecretDecision;
}): RuntimeEventV2 {
  const createdAt = params.message.timestamp || Date.now();
  const secretSeed = stableEventSeed([params.character.id, params.decision.privateText.replace(/\s+/g, '')]);
  const secretId = `secret-${params.character.id}-${secretSeed}`;
  const payload: CompanionshipSharedSecretEventPayload = {
    eventType: 'companionship_shared_secret',
    characterId: params.character.id,
    userId: USER_ACTOR_ID,
    secretId,
    action: 'recorded',
    consequenceKind: params.decision.consequenceKind,
    participantIds: [params.character.id, USER_ACTOR_ID],
    privateText: params.decision.privateText,
    publicMask: params.decision.publicMask,
    reason: params.decision.reason,
    evidence: params.decision.evidence,
    sourceMessageIds: [params.message.id],
    emotionalWeight: params.decision.emotionalWeight,
    confidence: params.decision.confidence,
    decisionSource: params.decision.decisionSource,
  };
  return {
    id: `evt-companionship-secret-${params.message.id}-${secretSeed}`,
    conversationId: params.chat.id,
    kind: 'artifact',
    createdAt,
    actorIds: [USER_ACTOR_ID],
    targetIds: [params.character.id],
    evidenceMessageIds: [params.message.id],
    summary: `${params.character.name} 记录了一个小秘密`,
    channelId: 'pair-private',
    eventClass: 'artifact',
    visibility: 'pair_private',
    visibleToIds: [USER_ACTOR_ID, params.character.id],
    payload: payload as unknown as Record<string, unknown>,
  };
}

function normalizeIntimateConflict(raw: unknown, userContent: string): IntimateConflictDecision | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (value.shouldCreate !== true) return null;
  const action = value.action;
  if (action !== 'opened' && action !== 'updated' && action !== 'repair_attempted' && action !== 'resolved' && action !== 'reopened' && action !== 'dismissed') return null;
  if (!isIntimateConflictKind(value.kind)) return null;
  const confidence = normalizeConfidence(value.confidence);
  if (confidence < 0.72) return null;
  const evidence = Array.isArray(value.evidence)
    ? value.evidence.filter((item): item is string => typeof item === 'string' && Boolean(item.trim())).map((item) => compactText(item, 120)).slice(0, 4)
    : [];
  const severity = typeof value.severity === 'number' && Number.isFinite(value.severity)
    ? Math.max(0, Math.min(100, Math.round(value.severity)))
    : action === 'resolved' ? 18 : action === 'repair_attempted' ? 36 : 56;
  const repairReadiness = typeof value.repairReadiness === 'number' && Number.isFinite(value.repairReadiness)
    ? Math.max(0, Math.min(100, Math.round(value.repairReadiness)))
    : action === 'resolved' ? 82 : action === 'repair_attempted' ? 58 : value.kind === 'reconciliation' ? 72 : 24;
  return {
    action,
    kind: value.kind,
    severity,
    repairReadiness,
    summary: compactText(typeof value.summary === 'string' ? value.summary : '模型判断用户消息形成了亲密冲突或修复事件。', 160),
    evidence: evidence.length ? evidence : [compactText(userContent, 120)],
    confidence,
    decisionSource: 'model',
  };
}

function normalizeAttachmentProfile(raw: unknown, userContent: string): AttachmentProfileDecision | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (value.shouldCreate !== true || !isAttachmentStyle(value.inferredStyle)) return null;
  const confidence = normalizeConfidence(value.confidence);
  if (confidence < 0.74) return null;
  const evidence = Array.isArray(value.evidence)
    ? value.evidence.filter((item): item is string => typeof item === 'string' && Boolean(item.trim())).map((item) => compactText(item, 120)).slice(0, 4)
    : [];
  const adaptations = Array.isArray(value.adaptations)
    ? value.adaptations.filter((item): item is string => typeof item === 'string' && Boolean(item.trim())).map((item) => compactText(item, 120)).slice(0, 4)
    : [];
  return {
    inferredStyle: value.inferredStyle,
    confidence,
    evidence: evidence.length ? evidence : [compactText(userContent, 120)],
    adaptations,
    reason: compactText(typeof value.reason === 'string' ? value.reason : '模型判断这条消息提供了互动节奏适配线索。', 160),
    decisionSource: 'model',
  };
}

function normalizeAddressing(raw: unknown, userContent: string): AddressingDecision | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (value.shouldCreate !== true) return null;
  const action = value.action;
  if (action !== 'set_current' && action !== 'set_private' && action !== 'set_public' && action !== 'forbid' && action !== 'unforbid' && action !== 'revoke') return null;
  const confidence = normalizeConfidence(value.confidence);
  if (confidence < 0.76) return null;
  const currentAddress = cleanAddressValue(value.currentAddress);
  const privateAddress = cleanAddressValue(value.privateAddress);
  const publicAddress = cleanAddressValue(value.publicAddress);
  const forbiddenAddresses = cleanAddressList(value.forbiddenAddresses);
  const hasAddressPayload = Boolean(currentAddress || privateAddress || publicAddress || forbiddenAddresses.length);
  if (action !== 'revoke' && !hasAddressPayload) return null;
  return {
    action,
    currentAddress: currentAddress || undefined,
    privateAddress: privateAddress || undefined,
    publicAddress: publicAddress || undefined,
    forbiddenAddresses: forbiddenAddresses.length ? forbiddenAddresses : undefined,
    reason: compactText(typeof value.reason === 'string' ? value.reason : '模型判断用户明确表达了称呼偏好。', 160),
    evidence: compactText(typeof value.evidence === 'string' ? value.evidence : userContent, 160),
    confidence,
    decisionSource: 'model',
  };
}

function normalizePromiseEffects(raw: unknown): CompanionshipPromiseEventPayload['relationshipEffects'] {
  if (raw == null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid promise relationshipEffects: expected an object');
  const value = raw as Record<string, unknown>;
  const effects: NonNullable<CompanionshipPromiseEventPayload['relationshipEffects']> = {};
  for (const outcome of ['fulfilled', 'missed'] as const) {
    const input = value[outcome];
    if (input == null) continue;
    if (typeof input !== 'object' || Array.isArray(input)) throw new Error(`Invalid promise relationshipEffects.${outcome}: expected an object`);
    const effect: NonNullable<typeof effects.fulfilled> = {};
    for (const [axis, delta] of Object.entries(input)) {
      if (axis !== 'attraction' && axis !== 'intimacy' && axis !== 'attachment' && axis !== 'longing' && axis !== 'exclusivity' && axis !== 'security') {
        throw new Error(`Invalid promise relationshipEffects.${outcome} axis: ${axis}`);
      }
      if (typeof delta !== 'number' || !Number.isFinite(delta) || Math.abs(delta) > 100) {
        throw new Error(`Invalid promise relationshipEffects.${outcome}.${axis}: expected a finite delta between -100 and 100`);
      }
      effect[axis] = delta;
    }
    effects[outcome] = effect;
  }
  return effects;
}

function normalizePromiseDecisions(raw: unknown, userContent: string, createdAt: number): PromiseDecision[] {
  const source = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : [];
  return source
    .map((item): PromiseDecision | null => {
      if (!item || typeof item !== 'object') return null;
      const value = item as Record<string, unknown>;
      if (value.shouldCreate !== true) return null;
      const action = value.action;
      if (action !== 'opened' && action !== 'fulfilled' && action !== 'blocked' && action !== 'stale' && action !== 'revoked') return null;
      const confidence = normalizeConfidence(value.confidence);
      if (confidence < 0.72) return null;
      const promiseText = compactText(typeof value.promiseText === 'string' ? value.promiseText : '', 140);
      if (!promiseText) return null;
      const dueInHours = typeof value.dueInHours === 'number' && Number.isFinite(value.dueInHours)
        ? Math.max(1, Math.min(24 * 365, value.dueInHours))
        : null;
      return {
        action,
        promiseText,
        promiseKind: isPromiseKind(value.promiseKind) ? value.promiseKind : 'other',
        relationshipEffects: normalizePromiseEffects(value.relationshipEffects),
        dueAt: action === 'opened' && dueInHours ? createdAt + dueInHours * 60 * 60_000 : undefined,
        reason: compactText(typeof value.reason === 'string' ? value.reason : '模型判断用户消息形成了未完成约定事件。', 160),
        evidence: compactText(typeof value.evidence === 'string' ? value.evidence : userContent, 160),
        confidence,
        decisionSource: 'model',
      };
    })
    .filter((item): item is PromiseDecision => Boolean(item))
    .slice(0, 3);
}

function normalizeRelationshipAssessment(raw: unknown, userContent: string): RelationshipAssessmentDecision | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (value.shouldCreate !== true) return null;
  const confidence = normalizeConfidence(value.confidence);
  if (confidence < 0.72) return null;
  const rawDelta = value.delta && typeof value.delta === 'object' ? value.delta as Record<string, unknown> : {};
  const delta = {
    warmth: Math.max(-8, Math.min(8, Number(rawDelta.warmth || 0))),
    competence: Math.max(-8, Math.min(8, Number(rawDelta.competence || 0))),
    trust: Math.max(-8, Math.min(8, Number(rawDelta.trust || 0))),
    threat: Math.max(-8, Math.min(8, Number(rawDelta.threat || 0))),
  };
  if (!Object.values(delta).some((item) => item !== 0)) return null;
  const evidence = Array.isArray(value.evidence)
    ? value.evidence.filter((item): item is string => typeof item === 'string' && Boolean(item.trim())).map((item) => compactText(item, 120)).slice(0, 4)
    : [];
  return {
    delta,
    labels: Array.isArray(value.labels) ? value.labels.filter((item): item is string => typeof item === 'string' && Boolean(item.trim())).slice(0, 5) : [],
    stance: compactText(typeof value.stance === 'string' ? value.stance : '模型未提供额外关系立场。', 120),
    reason: compactText(typeof value.reason === 'string' ? value.reason : '模型判断这条消息改变了关系状态。', 160),
    evidence: evidence.length ? evidence : [compactText(userContent, 120)],
    confidence,
  };
}

function createRelationshipAssessmentRuntimeEvent(params: { chat: GroupChat; character: AICharacter; message: Message; decision: RelationshipAssessmentDecision }): RuntimeEventV2 {
  const payload: CompanionshipRelationshipAssessmentEventPayload = {
    eventType: 'companionship_relationship_assessment',
    characterId: params.character.id,
    userId: USER_ACTOR_ID,
    participantIds: [params.character.id, USER_ACTOR_ID],
    delta: params.decision.delta,
    labels: params.decision.labels,
    stance: params.decision.stance,
    evidence: params.decision.evidence,
    reason: params.decision.reason,
    confidence: params.decision.confidence,
    sourceMessageIds: [params.message.id],
    decisionSource: 'model',
  };
  return {
    id: `evt-companionship-relationship-${params.message.id}`,
    conversationId: params.chat.id,
    kind: 'relationship_delta',
    createdAt: params.message.timestamp || Date.now(),
    actorIds: [params.character.id],
    targetIds: [USER_ACTOR_ID],
    evidenceMessageIds: [params.message.id],
    summary: params.decision.reason,
    channelId: 'pair-private',
    eventClass: 'action',
    visibility: 'pair_private',
    visibleToIds: [USER_ACTOR_ID, params.character.id],
    payload: payload as unknown as Record<string, unknown>,
  };
}

function createSharedPhraseRuntimeEvent(params: {
  chat: GroupChat;
  character: AICharacter;
  message: Message;
  decision: SharedPhraseDecision;
}): RuntimeEventV2 {
  const createdAt = params.message.timestamp || Date.now();
  const phraseSeed = stableEventSeed([params.character.id, params.decision.kind, params.decision.text.replace(/\s+/g, '')]);
  const phraseId = `phrase-${params.character.id}-${phraseSeed}`;
  const payload: CompanionshipSharedPhraseEventPayload = {
    eventType: 'companionship_shared_phrase',
    characterId: params.character.id,
    userId: USER_ACTOR_ID,
    phraseId,
    action: params.decision.action,
    text: params.decision.text,
    kind: params.decision.kind,
    participantIds: [params.character.id, USER_ACTOR_ID],
    visibility: params.decision.visibility,
    firstSaidBy: params.decision.firstSaidBy,
    reason: params.decision.reason,
    evidence: params.decision.evidence,
    sourceMessageIds: [params.message.id],
    emotionalWeight: params.decision.emotionalWeight,
    reuseCount: params.decision.reuseCount,
    confidence: params.decision.confidence,
    decisionSource: params.decision.decisionSource,
  };
  return {
    id: `evt_${createdAt}_${stableEventSeed([params.chat.id, payload.eventType, phraseId, payload.action, params.message.id])}`,
    conversationId: params.chat.id,
    kind: 'artifact',
    createdAt,
    actorIds: [USER_ACTOR_ID],
    targetIds: [params.character.id],
    evidenceMessageIds: [params.message.id],
    summary: params.decision.action === 'suppressed'
      ? `${params.character.name} 记录用户不想继续使用一句共同话语`
      : `${params.character.name} 记录了一句共同话语`,
    channelId: 'pair-private',
    eventClass: 'artifact',
    visibility: 'pair_private',
    visibleToIds: [USER_ACTOR_ID, params.character.id],
    payload: payload as unknown as Record<string, unknown>,
  };
}

function buildSharedPhraseEventsFromDecisions(params: {
  chat: GroupChat;
  character: AICharacter;
  message: Message;
  decisions: SharedPhraseDecision[];
}) {
  return params.decisions.map((decision) => createSharedPhraseRuntimeEvent({ ...params, decision }));
}

function createIntimateConflictRuntimeEvent(params: {
  chat: GroupChat;
  character: AICharacter;
  message: Message;
  decision: IntimateConflictDecision;
}): RuntimeEventV2 {
  const createdAt = params.message.timestamp || Date.now();
  const payload: CompanionshipIntimateConflictEventPayload = {
    eventType: 'companionship_intimate_conflict',
    characterId: params.character.id,
    userId: USER_ACTOR_ID,
    action: params.decision.action,
    kind: params.decision.kind,
    severity: params.decision.severity,
    repairReadiness: params.decision.repairReadiness,
    summary: params.decision.summary,
    evidence: params.decision.evidence,
    participantIds: [params.character.id, USER_ACTOR_ID],
    sourceMessageIds: [params.message.id],
    confidence: params.decision.confidence,
    decisionSource: params.decision.decisionSource,
  };
  return {
    id: `evt-companionship-conflict-${params.message.id}`,
    conversationId: params.chat.id,
    kind: 'artifact',
    createdAt,
    actorIds: [USER_ACTOR_ID],
    targetIds: [params.character.id],
    evidenceMessageIds: [params.message.id],
    summary: params.decision.summary,
    channelId: 'pair-private',
    eventClass: 'artifact',
    visibility: 'pair_private',
    visibleToIds: [USER_ACTOR_ID, params.character.id],
    payload: payload as unknown as Record<string, unknown>,
  };
}

function createAttachmentProfileRuntimeEvent(params: {
  chat: GroupChat;
  character: AICharacter;
  message: Message;
  decision: AttachmentProfileDecision;
}): RuntimeEventV2 {
  const createdAt = params.message.timestamp || Date.now();
  const payload: CompanionshipAttachmentProfileEventPayload = {
    eventType: 'companionship_attachment_profile',
    characterId: params.character.id,
    userId: USER_ACTOR_ID,
    action: 'inferred',
    inferredStyle: params.decision.inferredStyle,
    confidence: params.decision.confidence,
    evidence: params.decision.evidence,
    sourceMessageIds: [params.message.id],
    adaptations: params.decision.adaptations,
    reason: params.decision.reason,
    decisionSource: params.decision.decisionSource,
  };
  return {
    id: `evt-companionship-attachment-${params.message.id}`,
    conversationId: params.chat.id,
    kind: 'artifact',
    createdAt,
    actorIds: [USER_ACTOR_ID],
    targetIds: [params.character.id],
    evidenceMessageIds: [params.message.id],
    summary: `${params.character.name} 更新了互动节奏适配线索`,
    channelId: 'pair-private',
    eventClass: 'artifact',
    visibility: 'pair_private',
    visibleToIds: [USER_ACTOR_ID, params.character.id],
    payload: payload as unknown as Record<string, unknown>,
  };
}

function createAddressingRuntimeEvent(params: {
  chat: GroupChat;
  character: AICharacter;
  message: Message;
  decision: AddressingDecision;
}): RuntimeEventV2 {
  const createdAt = params.message.timestamp || Date.now();
  const payload: CompanionshipAddressingEventPayload = {
    eventType: 'companionship_addressing',
    characterId: params.character.id,
    userId: USER_ACTOR_ID,
    action: params.decision.action,
    currentAddress: params.decision.currentAddress,
    privateAddress: params.decision.privateAddress,
    publicAddress: params.decision.publicAddress,
    forbiddenAddresses: params.decision.forbiddenAddresses,
    reason: params.decision.reason,
    evidence: params.decision.evidence,
    sourceMessageIds: [params.message.id],
    initiatedBy: 'user',
    confidence: params.decision.confidence,
    decisionSource: params.decision.decisionSource,
  };
  return {
    id: `evt-companionship-addressing-${params.message.id}`,
    conversationId: params.chat.id,
    kind: 'artifact',
    createdAt,
    actorIds: [USER_ACTOR_ID],
    targetIds: [params.character.id],
    evidenceMessageIds: [params.message.id],
    summary: `${params.character.name} 更新了用户称呼偏好`,
    channelId: 'pair-private',
    eventClass: 'artifact',
    visibility: 'pair_private',
    visibleToIds: [USER_ACTOR_ID, params.character.id],
    payload: payload as unknown as Record<string, unknown>,
  };
}

function createPromiseRuntimeEvent(params: {
  chat: GroupChat;
  character: AICharacter;
  message: Message;
  decision: PromiseDecision;
}): RuntimeEventV2 {
  const createdAt = params.message.timestamp || Date.now();
  const promiseSeed = stableEventSeed([params.character.id, params.decision.promiseKind, params.decision.promiseText.replace(/\s+/g, '')]);
  const promiseId = `promise-${params.character.id}-${promiseSeed}`;
  const payload: CompanionshipPromiseEventPayload = {
    eventType: 'companionship_promise',
    characterId: params.character.id,
    userId: USER_ACTOR_ID,
    promiseId,
    promiseText: params.decision.promiseText,
    action: params.decision.action,
    participantIds: [params.character.id, USER_ACTOR_ID],
    promiseKind: params.decision.promiseKind,
    relationshipEffects: params.decision.relationshipEffects,
    lifecycleEvidence: [params.decision.evidence, params.decision.reason].filter(Boolean),
    reason: params.decision.reason,
    evidence: params.decision.evidence,
    sourceMessageIds: [params.message.id],
    dueAt: params.decision.dueAt,
    confidence: params.decision.confidence,
    decisionSource: params.decision.decisionSource,
  };
  return {
    id: `evt-companionship-promise-${params.message.id}-${promiseSeed}`,
    conversationId: params.chat.id,
    kind: 'artifact',
    createdAt,
    actorIds: [USER_ACTOR_ID],
    targetIds: [params.character.id],
    evidenceMessageIds: [params.message.id],
    summary: params.decision.action === 'opened'
      ? `${params.character.name} 记录了一个未完成约定`
      : `${params.character.name} 更新了一个约定状态`,
    channelId: 'pair-private',
    eventClass: 'artifact',
    visibility: 'pair_private',
    visibleToIds: [USER_ACTOR_ID, params.character.id],
    payload: payload as unknown as Record<string, unknown>,
  };
}

// Share only identical work still running for the same API configuration.
// Completed judgments must never survive a retry, a profile change or a workspace switch.
const pendingAssessments = new WeakMap<APIConfig, {signal: AbortSignal; requests: Map<string, Promise<string>>}>();

async function runModelAssessment(params: {
  config: APIConfig;
  chat: GroupChat;
  character: AICharacter;
  message: Message;
  recentMessages?: Message[];
}) {
  const activeTopics = readActiveCompanionshipCareTopicsFromEvents(params.chat, params.character.id, params.message.timestamp || Date.now());
  const assessStyle = getCompanionshipRuntimeConfig().enableAttachmentAdaptation && mayGiveReplyFeedback(params.message.content);
  const echo = !assessStyle && getCompanionshipRuntimeConfig().enableAttachmentAdaptation
    && params.chat.id === params.message.chatId && params.chat.memberIds.includes(params.character.id)
    && possibleEcho(params.recentMessages || [], params.message, params.character.id);
  const systemPrompt = [
    CARE_TIMING,
    '评估本轮用户新消息，仅输出 JSON。结合角色设定、最近对话及双方回应，不凭单词或动作推断。玩笑、比喻、临时口嗨、假设、剧情、转述及他人经历不建长期事件。',
    '关系变化须有证据。phase 仅双方明确推进、确认、降级或修复。单方提出亲密话题、角色拒绝或设界限不能推断双方意愿、关系升级、共同经历、冲突或依恋。',
    'relationship.delta 仅在角色对用户的判断变化时填写，warmth亲和、trust信任、competence能力、threat威胁，每轴-8到8。礼貌回复、完成任务或角色设边界不自动加分。',
    'careTopics 仅需后续关心的明确计划、重要日期、压力、健康问题、约定或对已有关注的反馈。普通分享只保留在聊天历史。仅分享过去经历不建事项，不推断长期目标。同一条还说了下次安排或关心偏好时，须更新 careTopics。userProfile 只记稳定事实、偏好、边界或计划，不将一次经历推为习惯。addressing 仅明确要求当前角色怎样称呼、禁用、解除或撤回，不从自我介绍推断。',
    'promises 只记双方明确约定及履约变化。有具体证据才附 relationshipEffects={fulfilled:{轴:变化量},missed:{轴:变化量}}，轴 attraction/intimacy/attachment/longing/exclusivity/security，-100到100，通常微调。',
    'sharedAnchors 仅双方重要经历被明确标记。sharedSecrets 须明确私密、坦白、泄露或更新，publicMask 不可泄密。sharedPhrases 仅明确专属话语的创设、复用或拒绝。',
    'intimateConflict 仅用户与本角色间的受伤、冲突、退缩、修复或误判撤回。attachmentProfile 仅明确互动节奏偏好或稳定模式，不能凭一时情绪断定。',
    assessStyle ? '仅对本角色闲聊口吻的明确偏好或肯定反馈，单列 replyStyle={form:"playful|sincere|brief|vivid|plain",evidence:"本轮用户完整原句",confidence:0到1}，勿重复填入 careTopics 或 userProfile。拒绝打趣用 sincere。临时要求、场景限定、单纯笑声不填。' : '',
    RECALL_ASSESSMENT,
    getCompanionshipRuntimeConfig().enableRelationshipRituals
      ? '仅用户本人直接道早晚安、告别入睡时，附 greeting:{"kind":"daily_greeting","shouldCreate":true,"confidence":0.95,"evidence":"用户原话","reason":"简短依据"}。排除转述、玩笑、假设、拒绝及普通时间描述。'
      : '',
    '每个变化的模块（数组逐项）须另带 shouldCreate:true、confidence 数值、reason 简述及 evidence 用户原话（relationship/phase/intimateConflict/attachmentProfile 用字符串数组，userProfile 证据在 items 内）。其余字段：{"holdRecall":boolean,"relationship":{"delta":{"warmth":number,"trust":number,"competence":number,"threat":number},"labels":["关系语义"],"stance":"这一轮的关系立场"},"phase":{"phase":"confessing|confirmed|passionate|deep|cooling|crisis|reconciling|none","style":"romantic|ambiguous|friend|family|mentor|custom|null"},"careTopics":[{"shouldCreate":true,"confidence":number,"evidence":"仅一段本轮用户原话","action":"opened|closed|blocked|none","existingTopicId":"可选","topicText":"...","urgency":"low|medium|high","ongoing":boolean,"reaction":"engaged|deferred"|null,"feedback":"welcome|space"|null,"followUpLocal":"YYYY-MM-DD HH:mm"|null,"dueInHours":number|null}],"userProfile":{"items":[{"kind":"display_name|address_preference|schedule_hint|pressure_source|preference|dislike|boundary|important_date|recent_plan|emotional_pattern","text":"第三人称可记忆事实","evidence":"原文证据","confidence":number,"sensitive":boolean}],"reason":"..."},"addressing":{"action":"set_current|set_private|set_public|forbid|unforbid|revoke|none","currentAddress":"可选","privateAddress":"可选","publicAddress":"可选","forbiddenAddresses":["可选"]},"promises":[{"action":"opened|fulfilled|blocked|stale|revoked|none","promiseText":"约定内容","promiseKind":"shared_activity|user_followup|emotional_commitment|boundary_agreement|repair_agreement|ritual|other","dueInHours":number|null}],"sharedAnchors":[{"kind":"first_time|confession|conflict|repair|inside_joke|shared_secret|promise|milestone","title":"短标题","text":"共同经历内容","salience":number}],"sharedSecrets":[{"privateText":"只允许私域使用的秘密原文","publicMask":"公开场景可用的含糊遮罩","consequenceKind":"none|misunderstanding|accidental_leak|intentional_breach|protective_confession|voluntary_confession","emotionalWeight":number}],"sharedPhrases":[{"action":"upsert|reused|suppressed|none","text":"共同话语原文","kind":"pet_name|inside_joke|promise_line|comfort_line|confession_line|secret_code|other","visibility":"private|between_actors|public_hint","firstSaidBy":"user|character|mutual|null","emotionalWeight":number,"reuseCount":number}],"intimateConflict":{"action":"opened|updated|repair_attempted|resolved|reopened|dismissed|none","kind":"cold_war|silent_treatment|testing|accusation|withdrawal|vulnerability_burst|repair_attempt|reconciliation","severity":number,"repairReadiness":number,"summary":"...","confidence":number,"evidence":["..."]},"attachmentProfile":{"inferredStyle":"secure|anxious|avoidant|disorganized|none","adaptations":["..."]}}',
    'confidence 取 0-1；拿不准必须 shouldCreate=false 或 confidence 低于对应阈值。',
    '上面是可选字段说明。只返回 holdRecall 和本轮确实发生变化的模块，省略未变化的模块、shouldCreate=false 的条目、空数组和空对象。没有变化时只返回 {"holdRecall":false}，需要暂缓回忆时改为 true。',
    echo ? '本轮另须返回顶层布尔字段 echo，与 holdRecall 并列。只看标记★的角色上一句与 userMessage，用户沿用其玩笑或比喻添了新情节填 true。复述事实、附和、笑、回答或纠正填 false。这只是当轮观察。' : '',
  ].filter(Boolean).join('\n');
  const payload = {
    chatName: params.chat.name,
    character: {
      name: params.character.name,
      background: compactText(params.character.background, 480),
      speakingStyle: compactText(params.character.speakingStyle, 240),
    },
    ...careAssessmentContext(activeTopics, params.recentMessages || [], params.message, params.character.id),
    recentTranscript: buildRecentTranscript(params.recentMessages || [], echo || undefined),
    userMessage: params.message.content,
  };
  const content = JSON.stringify(payload);
  const signal = getWorkspaceSignal();
  const key = JSON.stringify([params.chat.id, params.character.id, params.message.id, systemPrompt, content]);
  const scope = pendingAssessments.get(params.config);
  const pending = scope?.signal === signal ? scope.requests : new Map<string, Promise<string>>();
  if (scope?.signal !== signal) pendingAssessments.set(params.config, { signal, requests: pending });
  let request = pending.get(key);
  if (!request) {
    const last = params.recentMessages?.at(-1);
    const trace = last?.senderId === params.character.id && last.chatId === params.chat.id
      && last.timestamp >= params.message.timestamp ? replyTrace(last) : undefined;
    const meter = measureModel(trace, '陪伴评估', systemPrompt, [{ content }]);
    request = observed(generateJsonResponse(params.config, systemPrompt, [{ role: 'user', content }], {
      ...(meter && { onUsage: meter.onUsage }),
      signal, aiUsage: { type: 'companionship_assessment', label: '陪伴关系评估', scope: 'chat', resourceId: params.chat.id },
    }), meter).finally(() => pending.delete(key));
    pending.set(key, request);
  }
  const raw = await request;
  signal.throwIfAborted();
  const parsed = parseCompanionshipDecision(raw);
  const profileItems = normalizeProfileItems(parsed.userProfile, params.message.content);
  const feedback = assessStyle && replyFeedback(parsed.replyStyle, params.message);
  const care = normalizeCare(parsed.careTopics, params.message.content, params.message.timestamp || Date.now());
  if (feedback) profileItems.push(feedback);
  else if (echo && parsed.echo === true && parsed.holdRecall !== true) profileItems.push(echoFeedback(echo, params.message));
  return {
    greeting: normalizeModelRitualDecision(parsed.greeting, params.message.content),
    holdRecall: parsed.holdRecall === true,
    relationship: normalizeRelationshipAssessment(parsed.relationship, params.message.content),
    phase: normalizePhase(parsed.phase, params.message.content),
    // A tone request is not a new appointment. Keep actual plans and updates to existing topics.
    care: feedback ? care.filter(item => item.topicId || item.action !== 'opened' || item.dueAt
      || !feedback.evidence.includes(item.evidence)) : care,
    profileItems,
    addressing: normalizeAddressing(parsed.addressing, params.message.content),
    promises: normalizePromiseDecisions(parsed.promises, params.message.content, params.message.timestamp || Date.now()),
    sharedAnchors: normalizeSharedAnchorDecisions(parsed.sharedAnchors, params.message.content),
    sharedSecrets: normalizeSharedSecretDecisions(parsed.sharedSecrets, params.message.content),
    sharedPhrases: normalizeSharedPhraseDecisions(parsed.sharedPhrases, params.message.content),
    intimateConflict: normalizeIntimateConflict(parsed.intimateConflict, params.message.content),
    attachmentProfile: normalizeAttachmentProfile(parsed.attachmentProfile, params.message.content),
    activeTopics,
  };
}

export async function resolveDirectCompanionshipAssessmentEvents(params: {
  chat: GroupChat;
  character: AICharacter;
  message: Message;
  textApiConfig?: APIConfig | null;
  recentMessages?: Message[];
  now?: number;
}): Promise<RuntimeEventV2[]> {
  if (!isDirectUserMessage(params.chat, params.message)) return [];
  if (!params.textApiConfig) return [];
  try {
    const workspace = getWorkspaceSignal();
    const assessment = await runModelAssessment({
      config: params.textApiConfig,
      chat: params.chat,
      character: params.character,
      message: params.message,
      recentMessages: params.recentMessages,
    });
    rememberRecallHold(params.character.id, params.message, assessment.holdRecall, workspace);
    return [
      ...(assessment.greeting ? buildCompanionshipRitualEventsFromDecision({
        ...params, decision: assessment.greeting,
      }) : []),
      assessment.relationship ? createRelationshipAssessmentRuntimeEvent({ ...params, decision: assessment.relationship }) : null,
      assessment.phase ? buildCompanionshipPhaseEventFromDecision({ ...params, decision: assessment.phase }) : null,
      ...assessment.care.flatMap((decision) => buildCompanionshipCareTopicEventsFromDecision({
        chat: params.chat,
        character: params.character,
        message: params.message,
        decision,
        activeTopics: assessment.activeTopics, recentMessages: params.recentMessages,
      })),
      assessment.profileItems.length ? createUserProfileMemoryEvent({
        chat: params.chat,
        character: params.character,
        message: params.message,
        items: assessment.profileItems,
        decisionSource: 'model',
        reason: 'combined direct runtime assessment extracted explicit user profile cues',
      }) : null,
      assessment.addressing ? createAddressingRuntimeEvent({
        chat: params.chat,
        character: params.character,
        message: params.message,
        decision: assessment.addressing,
      }) : null,
      ...assessment.promises.map((decision) => createPromiseRuntimeEvent({
        chat: params.chat,
        character: params.character,
        message: params.message,
        decision,
      })),
      ...assessment.sharedAnchors.map((decision) => createSharedAnchorRuntimeEvent({
        chat: params.chat,
        character: params.character,
        message: params.message,
        decision,
      })),
      ...assessment.sharedSecrets.map((decision) => createSharedSecretRuntimeEvent({
        chat: params.chat,
        character: params.character,
        message: params.message,
        decision,
      })),
      ...buildSharedPhraseEventsFromDecisions({
        chat: params.chat,
        character: params.character,
        message: params.message,
        decisions: assessment.sharedPhrases,
      }),
      assessment.intimateConflict ? createIntimateConflictRuntimeEvent({
        chat: params.chat,
        character: params.character,
        message: params.message,
        decision: assessment.intimateConflict,
      }) : null,
      assessment.attachmentProfile ? createAttachmentProfileRuntimeEvent({
        chat: params.chat,
        character: params.character,
        message: params.message,
        decision: assessment.attachmentProfile,
      }) : null,
    ].filter((event): event is RuntimeEventV2 => Boolean(event));
  } catch (error) {
    reportRecoverableWarning({
      location: 'companionship:direct-assessment-model',
      error,
      message: '亲密陪伴合并评估失败，已跳过本轮亲密陪伴运行态写入。',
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
