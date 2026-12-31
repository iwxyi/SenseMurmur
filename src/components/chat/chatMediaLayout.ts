import { useEffect, useState } from 'react';
import type { MessageAttachment } from '../../types/message';
import { getAttachmentDisplayWidth } from './chatMessageContentUtils';

export const chatMediaMaxHeight = 'min(56vh, 520px)';

export function parseAttachmentRatio(attachment: Pick<MessageAttachment, 'kind' | 'width' | 'height' | 'aspectRatio'>) {
  const width = Number(attachment.width || 0);
  const height = Number(attachment.height || 0);
  if (width > 0 && height > 0) return width / height;
  const ratioMatch = attachment.aspectRatio?.match(/^(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)$/);
  if (ratioMatch) {
    const left = Number(ratioMatch[1]);
    const right = Number(ratioMatch[2]);
    if (left > 0 && right > 0) return left / right;
  }
  return 4 / 3;
}

export function getAttachmentMaxWidth(ratio: number, kind: MessageAttachment['kind'] = 'image') {
  if (kind === 'sticker') return 240;
  if (ratio < 0.82) return 300;
  if (ratio < 1.2) return 360;
  if (ratio < 1.7) return 440;
  return 520;
}

export function getAttachmentKnownSize(attachment: Pick<MessageAttachment, 'width' | 'height'>) {
  const width = Number(attachment.width || 0);
  const height = Number(attachment.height || 0);
  if (width > 0 && height > 0) return { width, height };
  return null;
}

export function useChatMediaWidth(displaySize: { width: number; height: number } | null, ratioValue: number, kind: MessageAttachment['kind']) {
  const [viewportHeight, setViewportHeight] = useState(() => (typeof window === 'undefined' ? 900 : window.innerHeight));
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const updateViewportHeight = () => setViewportHeight(window.innerHeight);
    window.addEventListener('resize', updateViewportHeight);
    return () => window.removeEventListener('resize', updateViewportHeight);
  }, []);

  return getAttachmentDisplayWidth({
    displaySize, ratioValue, maxWidth: getAttachmentMaxWidth(ratioValue, kind),
    maxHeight: Math.min(viewportHeight * 0.56, kind === 'sticker' ? 240 : 520),
  });
}

export function readVideoInfo(video: HTMLVideoElement) {
  if (!video.videoWidth || !video.videoHeight) return undefined;
  return {
    width: video.videoWidth, height: video.videoHeight,
    durationMs: Number.isFinite(video.duration) && video.duration > 0 ? Math.round(video.duration * 1000) : undefined,
  };
}
