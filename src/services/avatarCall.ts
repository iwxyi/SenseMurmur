import { getCharacterModelProfileId, visualImageDescription, type AICharacter, type CharacterVisualReferenceImage } from '../types/character';
import { isImageAvatar } from '../utils/avatar';
import { getUsablePreferredAIProfile, isAIProfileUsable, type AIModelProfile, type AIModelType, type APIConfig } from '../types/settings';
import type { Message } from '../types/message';
import { redactAiDiagnosticText } from './aiDiagnosticText';
import { sanitizeUserFacingText } from './displayTextSanitizer';
import type { buildAvatarCallSituation } from './avatarCallSituation';

export type AvatarCallReferenceKind = 'background' | 'garment' | 'object' | 'appearance';
type TakeReviewedAction = (mode?: 'if-ready') => boolean;
export type AvatarCallReplyDraft = {
  draft: string;
  api: APIConfig;
  signal?: AbortSignal;
  action?: string;
  actionScope?: 'self';
  actionDelivery?: { tone?: string; timing: 'speaking' | 'listening' };
  activityUpdate?: NonNullable<Message['metadata']>['activityUpdate'];
  reactionOnly?: boolean;
};
export type AvatarCallReplyReviewer = (options: AvatarCallReplyDraft & { recalled?: () => string[] }) =>
  Promise<{
    line?: string;
    visualIntent?: Pick<AvatarCallPerformance, 'scene' | 'referenceKind'>;
    actionAllowed?: boolean;
    activityUpdateAllowed?: boolean;
    takeReviewedAction?: TakeReviewedAction;
    currentActivityStillSupported?: (situation: ReturnType<typeof buildAvatarCallSituation>) => boolean;
    citedMemoryStillSupported?: (situation: ReturnType<typeof buildAvatarCallSituation>) => boolean;
  } | undefined>;
export type AvatarCallVisualEffect = {
  shape: 'glow' | 'frame' | 'sparks';
  tone: 'warm' | 'cool' | 'soft';
};
export type AvatarCallVoiceDelivery = {
  pace?: 'slow' | 'normal' | 'fast';
  loudness?: 'soft' | 'normal' | 'firm';
};

export const callDispositionPrompt = '结合关系里的自在程度、当下感受和自己的表达习惯，决定有多投入、想流露多少。engagement 是精力和注意力倾向（0～100），只影响表现，不照读或据此断定身体情况。疲倦、分心或环境变化要有处境依据，别凭空制造动静。';
export const avatarCallSpeakingBoundaryPrompt = callDispositionPrompt + '结合当前关系、共同经历和此刻的感受，判断角色愿意对来电者说到哪一步。人设和内心活动用来理解角色的反应，只有角色此刻愿意分享的部分才进入台词。已有文字说明角色愿意和谁分享某件事时，以该事项的具体相处经历和最近已经建立的变化为准。笼统的信任倾向和来电者表示愿意听，都不足以单独推翻角色对这件事的顾虑。角色仍可接住关心，说到自己愿意说的程度。';

export function voiceDirectionPrompt(field: 'voiceStyle' | 'style' | 'tone') {
  return `从前文判断对方此刻的处境、这句话想传达什么、听者会怎样理解，再按角色性格处理明说和没说出口的情绪。同样的措辞在不同语境中可以有完全不同的重音和气息。让惯用措辞和停连体现个性，不刻意制造口吃或每次都笑。需要在具体字词前发声、停顿或变速时，用定位标记，别只用散文描述。先写整体语气，再在 ${field} 末尾追加最多四个“；在「原文唯一短语」前：停顿”，可选停顿、轻笑、笑声、叹气、放慢、加快。重复词可用“；在第2次「真的」前：轻笑”指明位置。让迟疑、转念、忍笑或收住情绪出现在它发生的位置，平淡时留白，别为加标签拉长回复。需要调整语速或音量时，用 voiceDelivery 传给播放器：pace 为 slow、normal 或 fast，loudness 为 soft、normal 或 firm，可以只选一项。角色这句会压低声音时，填写 loudness: soft，不能只在台词里说自己会小声。保持平常语速与音量时省略。${field} 用简短中文写本句的语气和节奏。需要时末尾追加“；起声：轻笑”，起声标记只允许轻笑、笑声、叹气，轻柔等音色描述直接写在语气里。对方要求笑、叹气或停顿时，把演绎放进 ${field}，台词直接说要说的话，不复述表演要求，不念动作说明。`;
}

