import { referenceOrder, type CharacterDraftReference } from './characterDraftReferences';
import { activeCharacterSheet, getVisualRequirements, type CharacterVisualIdentity } from '../types/character';
import type { AIModelProfile } from '../types/settings';
import type { CharacterVisualIdentityDraftInput } from './characterGenerator';

export interface SheetRequest {
  prompt: string;
  label: string;
  only?: boolean;
  references?: CharacterDraftReference[];
  previous?: { url: string; mimeType?: string };
}

export function prepareCharacterShot<T extends CharacterVisualIdentityDraftInput>(
  input: T, identity: CharacterVisualIdentity, profile: AIModelProfile, language: 'zh' | 'en',
  options: { create?: boolean; stage?: string; variation?: boolean; sheetLayout?: string; references?: CharacterDraftReference[]; referenceUse?: string } = {},
) {
  const zh = language === 'zh';
  const active = activeCharacterSheet(identity);
  const label = options.stage?.trim() || (zh ? '初始设定' : 'Original');
  const supportsReference = !!profile.imageCapabilities?.referenceImage;
  const references = options.create && !active && !options.stage && options.references?.length ? options.references : undefined;
  const sheet: SheetRequest | undefined = options.stage || (options.create && !active) ? {
    label, only: !!options.stage,
    references,
    previous: active && supportsReference ? { url: active.url, mimeType: active.mimeType } : undefined,
    prompt: [
      zh ? '竖版角色设定卡，整页只展示同一角色。' : 'Vertical character design sheet for one consistent character.',
      input.name.trim() && (zh ? '角色名：' : 'Name: ') + input.name.trim(),
      active && supportsReference
        ? (zh ? '在参考卡原图上修改。除本次明确的变化外，逐项保持原人物、标志配饰和画面媒介。原图为照片时，每个视图都沿用真人摄影、真实皮肤与布料质感，不转为绘画或描边插画。原图为绘画时沿用原笔触与画风。'
          : 'Edit the supplied sheet in place. Except for requested changes, retain identity, signature accessories and the exact medium in every view. Keep photos photographic with real skin and fabric, never cartoon outlines. Preserve the original technique for artwork.')
        : identity.description?.trim() || input.background?.trim(),
      getVisualRequirements(identity, language),
      zh ? `按人物轮廓、姿态和随身物件的尺寸决定版式。大幅全身主图留足空间，可偏左、偏右或居中，沿轮廓留白安排等比例正面、侧面、背面三视图和细节区，避免遮挡。各视图的脸、年龄、比例、服饰和配件位置一致。
挑出最能认出此角色、最值得放大看的特征，按重要性分配特写数量与大小。可以是眉眼神态与不同表情、发饰固定方式、衣料拼接与纹理、手与工具的握持关系、装备结构与磨损，或非人形态的独特构造。只画符合设定的内容，不凑栏目。阶段有变化时重点展示变化处。
从角色本身提取配色，让背景、光线和细边框呼应其气质与时代。主图可有环境氛围，辅助视图用干净底色。按需加入色样和简短资料，仅使用已知信息，无长文或水印。`
        : `Compose around the silhouette, pose and size of carried items. Place a large full-body hero left, right or center as space permits. Fit aligned front, side and back views at equal scale and detail panels into open space without overlap. Keep face, age, proportions, outfit and accessory placement consistent.
Choose and size close-ups by what makes this character recognizable. Consider expressions, hair fastenings, fabric seams, the grip on a tool, equipment wear or distinctive nonhuman structures. Show only relevant features. Emphasize any changes for this stage.
Derive colors, setting, lighting and fine borders from the character and era. Keep atmosphere around the hero and supporting views uncluttered. Add swatches or short factual labels where useful. No long text or watermark.`,
      references && (zh ? '附件顺序：' : 'Attached images in order: ') + referenceOrder(references),
      references && (zh ? '按指定用途参考各图，只取相关特征，不照搬背景、文字或排版。' : 'Use each reference only for its assigned features. Ignore backgrounds, text and layout.'),
      references && options.referenceUse,
      options.sheetLayout && (zh ? '本角色的构图与特写建议：' : 'Composition and detail suggestions for this character: ') + options.sheetLayout,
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
