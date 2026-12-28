import type { MemoryCandidate, MemoryEvidenceEntry, MemoryItem, MemoryValidity, MemoryVisibility } from './memoryTypes';
import { sanitizeMemoryText } from './distillationText';
import { compactMemoryItems } from './memoryLifecycle';
import { resolveMemoryDisclosureMetadata } from './memoryDisclosure';

const MAX_TRACKED_SOURCE_EVENT_IDS = 32;
const MAX_EVIDENCE_TRAIL_ITEMS = 8;
const MIN_MEMORY_SCORE = 0.55;
const MIN_EVIDENCE_TEXT_LENGTH = 6;

function stableMemorySeed(parts: Array<string | number | undefined>) {
  const joined = parts.filter((item) => item !== undefined && item !== null && String(item).length > 0).join('|');
  let hash = 0;
  for (let index = 0; index < joined.length; index += 1) {
    hash = (hash * 33 + joined.charCodeAt(index)) >>> 0;
  }
  return hash.toString(36);
}

function scoreCandidate(candidate: MemoryCandidate) {
  const s = candidate.scoreBreakdown;
  return s.stability * 0.25 + s.recurrence * 0.2 + s.impact * 0.25 + s.specificity * 0.15 + s.durability * 0.15;
}

function normalizeIds(ids: string[] = []) {
  return [...ids].filter(Boolean).sort();
}

function normalizeSourceEventIds(ids: string[] = []) {
  return Array.from(new Set(ids.filter(Boolean)));
}

function sameBucket(item: MemoryItem, candidate: MemoryCandidate) {
  const sameSubjects = JSON.stringify(normalizeIds(item.subjectIds || [])) === JSON.stringify(normalizeIds(candidate.subjectIds || []));
  return item.scope === candidate.scope && item.kind === candidate.kind && item.ownerId === candidate.ownerId && sameSubjects;
}

function sameOwnerScope(item: MemoryItem, candidate: MemoryCandidate) {
  return item.scope === candidate.scope && item.ownerId === candidate.ownerId;
}

function sharesSourceEvidence(item: MemoryItem, candidate: MemoryCandidate) {
  const current = new Set(item.sourceEventIds || []);
  return normalizeSourceEventIds(candidate.sourceEventIds || []).some((id) => current.has(id));
}

// An unbound update cannot decide which of several impressions to replace.
function needsExplicitTarget(item: MemoryItem, candidate: MemoryCandidate) {
  // A correction must not overwrite an unrelated trait (or an opposite vote).
  if (item.sourceTag === 'expression_feedback' || candidate.sourceTag === 'expression_feedback') {
    return item.sourceTag !== candidate.sourceTag || item.text !== sanitizeMemoryText(candidate.text);
  }
  return item.origin === 'distilled' && (item.scope === 'character_self'
    || (item.scope === 'relationship' && !!item.distillationVersion && candidate.origin !== 'distilled'));
}

function findMergeTargetIndex(items: MemoryItem[], candidate: MemoryCandidate) {
  const sameBucketIndex = items.findIndex((item) => !needsExplicitTarget(item, candidate) && sameBucket(item, candidate));
  if (sameBucketIndex >= 0) return sameBucketIndex;
  const sourceOverlapIndex = items.findIndex((item) => !needsExplicitTarget(item, candidate) && sameOwnerScope(item, candidate) && item.kind === candidate.kind && sharesSourceEvidence(item, candidate));
  if (sourceOverlapIndex >= 0) return sourceOverlapIndex;
  if (candidate.decision !== 'merge') return -1;
  const candidateSubjects = new Set(candidate.subjectIds || []);
  return items.findIndex((item) => {
    if (needsExplicitTarget(item, candidate) || !sameOwnerScope(item, candidate)) return false;
    if (item.kind !== candidate.kind) return false;
    if (!candidateSubjects.size) return true;
    return (item.subjectIds || []).some((id) => candidateSubjects.has(id));
  });
}

