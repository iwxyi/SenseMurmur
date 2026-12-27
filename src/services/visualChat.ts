import type { Message, MessageAttachment } from '../types/message';
import type { AssistantResponseExperience } from '../types/assistantArtifact';
import { isAIProfileUsable, type AIModelProfile } from '../types/settings';

// Called only after the model has requested an image. No extra classification call.
export function chatImageOptions(request: string, imageSize?: string, experience?: AssistantResponseExperience) {
  const draftFirst = /先(?:给我|来|出|生成|画|看|做){0,3}(?:一张|一版|个)?(?:草图|构图预览)|先快速(?:出图|生图)/.test(request);
  const requestedSize = request.match(/\b[24]K\b/i)?.[0].toUpperCase() ?? imageSize;
  const draftOnly = /(?:不要|不用|暂不|先不)\s*(?:正式|最终|定稿)/.test(request);
  const final = /(?:不要|不用|取消|跳过)\s*(?:快速|草图|预览)|(?:正式|最终)(?:画|出图|生图|生成|成图|版)|直接出成图|确认构图|定稿|默认图片模型|\bfinal (?:image|render)\b/i.test(request);
  const quick = /快速出图|快速生图|快速画一张|\bquick (?:image|sketch)\b/i.test(request);
  const quickImage = draftFirst || draftOnly || (!final && (quick || (experience !== 'final_image' && !/^[24]K$/i.test(requestedSize || ''))));
  return { quickImage, imageSize: quickImage ? '1K' : requestedSize };
}

export function quickImageProfile(profiles: AIModelProfile[]) {
  const profile = profiles.find(item => item.type === 'image' && item.isQuickImage);
  if (!profile) return undefined;
  if (!isAIProfileUsable(profile)) throw new Error('已选择的快速出图模型不可用，请检查模型设置。');
  return profile;
}

export function imagePoint(rect: Pick<DOMRect, 'width' | 'height' | 'left' | 'top'>, width: number, height: number, x: number, y: number) {
  if (!width || !height || !rect.width || !rect.height) return null;
  const scale = Math.min(rect.width / width, rect.height / height);
  const u = (x - rect.left - rect.width / 2) / (width * scale) + 0.5;
  const v = (y - rect.top - rect.height / 2) / (height * scale) + 0.5;
  if (u < 0 || u > 1 || v < 0 || v > 1) return null;
  return { x: Math.round(u * 1000), y: Math.round(v * 1000) };
}

export function objectName(raw: string) {
  const label = raw.trim();
  if (!/^[\p{L}\p{N} ·-]{1,24}$/u.test(label) || label === '不确定') throw new Error('没能识别这个位置，请换个位置再试。');
  return label;
}

export function canRegenerateImage(message: Message, attachment: MessageAttachment) {
  return message.type === 'ai' && !message.metadata?.agentTeamMedia && !message.metadata?.workflowUsage
    && attachment.kind === 'image' && attachment.status === 'ready' && Boolean(attachment.url && attachment.promptText?.trim())
    && !attachment.executionQuoteId && !attachment.mediaTaskId;
}
