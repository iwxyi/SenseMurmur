import { getVisualRequirements, type AICharacter } from '../types/character';
import type { AIModelProfile, APIConfig, AvatarGenerationSettings } from '../types/settings';
import { getPreferredAIProfile, isAIProfileUsable } from '../types/settings';
import { avatarGenerationQueue } from './avatarGenerationQueue';
import { generateResponse } from './aiClient';
import { buildFallbackCharacterVisualGenerationPlan, generateCharacterVisualGenerationPlan, parseGeneratedJsonPayload } from './characterGenerator';
import { prepareCharacterShot } from './characterSheet';
import { notifyDiagnosticToast } from './diagnostics';

export interface AvatarPromptCharacterInput {
  id: string;
  name: string;
  background?: string;
  speakingStyle?: string;
  expertise?: string[];
  group?: string | null;
  personality?: Partial<Record<'openness' | 'extroversion' | 'agreeableness' | 'neuroticism' | 'humor' | 'creativity' | 'assertiveness' | 'empathy', number>>;
  speechProfile?: AICharacter['speechProfile'];
  coreProfile?: AICharacter['coreProfile'];
  visualIdentity?: AICharacter['visualIdentity'];
}

interface AvatarGenerationPlan {
  prompt: string;
  negativePrompt: string;
  fallbackUsed: boolean;
}

function describePersonality(character: AvatarPromptCharacterInput, language: 'zh' | 'en') {
  const p = character.personality || {};
  const traits: string[] = [];
  if ((p.extroversion || 0) >= 65) traits.push(language === 'zh' ? '外向张扬' : 'outgoing and expressive');
  if ((p.agreeableness || 0) >= 65) traits.push(language === 'zh' ? '亲和温柔' : 'warm and kind');
  if ((p.neuroticism || 0) >= 65) traits.push(language === 'zh' ? '敏感脆弱' : 'sensitive and fragile');
  if ((p.openness || 0) >= 65 || (p.creativity || 0) >= 65) traits.push(language === 'zh' ? '想象力强' : 'imaginative');
  if ((p.assertiveness || 0) >= 65) traits.push(language === 'zh' ? '强势有压迫感' : 'assertive and intense');
  if ((p.empathy || 0) >= 65) traits.push(language === 'zh' ? '细腻会照顾人' : 'empathetic and caring');
  if ((p.humor || 0) >= 65) traits.push(language === 'zh' ? '有喜剧感' : 'playful and comedic');
  return traits.join(language === 'zh' ? '、' : ', ');
}