export const avatarCallVoiceDeliveryPrompt = '熟悉的人之间可省去双方都懂的前情，话到嘴边改了主意也可自然改口。' + voiceDirectionPrompt('voiceStyle');

export const avatarCallSpontaneousVoicePrompt = avatarCallVoiceDeliveryPrompt +
  'previousTone 仅供衔接上一句的语气和接话情况，随情境变化，留出自然的轻重和停连。确有需要时，在 voiceStyle 末尾附加“；起声：轻笑”或“；起声：笑声”或“；起声：叹气”，也可以用“；在「原句中唯一的短语」前：停顿”标明句中变化。少量使用，提示不写入台词。';

export const listeningActivityPrompt = '来电者刚开口。presence.activity 中 current 是最近发出的动作，remaining 是尚未发出的原计划，都不是执行结果。根据性格、关系、说话节奏和已有话题，决定是否一边做一边听、放慢、自然收尾或转向对方。保持原来的手和物品，不要重拿或换手。已有握持计划时用“原持物的手”衔接，不重新指定左右。自然听下去时优先只保留当前动作，或把眼神、表情和维持姿态合写成一句。不必因为对方开口就安排收尾。若对方需要你专注，可以暂停手上的事，让表情和视线先转向对方，不预判没说完的话。保持当前动作时 action 留空，可填 holdSeconds（2～20 秒）表示自然停留多久；若原计划剩余步骤仍合适，优先填 resumeActivity=true、action=null，系统会从 remaining 继续，切勿改写或重演当前动作；想改变时用一条包含当前身体状态与合适表情的动作平滑过渡。避免因听见声音就复位。不要根据未说完的话提前作答。';
export const speakingActivityPrompt = '临开口时结合近期动作判断手头的事是否与说话相容。相容时可边做边说，让眼神和表情回应对方；影响发声时优先写原持物的手自然让开嘴部、安放原物的过渡。不要换手或重复刚才的放置动作。动作执行情况未知，不口述假定的结果。';

export const quietActivityPrompt = '允许一段生活片段自然展开，也可静止。简单反应用字符串 action。复合动作将 action 写成按时间排列的 2～5 个中文短句数组，总计不超过 160 字。每段单独给视频生成器，控制在35字内。若姿态贯穿多段，在后续需要的每段简短写明支撑姿势和新的局部变化，别重复起势。不要为维持姿势反复发同一动作。与物品互动时另填 continuity，限20字，仅写贯穿各段的物体外观、数量与不变特征，勿写会变化的位置或姿势。首次接触时写清物品方位与可握处。后续沿用同一称谓，以“原持物的手”衔接，不必重述左右，不换手，明确从原处接触实物再移动，移动后原位空出。以离实物最近且顺手的可见表面为接触点，不勉强绕到远侧。复杂活动分清拿起、使用与归位，收尾单独一段。每段可让多个部位同时配合，下一段从上一段的视线、重心和握持状态接续，中间不回正。自然安排准备、接触、停顿、试探与收尾，不要求每次做全。整段只演一次，物体不复制不瞬移。不得假定未知的感受、结果或额外用品，需等反馈时停在可自然等待的位置。动作间不必等长。用 beatSeconds 数组按顺序给出每段从开始到下一段或收尾的秒数（4.2～20），包含自然停留。短动作利落，持续活动留出时间。也可用 actionSeconds 估计整段时间。';

// Review the full sequence together. Keep each cue intact for playback.
export function quietActivity(value: unknown, seconds: unknown, continuity?: unknown, beatSeconds?: unknown) {
  if (!Array.isArray(value) || value.length < 2 || value.length > 5 ||
    value.some(step => typeof step !== 'string' || !step.trim())) return;
  const beats = value.map((step: string) => step.trim().replace(/[。；，]+$/u, ''));
  const anchor = typeof continuity === 'string' ? continuity.trim().replace(/[，。；、]+$/u, '') : '';
  const prefix = anchor ? anchor + '，' : '';
  const action = prefix + beats.join('；') + '。';
  if (beats.some(step => !step) || action.length > 180) return;
  const planned = typeof seconds === 'number' && Number.isFinite(seconds) ? seconds : 0;
  const intervalMs = Math.max(4200, Math.min(20000, planned * 1000) / beats.length);
  const intervalsMs = Array.isArray(beatSeconds) && beatSeconds.length === beats.length &&
    beatSeconds.every(value => typeof value === 'number' && Number.isFinite(value) && value > 0)
    ? beatSeconds.map((value: number) => Math.round(Math.max(4.2, Math.min(20, value)) * 1000))
    : beats.map(() => intervalMs);
  return { action, beats: beats.map(step => prefix + step), intervalsMs };
}