function shouldArchiveByCandidate(item: MemoryItem, candidate: MemoryCandidate) {
  if (needsExplicitTarget(item, candidate) || candidate.decision !== 'archive') return false;
  return sameBucket(item, candidate) || (
    sameOwnerScope(item, candidate)
    && item.kind === candidate.kind
    && normalizeIds(item.subjectIds || []).some((id) => normalizeIds(candidate.subjectIds || []).includes(id))
  );
}

function hasCandidateShape(candidate: MemoryCandidate) {
  if (!candidate.ownerId?.trim()) return false;
  if (!candidate.text?.trim()) return false;
  if (!candidate.scope || !candidate.kind || !candidate.layerHint) return false;
  const breakdown = candidate.scoreBreakdown;
  if (!breakdown) return false;
  const fields = [breakdown.stability, breakdown.recurrence, breakdown.impact, breakdown.specificity, breakdown.durability];
  return fields.every((value) => typeof value === 'number' && Number.isFinite(value));
}

function hasEnoughEvidence(candidate: MemoryCandidate) {
  if (normalizeSourceEventIds(candidate.sourceEventIds || []).length > 0) return true;
  const evidenceLength = normalizeEvidenceText(candidate.evidenceText || '').length;
  if (evidenceLength >= MIN_EVIDENCE_TEXT_LENGTH) return true;
  if (candidate.origin === 'distilled' || candidate.layerHint === 'long_term') return false;
  return true;
}

function nextLayerForCandidate(candidate: MemoryCandidate, reinforcementCount: number) {
  if (candidate.origin !== 'distilled' && candidate.sourceTag === 'interaction') {
    return reinforcementCount >= 4 ? 'episodic' as const : candidate.layerHint;
  }
  if (candidate.layerHint === 'working' && reinforcementCount >= 2) return 'episodic' as const;
  if (candidate.layerHint === 'episodic' && reinforcementCount >= 3) return 'long_term' as const;
  return candidate.layerHint;
}

function decayExistingMemory(item: MemoryItem): MemoryItem {
  return {
    ...item,
    recency: Math.max(0.1, item.recency * 0.92),
    archivedAt: item.recency < 0.12 && item.layer === 'working' ? (item.archivedAt || Date.now()) : item.archivedAt,
  };
}

function hasNovelSourceEvidence(item: MemoryItem, candidate: MemoryCandidate) {
  const current = new Set(item.sourceEventIds || []);
  return (candidate.sourceEventIds || []).some((id) => id && !current.has(id));
}

function shouldRefreshUpdatedAt(item: MemoryItem, candidate: MemoryCandidate) {
  if (candidate.origin === 'distilled') return true;
  return hasNovelSourceEvidence(item, candidate);
}

function mergeSourceEventIds(item: MemoryItem, candidate: MemoryCandidate) {
  return Array.from(new Set([...(item.sourceEventIds || []), ...(candidate.sourceEventIds || [])])).slice(-MAX_TRACKED_SOURCE_EVENT_IDS);
}

function mergeDistilledFromIds(item: MemoryItem, candidate: MemoryCandidate) {
  return Array.from(new Set([...(item.distilledFromIds || []), ...(candidate.distilledFromIds || [])])).slice(-24);
}

function mergeTextList(left: string[] | undefined, right: string[] | undefined, maxItems = 16) {
  return Array.from(new Set([...(left || []), ...(right || [])].map((item) => item.trim()).filter(Boolean))).slice(0, maxItems);
}

function stricterVisibility(left: MemoryVisibility | undefined, right: MemoryVisibility | undefined) {
  const rank: Record<MemoryVisibility, number> = {
    public_safe: 0,
    pair_private: 1,
    private: 2,
    never_surface: 3,
  };
  if (!left) return right;
  if (!right) return left;
  return rank[right] > rank[left] ? right : left;
}

function stricterValidity(left: MemoryValidity | undefined, right: MemoryValidity | undefined) {
  const rank: Record<MemoryValidity, number> = {
    active: 0,
    uncertain: 1,
    stale: 2,
    contradicted: 3,
  };
  if (!left) return right;
  if (!right) return left;
  return rank[right] > rank[left] ? right : left;
}