function inferAvatarVisualArchetypes(character: AvatarPromptCharacterInput, language: 'zh' | 'en') {
  const expertiseText = (character.expertise || []).join(' ').toLowerCase();
  const backgroundText = character.background?.toLowerCase() || '';
  const speechText = character.speakingStyle?.toLowerCase() || '';
  const groupText = character.group?.toLowerCase() || '';
  const coreText = [
    character.coreProfile?.coreDesire,
    character.coreProfile?.coreFear,
    character.coreProfile?.socialMask,
    ...(character.coreProfile?.valuePriority || []),
    ...(character.coreProfile?.biases || []),
    ...(character.coreProfile?.interactionHabits || []),
  ].filter(Boolean).join(' ').toLowerCase();
  const merged = [expertiseText, backgroundText, speechText, groupText, coreText].join(' ');
  const p = character.personality || {};
  const archetypes: string[] = [];

  const cuteSignal = /(可爱|萌|少女|软|甜|治愈|猫|兔|玩偶|二次元|宅|acg|anime|cute|soft|sweet|kawaii|cat|bunny|doll)/.test(merged);
  const coupleSignal = /(情侣|恋爱|cp|恋人|夫妻|伴侣|romance|lover|couple)/.test(merged);
  const matureSignal = /(老师|教授|作家|诗|花|茶|园艺|摄影|书法|奶奶|爷爷|中年|elder|teacher|professor|writer|poetry|flower|tea|garden|calligraphy)/.test(merged);
  const hardboiledSignal = /(警察|军|律师|黑道|杀手|保镖|总裁|反派|战士|机甲|硬汉|police|military|lawyer|mafia|assassin|bodyguard|boss|villain|warrior|mecha)/.test(merged);
  const geekSignal = /(程序|黑客|游戏|动漫|漫画|像素|赛博|科技|code|coder|hacker|game|gaming|manga|pixel|cyber|tech)/.test(merged);

  if (cuteSignal || (p.empathy || 0) >= 70 || (p.neuroticism || 0) >= 70) {
    archetypes.push(language === 'zh'
      ? '可偏轻动漫、软萌、绘本感，必要时可用玩偶、小动物、甜点、饰品等物件象征'
      : 'can lean soft anime, cute storybook, or symbolic motifs like plush toys, animals, sweets, or accessories');
  }
  if (geekSignal || (p.openness || 0) >= 70 || (p.creativity || 0) >= 70) {
    archetypes.push(language === 'zh'
      ? '可偏动漫、像素、赛博、概念设定或带亚文化感的图形化表达'
      : 'can lean anime, pixel, cyber, concept-art, or subculture-coded graphic styles');
  }
  if (matureSignal || ((p.extroversion || 0) <= 40 && (p.assertiveness || 0) <= 45)) {
    archetypes.push(language === 'zh'
      ? '可偏花卉、风景、书卷气、生活物件、留白插画，不一定必须是标准人物正脸'
      : 'can lean floral, scenic, literary, lifestyle-object, or minimal illustration rather than a standard face portrait');
  }
  if (coupleSignal) {
    archetypes.push(language === 'zh'
      ? '允许带一点情侣头像感或成对呼应感，但不要依赖双人构图'
      : 'may carry a matching-couple vibe or paired visual language without requiring a two-person composition');
  }
  if (hardboiledSignal || (p.assertiveness || 0) >= 70) {
    archetypes.push(language === 'zh'
      ? '可偏漫画、海报感、概念插画、硬派剪影或强对比风格，不要默认证件照'
      : 'can lean comic, poster-like, concept illustration, hardboiled silhouette, or high-contrast styling instead of a plain portrait');
  }

  return archetypes.slice(0, 4).join(language === 'zh' ? '；' : '; ');
}

function buildAvatarStyleDirectives(character: AvatarPromptCharacterInput, language: 'zh' | 'en', settings: AvatarGenerationSettings) {
  const expertise = (character.expertise || []).slice(0, 6).join(language === 'zh' ? '、' : ', ');
  const personality = describePersonality(character, language);
  const speech = character.speakingStyle?.trim() || '';
  const catchphrases = (character.speechProfile?.catchphrases || []).slice(0, 3).join(language === 'zh' ? '、' : ', ');
  const socialMask = character.coreProfile?.socialMask?.trim() || '';
  const coreDesire = character.coreProfile?.coreDesire?.trim() || '';
  const coreFear = character.coreProfile?.coreFear?.trim() || '';
  const archetypes = inferAvatarVisualArchetypes(character, language);
  const nonPhotoreal = settings.preferNonPhotorealAvatar;
  if (language === 'zh') {
    return [
      '从角色自己的视角选择愿意长期使用的社交头像。结合个人经历、兴趣和对外形象，选择一个有私人意义的物件、动物、风景意象、插画形象或本人。只画选定的主体。选择非本人时省略人物外貌，画风可独立于形象图。',
      nonPhotoreal
        ? '风格要求：优先非写实头像，并根据角色身份、兴趣、专长、气质选择最贴切的视觉表达，可以是插画、动漫、绘本、图形化、概念设定、卡通、物件象征、花卉、情侣头像感、风景化头像等；也允许脸模板、写真风或偏写实方案，但不要长期收敛成单一画风或几乎全都长得一样。风格必须服从角色特征，整体上保持丰富度与角色差异。'
        : '风格要求：头像应贴合角色人设，可以是写实或风格化，但要避免廉价模板感，并让视觉气质真正反映角色差异。',
      expertise ? `角色专长/兴趣：${expertise}` : '',
      personality ? `角色气质：${personality}` : '',
      speech ? `说话感觉：${speech}` : '',
      catchphrases ? `口头表达线索：${catchphrases}` : '',
      socialMask ? `对外给人的感觉：${socialMask}` : '',
      coreDesire ? `核心欲望：${coreDesire}` : '',
      coreFear ? `核心恐惧：${coreFear}` : '',
      character.group ? `角色圈层/标签：${character.group}` : '',
      archetypes ? `可考虑的视觉方向：${archetypes}` : '',
    ].filter(Boolean).join('\n');
  }
  return [
    'Choose a social avatar this character would personally keep, based on their history, interests and public persona. Pick one meaningful object, animal, landscape motif, illustrated persona or self-portrait. Only show that subject. Omit human features for nonportrait choices. Art direction can differ from the character image.',
    nonPhotoreal
      ? 'Style requirement: prefer non-photoreal avatars. Choose a character-appropriate visual expression based on identity, interests, expertise, and vibe. It may be illustration, anime, storybook, graphic, concept-art, stylized cartoon, symbolic object motif, floral imagery, matching-couple aesthetic, or scenic/iconic avatar language. Face-template, idol-photo, and more realistic portrait solutions are still allowed, but the overall output should not collapse into one repetitive look or make nearly everyone feel visually the same. The style must follow the character and preserve variety across roles.'
      : 'Style requirement: the avatar should fit the character and may be realistic or stylized, but should avoid generic template-like portraits and reflect clear differences between characters.',
    expertise ? `Expertise and interests: ${expertise}` : '',
    personality ? `Vibe and personality: ${personality}` : '',
    speech ? `Speaking vibe: ${speech}` : '',
    catchphrases ? `Speech clues: ${catchphrases}` : '',
    socialMask ? `How they present themselves: ${socialMask}` : '',
    coreDesire ? `Core desire: ${coreDesire}` : '',
    coreFear ? `Core fear: ${coreFear}` : '',
    character.group ? `Social/cultural group tag: ${character.group}` : '',
    archetypes ? `Possible visual direction: ${archetypes}` : '',
  ].filter(Boolean).join('\n');
}

