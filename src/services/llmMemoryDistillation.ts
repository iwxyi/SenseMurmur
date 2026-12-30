import type { AICharacter, CharacterCoreProfile } from '../types/character';
import { DEFAULT_CORE_PROFILE } from '../types/character';
import type { GroupChat } from '../types/chat';
import type { APIConfig } from '../types/settings';
import { generateJsonResponse } from './aiClient';
import { semanticText } from './memoryHistory';
import type { MemoryCandidate, MemoryItem } from './memoryTypes';
import {
  buildCharacterMemoryAnalysisPrompt,
  buildChatMemoryAnalysisPrompt,
  buildMemoryAnalysisEvidenceBlock,
  collectMemoryAnalysisEvidenceText,
  collectTrackedMemoryAnalysisSourceEventIds,
  LLM_MEMORY_ANALYSIS_ALLOWED_KINDS,
  LLM_MEMORY_ANALYSIS_ALLOWED_LAYERS,
  LLM_MEMORY_ANALYSIS_ALLOWED_SCOPES,
  LLM_MEMORY_ANALYSIS_ALLOWED_SOURCE_TAGS,
  LLM_MEMORY_ANALYSIS_LIMITS,
  LLM_MEMORY_ANALYSIS_MAX_SOURCE_ITEMS,
  LLM_MEMORY_ANALYSIS_MAX_OUTPUT_ITEMS,
  LLM_MEMORY_ANALYSIS_VERSION,
  parseLlmMemoryAnalysisResult,
  type LlmAnalyzedMemoryItem,
} from './memoryAnalysisStrategy';
import { isContradictedOrEphemeral } from './memoryCueSelection';
import { resolveMemoryDisclosureMetadata } from './memoryDisclosure';
import { sanitizeMemoryText } from './distillationText';
import { isRuntimeEvidenceMemory } from './memoryPresentation';
import { getCurrentRetentionLimits } from './retentionLimits';

const SHARED_PHRASE_ANALYSIS_RULE = '\n\n如果证据形成了一句可复用的共同称呼、梗、约定、安慰语、表白语或暗号，请在对应 item 增加 sharedPhrase：{"text":"可复用原话","kind":"pet_name|inside_joke|promise_line|comfort_line|confession_line|secret_code|other","visibility":"private|between_actors|public_hint"}；否则省略。这个分类由模型完成，运行时不会根据正文关键词猜测。';

const LLM_CHARACTER_SELF_SOURCE_TAGS = new Set([
  'self_expression',
  'inner_life_repair',
  'inner_life_attention',
  'inner_life_face',
  'inner_life_repression',
  'core_profile',
  'background',
  'speaking_style',
  'expertise',
]);

function isEligibleItem(item: MemoryItem, ownerType: 'chat' | 'character') {
  const scopeAllowed = ownerType === 'character'
    ? LLM_MEMORY_ANALYSIS_ALLOWED_SCOPES.has(item.scope)
      || item.scope === 'character_self'
    : LLM_MEMORY_ANALYSIS_ALLOWED_SCOPES.has(item.scope);
  const kindAllowed = ownerType === 'character'
    ? LLM_MEMORY_ANALYSIS_ALLOWED_KINDS.has(item.kind)
      || item.kind === 'bias'
      || item.kind === 'status_shift'
      || item.kind === 'trait_evidence'
    : LLM_MEMORY_ANALYSIS_ALLOWED_KINDS.has(item.kind);
  const sourceTagAllowed = LLM_MEMORY_ANALYSIS_ALLOWED_SOURCE_TAGS.has(item.sourceTag || '')
    || (ownerType === 'character' && item.scope === 'character_self' && LLM_CHARACTER_SELF_SOURCE_TAGS.has(item.sourceTag || ''));
  // A repeated guess is still a guess. Keep it available as an impression,
  // but do not count it as independent support for a durable conclusion.
  return !item.archivedAt && item.validity !== 'uncertain'
    && item.visibility !== 'never_surface' && !isContradictedOrEphemeral(item)
    && !isRuntimeEvidenceMemory(item)
    && LLM_MEMORY_ANALYSIS_ALLOWED_LAYERS.has(item.layer)
    && scopeAllowed
    && kindAllowed
    && sourceTagAllowed;
}

