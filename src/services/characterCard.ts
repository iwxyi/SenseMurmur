import { v4 as uuid } from 'uuid';
import { unzipSync, zipSync } from 'fflate';
import {
  DEFAULT_CHARACTER_BEHAVIOR, DEFAULT_CHARACTER_INTERVENTION, DEFAULT_CORE_PROFILE, DEFAULT_PERSONALITY,
  DEFAULT_SPEECH_PROFILE, DEFAULT_VOICE_CONFIG, activeCharacterSheet, getPrimaryVisualReferenceImage,
  getVisualReferenceImages, normalizeCharacter, normalizeCharacterName, type AICharacter, type CharacterVoiceConfig, type CharacterVisualIdentity,
} from '../types/character';
import { DEFAULT_BUBBLE_STYLE_FORM, type BubbleStyleDefinition } from '../types/bubbleStyle';
import { createCharacterBubbleStyleId, resolveCharacterBubbleStyle } from '../utils/bubbleStyle';
import { isImageAvatar } from '../utils/avatar';
import { estimateDataUrlBytes, prepareAvatarUploadDataUrl, readDataUrl } from '../utils/avatarUpload';
import { downloadBlob, imageBlob, ImageReadError } from '../utils/downloadImage';
import { backendUrl } from './backendUrl';
import { embedCharacterCard, isPng, readCharacterPng } from './characterCardPng';

type Profile = Pick<AICharacter, 'name' | 'avatar' | 'background' | 'speakingStyle' | 'expertise' | 'personality' |
  'behavior' | 'coreProfile' | 'speechProfile' | 'voiceConfig' | 'group' | 'intervention' | 'generationPreferences' |
  'bubbleStyle' | 'bubbleStyleId' | 'visualIdentity' | 'visualReferenceImages'>;
const maxBytes = 128 * 1024 * 1024;
const inline = /^data:image\/(png|jpeg|webp|gif);base64,[a-zA-Z0-9+/]+={0,2}$/;
const text = (v: unknown) => typeof v === 'string' ? v : '';
const strings = (v: unknown) => Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : [];
const record = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};

// Only copy known profile fields. Never merge an imported object into the store.
function fields<T extends object>(defaults: T, value: unknown): T {
  const input = record(value);
  return Object.fromEntries(Object.entries(defaults).map(([key, fallback]) => {
    const item = input[key];
    return [key, Array.isArray(fallback) ? strings(item) : typeof item === typeof fallback ? item : fallback];
  })) as T;
}

function voiceSource(value: unknown) {
  return value === 'manual' || value === 'auto' ? value : undefined;
}

function voice(value: unknown): CharacterVoiceConfig {
  const input = record(value);
  const config = fields({ ...DEFAULT_VOICE_CONFIG, emotion: '', instructions: '', providerCode: '', voiceModelKey: '' }, input);
  const voices = Object.entries(record(input.modelVoices)).filter(([, v]) => text(record(v).voiceName));
  return {
    ...config,
    voiceSource: voiceSource(input.voiceSource),
    assignmentStatus: input.assignmentStatus === 'assigned' || input.assignmentStatus === 'unavailable' ? input.assignmentStatus : undefined,
    ...typeof input.stability === 'number' && { stability: input.stability },
    ...typeof input.similarity === 'number' && { similarity: input.similarity },
    ...typeof input.useVoiceTraitsAsInstructions === 'boolean' && { useVoiceTraitsAsInstructions: input.useVoiceTraitsAsInstructions },
    modelVoices: Object.fromEntries(voices.map(([key, v]) => [key, { ...fields({ voiceName: '', role: '', providerCode: '' }, v), voiceSource: voiceSource(record(v).voiceSource) }])),
    voiceProfile: input.voiceProfile ? fields({ gender: 'unknown' as const, age: '', language: '', traits: [], styles: [], emotions: [], energy: '' }, input.voiceProfile) : undefined,
  };
}

