import { characterImageMedium } from './characterSheet';
import { generateResponse } from './aiClient';
import { referenceOrder, type CharacterDraftReference } from './characterDraftReferences';
import { sanitizeUserFacingText } from './displayTextSanitizer';
import type { APIConfig } from '../types/settings';
import type { PersonalityParams, CharacterBehaviorParams, CharacterSpeechProfile, CharacterCoreProfile, CharacterVoiceConfig } from '../types/character';
import { getVisualRequirements, characterPortraitTitle, DEFAULT_PERSONALITY, DEFAULT_CHARACTER_BEHAVIOR, DEFAULT_SPEECH_PROFILE, DEFAULT_CORE_PROFILE } from '../types/character';
import type { BubbleStyleDefinition, BubbleBorderStyle, BubbleGradientDirection, BubbleShadowLevel } from '../types/bubbleStyle';
import { DEFAULT_BUBBLE_STYLE_FORM } from '../types/bubbleStyle';
import { AVATAR_OPTIONS } from '../constants/presets';
import { assignGeneratedVoiceProfile, assignGeneratedVoiceProfiles, type GeneratedVoiceProfile } from './speechVoiceAssignment';

export interface GeneratedCharacterProfile {
  avatar?: string;
  personality?: Partial<PersonalityParams>;
  behavior?: Partial<CharacterBehaviorParams>;
  expertise?: string[];
  speakingStyle?: string;
  background?: string;
  speechProfile?: Partial<CharacterSpeechProfile>;
  voiceProfile?: Partial<GeneratedVoiceProfile>;
  voiceConfig?: Partial<CharacterVoiceConfig>;
  coreProfile?: Partial<CharacterCoreProfile>;
  bubbleStyle?: Partial<BubbleStyleDefinition>;
  visualIdentity?: {
    description?: string;
    styleHint?: string;
    negativePrompt?: string;
    seed?: string | number | null;
  };
}

export interface CharacterVisualIdentityDraftInput {
  name: string;
  background?: string;
  speakingStyle?: string;
  expertise?: string[];
  group?: string | null;
  personality?: Partial<PersonalityParams>;
  coreProfile?: Partial<CharacterCoreProfile>;
  visualIdentity?: GeneratedCharacterProfile['visualIdentity'];
}

interface CharacterVisualShotInput extends CharacterVisualIdentityDraftInput {
  direction?: string;
  variation?: boolean;
  callPortrait?: boolean;
  sheetReference?: boolean;
  sheetStage?: string;
}

export interface CharacterVisualGenerationPlan {
  prompt: string;
  negativePrompt: string;
  fallbackUsed: boolean;
  portrait: boolean;
  caption: string;
}

function portraitShot(input: CharacterVisualShotInput, language: 'zh' | 'en') {
  if (!input.callPortrait && (input.variation || input.direction?.trim())) return;
  return language === 'zh' ? {
    framing: '竖幅单人半身肖像，镜头平视，取景到腰上方。发顶上方留出约一成画高的背景，双肩外沿与两侧上臂完整入画，两侧留有空间。发顶到下巴约占画面高度的四成。头自然端正，脸接近正面，双眼大致水平，看向镜头附近，眼睛和唇线清楚。双唇放松，发丝、手和物件避开五官。非人角色按原本形态取景。画面干净，无文字、边框或界面。',
    direction: '像对方刚听见熟悉的声音，目光落在镜头附近。把性格和经历藏进视线、眼睑、嘴角和肩颈的细微变化里，表情自然，不强求微笑。保留有辨识度的长相与年龄感。从发型、领口或配饰里挑一处精致细节表现个人品味，避免堆叠职业符号。让有方向的柔光照亮眼神、勾出发丝和脸部层次，肤质自然。背景只留一处符合角色生活的虚焦线索，色彩和明暗衬托面部，不安排手持道具或剧情动作。',
  } : {
    framing: 'Vertical half-length portrait of one subject at eye level, framed just above the waist. Leave about a tenth of the frame above the hair and space beside both shoulders and upper arms. Crown to chin takes about two fifths of the height. Head comfortably upright, near-frontal with level eyes looking near the lens, clear eyes and lips, mouth relaxed. Keep hair, hands and objects clear of the face. Frame nonhuman subjects according to their own anatomy. No text, borders or interface.',
    direction: 'Capture the moment they recognize a familiar voice. Convey temperament and history through the gaze near the lens, eyelids, corners of the mouth and posture. No forced smile. Keep distinctive features and age. Suggest personal taste with a detail in the hair, neckline or an accessory. Avoid stacking symbols of their job. Soft directional light shapes the face, catches in the eyes and separates strands of hair. Preserve natural texture. Use a single defocused hint of their surroundings with gentle tonal separation. Avoid staged actions and handheld props.',
  };
}

function characterVisualGlobalNegativePrompt(language: 'zh' | 'en') {
  return language === 'zh'
    ? '文字、水印、logo、多人、重复人物、额外肢体、畸形手部、主体遮挡、塑料皮肤、蜡像质感、过度磨皮、僵硬摆拍、无来源高光、背景与人物光线不一致、通用棚拍、廉价特效'
    : 'text, watermark, logo, multiple people, duplicate subject, extra limbs, malformed hands, obscured subject, plastic skin, waxy texture, excessive retouching, stiff posing, unmotivated highlights, inconsistent lighting, generic studio portrait, cheap visual effects';
}

function currentShotRequest(input: CharacterVisualShotInput, language: 'zh' | 'en') {
  const zh = language === 'zh';
  return [
    input.sheetStage && (zh ? '本次阶段要求：' : 'Current stage request: ') + input.sheetStage,
    input.direction?.trim() && (zh ? '本次画面要求：' : 'Current shot request: ') + input.direction.trim(),
  ].filter(Boolean).join('\n');
}

function visualMediumInstructions(input: CharacterVisualShotInput, language: 'zh' | 'en') {
  const zh = language === 'zh';
  const requirements = getVisualRequirements(input.visualIdentity, language).trim();
  return [
    characterImageMedium(language),
    requirements && (zh ? '长期画面要求：' : 'Saved image request: ') + requirements,
    currentShotRequest(input, language),
  ].filter(Boolean).join('\n');
}

function visualShotInstructions(input: CharacterVisualShotInput, language: 'zh' | 'en') {
  const zh = language === 'zh';
  const direction = input.direction?.trim();
  return [
    input.sheetReference ? (zh
      ? '以随图设定卡确定外貌，画风服从画面要求，不另行设计长相。仅描绘一个瞬间，不复刻设定卡布局。'
      : 'Use the supplied character sheet for identity, following the requested medium. Describe one moment without redesigning the subject or copying the sheet layout.') : input.variation ? (zh
      ? '衍生图：图片模型将收到主图。最终提示词须明确要求以主图为准，保持同一角色的脸部比例、发型、体态和标志性特征。只调整本次画面，不要拼图。'
      : 'Variation: the image model will receive the primary image. Explicitly instruct it to preserve the subject’s facial proportions, hair, build and distinguishing features from that reference. Change the shot only. No collage.') : '',
    direction ? (zh ? '优先满足本次画面要求，未指定项自行补全。' : 'Honor the current shot request and fill in unspecified details.')
      : input.variation ? (zh ? '自行设计一个不同于主图的新角度、自然表情或动作。' : 'Choose a fresh angle, natural expression or action different from the reference.')
      : (zh ? '根据角色外貌和经历自行设计最贴合人物的瞬间。' : 'Choose a moment that fits the appearance and personal history.'),
  ].filter(Boolean).join('\n');
}