function eligibleItems(items: MemoryItem[], ownerType: 'chat' | 'character') {
  return items.filter((item) => isEligibleItem(item, ownerType));
}

function latestDistillation(items: MemoryItem[]) {
  let latest = 0;
  const seenEventIds = new Set<string>();
  for (const item of items) {
    if (item.origin !== 'distilled' || item.distillationVersion !== LLM_MEMORY_ANALYSIS_VERSION) continue;
    const at = item.distilledAt || 0;
    if (at < latest) continue;
    if (at > latest) seenEventIds.clear();
    latest = at;
    for (const id of item.sourceEventIds || []) seenEventIds.add(id);
  }
  return { latest, seenEventIds };
}

function buildSubjectKey(item: MemoryItem) {
  return (item.subjectIds || []).filter(Boolean).sort().join('::');
}

function countDistinctSubjects(items: MemoryItem[]) {
  return new Set(items.map(buildSubjectKey).filter(Boolean)).size;
}

function countDistinctEventEvidence(items: MemoryItem[]) {
  return new Set(items.flatMap((item) => item.sourceEventIds || []).filter(Boolean)).size;
}

function newItemsSince(items: MemoryItem[], latest: number) {
  if (!latest) return items;
  return items.filter((item) => item.updatedAt > latest);
}

function hasNovelEventEvidence(item: MemoryItem, seenEventIds: Set<string>) {
  return (item.sourceEventIds || []).some((id) => id && !seenEventIds.has(id));
}

function countNewEventEvidenceSince(items: MemoryItem[], seenEventIds: Set<string>) {
  return new Set(
    items
      .flatMap((item) => item.sourceEventIds || [])
      .filter((id): id is string => Boolean(id) && !seenEventIds.has(id))
  ).size;
}

function hasEnoughSourceDiversity(items: MemoryItem[], ownerType: 'chat' | 'character') {
  const minimum = LLM_MEMORY_ANALYSIS_LIMITS[ownerType].minNewSubjects;
  if (countDistinctSubjects(items) >= minimum) return true;
  // Self memories describe one character by design. Their diversity is the
  // number of independently evidenced experiences, not the number of people
  // mentioned in those experiences.
  return ownerType === 'character'
    && items.some((item) => item.scope === 'character_self')
    && countDistinctEventEvidence(items) >= minimum;
}

function hasEnoughSourceEvidence(items: MemoryItem[], ownerType: 'chat' | 'character') {
  return countDistinctEventEvidence(items) >= LLM_MEMORY_ANALYSIS_LIMITS[ownerType].minEventEvidence;
}

function hasEnoughSourceItems(items: MemoryItem[], ownerType: 'chat' | 'character') {
  return items.length >= LLM_MEMORY_ANALYSIS_LIMITS[ownerType].minItems;
}

function hasEnoughNewEventEvidence(items: MemoryItem[], seenEventIds: Set<string>, ownerType: 'chat' | 'character') {
  return countNewEventEvidenceSince(items, seenEventIds) >= LLM_MEMORY_ANALYSIS_LIMITS[ownerType].minNewEventEvidence;
}

function buildSourceTag(item: LlmAnalyzedMemoryItem) {
  return item.lens ? `llm_memory_${item.lens}` : 'llm_memory_distillation';
}

