import type { AICharacter } from '../types/character';
import type { GroupChat } from '../types/chat';
import { normalizeRelationshipLedgerEntry, resolveEffectiveRelationshipAxes } from './relationshipLedger';

interface RelationshipProjectionSource {
  warmth: number;
  competence: number;
  trust: number;
  threat: number;
  attachment?: number;
  deference?: number;
  note: string;
  semanticSummary?: string;
}

export interface RelationshipProjectionInputs {
  authored: RelationshipProjectionSource | null;
  ledger: RelationshipProjectionSource | null;
}

function toAuthoredRelationshipSource(relation: AICharacter['relationships'][number] | undefined): RelationshipProjectionSource | null {
  if (!relation) return null;
  return {
    warmth: relation.warmth,
    competence: relation.competence,
    trust: relation.trust,
    threat: relation.threat,
    attachment: relation.attachment || 0,
    deference: relation.deference || 0,
    note: relation.note || '',
  };
}

function toLedgerRelationshipSource(entry: ReturnType<typeof normalizeRelationshipLedgerEntry> | undefined, authored?: AICharacter['relationships'][number], usesRoomAdjustment = false): RelationshipProjectionSource | null {
  if (!entry) return null;
  const current = authored && usesRoomAdjustment && entry.adjustment
    ? resolveEffectiveRelationshipAxes({
      warmth: authored.warmth,
      competence: authored.competence,
      trust: authored.trust,
      threat: authored.threat,
      attachment: authored.attachment || 0,
      deference: authored.deference || 0,
    }, entry.adjustment)
    : entry.current;
  return {
    warmth: current.warmth,
    competence: current.competence,
    trust: current.trust,
    threat: current.threat,
    attachment: current.attachment || 0,
    deference: current.deference || 0,
    note: entry.derived?.semantic?.summary || '',
    semanticSummary: entry.derived?.semantic?.summary || '',
  };
}

export function resolveRelationshipInputs(params: {
  character: AICharacter;
  chat: GroupChat;
  targetId?: string;
}): RelationshipProjectionInputs {
  if (!params.targetId) return { authored: null, ledger: null };

  const authored = params.character.relationships.find((item) => item.characterId === params.targetId);
  const rawLedgerEntry = (params.chat.relationshipLedger || [])
    .find((item) => item.actorId === params.character.id && item.targetId === params.targetId);
  const ledgerEntry = rawLedgerEntry ? normalizeRelationshipLedgerEntry(rawLedgerEntry) : undefined;
  return {
    authored: toAuthoredRelationshipSource(authored),
    ledger: toLedgerRelationshipSource(ledgerEntry, authored, Boolean(rawLedgerEntry?.baseline || rawLedgerEntry?.adjustment)),
  };
}

function formatRelationshipStance(relationship: RelationshipProjectionSource | null) {
  if (!relationship) return [];
  // Preserve evidence rather than turning axis thresholds into mandatory behavior.
  return [
    `本人对对方的关系感受与评价（-100 至 100，非对方的内心事实）：亲和 ${relationship.warmth}、能力 ${relationship.competence}、信任 ${relationship.trust}、威胁 ${relationship.threat}、在意 ${relationship.attachment ?? 0}、让位 ${relationship.deference ?? 0}。`,
  ];
}

export function formatMergedRelationshipStance(inputs: RelationshipProjectionInputs) {
  // Authored relationships are the cross-room source of truth. The room ledger
  // only remains as a migration fallback for characters that have no global
  // relationship yet; mixing both can re-introduce stale, contradictory stance.
  return formatRelationshipStance(inputs.authored || inputs.ledger);
}

export function buildCharacterRelationshipStance(character: AICharacter, chat: GroupChat, targetId: string) {
  return formatMergedRelationshipStance(resolveRelationshipInputs({ character, chat, targetId }));
}