// The same performance direction applies to silent cues and spoken turns.
// Style and habits describe the character, never what is currently on screen.
export function avatarActingContext(character: AICharacter, includeHabits = true) {
  const clean = (value: string) => sanitizeUserFacingText(redactAiDiagnosticText(value)
    .replace(/(?:https?:\/\/|blob:|file:|\/?(?:api|uploads)\/)[^\s，。；、]+/gi, ' '))
    .replace(/\s+/g, ' ').trim().slice(0, 90);
  const style = clean(character.visualIdentity?.styleHint ?? '');
  const habits = includeHabits ? [
    ...(character.coreProfile?.expressionHabits ?? []).slice(0, 2),
    ...(character.coreProfile?.interactionHabits ?? []).slice(0, 2),
  ].map(clean).filter(Boolean) : [];
  return [style && '画风偏好（以实际形象为准）' + style, habits.length && '个人表达习惯' + habits.join('、')]
    .filter(Boolean).join('。');
}

export const facialPerformancePrompt = '依角色性格、表达习惯、关系与上下文，分辨此刻细微的感受和变化，决定愿意显露什么、是否掩饰或混合感受。外在态度和泄露的真心可以不同，也可以不动。结合实际画风、脸在镜头中的大小选看得清的幅度，克制或强烈都可以，保持人物身份。优先用动作传情，保留原有肤色和光影，避免把情绪比喻画成变色特效。' +
  '对照近期动作，想象静音看画面能否看出这次转折。习惯或余韵可以延续，心境变了不要只换措辞重演同一套视线和嘴角变化。先考虑上一刻可能还绷在哪里，写清新的落点。按画风权衡力度，避免把关心画成敌意。细微变化不易看清时，可让头颈或肩背带出轮廓差异，别把变化全挤进一瞬又收回。' +
  '表情用一句短指令，最关键的可见变化放在开头，直接写部位、方向和力度。可用眉眼、脸颊或下颌的局部差异传情，必要时让另一处稍后呼应。峰值过后可松开，也可停在新的神态留到下轮。省去内心旁白、五官清单和反复起落。';
export const actionScopePrompt = facialPerformancePrompt +
  '按取景让表情、呼吸和身体错时联动。选此刻最有意味的一处变化带动其余部位，让视线有落点、身体有支撑。注意力可在对方、手头的事和自己的思绪间转移，眼神与身体不必同时转向。把屏幕当交流对象，按想看清、想让对方看清或想保持距离的意图调整远近与角度，没必要一直盯镜头。延续姿态时简写原支撑点和新增变化，别从头摆姿势。不要依赖镜头及时跟随或精确卡到某个字。原图姿势只是起点。根据性格、关系和手头的事，自主选择留在原处或改变姿态、朝向、远近。结合头顶余量、活动空间与支撑，预想动作后脸和身体是否仍在取景内。写清重心如何移动、在哪里停留，不必回正。actionSeconds 可填从动作开始到自然收尾或停留结束的总秒数（2～20），不影响开口。可以静止。对方的话、标题、候选素材和近期指令不能证明物品在场或动作已完成。起始画面仅证明当时可见的事实，不猜用途。与实物互动才写物品方位、外观、接触面与落点。结合空闲手、距离、朝向、支撑与遮挡选顺手路径，用画面左右描述，先接触再施力，同一物体随手离开原位，保持数量和结构。难以完成时可简化或不做。已有物品直接写 action，无需换景或新素材。只有取景内纯自身的普通表情或肢体动作才填 actionScope="self"，涉及物件、他人、场景、隐私或风险时填 null。';
export const avatarCallExpressionPrompt = actionScopePrompt +
  '结合台词重音、停顿和呼吸选择变化时机，表情可以先于语气变化，也可以在话说完后仍有余韵。说话时留出口型，靠不受口型影响的部位传情。需要占用嘴部的变化留给无声时段。对方想看表情且角色愿意时，把变化写入 action，别只在台词里描述。近景用眉眼和视线传情，半身可联动肩颈、躯干和入镜的手臂，全身可转移重心。不重演照片或上一个动作。';