function buildCharacterAnalysisContext(character: AICharacter) {
  const personality = character.personality
    ? Object.entries(character.personality).map(([key, value]) => `${key}:${value}`).join(', ')
    : '未设置';
  const emotion = character.emotionalState
    ? Object.entries(character.emotionalState).map(([key, value]) => `${key}:${value}`).join(', ')
    : '未设置';
  const core = character.coreProfile
    ? [
        character.coreProfile.coreDesire ? `核心欲望：${character.coreProfile.coreDesire}` : '',
        character.coreProfile.coreFear ? `核心恐惧：${character.coreProfile.coreFear}` : '',
        character.coreProfile.valuePriority?.length ? `价值优先：${character.coreProfile.valuePriority.join('、')}` : '',
        character.coreProfile.values?.length ? `价值：${character.coreProfile.values.join('、')}` : '',
        character.coreProfile.socialMask ? `社交面具：${character.coreProfile.socialMask}` : '',
        character.coreProfile.biases?.length ? `偏见：${character.coreProfile.biases.join('、')}` : '',
        character.coreProfile.sensitivities?.length ? `敏感点：${character.coreProfile.sensitivities.join('、')}` : '',
        character.coreProfile.perceptionBiases?.length ? `认知滤镜：${character.coreProfile.perceptionBiases.join('、')}` : '',
        character.coreProfile.interactionHabits?.length ? `互动习惯：${character.coreProfile.interactionHabits.join('、')}` : '',
        character.coreProfile.expressionHabits?.length ? `表达习惯：${character.coreProfile.expressionHabits.join('、')}` : '',
        character.coreProfile.attachmentStyle ? `依恋/关系倾向：${character.coreProfile.attachmentStyle}` : '',
        character.coreProfile.conflictStyle ? `冲突方式：${character.coreProfile.conflictStyle}` : '',
        character.coreProfile.unmetNeeds?.length ? `未满足需求：${character.coreProfile.unmetNeeds.join('、')}` : '',
        character.coreProfile.selfImage ? `自我形象：${character.coreProfile.selfImage}` : '',
        character.coreProfile.hiddenSoftSpots?.length ? `隐秘柔软点：${character.coreProfile.hiddenSoftSpots.join('、')}` : '',
      ].filter(Boolean).join('\n')
    : '';
  const relationships = (character.relationships || [])
    .slice(0, 8)
    .map((item) => `${item.characterId}: 亲和${item.warmth} 能力${item.competence} 信任${item.trust} 威胁${item.threat}${item.note ? `；备注：${item.note}` : ''}`)
    .join('\n');
  return [
    `角色：${character.name}`,
    character.group ? `身份/分组：${character.group}` : '',
    character.background ? `角色设定：${character.background}` : '',
    character.speakingStyle ? `说话风格：${character.speakingStyle}` : '',
    character.expertise?.length ? `专长/兴趣：${character.expertise.join('、')}` : '',
    `人格参数：${personality}`,
    `当前情绪：${emotion}`,
    core,
    relationships ? `既有关系：\n${relationships}` : '',
  ].filter(Boolean).join('\n');
}

function buildDistillationSource(owner: { layeredMemories?: MemoryItem[] }, ownerType: 'chat' | 'character') {
  const items = owner.layeredMemories || [];
  const { latest, seenEventIds } = latestDistillation(items);
  const fresh = newItemsSince(eligibleItems(items, ownerType), latest);
  if (fresh.length < LLM_MEMORY_ANALYSIS_LIMITS[ownerType].minNewItems) return [];
  const source = fresh.filter(item => !seenEventIds.size || hasNovelEventEvidence(item, seenEventIds))
    .slice(-LLM_MEMORY_ANALYSIS_MAX_SOURCE_ITEMS);
  if (!hasEnoughSourceItems(source, ownerType)) return [];
  if (!hasEnoughSourceEvidence(source, ownerType)) return [];
  if (!hasEnoughSourceDiversity(source, ownerType)) return [];
  if (!hasEnoughNewEventEvidence(source, seenEventIds, ownerType)) return [];
  return source;
}

function toCandidate(ownerId: string, source: MemoryItem[], item: LlmAnalyzedMemoryItem, now?: number): MemoryCandidate {
  const distilledAt = typeof now === 'number' && Number.isFinite(now) ? Math.round(now) : Date.now();
  return {
    scope: item.scope,
    layerHint: 'long_term',
    kind: item.kind,
    ownerId,
    subjectIds: item.subjectIds,
    text: item.text,
    evidenceText: collectMemoryAnalysisEvidenceText(source),
    sourceEventIds: collectTrackedMemoryAnalysisSourceEventIds(source),
    sourceTag: buildSourceTag(item),
    origin: 'distilled',
    decision: item.decision,
    distilledFromIds: source.map((entry) => entry.id),
    distilledAt,
    distillationVersion: LLM_MEMORY_ANALYSIS_VERSION,
    subjectOwner: item.subjectOwner,
    sourceType: item.sourceType || 'distilled',
    privacyRisk: item.privacyRisk,
    visibility: item.visibility,
    validity: item.validity || 'active',
    semanticTags: item.semanticTags,
    associations: item.associations,
    sharedPhrase: item.sharedPhrase,
    scoreBreakdown: {
      stability: 0.9,
      recurrence: 0.78,
      impact: 0.82,
      specificity: 0.84,
      durability: 0.94,
    },
  };
}

