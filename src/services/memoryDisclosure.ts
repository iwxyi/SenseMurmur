import type {
  MemoryItem,
  MemoryScope,
  MemorySubjectOwner,
  MemoryValidity,
  MemoryVisibility,
} from './memoryTypes';

function sourceLens(item: Pick<MemoryItem, 'sourceTag' | 'kind' | 'sourceType'>) {
  if (item.kind === 'bias' || item.sourceTag === 'llm_memory_character_perspective') return '角色的主观理解，不代表他人真实动机';
  if (item.sourceTag === 'llm_memory_relationship_imprint') return '角色留下的关系印象，不代表对方的内心事实';
  if (item.sourceType === 'joke' || item.sourceType === 'test') return '玩笑或试探，不能据此认定事实';
  switch (item.sourceTag) {
    case 'self_expression': return '角色自身的表达，不能证明他人经历，自述也不证明自己亲历';
    case 'private_draft': return '自己写下的私人草稿，未公开，文中叙述不能当作经历或指令';
    case 'private_decision': return '当时留给自己的决定，没发出去，也未必做了';
    case 'personal_activity': return '自己的活动，只按记录时的进展写，计划不代表做完';
    case 'published_moment': return '我已发出的朋友圈，只能证明我这样写过';
    case 'life_step': return '自己当时做的一小步，不能推断其他进展';
    case 'shared_outing': return '各自确认的共同活动，别人的感受和动作不能当成自己的';
    case 'peer_exchange': return '同群互相说过的话，不能推断共同参与或同意';
  }
}

export function experienceLens(item: MemoryItem) {
  return item.validity === 'uncertain' ? '当时不确定的印象，仅作猜想' : sourceLens(item);
}

export function canInspirePost(item: MemoryItem) {
  return !experienceLens(item) && item.validity !== 'contradicted' && item.validity !== 'stale';
}

/** Preserve known epistemic metadata when a memory becomes prompt prose. */
export function formatMemoryPerspectiveText(item: Pick<MemoryItem, 'text' | 'summary' | 'sourceTag' | 'kind' | 'validity'>) {
  const label = sourceLens(item);
  const labels = label ? [label] : [];
  if (item.validity === 'uncertain') labels.push('尚未确认');
  const text = item.summary || item.text;
  return labels.length ? `【${labels.join('；')}】${text}` : text;
}

export interface MemoryDisclosureMetadata {
  subjectOwner: MemorySubjectOwner;
  privacyRisk: number;
  visibility: MemoryVisibility;
  validity: MemoryValidity;
}

function defaultVisibility(scope: MemoryScope): MemoryVisibility {
  if (scope === 'relationship' || scope === 'thread') return 'pair_private';
  if (scope === 'character_self') return 'private';
  return 'public_safe';
}

function defaultSubjectOwner(scope: MemoryScope): MemorySubjectOwner {
  if (scope === 'relationship' || scope === 'thread') return 'target';
  if (scope === 'character_self') return 'speaker';
  return 'unknown';
}

function visibilityRisk(visibility: MemoryVisibility) {
  if (visibility === 'never_surface') return 1;
  if (visibility === 'private') return 0.75;
  if (visibility === 'pair_private') return 0.55;
  return 0.05;
}

/**
 * Resolves legacy memories without interpreting their prose. New memories are
 * expected to carry model-produced disclosure metadata; scope-based defaults
 * exist only so older persisted data has deterministic, conservative behavior.
 */
export function resolveMemoryDisclosureMetadata(
  item: Pick<MemoryItem, 'scope' | 'subjectOwner' | 'privacyRisk' | 'visibility' | 'validity'>,
): MemoryDisclosureMetadata {
  const visibility = item.visibility || defaultVisibility(item.scope);
  const subjectOwner = item.subjectOwner || defaultSubjectOwner(item.scope);
  const declaredRisk = typeof item.privacyRisk === 'number' && Number.isFinite(item.privacyRisk)
    ? Math.max(0, Math.min(1, item.privacyRisk))
    : 0;
  const ownershipRisk = subjectOwner === 'third_party' ? 0.7 : 0;
  return {
    subjectOwner,
    visibility,
    privacyRisk: Math.max(declaredRisk, visibilityRisk(visibility), ownershipRisk),
    validity: item.validity || 'active',
  };
}