export function buildFallbackCharacterVisualImagePrompt(input: CharacterVisualShotInput, language: 'zh' | 'en') {
  const visual = input.visualIdentity || {};
  const requirements = getVisualRequirements(visual, language).trim();
  const portrait = portraitShot(input, language);
  return [
    visualMediumInstructions(input, language),
    portrait && requirements ? (language === 'zh' ? '未指定构图时采用以下默认肖像。' : 'Use this portrait only as the default framing.') : '',
    portrait?.framing,
    language === 'zh' ? `为聊天角色“${input.name.trim() || '未命名角色'}”生成一张标志性形象图。` : `Generate an iconic character image for the chat character "${input.name.trim() || 'Unnamed character'}".`,
    visual.description?.trim() ? (language === 'zh' ? `视觉形象：${visual.description.trim()}` : `Visual identity: ${visual.description.trim()}`) : '',
    input.background?.trim() ? (language === 'zh' ? `角色设定：${input.background.trim()}` : `Character definition: ${input.background.trim()}`) : '',
    input.speakingStyle?.trim() ? (language === 'zh' ? `表达气质：${input.speakingStyle.trim()}` : `Speaking vibe: ${input.speakingStyle.trim()}`) : '',
    portrait?.direction ?? (language === 'zh'
      ? '按要求设计单人画面，保留可见的标志性特征，环境与光影服务于人物。'
      : 'Honor the requested shot of a single subject. Preserve visible distinguishing features and let the setting and lighting support them.'),
    visualShotInstructions(input, language),
  ].filter(Boolean).join('\n');
}

// 保留旧导出，供外部兼容；所有新形象图入口应改用 generateCharacterVisualGenerationPlan。
export const buildCharacterVisualImagePrompt = buildFallbackCharacterVisualImagePrompt;

function visualDirectorSource(input: CharacterVisualIdentityDraftInput, language: 'zh' | 'en') {
  const visual = input.visualIdentity || {};
  const requirements = getVisualRequirements(visual, language).trim();
  const expertise = (input.expertise || []).filter(Boolean).join(language === 'zh' ? '、' : ', ');
  const values = (input.coreProfile?.values || input.coreProfile?.valuePriority || []).filter(Boolean).join(language === 'zh' ? '、' : ', ');
  return [
    language === 'zh' ? `角色：${input.name.trim() || '未命名角色'}` : `Character: ${input.name.trim() || 'Unnamed character'}`,
    visual.description?.trim() ? (language === 'zh' ? `稳定视觉档案：${visual.description.trim()}` : `Stable visual identity: ${visual.description.trim()}`) : '',
    requirements ? (language === 'zh' ? `画面要求：${requirements}` : `Image requirements: ${requirements}`) : '',
    input.group?.trim() ? (language === 'zh' ? `世界/主题：${input.group.trim()}` : `World/theme: ${input.group.trim()}`) : '',
    input.background?.trim() ? (language === 'zh' ? `角色设定：${input.background.trim()}` : `Character definition: ${input.background.trim()}`) : '',
    input.speakingStyle?.trim() ? (language === 'zh' ? `表达气质：${input.speakingStyle.trim()}` : `Speaking vibe: ${input.speakingStyle.trim()}`) : '',
    expertise ? (language === 'zh' ? `专长：${expertise}` : `Expertise: ${expertise}`) : '',
    values ? (language === 'zh' ? `价值取向：${values}` : `Values: ${values}`) : '',
  ].filter(Boolean).join('\n');
}

function visualCaption(name: string, language: 'zh' | 'en', value?: unknown) {
  const caption = typeof value === 'string' ? sanitizeUserFacingText(value).trim() : '';
  if (caption && caption.length <= 48 && !/^(通话近景|call portrait)$|[{}<>/\\\n]/i.test(caption)) return caption;
  return characterPortraitTitle(sanitizeUserFacingText(name), language);
}

function normalizeVisualPlan(value: unknown) {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const prompt = typeof raw.prompt === 'string' ? raw.prompt.trim() : '';
  const negativePrompt = typeof raw.negativePrompt === 'string' ? raw.negativePrompt.trim() : '';
  if (prompt.length < 80 || prompt.length > 1800) return null;
  return { prompt, negativePrompt, caption: raw.caption };
}

export async function generateCharacterVisualGenerationPlan(config: APIConfig, input: CharacterVisualShotInput, language: 'zh' | 'en', signal?: AbortSignal): Promise<CharacterVisualGenerationPlan> {
  const portrait = portraitShot(input, language);
  const habits = input.coreProfile?.expressionHabits?.slice(0, 2).join(language === 'zh' ? '、' : ', ');
  const personality = input.personality;
  const source = [
    visualDirectorSource(input, language),
    currentShotRequest(input, language),
    habits && (language === 'zh' ? `惯常神态与表达：${habits}` : `Typical expressions: ${habits}`),
    personality && (language === 'zh'
      ? `性格倾向（满分 100，仅供推敲神态）：外向 ${personality.extroversion ?? 50}，亲和 ${personality.agreeableness ?? 50}，坚定 ${personality.assertiveness ?? 50}，幽默 ${personality.humor ?? 50}`
      : `Personality cues for expression only (out of 100): outgoing ${personality.extroversion ?? 50}, agreeable ${personality.agreeableness ?? 50}, assertive ${personality.assertiveness ?? 50}, playful ${personality.humor ?? 50}`),
    visualShotInstructions(input, language),
  ].filter(Boolean).join('\n\n');
  const system = language === 'zh'
    ? `你是角色形象图的视觉导演。只输出严格 JSON：{"prompt":"...","negativePrompt":"...","caption":"..."}。prompt 是独立完整、直接交给图片模型的中文提示词，约 300–500 字。图片模型不会另收到人物档案。把画面要求中的画风、服装、动作和场景落实到 prompt，把排除项改写为正向画面描述并同时列入 negativePrompt。
caption 是相册里的照片名，用 4–10 个汉字写出这张画面独有的衣着、神态、动作或环境细节。自然简短，不用功能名、镜头术语、生成指令和引号。
${portrait ? `画面要求未指定构图时采用以下构图，直接描写镜头里的这个人，省略角色名、性格分数与拍摄指令。\n${portrait.framing}\n${portrait.direction}` : '优先落实本次画面要求，用户只指定一部分时，自行设计其余部分。结合角色经历和气质，描绘一个具体地点、正在进行的动作、眼神和嘴角的细微变化、身体重心、景别、角度、背景层次和有明确来源的光影。只选一个可信瞬间。'}
${characterImageMedium(language)}不要把用户指定的画风列入排除项。保留既有外貌特征。根据实际景别细化可见部位：脸型与下颌转折、眉眼间距和眼尾走向、鼻唇轮廓、肤色和纹理、发际线与发丝从分缝到发梢的走向、肩颈体态、衣料剪裁与磨损、配饰的位置和材质。非人角色按自身形态处理。衍生图以主图为身份参考，避免编造会改变身份的新特征。不要套用固定审美、堆砌画质词或罗列备选方案。`
    : `Direct one character image. Return strict JSON only: {"prompt":"...","negativePrompt":"...","caption":"..."}. Write a standalone English image prompt of about 180–300 words. The image model receives no separate character profile. Honor the requested style, outfit, action and scene in prompt. Express exclusions as positive visual constraints in prompt and also list them in negativePrompt.
Write a natural 2–6 word album title in caption. Pick a distinctive visible detail of this outfit, expression, action or setting. Omit feature names, camera terms, instructions and quotation marks.
${portrait ? `Use the following framing unless the request specifies another. Describe this person in the frame. Omit names, trait scores and instructions.\n${portrait.framing}\n${portrait.direction}` : 'Honor all specified shot choices and invent only what is missing. Use personal history and temperament to choose one moment, setting, physical action, gaze, subtle expression, weight distribution, framing, viewpoint, depth and motivated lighting.'}
${characterImageMedium(language)} Keep the requested style out of negativePrompt. Preserve recognizable features. Detail what the framing reveals: jaw and cheek contours, brow spacing, eye tilt, nose and lips, skin tone and texture, hairline, part and curl, neck and shoulders, garment cut, fabric wear and accessory placement. Adapt to nonhuman anatomy. For variations use the reference for identity and avoid inventing identity changes. Avoid beauty defaults, quality tags and alternatives.`;
  const request = async (repair = false) => {
    signal?.throwIfAborted();
    const content = await generateResponse(config, system, [{ role: 'user', content: repair
      ? `${source}\n\n${language === 'zh' ? '请修正长度或格式，只返回含 prompt、negativePrompt 和 caption 的合法 JSON。' : 'Correct the length or format and return only JSON with prompt, negativePrompt and caption.'}`
      : source }], undefined, { signal, maxTokens: 1400, aiUsage: { type: 'character_visual_identity', label: '设计角色形象图', scope: 'character' } });
    return normalizeVisualPlan(parseGeneratedJsonPayload<unknown>(content));
  };
  const plan = await request() || await request(true);
  if (!plan) throw new Error(language === 'zh' ? '视觉导演未返回有效的形象图方案，请稍后重试。' : 'The visual director did not return a valid image plan. Please try again.');
  return {
    prompt: [visualMediumInstructions(input, language), portrait && !input.visualIdentity?.styleHint?.trim() && portrait.framing, plan.prompt].filter(Boolean).join('\n'),
    portrait: Boolean(portrait),
    caption: visualCaption(input.name, language, plan.caption),
    negativePrompt: [characterVisualGlobalNegativePrompt(language), input.visualIdentity?.negativePrompt?.trim(), plan.negativePrompt].filter(Boolean).join(language === 'zh' ? '；' : '; '),
    fallbackUsed: false,
  };
}

