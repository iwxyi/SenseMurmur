import { activeCharacterSheet, getVisualRequirements, type CharacterVisualIdentity } from '../types/character';
import type { AIModelProfile } from '../types/settings';
import type { CharacterVisualIdentityDraftInput } from './characterGenerator';

export interface SheetRequest {
  prompt: string;
  label: string;
  only?: boolean;
  previous?: { url: string; mimeType?: string };
}

export function prepareCharacterShot<T extends CharacterVisualIdentityDraftInput>(
  input: T, identity: CharacterVisualIdentity, profile: AIModelProfile, language: 'zh' | 'en',
  options: { create?: boolean; stage?: string; variation?: boolean } = {},
) {
  const zh = language === 'zh';
  const active = activeCharacterSheet(identity);
  const label = options.stage?.trim() || (zh ? '初始设定' : 'Original');
  const supportsReference = !!profile.imageCapabilities?.referenceImage;
  const sheet: SheetRequest | undefined = options.stage || (options.create && !active) ? {
    label, only: !!options.stage,
    previous: active && supportsReference ? { url: active.url, mimeType: active.mimeType } : undefined,
    prompt: [
      zh ? '竖版角色设定卡，整页只展示同一角色。' : 'Vertical character design sheet for one consistent character.',
      active && supportsReference
        ? (zh ? '在参考卡原图上修改。除本次明确的变化外，逐项保持原人物、标志配饰和画面媒介。原图为照片时，每个视图都沿用真人摄影、真实皮肤与布料质感，不转为绘画或描边插画。原图为绘画时沿用原笔触与画风。'
          : 'Edit the supplied sheet in place. Except for requested changes, retain identity, signature accessories and the exact medium in every view. Keep photos photographic with real skin and fabric, never cartoon outlines. Preserve the original technique for artwork.')
        : identity.description?.trim() || input.background?.trim(),
      getVisualRequirements(identity, language),
      zh ? '根据人物气质统一设计服饰、标志性道具与配色。大幅全身立绘为主，辅以等比例正面、侧面、背面三视图，六种不同表情，发型、衣料、配饰与随身物品特写，底部配色板。按角色真实形态排版，所有视图保持脸、年龄、比例和服饰一致。背景简洁，分区清楚，无长文或水印。'
        : 'Design a coherent outfit, signature props and palette. Large full-body hero, aligned front, side and back views, six distinct expressions, hair, garment, material and accessory details, color swatches. Adapt to the anatomy. Same face, age, proportions and outfit across panels. Clean background, no prose or watermark.',
      options.stage && (zh ? '阶段变化优先于原设定，保留可辨认的身份特征：' : 'Stage changes override the original while preserving identity: ') + label,
    ].filter(Boolean).join('\n'),
  } : undefined;
  const usesSheet = supportsReference && !!(sheet || active);
  const directorInput = {
    ...input,
    visualIdentity: usesSheet ? { ...identity, description: '' } : identity,
    sheetReference: usesSheet,
  };
  return {
    directorInput,
    queue: {
      sheet,
      referenceImage: active && usesSheet ? { url: active.url, mimeType: active.mimeType, sheet: true, label: input.name } : undefined,
      isVariation: !!options.variation,
      appearanceState: identity.appearanceState?.trim(),
    },
  };
}