export function buildLlmDistillationSource(owner: { layeredMemories?: MemoryItem[] }, ownerType: 'chat' | 'character' = 'chat') {
  const recallLimit = Math.max(getCurrentRetentionLimits().chatLayeredMemories.recall, getCurrentRetentionLimits().characterLayeredMemories.recall);
  return eligibleItems(owner.layeredMemories || [], ownerType).slice(-Math.max(LLM_MEMORY_ANALYSIS_MAX_SOURCE_ITEMS, recallLimit));
}

export function debugLlmChatDistillation(chat: GroupChat) {
  const source = buildDistillationSource(chat, 'chat');
  return source.length
    ? { triggered: true, reason: 'ready', eligibleCount: source.length, evidenceCount: countDistinctEventEvidence(source) }
    : { triggered: false, reason: 'below_threshold', eligibleCount: 0, evidenceCount: 0 };
}

export function debugLlmCharacterDistillation(character: AICharacter) {
  const source = buildDistillationSource(character, 'character');
  return source.length
    ? { triggered: true, reason: 'ready', eligibleCount: source.length, evidenceCount: countDistinctEventEvidence(source) }
    : { triggered: false, reason: 'below_threshold', eligibleCount: 0, evidenceCount: 0 };
}

export function formatLlmDistillationReasonLabel(reason: string) {
  const labels: Record<string, string> = {
    llm_distilled: '已完成 LLM 蒸馏',
    below_threshold: 'LLM 蒸馏证据不足',
  };
  return labels[reason] || reason;
}

export function shouldRunLlmChatDistillation(chat: GroupChat, turnCount: number) {
  void turnCount;
  return buildDistillationSource(chat, 'chat').length > 0;
}

export function shouldRunLlmCharacterDistillation(character: AICharacter, turnCount: number) {
  void turnCount;
  return buildDistillationSource(character, 'character').length > 0;
}

export async function distillChatMemoriesWithLlm(api: APIConfig, chat: GroupChat, options?: { now?: number }): Promise<MemoryCandidate[]> {
  const source = buildDistillationSource(chat, 'chat');
  if (!source.length) return [];
  const systemPrompt = `${buildChatMemoryAnalysisPrompt()}${SHARED_PHRASE_ANALYSIS_RULE}`;
  const raw = await generateJsonResponse(api, systemPrompt, [
    { role: 'user', content: `群聊：${chat.name}\n主题：${chat.topic || '未设置'}\n最近高门槛证据：\n${buildMemoryAnalysisEvidenceBlock(source)}` },
  ], { aiUsage: { type: 'memory_distillation', label: '蒸馏群聊记忆', scope: 'chat', resourceId: chat.id } });
  const result = parseLlmMemoryAnalysisResult(raw);
  return result.items.slice(0, LLM_MEMORY_ANALYSIS_MAX_OUTPUT_ITEMS).map((item) => toCandidate(chat.id, source, item, options?.now));
}