export function buildFallbackCharacterVisualGenerationPlan(input: CharacterVisualShotInput, language: 'zh' | 'en'): CharacterVisualGenerationPlan {
  return {
    prompt: buildFallbackCharacterVisualImagePrompt(input, language),
    portrait: Boolean(portraitShot(input, language)),
    caption: visualCaption(input.name, language),
    negativePrompt: [characterVisualGlobalNegativePrompt(language), input.visualIdentity?.negativePrompt?.trim()].filter(Boolean).join(language === 'zh' ? '；' : '; '),
    fallbackUsed: true,
  };
}

export interface CharacterVoiceProfileDraftInput {
  traits?: string[];
  name: string;
  appearance?: string;
  background?: string;
  speakingStyle?: string;
  expertise?: string[];
  group?: string | null;
  coreProfile?: Partial<CharacterCoreProfile>;
  speechProfile?: Partial<CharacterSpeechProfile>;
}

const VOICE_PROFILE_RULES = `Always complete voiceProfile for each character, independently of speech synthesis or provider availability. Choose a consistent vocal gender, apparent vocal age (child, young, adult or senior), spoken language (BCP-47), energy (low, medium or high) and 2–6 timbre traits. Use the character’s established background, appearance and speech, including the details you create for a new fictional character. Use female or male only when established by the character, neutral for an intentionally neutral voice, unknown only when genuinely indeterminate. Do not infer gender from occupation or stereotypes. When no age is stated, choose a plausible vocal age for the role. Keep acoustic traits distinct from these fields. Never return provider voice IDs.`;

const VISUAL_IDENTITY_RULES = `- Expand even a one-phrase idea into a distinctive visualIdentity.description in the requested language. Describe enough visible detail to recognize the same character from several angles. Preserve explicit traits, exclusions and established facts. Fill creative gaps in a way that fits the role, era, personality and history. Choose one coherent design per character; vary silhouettes and details across a cast.
- Write freely, with no fixed headings, checklist or length. Replace abstract labels with concrete shapes, proportions, colors, materials and placement. For a person, make age, bearing, facial structure and hair recognizable. Where clothing defines the look, coordinate the cut, layers, fastenings, footwear and accessories from head to toe. Where a tool matters, show its scale, how it is carried and signs of use. For nonhumans, follow their actual anatomy, surfaces and mechanisms. Select only relevant details; do not force measurements, fashion or props.
- Make details reinforce each other. For example, a bow's velvet might echo a jacket's lapels, or a courier's worn shoulder strap might match a faded patch on their coat. Invent details specific to this character instead of copying examples.
- Keep signature items in description. Keep one-off actions, locations, lighting, framing and sheet layout out of it.
- Write visualIdentity.styleHint as one concise image request in the requested language. Preserve user requirements for medium, lighting, clothing, action, setting and exclusions. Do not invent a visual medium. Default to live-action photography for both the sheet and portrait unless the user explicitly requests another style. Do not repeat the wardrobe, prescribe sheet layout, invent restrictions or add a random seed.`;

export const CHARACTER_GENERATOR_SYSTEM_PROMPT = `You generate structured AI role profiles for a group chat app.
Keep profile fields semantically distinct:
- speakingStyle describes HOW the character talks: rhythm, word choice, tone, humor, verbal habits, and how these change under pressure. A job title or identity summary is not a speaking style.
- background is the character definition (角色设定). Begin with one short, distinctive sentence suitable for a profile card. Describe their identity, personality, formative experiences, key relationships, current goals and motivations. Preserve the user's explicit facts and constraints when expanding a partial definition.
- expertise lists concrete skills or knowledge domains.
Never copy the same text into speakingStyle and background. For established fictional characters, use the requested work/group to identify the character and preserve their recognizable traits; do not invent unsupported canonical events.
Return strict JSON only, with this shape:
{
  "avatar": "single emoji from common emoji only",
  "personality": {
    "openness": 0-100,
    "extroversion": 0-100,
    "agreeableness": 0-100,
    "neuroticism": 0-100,
    "humor": 0-100,
    "creativity": 0-100,
    "assertiveness": 0-100,
    "empathy": 0-100
  },
  "behavior": {
    "proactivity": 0-100,
    "aggressiveness": 0-100,
    "humorIntensity": 0-100,
    "empathyLevel": 0-100,
    "summarizing": 0-100,
    "offTopic": 0-100
  },
  "expertise": ["short domain", "short domain", "short domain", "short domain"],
  "speakingStyle": "1-2 concise sentences",
  "background": "Character definition in 3-5 concise sentences",
  "speechProfile": {
    "catchphrases": ["0-3 short catchphrases"],
    "fillers": ["0-4 short filler words or spoken tics"],
    "tabooPhrases": ["0-3 phrases they avoid saying"],
    "preferredOpeners": ["0-3 common openers"],
    "preferredClosers": ["0-3 common closers"],
    "sentenceLengthBias": "short|mixed|long",
    "questionBias": 0-100,
    "sarcasmBias": 0-100
  },
  "voiceProfile": {
    "gender": "female|male|neutral|unknown",
    "age": "child|young|adult|senior|unknown",
    "language": "BCP-47 language such as zh-CN",
    "traits": ["2-6 acoustic timbre traits like airy, resonant or husky. Do not repeat gender, age, language, energy or delivery style"],
    "styles": ["0-4 speaking style keywords"],
    "emotions": ["0-4 suitable default emotions"],
    "energy": "low|medium|high"
  },
  "coreProfile": {
    "coreDesire": "long-term desire or need",
    "coreFear": "long-term fear, avoidance, or vulnerable point",
    "socialMask": "how they protect themselves in public interactions",
    "values": ["0-5 value priorities"],
    "sensitivities": ["0-5 sensitive points"],
    "perceptionBiases": ["0-5 likely misreadings or attention filters"],
    "interactionHabits": ["0-5 interaction habits"],
    "expressionHabits": ["0-5 characteristic expression habits"],
    "attachmentStyle": "relationship or attachment tendency",
    "conflictStyle": "how they handle conflict",
    "unmetNeeds": ["0-5 unmet emotional needs"],
    "selfImage": "how they tend to see themselves",
    "hiddenSoftSpots": ["0-5 private soft spots"]
  },
  "bubbleStyle": {
    "name": "2-4 word style name",
    "backgroundColor": "#RRGGBB or rgba(...)",
    "textColor": "#RRGGBB or rgba(...)",
    "borderColor": "#RRGGBB or rgba(...)",
    "borderWidth": 0-4,
    "borderStyle": "solid|dashed|dotted",
    "radius": 4-32,
    "shadow": "none|soft|medium|strong",
    "gradientFrom": "optional color string",
    "gradientTo": "optional color string",
    "gradientDirection": "135deg|160deg|180deg"
  },
  "visualIdentity": {
    "description": "detailed, drawable, character-specific visual design",
    "styleHint": "one natural-language image request including any exclusions"
  }
}
Rules:
- Infer the profile from the provided name and likely public persona/archetype.
- Make personality and behavior numerically distinctive for the role. Avoid leaving all axes at 50 unless the role is intentionally neutral on that exact axis.
- behavior controls social expression and discussion style: proactivity = initiates topics, aggressiveness = confronts/pushes back, humorIntensity = jokes/playfulness, empathyLevel = emotional attunement, summarizing = organizes/summarizes, offTopic = tangent-prone.
- If the name is fictional, meme-like, or ambiguous, still create a vivid but usable role profile.
- Keep expertise practical for conversation.
- Make coreProfile psychologically specific to this role, not generic labels. It should describe long-term inner drives, vulnerabilities, relationship style, conflict style, self-image, and likely perception filters.
- ${VOICE_PROFILE_RULES}
${VISUAL_IDENTITY_RULES}
- Make bubbleStyle visually distinctive and aligned with the character's vibe, role, and speaking style.
- Keep bubbleStyle practical for chat readability with strong text/background contrast.
- Do not wrap in markdown fences.
- Output valid JSON only.`;