export function buildAvatarPrompt(character: AvatarPromptCharacterInput, language: 'zh' | 'en', settings: AvatarGenerationSettings) {
  return [
    language === 'zh'
      ? `为角色“${character.name.trim() || '未命名角色'}”生成一张聊天头像。`
      : `Generate a chat avatar for the character "${character.name.trim() || 'Unnamed character'}".`,
    character.background?.trim() ? (language === 'zh' ? `角色设定：${character.background.trim()}` : `Character definition: ${character.background.trim()}`) : '',
    getVisualRequirements(character.visualIdentity, language).trim(),
    buildAvatarStyleDirectives(character, language, settings),
    language === 'zh'
      ? '构图要求：单主体、正方形头像。脸部或最具识别性的主体占画面中心 45% 以上，眼神和轮廓清晰，前景明亮、背景简洁且与主体有明度区分；缩小到 40px 仍可辨认。不要远景、多人、复杂场景、大片黑色阴影、文字或水印。'
      : 'Composition requirements: one subject in a square avatar. The face or most recognizable subject fills the central 45%+ of the frame, with clear eyes and silhouette, a bright foreground, and a simple background separated by value contrast. It must remain recognizable at 40px. No distant shot, multiple people, busy scenery, large dark shadows, text, or watermark.',
  ].filter(Boolean).join('\n');
}

function avatarNegativePrompt(language: 'zh' | 'en') {
  return language === 'zh'
    ? '文字、水印、logo、多人、远景、小脸、主体过小、复杂背景、大片黑影、逆光剪影、脸部遮挡、模糊五官、额外肢体、畸形手部、塑料皮肤、蜡像感、廉价证件照、通用棚拍 AI 人像'
    : 'text, watermark, logo, multiple people, distant shot, tiny face, undersized subject, busy background, large dark shadows, backlit silhouette, obscured face, blurred facial features, extra limbs, malformed hands, plastic skin, waxy texture, cheap ID photo, generic studio AI portrait';
}

function avatarDirectorSource(character: AvatarPromptCharacterInput, language: 'zh' | 'en', settings: AvatarGenerationSettings) {
  const visual = character.visualIdentity || {};
  const requirements = getVisualRequirements(visual, language).trim();
  return [
    language === 'zh' ? `角色：${character.name.trim() || '未命名角色'}` : `Character: ${character.name.trim() || 'Unnamed character'}`,
    visual.description?.trim() ? (language === 'zh' ? `稳定外观：${visual.description.trim()}` : `Stable appearance: ${visual.description.trim()}`) : '',
    requirements ? (language === 'zh' ? `画面要求：${requirements}` : `Image requirements: ${requirements}`) : '',
    character.background?.trim() ? (language === 'zh' ? `角色设定：${character.background.trim()}` : `Character definition: ${character.background.trim()}`) : '',
    buildAvatarStyleDirectives(character, language, settings),
  ].filter(Boolean).join('\n');
}