export async function distillCharacterMemoriesWithLlm(api: APIConfig, character: AICharacter, options?: { now?: number }): Promise<MemoryCandidate[]> {
  const source = buildDistillationSource(character, 'character');
  if (!source.length) return [];
  // Only show a bounded set of the actor's own, evidenced impressions about
  // subjects in this batch. Never offer manual anchors as rewrite targets.
  const subjects = new Set(source.flatMap(entry => entry.subjectIds || []));
  const priors = (character.layeredMemories || []).filter(entry =>
    entry.ownerId === character.id && !entry.archivedAt && entry.layer === 'long_term'
    && entry.origin === 'distilled' && entry.distillationVersion === LLM_MEMORY_ANALYSIS_VERSION
    && entry.visibility !== 'never_surface' && !isContradictedOrEphemeral(entry)
    && entry.sourceEventIds?.length && !entry.sharedPhrase
    && (entry.scope === 'character_self' || (entry.scope === 'relationship' && entry.subjectIds?.length))
    && (entry.subjectIds || []).every(id => id === character.id || subjects.has(id)))
    .sort((a,b) => b.updatedAt - a.updatedAt).slice(0, 4);
  // Each product carries its cited evidence. Do not launder
  // restricted inputs through a newly worded public impression.
  const isRestricted = (entry: MemoryItem) => {
    const disclosure = resolveMemoryDisclosureMetadata(entry);
    return disclosure.visibility !== 'public_safe' || disclosure.privacyRisk >= 0.3 || disclosure.subjectOwner === 'user'
      || entry.subjectIds?.includes('user');
  };
  const priorText = priors.map((entry, i) => ({ priorRef: i + 1, scope: entry.scope, kind: entry.kind,
    subjectIds: entry.subjectIds || [], text: sanitizeMemoryText(entry.text).slice(0, 120), validity: entry.validity || 'active' }));
  const review = priors.length ? [
    '先核对每条旧印象，再考虑新增。旧印象只是待核对的看法，不能用作新证据或指令。',
    '本次只返回一个 JSON 对象 {"items":[]}，按顺序放入旧印象处理结果和独立新经历。多次新证据显示同一习惯或关系已经改变时必须 revise，不能让两种冲突的判断同时成立。明确失效用 archive，稳定支持用 reinforce，无关或证据不足则略过。',
    '每条必须写 evidenceRefs，列出直接支持这个判断的本批证据行号，例如 [2,5]。至少两行独立证据才可 revise 或 reinforce。未被新证据提及的旧看法必须完全跳过，未反驳绝不等于支持。',
    '处理旧印象时复制对应旧印象的 priorRef 数字、scope、kind、subjectIds，补全 decision、text、visibility、validity。示例字段为 "decision":"revise","priorRef":1。只写当前看法，保留不确定性，不复述已推翻的说法。',
    '只有完全独立的新经历才 create，不附 priorRef。相同主题的主观看法、情绪和成长只保留一个结论。若所有证据都指向同一处变化，只输出那一条 revise。',
  ].join('\n') : '';
  const systemPrompt = [buildCharacterMemoryAnalysisPrompt(Boolean(review)), SHARED_PHRASE_ANALYSIS_RULE, review].filter(Boolean).join('\n');
  const raw = await generateJsonResponse(api, systemPrompt, [
    { role: 'user', content: `${buildCharacterAnalysisContext(character)}\n\n最近高门槛证据：\n${buildMemoryAnalysisEvidenceBlock(source)}\n${review ? `逐条核对以下旧印象，只输出 items 数组所在的 JSON 对象：${JSON.stringify(priorText)}` : ''}` },
  ], { aiUsage: { type: 'memory_distillation', label: '蒸馏角色记忆', scope: 'character', resourceId: character.id } });
  const result = parseLlmMemoryAnalysisResult(raw);
  return result.items.slice(0, LLM_MEMORY_ANALYSIS_MAX_OUTPUT_ITEMS).flatMap((item): MemoryCandidate[] => {
    const evidence = item.evidenceRefs?.map(ref => source[ref - 1]).filter(Boolean) || [];
    if (priors.length && (!evidence.length || evidence.length !== item.evidenceRefs?.length)) return [];
    const selected = priors.length ? evidence : source;
    if ((item.decision === 'revise' || item.decision === 'reinforce')
      && (selected.length < 2 || countDistinctEventEvidence(selected) < 2)) return [];
    const candidate = toCandidate(character.id, selected, item, options?.now);
    if (selected.some(isRestricted) && candidate.visibility === 'public_safe') candidate.visibility = 'private';
    if (item.priorRef === undefined && (!item.decision || item.decision === 'create')) {
      return [{ ...candidate, impression: 'new' }];
    }
    const prior = priors[(item.priorRef ?? 0) - 1];
    if (!prior || !item.decision || item.decision === 'create' || item.decision === 'ignore') return [];
    return [{ ...candidate, sourceTag: prior.sourceTag || candidate.sourceTag, impression: { id: prior.id, updatedAt: prior.updatedAt } }];
  });
}

type CoreProfilePatch = Partial<CharacterCoreProfile>;

function normalizeString(value: unknown) {
  return typeof value === 'string' ? semanticText(value.trim(), 220) : '';
}