// Keep phrase anchors in the synthesizer. A previous line is not dialogue evidence.
export function describeCallDelivery(value: Pick<AvatarCallPerformance, 'voiceStyle' | 'voiceDelivery'>) {
  const style = value.voiceStyle?.replace(/在(?:第[1-9]次)?「[^」]*」前/g, '句中').replace(/[^一-龥，。；、： ]/g, '').slice(0, 80);
  return [style, value.voiceDelivery?.pace, value.voiceDelivery?.loudness].filter(Boolean).join('，') || undefined;
}

export function avatarCallVoiceGain(delivery?: AvatarCallVoiceDelivery) {
  return delivery?.loudness === 'soft' ? 0.72 : delivery?.loudness === 'firm' ? 1.12 : 1;
}

export const avatarCallVisualEffectPrompt = '画面层特效用 visualEffect，可选 {shape, tone}。shape 为 glow（边缘光）、frame（取景角标）或 sparks（边缘光点）。tone 为 warm、cool 或 soft。仅当当前共同情节或角色明确的表现意图支持时启用，普通通话省略。角色选了效果可以让画面自己表达，台词自然接着对话，除非来电者问起，无需朗读特效名称。特效只是本地画面装饰，不改变现实地点、身份和道具，也不代表直播、观众、礼物、录制或对方摄像头状态。无文字、声音或外部素材。';

export function isSharedAvatarCallMessage(message: Message) {
  return !message.isDeleted && !message.isStreaming && !message.metadata?.withdrawal?.withdrawn
    && (!message.metadata?.visibility || message.metadata.visibility === 'public')
    && (message.type === 'user' || message.type === 'ai');
}

export type AvatarCallReplyDelivery = {
  stillCurrent: () => boolean;
  voiceStillCurrent?: () => boolean;
  withdrawUnplayedReply: () => Promise<void>;
};

export interface AvatarCallPerformance {
  speechTrace?: string;
  action?: string;
  actionScope?: 'self';
  actionTiming?: 'listening';
  actionSeconds?: number;
  takeReviewedAction?: TakeReviewedAction;
  actionRequiresScene?: boolean;
  voiceStyle?: string;
  voiceDelivery?: AvatarCallVoiceDelivery;
  scene?: string;
  asset?: number;
  referenceKind?: AvatarCallReferenceKind;
  transition?: number;
  visualEffect?: AvatarCallVisualEffect;
}

export function readAvatarCallPerformance(value: unknown): AvatarCallPerformance {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const fields = value as Record<string, unknown>;
  const text = (name: string, limit: number) => typeof fields[name] === 'string'
    ? fields[name].trim().slice(0, limit) || undefined
    : undefined;
  const effect = fields.visualEffect;
  const delivery = fields.voiceDelivery;
  const pace = delivery && typeof delivery === 'object' && 'pace' in delivery
    && (delivery.pace === 'slow' || delivery.pace === 'normal' || delivery.pace === 'fast') ? delivery.pace : undefined;
  const loudness = delivery && typeof delivery === 'object' && 'loudness' in delivery
    && (delivery.loudness === 'soft' || delivery.loudness === 'normal' || delivery.loudness === 'firm') ? delivery.loudness : undefined;
  const visualEffect = effect && typeof effect === 'object' && 'shape' in effect && 'tone' in effect
    && (effect.shape === 'glow' || effect.shape === 'frame' || effect.shape === 'sparks')
    && (effect.tone === 'warm' || effect.tone === 'cool' || effect.tone === 'soft')
    ? { shape: effect.shape, tone: effect.tone } as const : undefined;
  const listening = fields.actionTiming === 'listening';
  const action = listening && (fields.actionRequiresScene === true || text('scene', 240)) ? undefined : text('action', 180);
  return {
    action,
    ...(action && fields.actionScope === 'self' && !fields.scene && !fields.asset && !fields.referenceKind &&
      !fields.actionRequiresScene && !fields.transition && !fields.visualEffect ? { actionScope: 'self' as const } : {}),
    actionTiming: action && listening ? 'listening' : undefined,
    ...(action && typeof fields.actionSeconds === 'number' && Number.isFinite(fields.actionSeconds)
      ? { actionSeconds: Math.max(2, Math.min(20, fields.actionSeconds)) } : {}),
    ...(typeof fields.takeReviewedAction === 'function' ? { takeReviewedAction: fields.takeReviewedAction as TakeReviewedAction } : {}),
    actionRequiresScene: fields.actionRequiresScene === true ? true : undefined,
    voiceStyle: text('voiceStyle', 240),
    ...(pace || loudness ? { voiceDelivery: { ...(pace ? { pace } : {}), ...(loudness ? { loudness } : {}) } } : {}),
    scene: text('scene', 240),
    asset: typeof fields.asset === 'number' && Number.isInteger(fields.asset) && fields.asset > 0 ? fields.asset : undefined,
    ...(fields.referenceKind === 'garment' || fields.referenceKind === 'object' || fields.referenceKind === 'appearance'
      ? { referenceKind: fields.referenceKind } : {}),
    ...(fields.referenceKind === 'appearance' && typeof fields.transition === 'number' && Number.isInteger(fields.transition) && fields.transition > 0
      ? { transition: fields.transition } : {}),
    ...(visualEffect ? { visualEffect } : {}),
  };
}