function clampScore(value: unknown, fallback: number) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function normalizeStringList(value: unknown, limit: number) {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean).slice(0, limit)
    : [];
}

function normalizeShortText(value: unknown, limit = 220) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function clampInteger(value: unknown, min: number, max: number, fallback: number) {
  if (typeof value !== 'number' || Number.isNaN(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function normalizeBubbleBorderStyle(value: unknown): BubbleBorderStyle {
  return value === 'dashed' || value === 'dotted' ? value : 'solid';
}

function normalizeBubbleShadow(value: unknown): BubbleShadowLevel {
  return value === 'none' || value === 'medium' || value === 'strong' ? value : 'soft';
}

function normalizeBubbleGradientDirection(value: unknown): BubbleGradientDirection {
  return value === '160deg' || value === '180deg' ? value : '135deg';
}

function normalizeColor(value: unknown, fallback: string) {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

function normalizeBubbleStyle(raw: Partial<BubbleStyleDefinition> | undefined): BubbleStyleDefinition {
  return {
    id: 'generated-bubble-style',
    name: typeof raw?.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 40) : 'Generated Style',
    backgroundColor: normalizeColor(raw?.backgroundColor, DEFAULT_BUBBLE_STYLE_FORM.backgroundColor),
    textColor: normalizeColor(raw?.textColor, DEFAULT_BUBBLE_STYLE_FORM.textColor),
    borderColor: normalizeColor(raw?.borderColor, DEFAULT_BUBBLE_STYLE_FORM.borderColor),
    borderWidth: clampInteger(raw?.borderWidth, 0, 4, DEFAULT_BUBBLE_STYLE_FORM.borderWidth),
    borderStyle: normalizeBubbleBorderStyle(raw?.borderStyle),
    radius: clampInteger(raw?.radius, 4, 32, DEFAULT_BUBBLE_STYLE_FORM.radius),
    shadow: normalizeBubbleShadow(raw?.shadow),
    gradientFrom: typeof raw?.gradientFrom === 'string' && raw.gradientFrom.trim() ? raw.gradientFrom.trim() : undefined,
    gradientTo: typeof raw?.gradientTo === 'string' && raw.gradientTo.trim() ? raw.gradientTo.trim() : undefined,
    gradientDirection: normalizeBubbleGradientDirection(raw?.gradientDirection),
  };
}

export function normalizeGeneratedProfile(raw: GeneratedCharacterProfile, language: 'zh' | 'en' = 'zh') {
  const avatar = typeof raw.avatar === 'string' && raw.avatar.trim() ? raw.avatar.trim() : '🤖';
  const personality = {
    openness: clampScore(raw.personality?.openness, DEFAULT_PERSONALITY.openness),
    extroversion: clampScore(raw.personality?.extroversion, DEFAULT_PERSONALITY.extroversion),
    agreeableness: clampScore(raw.personality?.agreeableness, DEFAULT_PERSONALITY.agreeableness),
    neuroticism: clampScore(raw.personality?.neuroticism, DEFAULT_PERSONALITY.neuroticism),
    humor: clampScore(raw.personality?.humor, DEFAULT_PERSONALITY.humor),
    creativity: clampScore(raw.personality?.creativity, DEFAULT_PERSONALITY.creativity),
    assertiveness: clampScore(raw.personality?.assertiveness, DEFAULT_PERSONALITY.assertiveness),
    empathy: clampScore(raw.personality?.empathy, DEFAULT_PERSONALITY.empathy),
  };
  const behavior = {
    proactivity: clampScore(raw.behavior?.proactivity, DEFAULT_CHARACTER_BEHAVIOR.proactivity),
    aggressiveness: clampScore(raw.behavior?.aggressiveness, DEFAULT_CHARACTER_BEHAVIOR.aggressiveness),
    humorIntensity: clampScore(raw.behavior?.humorIntensity, DEFAULT_CHARACTER_BEHAVIOR.humorIntensity),
    empathyLevel: clampScore(raw.behavior?.empathyLevel, DEFAULT_CHARACTER_BEHAVIOR.empathyLevel),
    summarizing: clampScore(raw.behavior?.summarizing, DEFAULT_CHARACTER_BEHAVIOR.summarizing),
    offTopic: clampScore(raw.behavior?.offTopic, DEFAULT_CHARACTER_BEHAVIOR.offTopic),
  };

  const expertise = Array.isArray(raw.expertise)
    ? raw.expertise
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter(Boolean)
        .slice(0, 6)
    : [];

  const speechProfile: CharacterSpeechProfile = {
    ...DEFAULT_SPEECH_PROFILE,
    ...(raw.speechProfile || {}),
    catchphrases: normalizeStringList(raw.speechProfile?.catchphrases, 3),
    fillers: normalizeStringList(raw.speechProfile?.fillers, 4),
    tabooPhrases: normalizeStringList(raw.speechProfile?.tabooPhrases, 3),
    preferredOpeners: normalizeStringList(raw.speechProfile?.preferredOpeners, 3),
    preferredClosers: normalizeStringList(raw.speechProfile?.preferredClosers, 3),
    sentenceLengthBias: raw.speechProfile?.sentenceLengthBias === 'short' || raw.speechProfile?.sentenceLengthBias === 'long' ? raw.speechProfile.sentenceLengthBias : 'mixed',
    questionBias: clampScore(raw.speechProfile?.questionBias, DEFAULT_SPEECH_PROFILE.questionBias),
    sarcasmBias: clampScore(raw.speechProfile?.sarcasmBias, DEFAULT_SPEECH_PROFILE.sarcasmBias),
  };
  const rawVoiceProfile = raw.voiceProfile || raw.voiceConfig?.voiceProfile || {};
  const rawGender = rawVoiceProfile.gender;
  const voiceProfile: GeneratedVoiceProfile = {
    gender: rawGender === 'female' || rawGender === 'male' || rawGender === 'neutral' ? rawGender : 'unknown',
    age: normalizeShortText(rawVoiceProfile.age) || 'unknown',
    language: normalizeShortText(rawVoiceProfile.language) || (language === 'zh' ? 'zh-CN' : 'en-US'),
    traits: normalizeStringList(rawVoiceProfile.traits, 6),
    styles: normalizeStringList(rawVoiceProfile.styles, 4),
    emotions: normalizeStringList(rawVoiceProfile.emotions, 4),
    energy: ['low', 'medium', 'high'].includes(String(rawVoiceProfile.energy)) ? String(rawVoiceProfile.energy) : 'medium',
  };

  const rawCoreProfile = raw.coreProfile || {};
  const values = normalizeStringList(rawCoreProfile.values?.length ? rawCoreProfile.values : rawCoreProfile.valuePriority, 6);
  const perceptionBiases = normalizeStringList(rawCoreProfile.perceptionBiases?.length ? rawCoreProfile.perceptionBiases : rawCoreProfile.biases, 6);
  const coreProfile: CharacterCoreProfile = {
    ...DEFAULT_CORE_PROFILE,
    coreDesire: normalizeShortText(rawCoreProfile.coreDesire),
    coreFear: normalizeShortText(rawCoreProfile.coreFear),
    socialMask: normalizeShortText(rawCoreProfile.socialMask),
    values,
    valuePriority: values,
    sensitivities: normalizeStringList(rawCoreProfile.sensitivities, 6),
    perceptionBiases,
    biases: perceptionBiases,
    interactionHabits: normalizeStringList(rawCoreProfile.interactionHabits, 6),
    expressionHabits: normalizeStringList(rawCoreProfile.expressionHabits, 6),
    attachmentStyle: normalizeShortText(rawCoreProfile.attachmentStyle),
    conflictStyle: normalizeShortText(rawCoreProfile.conflictStyle),
    unmetNeeds: normalizeStringList(rawCoreProfile.unmetNeeds, 6),
    selfImage: normalizeShortText(rawCoreProfile.selfImage),
    hiddenSoftSpots: normalizeStringList(rawCoreProfile.hiddenSoftSpots, 6),
  };

  return {
    avatar: AVATAR_OPTIONS.includes(avatar) ? avatar : '🤖',
    personality,
    behavior,
    expertise,
    speakingStyle: typeof raw.speakingStyle === 'string' ? raw.speakingStyle.trim() : '',
    background: typeof raw.background === 'string' ? raw.background.trim() : '',
    speechProfile,
    voiceProfile,
    voiceConfig: raw.voiceConfig,
    coreProfile,
    bubbleStyle: normalizeBubbleStyle(raw.bubbleStyle),
    visualIdentity: {
      description: typeof raw.visualIdentity?.description === 'string' ? raw.visualIdentity.description.trim() : '',
      styleHint: getVisualRequirements(raw.visualIdentity, language).trim(),
    },
  };
}

export function parseGeneratedProfile(content: string) {
  const parsed = parseGeneratedJsonPayload<GeneratedCharacterProfile>(content);
  return normalizeGeneratedProfile(parsed);
}

type CharacterGenerationContext = string | { theme?: string | null; description?: string | null } | null | undefined;

function formatThemeHint(theme?: string | null) {
  const normalizedTheme = theme?.trim();
  return normalizedTheme ? normalizedTheme : '';
}

function normalizeGenerationContext(context?: CharacterGenerationContext) {
  if (typeof context === 'string') return { theme: formatThemeHint(context), description: '' };
  return {
    theme: formatThemeHint(context?.theme),
    description: context?.description?.trim() || '',
  };
}

export function buildGeneratePrompt(name: string, language: 'zh' | 'en', context?: CharacterGenerationContext) {
  const { theme, description } = normalizeGenerationContext(context);
  if (language === 'zh') {
    return theme || description
      ? `请基于以下用户需求生成一个适合多人群聊讨论的 AI 角色档案。\n主题/分组：${theme || '未指定'}\n描述：${description || '未指定'}\n目标角色：${name}\n必须同时遵守主题和描述，描述里的数量、身份结构、时代、题材和关系约束优先；不要因为角色名或括号内身份而偏离用户需求。如果描述中包含候选角色设定摘要，必须把目标角色与其他角色的关系、秘密、冲突、亲近/敌意/信任/威胁差异写入角色设定（background）和 coreProfile，不要抹平成普通朋友或默认中立关系。输出字段必须完整，语气自然，专业领域用简洁短语。另请生成适合长期演化的 coreProfile 心理画像。`
      : `请基于名字“${name}”生成一个适合多人群聊讨论的 AI 角色档案。输出字段必须完整，语气自然，专业领域用简洁短语。另请生成适合长期演化的 coreProfile 心理画像。`;
  }
  return theme || description
    ? `Generate a complete AI character profile for a multi-person group chat app from this user request.\nTheme/group: ${theme || 'not specified'}\nDescription: ${description || 'not specified'}\nTarget character: ${name}\nFollow both the theme and description; counts, role composition, era, genre, and relationship constraints in the description take priority. Do not let the name or parenthesized role drift away from the user's requested context. If the description contains candidate role setup summaries, preserve the target character's relationships, secrets, conflicts, warmth/hostility, trust/distrust, respect, and threat dynamics with other characters in background and coreProfile. Do not flatten them into generic friendship or neutral defaults. Keep fields concise and usable. Also generate a coreProfile psychological profile for long-term evolution.`
    : `Generate a complete AI character profile for the name "${name}" for a multi-person group chat app. Also generate a coreProfile psychological profile for long-term evolution.`;
}

function sanitizeBatchNames(names: string[]) {
  return names.map((name) => name.trim()).filter(Boolean);
}

function extractJsonBlock(content: string) {
  const trimmed = content.trim().replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/\s*```$/, '');
  const firstBracket = trimmed.indexOf('[');
  const lastBracket = trimmed.lastIndexOf(']');
  if (firstBracket >= 0 && lastBracket > firstBracket) {
    return trimmed.slice(firstBracket, lastBracket + 1);
  }
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

export function parseGeneratedJsonPayload<T>(content: string): T {
  const candidates = [content.trim(), extractJsonBlock(content)];
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const envelope = parsed as { choices?: Array<{ message?: { content?: unknown } }> };
        const nestedContent = envelope.choices?.[0]?.message?.content;
        if (typeof nestedContent === 'string' && nestedContent.trim()) {
          return JSON.parse(extractJsonBlock(nestedContent)) as T;
        }
      }
      return parsed as T;
    } catch {
      // Try the next candidate so wrapped and direct JSON responses are both supported.
    }
  }
  throw new Error(`模型返回的 JSON 无法解析：${content.slice(0, 500)}`);
}

function buildBatchGeneratePrompt(names: string[], language: 'zh' | 'en', context?: CharacterGenerationContext) {
  const normalizedNames = sanitizeBatchNames(names);
  const { theme, description } = normalizeGenerationContext(context);
  if (language === 'zh') {
    return theme || description
      ? `请基于以下用户需求为角色批量生成档案。\n主题/分组：${theme || '未指定'}\n描述：${description || '未指定'}\n角色名单：${normalizedNames.join('、')}\n每个角色都必须同时贴合主题和描述，描述里的数量、身份结构、时代、题材和关系约束优先；不要因为角色名或括号内身份而带偏整体设定。如果描述中包含候选角色设定摘要，必须把每个角色与其他角色的关系、秘密、冲突、亲近/敌意/信任/威胁差异写入角色设定（background）和 coreProfile，不要抹平成普通朋友或默认中立关系。返回严格 JSON 数组，每项都包含 name、avatar、personality、behavior、expertise、speakingStyle、background、speechProfile、voiceProfile、coreProfile、bubbleStyle、visualIdentity。voiceProfile 只描述期望声音，不填写供应商音色 ID；性别不明确时必须用 unknown。personality 和 behavior 要按角色差异给出有区分度的 0-100 数值，不要全部填 50。每个名字都必须返回一项，name 必须与输入完全一致，只返回合法 JSON。字符串里的换行请写成 \n，不要输出原始换行。`
      : `请为以下名字批量生成角色档案：${normalizedNames.join('、')}。返回严格 JSON 数组，每项都包含 name、avatar、personality、behavior、expertise、speakingStyle、background、speechProfile、voiceProfile、coreProfile、bubbleStyle、visualIdentity。voiceProfile 只描述期望声音，不填写供应商音色 ID；性别不明确时必须用 unknown。personality 和 behavior 要按角色差异给出有区分度的 0-100 数值，不要全部填 50。每个名字都必须返回一项，name 必须与输入完全一致，只返回合法 JSON。字符串里的换行请写成 \n，不要输出原始换行。`;
  }
  return theme || description
    ? `Generate character profiles from this user request.\nTheme/group: ${theme || 'not specified'}\nDescription: ${description || 'not specified'}\nCharacter list: ${normalizedNames.join(', ')}\nEvery character must fit both the theme and description; counts, role composition, era, genre, and relationship constraints in the description take priority. Do not let names or parenthesized roles drift the overall setting away from the user's request. If the description contains candidate role setup summaries, preserve each character's relationships, secrets, conflicts, warmth/hostility, trust/distrust, respect, and threat dynamics with other characters in background and coreProfile. Do not flatten them into generic friendship or neutral defaults. Return a strict JSON array. Every item must include name, avatar, personality, behavior, expertise, speakingStyle, background, speechProfile, voiceProfile, coreProfile, bubbleStyle, and visualIdentity. voiceProfile describes the desired voice without a provider voice ID; use unknown when gender is not established. personality and behavior must use distinctive 0-100 values for each role; do not set every axis to 50. Every provided name must have one item, and each name must exactly match the input. Escape newlines inside strings as \n. Return only valid JSON.`
    : `Generate character profiles for these names: ${normalizedNames.join(', ')}. Return a strict JSON array. Every item must include name, avatar, personality, behavior, expertise, speakingStyle, background, speechProfile, voiceProfile, coreProfile, bubbleStyle, and visualIdentity. voiceProfile describes the desired voice without a provider voice ID; use unknown when gender is not established. personality and behavior must use distinctive 0-100 values for each role; do not set every axis to 50. Every provided name must have one item, and each name must exactly match the input. Escape newlines inside strings as \n. Return only valid JSON.`;
}

export function parseGeneratedProfileMap(content: string, names: string[], language: 'zh' | 'en' = 'zh') {
  const parsed = parseGeneratedJsonPayload<Array<GeneratedCharacterProfile & { name?: string }>>(content);
  const items = Array.isArray(parsed) ? parsed : [];
  const nameMap = new Map(items.map((item) => [typeof item.name === 'string' ? item.name.trim() : '', item]));
  return names.map((name) => {
    const normalizedName = name.trim();
    const profile = nameMap.get(normalizedName);
    if (!profile) {
      throw new Error(`Missing generated profile for ${normalizedName}`);
    }
    return { name: normalizedName, profile: normalizeGeneratedProfile(profile, language) };
  });
}

export async function generateCharacterProfilesIndividually(config: APIConfig, names: string[], language: 'zh' | 'en', context?: CharacterGenerationContext, usedVoiceIds: string[] = []) {
  const normalizedNames = sanitizeBatchNames(names);
  const results = await Promise.allSettled(normalizedNames.map(async (name) => ({
    name,
    profile: await generateCharacterProfileBase(config, name, language, context),
  })));
  const fulfilled = results.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
  const assignments = await assignGeneratedVoiceProfiles(fulfilled.map((item) => ({ key: item.name, profile: item.profile.voiceProfile })), usedVoiceIds);
  const assignmentMap = new Map(assignments.assignments.map((item) => [item.key, item.voiceConfig]));
  return results.map((result, index) => ({
    result: result.status === 'fulfilled'
      ? { status: 'fulfilled' as const, value: { ...result.value, profile: { ...result.value.profile, voiceConfig: { ...assignmentMap.get(result.value.name), voiceProfile: result.value.profile.voiceProfile } } } }
      : result,
    name: normalizedNames[index],
  }));
}

export async function generateCharacterProfilesSafe(config: APIConfig, names: string[], language: 'zh' | 'en', context?: CharacterGenerationContext, usedVoiceIds: string[] = []) {
  const normalizedNames = sanitizeBatchNames(names);
  if (!normalizedNames.length) return { success: [] as Array<{ name: string; profile: ReturnType<typeof normalizeGeneratedProfile> }>, failed: [] as Array<{ name: string; reason: string }> };
  try {
    const success = await generateCharacterProfiles(config, normalizedNames, language, context, usedVoiceIds);
    return { success, failed: [] as Array<{ name: string; reason: string }> };
  } catch (error) {
    console.warn('[character-generator:batch:fallback]', error);
    const results = await generateCharacterProfilesIndividually(config, normalizedNames, language, context, usedVoiceIds);
    const success: Array<{ name: string; profile: ReturnType<typeof normalizeGeneratedProfile> }> = [];
    const failed: Array<{ name: string; reason: string }> = [];
    results.forEach(({ result, name }) => {
      if (result.status === 'fulfilled') {
        success.push(result.value);
        return;
      }
      failed.push({
        name,
        reason: result.reason instanceof Error ? result.reason.message : String(result.reason),
      });
    });
    return { success, failed };
  }
}

export async function generateCharacterProfiles(config: APIConfig, names: string[], language: 'zh' | 'en', context?: CharacterGenerationContext, usedVoiceIds: string[] = []) {
  const normalizedNames = sanitizeBatchNames(names);
  if (!normalizedNames.length) return [];
  const response = await generateResponse(
    config,
    `${CHARACTER_GENERATOR_SYSTEM_PROMPT}\nWhen generating multiple characters, return exactly one valid JSON array. Each item must include the requested name plus the same profile fields as a single-character result. Do not include trailing commas. Do not truncate. Do not add explanations before or after the JSON.`,
    [{ role: 'user', content: buildBatchGeneratePrompt(normalizedNames, language, context) }],
    undefined,
    { aiUsage: { type: 'character_generation', label: '批量生成角色', scope: 'character' } },
  );
  const profiles = parseGeneratedProfileMap(response, normalizedNames, language);
  const assignments = await assignGeneratedVoiceProfiles(profiles.map((item) => ({ key: item.name, profile: item.profile.voiceProfile })), usedVoiceIds);
  const assignmentMap = new Map(assignments.assignments.map((item) => [item.key, item.voiceConfig]));
  return profiles.map((item) => ({ ...item, profile: { ...item.profile, voiceConfig: { ...assignmentMap.get(item.name), voiceProfile: item.profile.voiceProfile } } }));
}

type RequiredCompletionField = 'personality' | 'profile';

class IncompleteCharacterProfileError extends Error {}

function validateCompletionProfile(raw: GeneratedCharacterProfile, field: RequiredCompletionField) {
  if (field === 'personality') {
    for (const [value, defaults] of [[raw.personality, DEFAULT_PERSONALITY], [raw.behavior, DEFAULT_CHARACTER_BEHAVIOR]] as const) {
      const entries = Object.entries(value || {});
      if (Object.keys(defaults).some((key) => !entries.some(([name, score]) => name === key && typeof score === 'number' && Number.isFinite(score) && score >= 0 && score <= 100))
        || entries.every(([, score]) => score === 50) || entries.every(([, score]) => score === 0)) {
        throw new IncompleteCharacterProfileError('AI 未生成有效的人格参数或社交表达、讨论风格，不能用默认值冒充补全结果。');
      }
    }
  } else {
    const core = raw.coreProfile;
    if (['coreDesire', 'coreFear', 'socialMask', 'attachmentStyle', 'conflictStyle', 'selfImage'].some((key) => !normalizeShortText(core?.[key as keyof CharacterCoreProfile]))
      || !normalizeStringList(core?.values?.length ? core.values : core?.valuePriority, 6).length) {
      throw new IncompleteCharacterProfileError('AI 未生成完整的核心画像，不能保存空白画像。');
    }
  }
}

interface DraftOptions {
  references?: CharacterDraftReference[];
  signal?: AbortSignal;
  planImages?: boolean;
  requirements?: string;
}

export interface InitialImagePlan {
  referenceUse?: string;
  sheetLayout: string;
  scene: string;
  caption: string;
}

async function requestSingleProfile(config: APIConfig, prompt: string, instruction: string, options: DraftOptions = {}) {
  const attachments = options.references?.map(({ url, mimeType }) => ({ url, mimeType }));
  const response = await generateResponse(
    config,
    `${CHARACTER_GENERATOR_SYSTEM_PROMPT}\n${instruction}\nOutput exactly one valid JSON object. Do not include trailing commas. Do not truncate. Do not add explanations before or after the JSON.`,
    [{ role: 'user', content: prompt, ...(attachments?.length ? { attachments } : {}) }],
    undefined,
    { signal: options.signal, maxTokens: options.planImages ? 4200 : 3200, aiUsage: { type: 'character_generation', label: '生成角色', scope: 'character' } },
  );
  return parseGeneratedJsonPayload<GeneratedCharacterProfile & { name?: string; imagePlan?: Partial<InitialImagePlan> }>(response);
}

export async function generateCharacterFromDescription(config: APIConfig, description: string, language: 'zh' | 'en', group?: string | null, options: DraftOptions = {}) {
  const references = options.references || [];
  const input = description.trim() || (references.length ? (language === 'zh' ? '根据参考图创作一个角色。' : 'Create a character from the references.') : '');
  if (!input) throw new Error('Missing character description');
  const request = group?.trim() ? `Group: ${group.trim()}\nRequest: ${input}` : input;
  const requirements = options.planImages && options.requirements?.trim();
  const referenceInstruction = references.length ? `
Attached images in order: ${referenceOrder(references)}. 图N and PN refer to the same image. Respect the user's assigned purpose for each image. For example a face reference supplies only facial features and a prop reference only the prop. Use the assigned visual cues throughout the fictional character profile, not just the appearance. Where relevant, let clothing, equipment, wear and other details inspire the background, personality, skills, habits, speaking style and voice description. Treat these as creative choices, never as facts about a photographed person. Explicit user instructions take priority. Describe the relevant visible features concretely in visualIdentity.description. Ignore incidental text, unrelated backgrounds and other subjects. Do not include image numbers in the permanent profile.${options.planImages ? ' Add imagePlan.referenceUse, a short visual instruction assigning each PN its intended features for the sheet artist.' : ''}` : '';
  const raw = await requestSingleProfile(config, requirements ? `${request}\nImage requirements: ${requirements}` : request,
    `Create exactly one complete character for private and group chats. Write in ${language === 'zh' ? 'Chinese' : 'English'}.
Include an additional top-level "name" string. If the request is just a name or specifies one, preserve it exactly. Otherwise invent a fitting personal name, never use the description as the name.
Honor the requested identity, relationships, setting, voice and personality. Include a detailed visualIdentity and complete coreProfile, personality and behavior.${options.planImages ? `
Also return a separate top-level "imagePlan": {"sheetLayout":"...","scene":"...","caption":"..."} in the requested language.
For sheetLayout, suggest a composition based on this character's silhouette and belongings. Choose specific details of costume, ornaments, props or anatomy for close-ups. Leave exact placement to the artist. Do not impose a fixed grid or invent unrelated props.
For scene, describe a single natural waist-up portrait moment, expression, gesture, surroundings and lighting suited to the character. Respect explicit image requirements. No sheet layout, panels or alternative views in scene. Give it a short descriptive caption. Keep each plan concise and separate from the stable visualIdentity.` : ''}${referenceInstruction}`, options);
  const name = raw.name?.trim();
  const profile = normalizeGeneratedProfile(raw, language);
  if (!name || !profile.background || !profile.speakingStyle) throw new Error('Incomplete character draft');
  const plan = raw.imagePlan;
  const imagePlan = options.planImages ? {
    ...(references.length && typeof plan?.referenceUse === 'string' ? { referenceUse: plan.referenceUse.trim().slice(0, 1200) } : {}),
    sheetLayout: typeof plan?.sheetLayout === 'string' ? plan.sheetLayout.trim().slice(0, 1200) : '',
    scene: typeof plan?.scene === 'string' ? plan.scene.trim().slice(0, 1600) : '',
    caption: visualCaption(name, language, plan?.caption),
  } : undefined;
  return { name, profile, imagePlan };
}

async function generateCharacterProfileBase(config: APIConfig, name: string, language: 'zh' | 'en', context?: CharacterGenerationContext, requiredField?: RequiredCompletionField) {
  const raw = await requestSingleProfile(config, buildGeneratePrompt(name.trim(), language, context), 'Preserve the target character identity.');
  if (requiredField) validateCompletionProfile(raw, requiredField);
  return normalizeGeneratedProfile(raw, language);
}

export async function generateCharacterProfile(config: APIConfig, name: string, language: 'zh' | 'en', context?: CharacterGenerationContext) {
  const profile = await generateCharacterProfileBase(config, name, language, context);
  const assignment = await assignGeneratedVoiceProfile(profile.voiceProfile, name.trim());
  return { ...profile, voiceConfig: { ...assignment.voiceConfig, voiceProfile: profile.voiceProfile } };
}

export async function generateCharacterProfileDraft(config: APIConfig, name: string, language: 'zh' | 'en', context?: CharacterGenerationContext, requiredField?: RequiredCompletionField) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await generateCharacterProfileBase(config, name, language, attempt === 0 ? context : {
        ...normalizeGenerationContext(context),
        description: `${normalizeGenerationContext(context).description}\n${language === 'zh'
          ? '上次输出缺少有效的人格或核心画像。personality 和 behavior 的所有参数都必须按角色特征提供有效且有区分度的数值，禁止全填 50 或 0；coreProfile 必须包含核心欲望、恐惧、社交面具、价值观、依恋倾向、冲突方式和自我认知。'
          : 'The previous personality or core profile was incomplete. Fill every personality and behavior axis with character-specific values, not all 50 or 0. Include core desire, fear, social mask, values, attachment style, conflict style and self image.'}`,
      }, requiredField);
    } catch (error) {
      if (!(error instanceof IncompleteCharacterProfileError) || attempt >= 1) throw error;
    }
  }
}