function normalizePrivacyRisk(value: number | undefined) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : undefined;
}

function normalizeEvidenceText(text: string | undefined) {
  return String(text || '')
    .split(/\n+/)
    .map((line) => sanitizeMemoryText(line))
    .filter(Boolean)
    .join('\n')
    .trim();
}

function evidenceEntryKey(entry: MemoryEvidenceEntry) {
  return normalizeEvidenceText(entry.text);
}

function scoreEvidenceEntry(entry: MemoryEvidenceEntry, index: number, total: number) {
  const weight = typeof entry.weight === 'number' && Number.isFinite(entry.weight) ? entry.weight : 0.6;
  const recencyBias = total > 1 ? index / (total - 1) * 0.08 : 0.08;
  return weight + recencyBias;
}

function candidateEvidenceEntry(candidate: MemoryCandidate, candidateText: string, score: number, now: number): MemoryEvidenceEntry | null {
  const text = normalizeEvidenceText(candidate.evidenceText || candidateText);
  if (!text) return null;
  return {
    text,
    sourceEventIds: candidate.sourceEventIds || [],
    sourceTag: candidate.sourceTag || null,
    origin: candidate.origin || 'runtime',
    memoryText: candidateText,
    weight: Math.max(0.1, Math.min(1, score)),
    createdAt: now,
    updatedAt: now,
  };
}

function existingPrimaryEvidenceEntry(item: MemoryItem): MemoryEvidenceEntry | null {
  const text = normalizeEvidenceText(item.evidenceText);
  if (!text) return null;
  return {
    text,
    sourceEventIds: item.sourceEventIds || [],
    sourceTag: item.sourceTag || null,
    origin: item.origin || 'runtime',
    memoryText: item.text,
    weight: Math.max(0.1, Math.min(1, item.salience || item.confidence || 0.6)),
    createdAt: item.updatedAt || item.createdAt,
    updatedAt: item.updatedAt || item.createdAt,
  };
}

function compactEvidenceTrail(entries: Array<MemoryEvidenceEntry | null | undefined>) {
  const byText = new Map<string, MemoryEvidenceEntry>();
  entries.forEach((entry) => {
    if (!entry) return;
    const text = normalizeEvidenceText(entry.text);
    if (!text) return;
    const normalized: MemoryEvidenceEntry = {
      ...entry,
      text,
      sourceEventIds: Array.from(new Set(entry.sourceEventIds || [])).slice(-MAX_TRACKED_SOURCE_EVENT_IDS),
    };
    const key = evidenceEntryKey(normalized);
    const existing = byText.get(key);
    if (!existing) {
      byText.set(key, normalized);
      return;
    }
    byText.set(key, {
      ...existing,
      ...normalized,
      sourceEventIds: Array.from(new Set([...(existing.sourceEventIds || []), ...(normalized.sourceEventIds || [])])).slice(-MAX_TRACKED_SOURCE_EVENT_IDS),
      weight: Math.max(existing.weight || 0, normalized.weight || 0),
      createdAt: Math.min(existing.createdAt || normalized.createdAt || 0, normalized.createdAt || existing.createdAt || 0) || undefined,
      updatedAt: Math.max(existing.updatedAt || 0, normalized.updatedAt || 0) || existing.updatedAt || normalized.updatedAt,
    });
  });
  const values = Array.from(byText.values());
  return values
    .map((entry, index) => ({ entry, score: scoreEvidenceEntry(entry, index, values.length) }))
    .sort((left, right) => {
      const scoreDelta = right.score - left.score;
      if (Math.abs(scoreDelta) > 0.001) return scoreDelta;
      return (right.entry.updatedAt || right.entry.createdAt || 0) - (left.entry.updatedAt || left.entry.createdAt || 0);
    })
    .slice(0, MAX_EVIDENCE_TRAIL_ITEMS)
    .map(({ entry }) => entry);
}

