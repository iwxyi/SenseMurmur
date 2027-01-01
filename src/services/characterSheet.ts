import { characterImageContentUrl } from './backendUrl';
import { readReferenceImage } from './referenceImageCache';
import { readDataUrl } from '../utils/avatarUpload';
import type { PublicAiRequestError } from './aiClient';
import { referenceOrder, type CharacterDraftReference } from './characterDraftReferences';
import { activeCharacterSheet, getVisualRequirements, type CharacterVisualIdentity } from '../types/character';
import type { AIModelProfile } from '../types/settings';
import type { CharacterVisualIdentityDraftInput } from './characterGenerator';

export interface SheetFailure {
  step: 'generate' | 'prepare' | 'save';
  code?: string;
  status?: number;
  reason?: string;
}

// Never forward raw provider responses, signed URLs, identifiers or storage errors.
export function describeSheetFailure(step: SheetFailure['step'], error: unknown): SheetFailure {
  const failure = error instanceof Error ? error as PublicAiRequestError & { code?: string; status?: number } : undefined;
  const diagnostic = failure?.diagnostic;
  const status = diagnostic?.upstreamStatus ?? diagnostic?.status ?? failure?.status;
  const code = diagnostic?.code || failure?.code || failure?.name;
  const detail = diagnostic?.upstreamMessage || diagnostic?.error || failure?.message;
  const privateText = /[{}[\]/\\<>@=\r\n]|https?:|bearer|authorization|password|secret|token|api.?key|prompt|[a-z0-9_-]{24,}|\b(?:sk|key|req|user|task|trace)[_-]|\b(?:select|insert|update|delete|sql)\b|\b(?:trace|request|account|user|task|session)\s*id\b|\d{8,}/i;
  const reason = detail && detail.length <= 180 && !privateText.test(detail)
    && (diagnostic?.upstreamMessage || /^[\u4e00-\u9fff，。！？、： 0-9]+$/.test(detail)) ? detail : undefined;
  if (diagnostic?.code === 'ACE_UPSTREAM_REJECTED' && diagnostic.error?.includes('上游可用余额不足')) {
    return { step, code: 'AI_IMAGE_UPSTREAM_BALANCE_INSUFFICIENT', status: 403 };
  }
  return { step, code, status, reason };
}

export function sheetFailureMessage(failure: SheetFailure, zh: boolean) {
  const { step, reason, status } = failure;
  const title = step === 'save' ? (zh ? '设定卡保存失败' : 'Sheet save failed')
    : step === 'prepare' ? (zh ? '设定卡图片处理失败' : 'Sheet processing failed')
    : (zh ? '设定卡生成失败' : 'Sheet generation failed');
  const detail = reason || sheetFailureReason(failure, zh);
  const message = detail ? title + (zh ? '，' : ' — ') + detail : title;
  return status && status >= 400 ? message + ' (HTTP ' + status + ')' : message;
}