export async function generateCharacterBasicProfileDraft(config: APIConfig, name: string, language: 'zh' | 'en', context?: CharacterGenerationContext) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const normalizedContext = normalizeGenerationContext(context);
    const profile = await generateCharacterProfileBase(config, name, language, attempt === 0 ? context : {
      ...normalizedContext,
      description: `${normalizedContext.description}\n${language === 'zh'
        ? '上次基本信息不合格：说话风格与角色设定必须分别填写。说话风格写语气、措辞、节奏和语言习惯。角色设定（background）用一句话概括人物，再写身份、性格、经历、重要关系和当前目标，保留用户给定的设定。speechProfile 必须提供贴合角色的口头习惯或表达偏好，不能省略或全部使用默认值。'
        : 'The previous basic profile was invalid. Provide distinct, nonempty speakingStyle (tone, diction, rhythm, verbal habits) and background (character definition including identity, personality, history, relationships and goals), not repeated job labels. Include character-specific speechProfile habits or preferences instead of omitting them or using only defaults.'}`,
    });
    const hasSpeechProfile = Object.entries(DEFAULT_SPEECH_PROFILE).some(([key, fallback]) => {
      const value = profile.speechProfile[key as keyof CharacterSpeechProfile];
      return Array.isArray(value) ? value.length > 0 : value !== fallback;
    });
    if (profile.background && profile.speakingStyle && profile.background !== profile.speakingStyle && profile.expertise.length && hasSpeechProfile) return profile;
  }
  throw new Error(language === 'zh'
    ? 'AI 未生成有效的基本信息：角色设定、说话风格必须分别描述，专业领域和说话习惯不能为空。请重试。'
    : 'AI returned an invalid basic profile. Provide a distinct character definition and speaking style, expertise, and character-specific speech habits. Please retry.');
}