function createMemoryItem(candidate: MemoryCandidate, score: number, now: number): MemoryItem {
  const text = sanitizeMemoryText(candidate.text);
  const evidenceText = normalizeEvidenceText(candidate.evidenceText || text);
  const seed = stableMemorySeed([
    candidate.ownerId,
    candidate.scope,
    candidate.layerHint,
    candidate.kind,
    normalizeIds(candidate.subjectIds || []).join(','),
    normalizeSourceEventIds(candidate.sourceEventIds || []).join(','),
    text,
  ]);
  const disclosure = resolveMemoryDisclosureMetadata({
    scope: candidate.scope,
    subjectOwner: candidate.subjectOwner,
    privacyRisk: candidate.privacyRisk,
    visibility: candidate.visibility,
    validity: candidate.validity,
  });
  return {
    id: `${candidate.ownerId}-${candidate.kind}-${now}-${seed}`,
    scope: candidate.scope,
    layer: candidate.layerHint,
    kind: candidate.kind,
    ownerId: candidate.ownerId,
    subjectIds: candidate.subjectIds || [],
    relatedConversationId: null,
    text,
    evidenceText,
    evidenceTrail: compactEvidenceTrail([candidateEvidenceEntry(candidate, text, score, now)]),
    salience: score,
    confidence: 0.7,
    recency: 1,
    reinforcementCount: 1,
    sourceEventIds: candidate.sourceEventIds,
    sourceTag: candidate.sourceTag || null,
    origin: candidate.origin || 'runtime',
    distilledFromIds: candidate.distilledFromIds || [],
    distilledAt: candidate.distilledAt || null,
    distillationVersion: candidate.distillationVersion || null,
    subjectOwner: disclosure.subjectOwner,
    sourceType: candidate.sourceType || (candidate.origin === 'distilled' ? 'distilled' : 'runtime'),
    privacyRisk: disclosure.privacyRisk,
    visibility: disclosure.visibility,
    validity: disclosure.validity,
    semanticTags: mergeTextList(undefined, candidate.semanticTags),
    associations: mergeTextList(undefined, candidate.associations),
    sharedPhrase: candidate.sharedPhrase,
    createdAt: now,
    updatedAt: now,
    lastActivatedAt: null,
    archivedAt: null,
  };
}

function mergeMemoryItem(item: MemoryItem, candidate: MemoryCandidate, score: number, now: number): MemoryItem {
  const revision = candidate.impression && candidate.decision === 'revise';
  const candidateText = sanitizeMemoryText(candidate.text);
  const refresh = shouldRefreshUpdatedAt(item, candidate);
  const reinforcementCount = refresh ? item.reinforcementCount + 1 : item.reinforcementCount;
  const shouldRewriteText = candidate.origin === 'distilled'
    || candidate.decision === 'revise'
    || candidate.decision === 'merge'
    || candidateText.length >= item.text.length;
  const nextText = shouldRewriteText ? candidateText : item.text;
  const nextEvidenceText = shouldRewriteText
    ? normalizeEvidenceText(candidate.evidenceText || candidateText)
    : normalizeEvidenceText(candidate.evidenceText || item.evidenceText);
  return {
    ...item,
    text: nextText,
    ...(revision ? { summary: undefined, recallCue: undefined, recallTokens: undefined, recallReason: undefined,
      recallScore: undefined } : {}),
    evidenceText: nextEvidenceText,
    evidenceTrail: compactEvidenceTrail([
      ...(item.evidenceTrail || []),
      existingPrimaryEvidenceEntry(item),
      candidateEvidenceEntry(candidate, candidateText, score, now),
    ]),
    salience: Math.max(item.salience, score),
    confidence: revision ? Math.min(item.confidence, score) : refresh ? Math.min(1, (item.confidence || 0.5) + 0.08) : item.confidence,
    recency: refresh ? 1 : Math.max(item.recency, 0.88),
    reinforcementCount,
    layer: nextLayerForCandidate(candidate, reinforcementCount),
    sourceEventIds: mergeSourceEventIds(item, candidate),
    sourceTag: candidate.sourceTag || item.sourceTag || null,
    origin: candidate.origin || item.origin || 'runtime',
    distilledFromIds: mergeDistilledFromIds(item, candidate),
    distilledAt: candidate.distilledAt || item.distilledAt || null,
    distillationVersion: candidate.distillationVersion || item.distillationVersion || null,
    subjectOwner: candidate.subjectOwner || item.subjectOwner,
    sourceType: candidate.sourceType || item.sourceType || (candidate.origin === 'distilled' ? 'distilled' : undefined),
    privacyRisk: Math.max(normalizePrivacyRisk(item.privacyRisk) ?? 0, normalizePrivacyRisk(candidate.privacyRisk) ?? 0) || undefined,
    visibility: stricterVisibility(item.visibility, candidate.visibility),
    validity: revision ? candidate.validity || 'uncertain' : stricterValidity(item.validity, candidate.validity) || 'active',
    semanticTags: mergeTextList(revision ? undefined : item.semanticTags, candidate.semanticTags),
    associations: mergeTextList(revision ? undefined : item.associations, candidate.associations),
    sharedPhrase: candidate.sharedPhrase || item.sharedPhrase,
    updatedAt: refresh ? now : item.updatedAt,
    archivedAt: null,
  };
}