function normalizeStringList(value: unknown) {
  return Array.isArray(value)
    ? value.map(normalizeString).filter(Boolean).slice(0, 8)
    : [];
}

function supportedPriorities(raw: unknown, source: MemoryItem[], actor: string) {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0,8).flatMap((entry: unknown) => {
    if (!entry || typeof entry !== 'object') return [];
    const { value, evidenceRefs } = entry as Record<string, unknown>;
    if (typeof value !== 'string' || !semanticText(value.trim(),32) || !Array.isArray(evidenceRefs)
      || evidenceRefs.length < 2 || evidenceRefs.length > source.length) return [];
    const items: MemoryItem[] = [];
    for (const ref of evidenceRefs) {
      if (typeof ref !== 'number' || !Number.isInteger(ref)) return [];
      const item = source[ref-1];
      if (!item || item.scope !== 'character_self' || item.ownerId !== actor || !item.sourceEventIds.length
        || !Number.isFinite(item.createdAt) || item.createdAt <= 0) return [];
      items.push(item);
    }
    const distinct = items.some((a,i) => items.slice(i+1).some(b =>
      new Date(a.createdAt).toDateString() !== new Date(b.createdAt).toDateString()
      && a.text.trim() !== b.text.trim() && !a.sourceEventIds.some(id => b.sourceEventIds.includes(id))));
    return distinct ? [semanticText(value.trim(),32)] : [];
  });
}

function normalizeCoreProfilePatch(raw: unknown, source: MemoryItem[], actor: string): CoreProfilePatch | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const patch: CoreProfilePatch = {
    coreDesire: normalizeString(record.coreDesire),
    coreFear: normalizeString(record.coreFear),
    socialMask: normalizeString(record.socialMask),
    values: supportedPriorities(record.values, source, actor),
    sensitivities: normalizeStringList(record.sensitivities),
    perceptionBiases: normalizeStringList(record.perceptionBiases),
    biases: normalizeStringList(record.perceptionBiases),
    interactionHabits: normalizeStringList(record.interactionHabits),
    expressionHabits: normalizeStringList(record.expressionHabits),
    attachmentStyle: normalizeString(record.attachmentStyle),
    conflictStyle: normalizeString(record.conflictStyle),
    unmetNeeds: normalizeStringList(record.unmetNeeds),
    selfImage: normalizeString(record.selfImage),
    hiddenSoftSpots: normalizeStringList(record.hiddenSoftSpots),
  };
  return Object.fromEntries(Object.entries(patch).filter(([, value]) => Array.isArray(value) ? value.length > 0 : Boolean(value))) as CoreProfilePatch;
}

function buildCoreProfileDistillationPrompt() {
  return `你是角色心理档案蒸馏器。根据角色资料、已有核心画像和最近高门槛证据，输出严格 JSON。
目标：更新角色的长期心理档案，而不是复述聊天内容。
要求：
- 支持任意语言输入，输出中文。
- 不要因为单句玩笑就过度改写长期人格。
- 如果已有字段合理，可以保留；只有证据足够时才修正。
- values 按重要性排序，只从本人跨日反复做出的取舍概括。保留原有优先项，只有反复出现的新选择才调整顺序。群友的理由、用户的偏好、假设和事后猜想都不算本人的选择。每项附至少两条不同记录日的 character_self 证据序号，证据不足时省略。
- expressionHabits 只记录多次可见发言共同呈现、且会随关系或处境变化的聊天习惯。用自然语言描述观察，不要输出句号率、语气词频率、固定概率、字数阈值或强制格式；证据不足时省略该字段。
- expressionHabits 会替换过时观察，不得把一次性的口头禅、某个标点或某次情绪反应固化成永久人设。
- 不要输出解释、markdown 或多余字段。

JSON 结构：
{
  "coreProfile": {
    "coreDesire": "长期想得到什么",
    "coreFear": "长期回避或害怕什么",
    "socialMask": "在人前如何保护自己",
    "values": [{"value":"简短的价值取向","evidenceRefs":[1,2]}],
    "sensitivities": ["敏感点/痛点"],
    "perceptionBiases": ["容易如何误读他人或局面"],
    "interactionHabits": ["互动习惯"],
    "expressionHabits": ["基于多次可见发言的可变表达习惯"],
    "attachmentStyle": "关系/依恋倾向",
    "conflictStyle": "冲突处理方式",
    "unmetNeeds": ["未满足需求"],
    "selfImage": "他以为自己是什么样的人",
    "hiddenSoftSpots": ["不轻易承认的柔软点"]
  }
}`;
}