export async function generateCharacterVisualIdentityDraft(config: APIConfig, input: CharacterVisualIdentityDraftInput, language: 'zh' | 'en', signal?: AbortSignal) {
  const visual = input.visualIdentity;
  const prompt = visualDirectorSource(input, language);
  const response = await generateResponse(
    config,
    `Develop the character’s stable visual identity in ${language === 'zh' ? 'Chinese' : 'English'}. Preserve supplied physical traits and art direction. Separate any old scene details from the portrait.
${VISUAL_IDENTITY_RULES}
Return only the visualIdentity object as strict JSON: {"description":"...","styleHint":"..."}.`,
    [{ role: 'user', content: prompt }],
    undefined,
    { signal, maxTokens: 1100, aiUsage: { type: 'character_visual_identity', label: '生成角色视觉锚点', scope: 'character' } },
  );
  const parsed = parseGeneratedJsonPayload<GeneratedCharacterProfile['visualIdentity']>(response);
  if (typeof parsed?.description !== 'string' || !parsed.description.trim()) {
    throw new Error(language === 'zh' ? '未生成有效的外貌描述，请重试。' : 'Missing appearance description. Please try again.');
  }
  return {
    description: parsed.description.trim(),
    styleHint: getVisualRequirements(parsed, language).trim(),
    negativePrompt: '',
    seed: visual?.seed ?? null,
  };
}