export function consolidateMemoryCandidates(
  existing: MemoryItem[],
  candidates: MemoryCandidate[],
  options?: { now?: number },
) {
  const next = existing.map((item) => decayExistingMemory(item));
  const now = typeof options?.now === 'number' && Number.isFinite(options.now) ? Math.round(options.now) : Date.now();

  for (const candidate of candidates) {
    if (!hasCandidateShape(candidate)) continue;
    if (candidate.decision === 'ignore') continue;
    if (!hasEnoughEvidence(candidate)) continue;
    if (candidate.impression) {
      const target = candidate.impression;
      const score = scoreCandidate(candidate);
      if (score < MIN_MEMORY_SCORE) continue;
      if (target === 'new') {
        if (!next.some(item => sameBucket(item, candidate) && item.text === sanitizeMemoryText(candidate.text))) {
          next.push(createMemoryItem(candidate, score, now));
        }
        continue;
      }
      const index = next.findIndex(item => item.id === target.id && item.updatedAt === target.updatedAt);
      const prior = next[index];
      if (!['archive', 'revise', 'reinforce'].includes(candidate.decision || '')) continue;
      if (!prior || prior.archivedAt || !sameBucket(prior, candidate) || !hasNovelSourceEvidence(prior, candidate)
        || prior.origin !== 'distilled' || prior.visibility === 'never_surface' || prior.sharedPhrase) continue;
      const disclosure = resolveMemoryDisclosureMetadata(prior);
      const updated = mergeMemoryItem(prior, {
        ...candidate, visibility: stricterVisibility(disclosure.visibility, candidate.visibility),
        privacyRisk: Math.max(disclosure.privacyRisk, candidate.privacyRisk || 0),
        subjectOwner: prior.subjectOwner || candidate.subjectOwner,
      }, score, now);
      if (candidate.decision === 'archive') {
        next[index] = { ...updated, text: prior.text, evidenceText: prior.evidenceText, archivedAt: now, validity: 'stale' };
      } else {
        next[index] = candidate.decision === 'reinforce' ? { ...updated, text: prior.text } : updated;
      }
      continue;
    }
    if (candidate.decision === 'archive') {
      next.forEach((item, index) => {
        if (shouldArchiveByCandidate(item, candidate)) {
          next[index] = { ...item, archivedAt: item.archivedAt || now, updatedAt: now };
        }
      });
      continue;
    }
    const score = scoreCandidate(candidate);
    if (score < MIN_MEMORY_SCORE) continue;

    const existingIndex = findMergeTargetIndex(next, candidate);
    if (existingIndex >= 0) {
      next[existingIndex] = mergeMemoryItem(next[existingIndex], candidate, score, now);
      continue;
    }

    next.push(createMemoryItem(candidate, score, now));
  }

  return compactMemoryItems(next, now);
}
