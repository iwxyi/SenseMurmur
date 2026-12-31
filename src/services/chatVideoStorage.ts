import type { Message, MessageAttachment } from '../types/message';
import { buildMessageIdentityKeys } from './messageIdentity';

export function isChatVideo(item: unknown): item is { kind: 'video'; videoDescription: string } {
  return !!item && typeof item === 'object' && 'kind' in item && item.kind === 'video'
    && 'videoDescription' in item && typeof item.videoDescription === 'string' && !!item.videoDescription;
}

export function withoutVideoSource<T extends object>(item: T) {
  return { ...item, url: undefined, assetId: undefined, thumbnailAssetId: undefined };
}

// Backup imports and metadata edits can bypass the normal message upload queue.
export function cloudVideoMetadata(metadata: unknown) {
  if (!metadata || typeof metadata !== 'object' || !('attachments' in metadata)
    || !Array.isArray(metadata.attachments) || !metadata.attachments.some(isChatVideo)) return metadata;
  return { ...metadata, attachments: metadata.attachments.map((item: unknown) =>
    isChatVideo(item) ? withoutVideoSource(item) : item) };
}

// A complete cloud snapshot replaces the window. Restore only matching local sources.
export function restoreLocalVideoSources(fetched: Message[], live: Message[]) {
  const sources = new Map<string, MessageAttachment[]>();
  for (const message of live) {
    const videos = message.metadata?.attachments?.filter(item => isChatVideo(item) && (item.url?.startsWith('data:') || item.url?.startsWith('local-video:')));
    if (videos?.length) for (const key of buildMessageIdentityKeys(message)) sources.set(key, videos);
  }
  if (!sources.size) return fetched;
  return fetched.map(message => {
    const items = message.metadata?.attachments;
    if (!items?.some(isChatVideo) || message.isDeleted) return message;
    const videos = buildMessageIdentityKeys(message).map(key => sources.get(key)).find(Boolean);
    if (!videos) return message;
    const attachments = items.map(item => {
      if (!isChatVideo(item) || item.status !== 'ready' || item.url) return item;
      const local = videos.find(video => video.id === item.id);
      return local ? { ...item, url: local.url } : item;
    });
    return { ...message, metadata: { ...message.metadata, attachments } };
  });
}
