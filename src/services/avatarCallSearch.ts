import type { Message } from '../types/message';
import type { FileItem } from './resourceCatalog';
import type { AvatarSceneAsset } from './avatarCallScene';
import { isSharedAvatarCallMessage } from './avatarCall';
import { redactAiDiagnosticText } from './aiDiagnosticText';
import { sanitizeUserFacingText } from './displayTextSanitizer';

function clean(text: string) {
  return sanitizeUserFacingText(redactAiDiagnosticText(text.replace(/(?:https?:|data:|blob:|file:|\/uploads\/|\/api\/)\S+/gi, ' ')))
    .replace(/\s+/g, ' ').trim();
}

export function imageDescription(...fields: (string | undefined)[]) {
  return [...new Set(fields.flatMap(value => {
    const text = value && clean(value);
    return text && !/^(图片|形象图|照片|image|photo|[^ ]+\.(?:png|webp|jpeg|jpg))$/i.test(text) ? [text] : [];
  }))].join(' · ').slice(0, 280);
}

export function messageImages(messages: Message[]) {
  const visible = messages.filter(isSharedAvatarCallMessage);
  return visible.flatMap((message, index) => {
    const attachments = message.metadata?.attachments ?? [];
    return attachments.flatMap(item => {
      if (item.kind !== 'image' || item.status !== 'ready' || !item.url) return [];
      const description = imageDescription(item.semanticSummary, item.promptText, item.caption, item.altText);
      if (!description) return [];
      const context = [];
      for (const near of visible.slice(index, index + 4)) {
        if (near !== message && near.metadata?.attachments?.some(a => a.kind === 'image')) break;
        if (near.content.trim()) context.push((near.type === 'user' ? '用户' : '角色') + '：' + clean(near.content).slice(0, 70));
      }
      return [{ url: item.url, description, context: context.join(' / '), time: message.timestamp }];
    });
  });
}

export function libraryImages(items: FileItem[], chatId: string, speakerId: string, visible: Set<string>) {
  return items.flatMap(item => {
    if (!item.url || item.deletedAt != null || !['image', 'background', 'character'].includes(item.category)) return [];
    if (item.characterId && item.characterId !== speakerId) return [];
    if (item.chatId && (item.chatId !== chatId || (item.sourceType !== 'chat-background' &&
        (!item.messageId || !visible.has(item.messageId))))) return [];
    const description = imageDescription(item.description, item.promptText);
    return description ? [{ url: item.url, description, time: item.createdAt }] : [];
  });
}

// Text overlap only limits the shortlist. The model resolves references, intent and ambiguity.
export function shortlist(images: AvatarSceneAsset[], query: string, seen: Set<string>) {
  const terms = new Set(query.toLowerCase().match(/[\p{L}\p{N}]/gu));
  const unique = new Map<string, AvatarSceneAsset>();
  for (const image of images) if (!seen.has(image.url)) unique.set(image.url, image);
  return [...unique.values()].map(image => {
    const text = [image.description, image.context].join(' ').toLowerCase();
    return { image, score: [...terms].filter(c => text.includes(c)).length };
  }).sort((a,b) => b.score - a.score || (b.image.time ?? 0) - (a.image.time ?? 0))
    .slice(0, 8).map(entry => entry.image);
}