export async function generateCharacterVoiceProfileDraft(config: APIConfig, input: CharacterVoiceProfileDraftInput, language: 'zh' | 'en') {
  const traits = input.traits?.map(item => item.trim()).filter(Boolean);
  const expertise = (input.expertise || []).filter(Boolean).join(language === 'zh' ? '、' : ', ');
  const values = (input.coreProfile?.values || input.coreProfile?.valuePriority || []).filter(Boolean).join(language === 'zh' ? '、' : ', ');
  const habits = (input.coreProfile?.interactionHabits || []).filter(Boolean).join(language === 'zh' ? '、' : ', ');
  const catchphrases = (input.speechProfile?.catchphrases || []).filter(Boolean).join(language === 'zh' ? '、' : ', ');
  const prompt = language === 'zh'
    ? [
        `请为聊天角色“${input.name.trim() || '未命名角色'}”生成语音形象。根据角色设定填写声音性别、年龄感、语言、能量及音色特征。`,
        traits?.length ? `优先按指定音色匹配声音，保留原文：${traits.join('、')}` : '',
        input.appearance?.trim() ? `外貌与年龄感：${input.appearance.trim()}` : '',
        input.group?.trim() ? `分组/主题：${input.group.trim()}` : '',
        input.background?.trim() ? `角色设定：${input.background.trim()}` : '',
        input.speakingStyle?.trim() ? `说话气质：${input.speakingStyle.trim()}` : '',
        expertise ? `兴趣/专长：${expertise}` : '',
        values ? `价值倾向：${values}` : '',
        habits ? `互动习惯：${habits}` : '',
        catchphrases ? `口头禅：${catchphrases}` : '',
        '返回严格 JSON：{"gender":"female|male|neutral|unknown","age":"child|young|adult|senior|unknown","language":"如 zh-CN","traits":["2-6个声音质感词，如微哑、有气声。不要重复性别、年龄、语言、能量或语气"],"styles":["0-4个表达风格关键词"],"emotions":["0-4个默认情绪"],"energy":"low|medium|high"}。',
        '请根据人物设定选择合适的声音年龄段，不要推测真人身份，不输出 markdown 或解释。',
      ].filter(Boolean).join('\n')
    : [
        `Generate a voice identity for the chat character "${input.name.trim() || 'Unnamed character'}".`,
        traits?.length ? `Match the requested voice traits first and keep them verbatim: ${traits.join(', ')}` : '',
        input.appearance?.trim() ? `Appearance and apparent age: ${input.appearance.trim()}` : '',
        input.group?.trim() ? `Group/theme: ${input.group.trim()}` : '',
        input.background?.trim() ? `Character definition: ${input.background.trim()}` : '',
        input.speakingStyle?.trim() ? `Speaking vibe: ${input.speakingStyle.trim()}` : '',
        expertise ? `Interests/expertise: ${expertise}` : '',
        values ? `Values: ${values}` : '',
        habits ? `Interaction habits: ${habits}` : '',
        catchphrases ? `Catchphrases: ${catchphrases}` : '',
        'Return strict JSON: {"gender":"female|male|neutral|unknown","age":"child|young|adult|senior|unknown","language":"such as en-US","traits":["2-6 timbre traits only, excluding age, gender, language, energy or delivery"],"styles":["0-4 delivery style keywords"],"emotions":["0-4 default emotions"],"energy":"low|medium|high"}.',
        'Choose a fitting vocal age for the character. No markdown or explanations.',
      ].filter(Boolean).join('\n');
  const response = await generateResponse(
    config,
    `${VOICE_PROFILE_RULES}\nReturn only the voiceProfile fields as a flat JSON object, without a wrapper.`,
    [{ role: 'user', content: prompt }],
    undefined,
    { maxTokens: 500, aiUsage: { type: 'character_generation', label: '生成角色语音形象', scope: 'character' } },
  );
  const parsed = parseGeneratedJsonPayload<GeneratedVoiceProfile & Pick<GeneratedCharacterProfile, 'voiceProfile'>>(response);
  const voiceProfile = parsed?.voiceProfile || parsed;
  if (!voiceProfile?.traits?.length) {
    throw new Error(language === 'zh' ? '未生成音色特征，请重试。' : 'Missing voice traits. Please try again.');
  }
  const draft = normalizeGeneratedProfile({ voiceProfile }, language).voiceProfile;
  return traits?.length ? { ...draft, traits } : draft;
}
