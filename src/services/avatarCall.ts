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
  actionDelivery?: { tone?: string; timing: 'speaking' | 'listening' };
  activityUpdate?: NonNullable<Message['metadata']>['activityUpdate'];
  reactionOnly?: boolean;
};
export type AvatarCallReplyReviewer = (options: AvatarCallReplyDraft & { recalled?: () => string[] }) =>
  Promise<{
    line?: string;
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

export const avatarCallSpeakingBoundaryPrompt = '结合当前关系、共同经历和此刻的感受，判断角色愿意对来电者说到哪一步。人设和内心活动用来理解角色的反应，只有角色此刻愿意分享的部分才进入台词。已有文字说明角色愿意和谁分享某件事时，以该事项的具体相处经历和最近已经建立的变化为准。笼统的信任倾向和来电者表示愿意听，都不足以单独推翻角色对这件事的顾虑。角色仍可接住关心，说到自己愿意说的程度。';

export const avatarCallVoiceDeliveryPrompt = '根据关系、情绪、性格和处境，一起决定台词与实际的说话方式。需要调整语速或音量时，用 voiceDelivery 传给播放器：pace 为 slow、normal 或 fast，loudness 为 soft、normal 或 firm，可以只选一项。角色这句会压低声音时，填写 loudness: soft，不能只在台词里说自己会小声。保持平常语速与音量时省略。voiceStyle 写本句的语气和节奏。起声标记只允许轻笑、笑声、叹气，轻柔等音色描述直接写在语气里。对方要求笑、叹气或停顿时，把演绎放进 voiceStyle，台词直接说要说的话，不复述表演要求，不念动作说明。';

export const avatarCallSpontaneousVoicePrompt = avatarCallVoiceDeliveryPrompt +
  'previousTone 仅供衔接上一句已播的语气，随情境变化，留出自然的轻重和停连。确有需要时，在 voiceStyle 末尾附加“；起声：轻笑”或“；起声：笑声”或“；起声：叹气”，也可以用“；在「原句中唯一的短语」前：停顿”标明句中变化。少量使用，提示不写入台词。';

export const avatarCallExpressionPrompt = '从角色本人的表达习惯和当下感受出发，先决定这句话怎么说，再决定是否用 action。让语气、眉眼和身体表达同一层意思。对方想看表情且角色愿意时，把可见的变化写入 action，哪怕只是眼神短暂柔和下来，别只在台词里描述。选择一个最有表现力的变化，其他部位自然跟随。声音和动作的强弱可以不同，角色在掩饰心情或打趣时也能有意反差。熟悉的细节、意外或欲言又止，都可以让神态先有反应，无需等对方要求。结合角色惯常神态、心情和亲疏，写一个短暂、自然收住的可见变化。说话时留出口型。近景用眉眼和视线传情；半身或全身时，让肩颈、上身或重心随语气自然变化。用一个有方向的动作带动相邻部位，顺势落稳。保持原取景和原有坐姿或站姿，不为做动作改变镜头。避免持续歪头、定格摆拍和换词重复上个动作。同样一句话也要有这个人的习惯和分寸，避免每次把一种语气配成同一种动作。参考图中喝水或整理头发等短动作应自然收住，避免持续重复。';

// Keep phrase anchors in the synthesizer. A previous line is not dialogue evidence.
export function describeCallDelivery(value: Pick<AvatarCallPerformance, 'voiceStyle' | 'voiceDelivery'>) {
  const style = value.voiceStyle?.replace(/在「[^」]*」前/g, '句中').replace(/[^一-龥，。；、： ]/g, '').slice(0, 80);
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
  action?: string;
  actionTiming?: 'listening';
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
    actionTiming: action && listening ? 'listening' : undefined,
    ...(typeof fields.takeReviewedAction === 'function' ? { takeReviewedAction: fields.takeReviewedAction as TakeReviewedAction } : {}),
    actionRequiresScene: fields.actionRequiresScene === true ? true : undefined,
    voiceStyle: text('voiceStyle', 120),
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
  const description = currentAppearance ? currentAppearance.description : visualImageDescription(reference);
  if (!description) return;
  const text = sanitizeUserFacingText(redactAiDiagnosticText(description)
    .replace(/(?:https?:\/\/|blob:|file:|\/?(?:api|uploads)\/)[^\s，。；、]+/gi, ' ')).replace(/\s+/g, ' ').trim();
  return text.slice(0, 180) || undefined;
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