function bubble(value: unknown) {
  if (!value) return null;
  const style = fields(DEFAULT_BUBBLE_STYLE_FORM, value);
  for (const color of [style.backgroundColor, style.textColor, style.borderColor, style.gradientFrom, style.gradientTo]) {
    if (color && !/^(#[\da-f]{3,8}|[a-z]+|rgba?\([\d., %]+\)|hsla?\([\d., %]+\))$/i.test(color)) return null;
  }
  if (!['solid', 'dashed', 'dotted'].includes(style.borderStyle) || !['135deg', '160deg', '180deg'].includes(style.gradientDirection)) return null;
  return { ...style, id: createCharacterBubbleStyleId() };
}

function checkImage(data: string) {
  if (!inline.test(data)) throw new ImageReadError('角色卡中的图片无效，请使用 PNG、JPEG、WebP 或 GIF');
  if (estimateDataUrlBytes(data) > 8 * 1024 * 1024) throw new ImageReadError('角色卡中的单张图片不能超过 8 MB');
  return data;
}

function cardImageUrl(url: string) {
  const src = url.startsWith('/') || url.startsWith('uploads/') ? backendUrl(url) : url;
  const root = backendUrl('/uploads/');
  const localRoot = globalThis.location && new URL(root, globalThis.location.href).href;
  const prefix = src.startsWith(root) ? root : localRoot && src.startsWith(localRoot) ? localRoot : null;
  if (!prefix || !/^(avatars|visual-identity)\//.test(src.slice(prefix.length))) return src;
  const [path, query] = src.split('#')[0].split('?');
  const params = new URLSearchParams(query);
  params.set('content', '1');
  return path + '?' + params;
}

async function portableImage(url: string, label: string) {
  try {
    if (url.startsWith('data:')) return checkImage(url);
    const blob = await imageBlob(cardImageUrl(url), AbortSignal.timeout(60_000));
    return checkImage(await readDataUrl(blob));
  } catch (error) {
    const reason = error instanceof ImageReadError ? error.message
      : error instanceof Error && error.name === 'TimeoutError' ? '读取图片超过 60 秒'
      : '无法读取图片，请检查图片服务、跨域设置或浏览器拦截';
    throw new ImageReadError(`${label}读取失败，${reason}`, { cause: error });
  }
}

async function packImages(images: NonNullable<CharacterVisualIdentity['sheets']>, kind: string) {
  const packed = [];
  for (const [index, image] of images.entries()) {
    const { label, createdAt, generationPrompt } = image;
    packed.push({ label, createdAt, generationPrompt, url: await portableImage(image.url, `${kind}第 ${index + 1} 张`) });
  }
  return packed;
}

export async function buildCharacterCard(character: Profile, customStyles: BubbleStyleDefinition[] = []) {
  const name = character.name.trim();
  if (!name) throw new Error('请先填写角色名字');
  const visual = character.visualIdentity;
  const images = getVisualReferenceImages(character);
  const sheets = visual?.sheets || [];
  const primary = images.findIndex(item => item.id === getPrimaryVisualReferenceImage(character)?.id);
  const active = sheets.findIndex(item => item.id === activeCharacterSheet(visual)?.id);
  const avatar = isImageAvatar(character.avatar) ? await portableImage(character.avatar, '头像') : character.avatar;
  const packed = await packImages(images, '形象图');
  const identity = {
    description: visual?.description, styleHint: visual?.styleHint, negativePrompt: visual?.negativePrompt,
    seed: visual?.seed, defaults: fields({ useReferenceImages: false, usePrimaryAsAvatar: false }, visual?.defaults), appearanceState: visual?.appearanceState,
    primary, active, sheets: await packImages(sheets, '设定图'),
    images: packed.map((item, index) => ({ ...item, source: images[index].source, visionDescription: images[index].visionDescription })),
  };
  const { background, speakingStyle, personality, behavior, expertise, group, coreProfile, speechProfile, intervention, generationPreferences } = character;
  const style = resolveCharacterBubbleStyle({ bubbleStyle: character.bubbleStyle, bubbleStyleId: character.bubbleStyleId, customStyles });
  const extension = {
    version: 1, avatar, background, speakingStyle, personality: fields(DEFAULT_PERSONALITY, personality),
    behavior: fields(DEFAULT_CHARACTER_BEHAVIOR, behavior), group, expertise: strings(expertise),
    coreProfile: fields(DEFAULT_CORE_PROFILE, coreProfile), speechProfile: fields(DEFAULT_SPEECH_PROFILE, speechProfile),
    intervention: fields(DEFAULT_CHARACTER_INTERVENTION, intervention),
    generationPreferences: fields({ moments: 'follow_global', diaries: 'follow_global', companionship: 'follow_global' }, generationPreferences),
    voiceConfig: voice(character.voiceConfig), bubbleStyle: fields(DEFAULT_BUBBLE_STYLE_FORM, style), visual: identity,
  };
  const common = {
    name, description: [background, visual?.description].filter(Boolean).join('\n\n'),
    personality: [speakingStyle, coreProfile?.socialMask, coreProfile?.coreDesire].filter(Boolean).join('\n'),
    scenario: '', first_mes: speechProfile?.preferredOpeners?.[0] || '', mes_example: '',
    creator_notes: '', system_prompt: '', post_history_instructions: '', alternate_greetings: speechProfile?.preferredOpeners?.slice(1) || [],
    tags: strings(expertise), creator: '', character_version: '1.0',
  };
  const v3 = { spec: 'chara_card_v3', spec_version: '3.0', data: { ...common, group_only_greetings: [], extensions: { sensemurmur: extension } } };
  const v2 = { spec: 'chara_card_v2', spec_version: '2.0', data: { ...common, creator_notes: 'Use Character Card V3 for the complete SenseMurmur profile.', extensions: {} } };
  const cover = packed[primary]?.url || (inline.test(avatar) ? avatar : identity.sheets[active]?.url);
  return { v3, v2, cover };
}

async function renderCover(src: string | undefined, name: string) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法绘制角色卡封面');
  if (src) {
    const image = new Image();
    image.src = src;
    await image.decode();
    const scale = Math.min(1, 1536 / Math.max(image.naturalHeight, image.naturalWidth));
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  } else {
    canvas.width = 600;
    canvas.height = 800;
    ctx.fillStyle = '#eee9f7';
    ctx.fillRect(0, 0, 600, 800);
    ctx.fillStyle = '#493761';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '600 108px serif';
    ctx.fillText(name, 300, 400, 500);
  }
  const blob = await new Promise<Blob | null>(done => canvas.toBlob(done, 'image/png'));
  if (!blob) throw new Error('无法生成角色卡封面');
  return new Uint8Array(await blob.arrayBuffer());
}

export async function characterCardPng(profile: Profile, styles?: BubbleStyleDefinition[]) {
  const { v3, v2, cover } = await buildCharacterCard(profile, styles);
  const png = embedCharacterCard(await renderCover(cover, v3.data.name), v3, v2);
  if (png.size > maxBytes) throw new Error('角色卡超过 128 MB，请减少图片后重试');
  return png;
}

export function downloadCards(cards: { name: string; png: Blob }[]) {
  const filename = (name: string) => Array.from(name).filter(c => c.charCodeAt(0) >= 32).join('').replace(/[\\/:*?"<>|]/g, '_').slice(0, 90) || 'character';
  if (cards.length === 1) return downloadBlob(cards[0].png, filename(cards[0].name));
  if (cards.reduce((sum, item) => sum + item.png.size + 1024, 0) > maxBytes) throw new Error('角色卡合计超过 128 MB，请分批导出');
  return Promise.all(cards.map(async ({ name, png }, i) => [`${i + 1}-${filename(name)}.png`, new Uint8Array(await png.arrayBuffer())] as const))
    .then(entries => downloadBlob(new Blob([new Uint8Array(zipSync(Object.fromEntries(entries), { level: 0 }))], { type: 'application/zip' }), 'character-cards'));
}

function readImages(input: unknown) {
  if (!Array.isArray(input)) return [];
  return input.map(value => {
    const item = record(value);
    const url = checkImage(text(item.url));
    const id = 'local-visual-' + uuid();
    return { id, assetId: id, url, mimeType: url.slice(5, url.indexOf(';')), label: text(item.label),
      generationPrompt: text(item.generationPrompt), visionDescription: text(item.visionDescription),
      source: item.source === 'generated' ? 'generated' as const : 'uploaded' as const,
      createdAt: typeof item.createdAt === 'number' ? item.createdAt : Date.now() };
  });
}

export function parseCharacterCard(value: unknown, coverAvatar?: string) {
  const card = record(value);
  const data = card.spec === 'chara_card_v3' || card.spec === 'chara_card_v2' ? record(card.data) : card;
  const name = text(data.name).trim();
  if (!name || typeof data.description !== 'string') throw new Error('无法识别角色卡，请选择酒馆角色卡或本应用导出的原图');
  const extra = record(record(data.extensions).sensemurmur);
  const own = extra.version === 1;
  const profile = own ? extra : {};
  const visual = record(profile.visual);
  const sheets = readImages(visual.sheets);
  const images = readImages(visual.images);
  const active = typeof visual.active === 'number' ? sheets[visual.active] : undefined;
  const primary = typeof visual.primary === 'number' ? images[visual.primary] : undefined;
  const main = primary || images[0];
  const speech = fields(DEFAULT_SPEECH_PROFILE, profile.speechProfile);
  if (!own) speech.preferredOpeners = [text(data.first_mes), ...strings(data.alternate_greetings)].filter(Boolean);
  const style = bubble(profile.bubbleStyle);
  const avatar = text(profile.avatar);
  if (avatar.startsWith('data:')) checkImage(avatar);
  return normalizeCharacter({
    id: uuid(), name, isPreset: false, createdAt: Date.now(), updatedAt: Date.now(),
    avatar: own && (inline.test(avatar) || (avatar.length <= 32 && !isImageAvatar(avatar))) ? avatar : coverAvatar || '🤖',
    personality: fields(DEFAULT_PERSONALITY, profile.personality), behavior: fields(DEFAULT_CHARACTER_BEHAVIOR, profile.behavior),
    background: own ? text(profile.background) : [data.description, text(data.scenario)].filter(Boolean).join('\n\n'),
    speakingStyle: own ? text(profile.speakingStyle) : [text(data.personality), text(data.mes_example)].filter(Boolean).join('\n\n'),
    group: text(profile.group), expertise: strings(own ? profile.expertise : data.tags),
    coreProfile: fields(DEFAULT_CORE_PROFILE, profile.coreProfile), speechProfile: speech,
    voiceConfig: voice(profile.voiceConfig), intervention: fields(DEFAULT_CHARACTER_INTERVENTION, profile.intervention),
    generationPreferences: fields({ moments: 'follow_global' as const, diaries: 'follow_global' as const,
      companionship: 'follow_global' as const }, profile.generationPreferences),
    bubbleStyle: style, bubbleStyleId: style?.id,
    visualIdentity: {
      description: text(visual.description), styleHint: text(visual.styleHint), negativePrompt: text(visual.negativePrompt),
      appearanceState: text(visual.appearanceState), seed: typeof visual.seed === 'number' ? visual.seed : text(visual.seed) || null,
      defaults: fields({ useReferenceImages: false, usePrimaryAsAvatar: false }, visual.defaults),
      sheets, activeSheetId: (active || sheets[0])?.id,
      referenceImages: images.map(image => ({ ...image, isPrimary: image === main })), primaryReferenceImageId: main?.id,
    },
  });
}

export function uniqueCardNames(cards: AICharacter[], existing: Pick<AICharacter, 'name'>[]) {
  const used = new Set(existing.map(item => normalizeCharacterName(item.name)));
  return cards.map(card => {
    let name = card.name;
    for (let i = 2; used.has(normalizeCharacterName(name)); i++) name = card.name + ' ' + i;
    used.add(normalizeCharacterName(name));
    return { ...card, name };
  });
}

async function fromPng(bytes: Uint8Array<ArrayBuffer>) {
  const { card, cover } = readCharacterPng(bytes);
  const character = parseCharacterCard(card);
  const data = record(record(card).data);
  if (record(record(data.extensions).sensemurmur).version !== 1) {
    character.avatar = await prepareAvatarUploadDataUrl(await readDataUrl(cover));
  }
  return character;
}

export async function readCharacterCards(files: File[]) {
  const cards: AICharacter[] = [];
  let total = 0;
  for (const file of files) {
    if (file.size > maxBytes) throw new Error('单个角色卡文件不能超过 128 MB');
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes[0] === 80 && bytes[1] === 75) {
      const entries = unzipSync(bytes, { filter(entry) {
        if (!/\.png$/i.test(entry.name) || entry.name.startsWith('__MACOSX/')) return false;
        total += entry.originalSize;
        if (total > maxBytes) throw new Error('本次导入的角色卡超过 128 MB，请分批导入');
        return true;
      } });
      for (const entry of Object.values(entries)) cards.push(await fromPng(new Uint8Array(entry)));
    } else {
      total += bytes.length;
      if (total > maxBytes) throw new Error('本次导入的角色卡超过 128 MB，请分批导入');
      if (isPng(bytes)) cards.push(await fromPng(bytes));
      else {
        const data: unknown = JSON.parse(new TextDecoder().decode(bytes));
        for (const item of Array.isArray(data) ? data : [data]) {
          const legacy = record(item);
          if (!legacy.spec && typeof legacy.name === 'string' && legacy.name.trim() && legacy.personality && typeof legacy.personality === 'object') {
            // Preserve the existing full JSON backup format, assigning a fresh identity.
            cards.push(normalizeCharacter({ ...legacy, id: uuid(), name: legacy.name.trim(), avatar: text(legacy.avatar),
              personality: fields(DEFAULT_PERSONALITY, legacy.personality), expertise: strings(legacy.expertise),
              background: text(legacy.background), speakingStyle: text(legacy.speakingStyle), isPreset: false,
              createdAt: Date.now(), updatedAt: Date.now() }));
          } else cards.push(parseCharacterCard(item));
        }
      }
    }
  }
  if (!cards.length) throw new Error('文件中没有可导入的角色卡');
  for (const card of cards) {
    if (inline.test(card.avatar) && estimateDataUrlBytes(card.avatar) > 512 * 1024) {
      card.avatar = await prepareAvatarUploadDataUrl(card.avatar);
    }
  }
  return cards;
}