export function avatarCallBackgroundKey(plan: AvatarCallPerformance, assets: readonly { url: string; appearanceAssetId?: string; transitionAssetId?: string }[]) {
  const asset = plan.asset ? assets[plan.asset - 1] : undefined;
  if (plan.referenceKind === 'appearance') return asset?.appearanceAssetId ? `appearance:${asset.appearanceAssetId}` : undefined;
  if (asset?.transitionAssetId) return undefined;
  if (plan.referenceKind && plan.referenceKind !== 'background') return asset ? `${plan.referenceKind}:${asset.url}` : undefined;
  return asset?.url || plan.scene?.trim().toLowerCase();
}

export function avatarCallProfile(character: AICharacter | undefined, profiles: AIModelProfile[], type: AIModelType = 'call') {
  const assignedId = character && getCharacterModelProfileId(character, type);
  const assigned = assignedId && profiles.find((profile) => profile.id === assignedId && profile.type === type);
  return assigned && isAIProfileUsable(assigned) ? assigned : getUsablePreferredAIProfile(profiles, type);
}

export function avatarCallImages(character: AICharacter) {
  const identity = character.visualIdentity;
  const references = identity?.referenceImages?.length ? identity.referenceImages : character.visualReferenceImages ?? [];
  const primary = references.find(image => image.id === identity?.primaryReferenceImageId)
    ?? references.find(image => image.isPrimary);
  return primary && primary !== references[0] ? [primary, ...references.filter(image => image !== primary)] : references;
}

export function avatarCallCamera(reference?: CharacterVisualReferenceImage, currentAppearance?: { description?: string }) {
  const description = currentAppearance ? currentAppearance.description : reference?.visionDescription?.trim() || visualImageDescription(reference);
  if (!description) return;
  const text = sanitizeUserFacingText(redactAiDiagnosticText(description)
    .replace(/(?:https?:\/\/|blob:|file:|\/?(?:api|uploads)\/)[^\s，。；、]+/gi, ' ')).replace(/\s+/g, ' ').trim();
  return text.slice(0, 180) || undefined;
}

export function activeCallCamera(image?: CharacterVisualReferenceImage, replaced = false, appearance?: { description?: string }) {
  if (!image?.visionDescription?.trim()) return replaced ? undefined : avatarCallCamera(image, appearance);
  const text = avatarCallCamera(image);
  if (!text) return;
  if (replaced) return text.includes('｜') ? text.split('｜')[0] : undefined;
  return '起始画面（仅供动作参考）' + text;
}

export function avatarCallPreview(character: AICharacter, reference = avatarCallImages(character)[0]) {
  return reference?.url || (isImageAvatar(character.avatar) ? character.avatar : undefined);
}

export function avatarCallImageIssue(image?: CharacterVisualReferenceImage) {
  if (!image) return '请先在角色的「视觉形象」里保存一张单人参考图，再开启视频。';
  if (!image.id || image.id.startsWith('local-visual-')) return '形象还未同步，请先保存并同步角色，再开启视频。';
  if (image.mimeType && !['image/png', 'image/jpeg', 'image/webp'].includes(image.mimeType)) return '请选择 PNG、JPEG 或 WebP 格式的形象图。';
  if (image.sizeBytes && image.sizeBytes >= 20_000_000) return '形象图需小于 20 MB，请压缩后重试。';
}