function sheetFailureReason({ step, code, status }: SheetFailure, zh: boolean) {
  if (code === 'TimeoutError' || status === 504) return zh ? '请求超时，请先核对生成记录，避免重复扣费。' : 'Request timed out. Check generation history before retrying.';
  if (code === 'SyntaxError') return zh ? '服务返回的数据格式无法解析。' : 'The service returned malformed data.';
  if (code === 'NetworkError' || code === 'TypeError' && !status) return zh ? '未能完成请求，未收到有效响应。' : 'No valid response received.';
  if (code === 'QuotaExceededError') return zh ? '本机存储空间不足。' : 'Device storage is full.';
  if (step === 'prepare') {
    if (code === 'SHEET_DOWNLOAD') return zh ? '图片链接下载失败。' : 'Image download failed.';
    if (code === 'SHEET_SIZE') return zh ? '压缩后的图片仍超过 8 MiB。' : 'Compressed image still exceeds 8 MiB.';
    if (code === 'SHEET_FORMAT') return zh ? '模型返回了不支持的图片格式。' : 'Unsupported image format.';
    return zh ? '无法读取模型返回的图片。' : 'Could not read the returned image.';
  }
  if (step === 'save') {
    if (code === 'CLOUD_STORAGE_QUOTA_EXCEEDED') return zh ? '设定卡已生成，但云空间已满。' : 'Sheet generated, but cloud storage is full.';
    if (code === 'CLOUD_FILE_TOO_LARGE') return zh ? '设定卡超过了账号的单文件大小限制。' : 'The sheet exceeds your file size limit.';
    if (code === 'CLOUD_STORAGE_NOT_ENTITLED') return zh ? '当前账号没有云端文件存储权限，无法保存设定卡。' : 'Cloud storage is unavailable for this account.';
    if (status === 404) return zh ? '云端未找到该角色。' : 'Character missing on the server.';
    if (status === 413) return zh ? '上传内容超过服务器大小限制。' : 'The upload exceeds the server size limit.';
  }
  switch (code) {
    case 'AI_IMAGE_SERVICE_UNCONFIGURED': return zh ? '图片服务尚未配置完整。' : 'Image service configuration is incomplete.';
    case 'AI_IMAGE_UPSTREAM_AUTH_FAILED': return zh ? '图片供应商认证或权限校验失败。' : 'Provider authentication or access denied.';
    case 'AI_IMAGE_UPSTREAM_BALANCE_INSUFFICIENT': return zh ? '图片供应商账户余额不足。' : 'Provider balance is insufficient.';
    case 'AI_IMAGE_UPSTREAM_UNAVAILABLE': return zh ? '无法连接图片供应商。' : 'Image provider unavailable.';
    case 'AI_IMAGE_INVALID_RESPONSE': return zh ? '图片供应商返回的数据无效。' : 'Invalid provider response.';
    case 'VIP_LIMIT_EXCEEDED': return zh ? '已达到会员生成次数上限。' : 'Generation limit reached.';
    case 'ACE_SUBMISSION_UNKNOWN': return zh ? '图片服务未确认请求结果，请先核对生成记录，避免重复扣费。' : 'Submission uncertain. Check generation history before retrying.';
    case 'ACE_UPSTREAM_REJECTED': return zh ? '上游图片服务拒绝了请求。' : 'The image provider rejected the request.';
    case 'ACE_MODEL_UNAVAILABLE':
    case 'AI_MODEL_NOT_AVAILABLE': return zh ? '所选模型已不可用。' : 'The selected model is unavailable.';
    case 'AI_POINTS_INSUFFICIENT': return zh ? 'AI 点数不足，无法生成设定卡。' : 'Insufficient AI credits for the sheet.';
    case 'AI_IMAGE_UPSTREAM_CONTENT_REJECTED': return zh ? '图片服务未通过内容审核，请调整角色或阶段描述。' : 'The image service rejected the content. Adjust the character or stage description.';
    case 'AI_IMAGE_UPSTREAM_RATE_LIMITED': return zh ? '图片服务请求过于频繁，请稍后重试。' : 'Image requests are rate limited. Try again later.';
    case 'AI_IMAGE_EMPTY_RESPONSE': return zh ? '图片模型没有返回设定卡，请调整描述或更换模型。' : 'No sheet returned. Adjust the description or change models.';
    case 'AI_IMAGE_SIZE_UNSUPPORTED':
    case 'AI_IMAGE_UPSTREAM_INVALID_REQUEST': return zh ? '图片模型拒绝了生成参数，请检查图片尺寸和模型设置。' : 'Check the image size and model settings.';
    case 'AI_IMAGE_UPSTREAM_TIMEOUT':
    case 'AI_UPSTREAM_TIMEOUT':
      return zh ? '设定卡生成超时，请先核对生成记录，避免重复扣费。' : 'Sheet generation timed out. Check generation history before retrying.';
    default:
      if (status === 401) return zh ? '身份验证失败。' : 'Authentication failed.';
      if (status === 403) return zh ? '服务拒绝访问。' : 'Access denied.';
      if (status === 429) return zh ? '请求过于频繁。' : 'Too many requests.';
      return zh ? '未收到更具体的错误说明。' : 'No further error details were provided.';
  }
}

export interface SheetRequest {
  prompt: string;
  label: string;
  only?: boolean;
  references?: CharacterDraftReference[];
  previous?: { url: string; mimeType?: string };
}