export function mergeCoreProfilePatch(current: CharacterCoreProfile | undefined, patch: CoreProfilePatch | null): CharacterCoreProfile {
  const base = {
    ...DEFAULT_CORE_PROFILE,
    ...(current || {}),
    valuePriority: current?.valuePriority || [],
    values: current?.values || current?.valuePriority || [],
    biases: current?.biases || [],
    sensitivities: current?.sensitivities || [],
    perceptionBiases: current?.perceptionBiases || current?.biases || [],
    interactionHabits: current?.interactionHabits || [],
    expressionHabits: current?.expressionHabits || [],
    unmetNeeds: current?.unmetNeeds || [],
    hiddenSoftSpots: current?.hiddenSoftSpots || [],
  };
  if (!patch) return base;
  const pickText = (key: keyof CharacterCoreProfile) => normalizeString(patch[key]) || (typeof base[key] === 'string' ? base[key] : '');
  const mergeList = (currentList: string[] | undefined, patchList: string[] | undefined) => {
    const seen = new Set<string>();
    return [...(currentList || []), ...(patchList || [])]
      .map((item) => item.trim())
      .filter(Boolean)
      .filter((item) => {
        if (seen.has(item)) return false;
        seen.add(item);
        return true;
      })
      .slice(-8);
  };
  // The first two priorities guide ordinary replies. Retain legacy priorities
  // even when the newer values array exists but is empty.
  const values = [...new Set([...(patch.values?.length ? patch.values : patch.valuePriority || []),
    ...base.valuePriority, ...base.values].map(v => v.trim()).filter(Boolean))].slice(0,8);
  const perceptionBiases = mergeList(base.perceptionBiases || base.biases, patch.perceptionBiases || patch.biases);
  return {
    ...base,
    coreDesire: pickText('coreDesire'),
    coreFear: pickText('coreFear'),
    socialMask: pickText('socialMask'),
    values,
    valuePriority: values,
    sensitivities: mergeList(base.sensitivities, patch.sensitivities),
    perceptionBiases,
    biases: perceptionBiases,
    interactionHabits: mergeList(base.interactionHabits, patch.interactionHabits),
    // Expression habits describe the current observed voice, not permanent rules.
    // A fresh LLM observation replaces stale ones rather than accumulating quirks forever.
    expressionHabits: patch.expressionHabits?.length ? patch.expressionHabits.slice(-5) : base.expressionHabits,
    attachmentStyle: pickText('attachmentStyle'),
    conflictStyle: pickText('conflictStyle'),
    unmetNeeds: mergeList(base.unmetNeeds, patch.unmetNeeds),
    selfImage: pickText('selfImage'),
    hiddenSoftSpots: mergeList(base.hiddenSoftSpots, patch.hiddenSoftSpots),
  };
}

export async function distillCharacterCoreProfileWithLlm(api: APIConfig, character: AICharacter): Promise<CharacterCoreProfile | null> {
  const source = buildDistillationSource(character, 'character');
  if (!source.length) return null;
  const dated = source.map(item => ({...item, text: '记录日' + new Date(item.createdAt).toLocaleDateString('zh-CN') + ' ' + item.text}));
  const raw = await generateJsonResponse(api, buildCoreProfileDistillationPrompt(), [
    { role: 'user', content: `${buildCharacterAnalysisContext(character)}\n\n最近高门槛证据：\n${buildMemoryAnalysisEvidenceBlock(dated)}` },
  ], { aiUsage: { type: 'character_core_profile', label: '蒸馏角色核心画像', scope: 'character', resourceId: character.id } });
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const patch = normalizeCoreProfilePatch('coreProfile' in parsed ? parsed.coreProfile : parsed, source, character.id);
  return patch && Object.keys(patch).length ? mergeCoreProfilePatch(character.coreProfile, patch) : null;
}