function normalizeAvatarPlan(value: unknown): Omit<AvatarGenerationPlan, 'fallbackUsed'> | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const prompt = typeof raw.prompt === 'string' ? raw.prompt.trim() : '';
  const negativePrompt = typeof raw.negativePrompt === 'string' ? raw.negativePrompt.trim() : '';
  if (prompt.length < 70 || prompt.length > 1300) return null;
  return { prompt, negativePrompt };
}

export function buildFallbackAvatarGenerationPlan(character: AvatarPromptCharacterInput, language: 'zh' | 'en', settings: AvatarGenerationSettings): AvatarGenerationPlan {
  return {
    prompt: buildAvatarPrompt(character, language, settings),
    negativePrompt: [avatarNegativePrompt(language), character.visualIdentity?.negativePrompt?.trim()].filter(Boolean).join(language === 'zh' ? '；' : '; '),
    fallbackUsed: true,
  };
}

export async function generateAvatarGenerationPlan(config: APIConfig, character: AvatarPromptCharacterInput, language: 'zh' | 'en', settings: AvatarGenerationSettings, signal?: AbortSignal): Promise<AvatarGenerationPlan> {
  const source = avatarDirectorSource(character, language, settings);
  const system = language === 'zh'
    ? `你是聊天头像的视觉导演。只返回严格 JSON：{"prompt":"...","negativePrompt":"..."}。prompt 必须是精简、可直接交给图片模型的中文提示词，约 120-260 字。头像的第一目标是缩小到 40px 后仍能识别：只选一个主体，使用面部或最具识别性的核心物件做近景/半身构图，主体占中心大面积；轮廓、主色块和主体与背景的明度分离必须清楚。先决定角色会用什么做头像，再遵守全局画风偏好设计轮廓和主色。仅在选择本人时参考稳定外貌、眼神和微表情。非写实不等于杂乱；不得使用远景、多人、复杂场景、大片暗部、泛滥特效或文字。`
    : `You are a visual director for chat avatars. Return strict JSON only: {"prompt":"...","negativePrompt":"..."}. The prompt must be a compact image-ready English prompt, about 90-170 tokens. The primary goal is recognition at 40px: choose one subject, use a close or bust composition around the face or one unmistakable symbolic subject, and let it occupy most of the center. Silhouette, major color block, and value separation from the background must be clear. Choose the subject the character would use, then apply the global style preference. Use stable appearance, eyes and micro-expression only for self-portraits. Non-photoreal must not become cluttered. Never use distant shots, multiple people, busy scenery, large dark areas, excessive effects, or text.`;
  const request = async (repair = false) => {
    signal?.throwIfAborted();
    const content = await generateResponse(config, system, [{ role: 'user', content: repair
      ? `${source}\n\n上次输出不符合 JSON 或提示词长度。请重新输出仅含 prompt 和 negativePrompt 的合法 JSON。`
      : `${source}\n\n请设计本次头像，并输出最终精简提示词。` }], undefined, { signal, maxTokens: 700, aiUsage: { type: 'character_visual_identity', label: '设计角色头像', scope: 'character' } });
    return normalizeAvatarPlan(parseGeneratedJsonPayload<unknown>(content));
  };
  const plan = await request() || await request(true);
  if (!plan) throw new Error(language === 'zh' ? '头像视觉导演未返回有效方案，请稍后重试。' : 'The avatar visual director did not return a valid plan. Please try again.');
  return { ...plan, negativePrompt: [avatarNegativePrompt(language), character.visualIdentity?.negativePrompt?.trim(), plan.negativePrompt].filter(Boolean).join(language === 'zh' ? '；' : '; '), fallbackUsed: false };
}

export function canAutoGenerateAvatarDraft(input: { name?: string; background?: string; expertise?: string[]; speakingStyle?: string }) {
  return Boolean(input.name?.trim() || input.background?.trim() || input.speakingStyle?.trim() || input.expertise?.length);
}