// Keep the rule in the image request even if the text planner omits the medium.
export function characterImageMedium(language: 'zh' | 'en') {
  return language === 'zh'
    ? '画面媒介以用户明确指定的画风为准，本次要求优先于长期要求，均优先于参考图。指定其他画风时全图采用该画风，忽略摄影默认值。未指定画风或仅要求写实时，采用真人摄影：真实人体比例、自然皮肤纹理和发丝、真实衣料与光影，避免二次元、卡通、手绘和三维渲染感。非人角色保留原有形态，按实物拍摄。'
    : 'Use the explicitly requested medium throughout. Current instructions override saved preferences and both override the reference. For a different requested style, disregard the photographic default. Otherwise, including requests for realism, use live-action photography with natural proportions, skin texture, hair, fabric and light. Avoid anime, cartoon, illustration or CGI in photographic mode. Photograph nonhuman subjects in their own form.';
}

// A queued request must keep its source even if the user deletes the cloud asset.
export async function snapshotCharacterReference(reference: { url: string; mimeType?: string }) {
  const url = characterImageContentUrl(reference.url);
  if (!url.includes('/uploads/visual-identity/') || reference.url.startsWith('data:')) return;
  const blob = await readReferenceImage(reference.url, reference.mimeType);
  reference.url = await readDataUrl(blob);
  reference.mimeType = blob.type;
}

export function prepareCharacterShot<T extends CharacterVisualIdentityDraftInput>(
  input: T, identity: CharacterVisualIdentity, profile: AIModelProfile, language: 'zh' | 'en',
  options: { create?: boolean; stage?: string; generatePortrait?: boolean; variation?: boolean; sheetLayout?: string; references?: CharacterDraftReference[]; referenceUse?: string } = {},
) {
  const zh = language === 'zh';
  const active = activeCharacterSheet(identity);
  const label = options.stage?.trim() || (zh ? '初始设定' : 'Original');
  const supportsReference = !!profile.imageCapabilities?.referenceImage;
  const references = options.create && !active && !options.stage && options.references?.length ? options.references : undefined;
  const sheet: SheetRequest | undefined = options.stage || (options.create && !active) ? {
    label, only: !!options.stage && !options.generatePortrait,
    references,
    previous: active && supportsReference ? { url: active.url, mimeType: active.mimeType } : undefined,
    prompt: [
      characterImageMedium(language),
      getVisualRequirements(identity, language).trim(),
      zh ? '竖版角色档案，整页只展示同一角色。摄影模式下，主图、正侧背三视图与特写都用同一模特在同一影棚分角度拍摄的照片排版，保持光线与造型一致。'
        : 'Vertical profile of one consistent subject. In photographic mode, arrange studio photographs of the same subject taken from different angles, including all close-ups, with consistent styling and lighting.',
      input.name.trim() && (zh ? '角色名：' : 'Name: ') + input.name.trim(),
      active && supportsReference
        ? (zh ? '参考旧卡的人物身份与标志配饰，按本次画面媒介重新呈现。除明确要求的变化外保留可辨认的特征。'
          : 'Use the previous sheet for identity and signature accessories. Render them in the requested medium, retaining recognizable features except for explicit changes.')
        : identity.description?.trim() || input.background?.trim(),
      zh ? `按人物轮廓、姿态和随身物件的尺寸决定版式。大幅全身主图留足空间，可偏左、偏右或居中，沿轮廓留白安排等比例正面、侧面、背面三视图和细节区，避免遮挡。各视图的脸、年龄、比例、服饰和配件位置一致。
挑出最能认出此角色、最值得放大看的特征，按重要性分配特写数量与大小。可以是眉眼神态与不同表情、发饰固定方式、衣料拼接与纹理、手与工具的握持关系、装备结构与磨损，或非人形态的独特构造。只展示符合设定的内容，不凑栏目。阶段有变化时重点展示变化处。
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
    sheetStage: options.generatePortrait ? options.stage?.trim() : undefined,
  };
  return {
    directorInput,
    queue: {
      sheet,
      referenceImage: active && usesSheet ? { url: active.url, mimeType: active.mimeType, sheet: true, label: input.name } : undefined,
      isVariation: !!options.variation,
      appearanceState: options.stage ? (supportsReference ? undefined : label) : identity.appearanceState?.trim(),
    },
  };
}