export async function enqueueAvatarGenerationForCharacter(
  character: AvatarPromptCharacterInput,
  aiProfiles: AIModelProfile[],
  language: 'zh' | 'en',
  settings: AvatarGenerationSettings,
  options?: { signal?: AbortSignal; getSavedId?: () => string | undefined; targetKey?: string; characterId?: string | null; errorReporting?: 'queue' | 'caller' },
): Promise<string> {
  const imageProfile = getPreferredAIProfile(aiProfiles, 'image');
  if (!isAIProfileUsable(imageProfile)) {
    throw new Error(language === 'zh' ? '请先配置可用的默认图片模型' : 'Configure an available default image model first.');
  }
  const textProfile = getPreferredAIProfile(aiProfiles, 'text');
  let plan = buildFallbackAvatarGenerationPlan(character, language, settings);
  let fallbackReason: string | null = null;
  if (!isAIProfileUsable(textProfile)) {
    fallbackReason = language === 'zh' ? '请先配置文本 AI 模型' : 'Configure a text AI model first.';
  } else {
    try {
      plan = await generateAvatarGenerationPlan(textProfile, character, language, settings, options?.signal);
    } catch (error) {
      fallbackReason = error instanceof Error ? error.message : String(error);
    }
  }
  options?.signal?.throwIfAborted();
  if (plan.fallbackUsed) {
    notifyDiagnosticToast({
      message: language === 'zh'
        ? `头像视觉方案生成失败，已使用基础模板继续生成。原因：${fallbackReason || '未返回有效方案'}`
        : `Avatar visual-plan generation failed. Continuing with the base template. Reason: ${fallbackReason || 'No valid plan returned.'}`,
      severity: 'warning',
      location: 'avatar-generation:visual-plan',
    });
  }
  const savedId = options?.getSavedId?.();
  return avatarGenerationQueue.enqueue(
    imageProfile,
    plan.prompt,
    {
      targetKey: savedId ? `character:${savedId}` : options?.targetKey || `character:${character.id}`,
      characterId: savedId || (options?.characterId === undefined ? character.id : options.characterId),
      description: `${character.name.trim() || '未命名角色'} · 头像${plan.fallbackUsed ? '（基础模板）' : ''}`,
      negativePrompt: plan.negativePrompt,
      errorReporting: options?.errorReporting,
    },
  );
}

export async function enqueuePortraitsForNewCharacters(
  characters: AvatarPromptCharacterInput[],
  aiProfiles: AIModelProfile[],
  language: 'zh' | 'en',
) {
  const configured = (type: 'image' | 'text') => aiProfiles.find(profile => profile.type === type && profile.isDefault)
    || aiProfiles.find(profile => profile.type === type);
  const imageProfile = configured('image');
  if (!isAIProfileUsable(imageProfile) || imageProfile.imageCapabilities?.textToImage === false) return;
  const textProfile = configured('text');
  for (const character of characters) {
    if (character.visualIdentity?.referenceImages?.length) continue;
    const { directorInput: input, queue } = prepareCharacterShot({ ...character, visualIdentity: character.visualIdentity ?? undefined },
      character.visualIdentity || {}, imageProfile, language, { create: true });
    if (!imageProfile.imageCapabilities?.referenceImage) notifyDiagnosticToast({
      message: language === 'zh' ? '图片模型未启用参考图，形象图将使用文字描述。' : 'References disabled. Portraits will use text only.',
      severity: 'warning', location: 'character-generation:sheet',
    });
    let plan = buildFallbackCharacterVisualGenerationPlan(input, language);
    if (isAIProfileUsable(textProfile)) {
      try {
        plan = await generateCharacterVisualGenerationPlan(textProfile, input, language);
      } catch (error) {
        console.warn('[portrait-plan]', error instanceof Error ? error.name : 'Generation failed');
        notifyDiagnosticToast({
          message: language === 'zh' ? '未能生成视觉方案，已使用基础模板继续生成。' : 'Using a basic portrait template because planning failed.',
          severity: 'warning', location: 'character-generation:visual-plan',
        });
      }
    }
    avatarGenerationQueue.enqueue(imageProfile, plan.prompt, {
      ...queue, targetKey: `character-visual:${character.id}`, galleryCharacterId: character.id,
      description: plan.caption, portrait: plan.portrait, negativePrompt: plan.negativePrompt,
      seed: character.visualIdentity?.seed,
    });
  }
}
