import { initialVersionId, legacyResourceId, stableResourceId } from './resourceIdentity';
import { isTextResource, mediaMime } from './resourceFormats';
import type { Message } from '../types/message';
import type { LibraryFile } from './resourceFiles';

export type FileItem = { resourceId?: string; versionId?: string; videoInsight?: LibraryFile['insight']; resourceKey?: string; semanticSummary?: string; videoDescription?: string; libraryId?: string; libraryFile?: LibraryFile; artifactId?: string; textContent?: string; id: string; name: string; url: string; mimeType: string; sizeBytes: number; kind: string; category: string; createdAt: number; deletedAt: number | null; chatId?: string; messageId?: string; attachmentId?: string; checksum?: string; characterId?: string; characterName?: string; sourceType?: string; description?: string; promptText?: string; syncStatus?: string };

export const resourceTypes = {
  all: '全部', image: '图片', video: '视频', audio: '音频', document: '文档', interactive: '交互', extension: '扩展', other: '其他',
};
export type ResourceType = Exclude<keyof typeof resourceTypes, 'all'>;
export const origins = {
  ai: 'AI 生成', upload: '用户上传', chat: '聊天附件', export: '应用导出', character: '角色形象', extension: '导入扩展', unknown: '来源未知',
};
export type Origin = keyof typeof origins;
export const storageStates = { local: '仅本机', synced: '已同步', pending: '待同步', remote: '仅云端' };
export type StorageState = keyof typeof storageStates;
export function resourceType(name: string, kind = '', mime = ''): ResourceType {
  mime = mediaMime(name, mime);
  if (['html', 'web', 'diagram', 'canvas', 'whiteboard', 'svg'].includes(kind)
    || /html|svg/.test(mime) || /\.(html?|svg|excalidraw|drawio|canvas|mmd)$/i.test(name)) return 'interactive';
  if (['image','sticker','character','avatar','background'].includes(kind) || mime.startsWith('image/')) return 'image';
  if (kind === 'audio' || mime.startsWith('audio/') || /\.(mp3|wav|ogg|opus|aac|m4a|flac)$/i.test(name)) return 'audio';
  if (kind === 'video' || mime.startsWith('video/')) return 'video';
  if (['document','code','table','text','json'].includes(kind) || isTextResource(name, mime)
    || /pdf|office|excel|word/.test(mime) || /\.(docx?|pptx?|xlsx?|od[stp]|pdf|rtf|epub|pages|numbers)$/i.test(name)) return 'document';
  return 'other';
}
export function mediaOrigin(item: FileItem): Origin {
  if (item.sourceType === 'upload') return 'upload';
  if (item.category === 'character' || item.characterId && item.category === 'avatar') return 'character';
  if (item.promptText || /generated|^ai-|^ai$/.test(item.sourceType || '')) return 'ai';
  return item.chatId ? 'chat' : 'unknown';
}
export function rangeStart(value: string) {
  if (value === 'today') return new Date().setHours(0, 0, 0, 0);
  const days = value === 'week' ? 7 : value === 'month' ? 30 : value === 'halfYear' ? 180 : 0;
  return days ? Date.now() - days * 864e5 : 0;
}
export function currentImageIds(item: Pick<import('../types/assistantArtifact').AssistantArtifactItem, 'kind' | 'currentVersionId' | 'versions'>) {
  if (item.kind !== 'image') return {};
  const current = item.versions.find(v => v.id === item.currentVersionId);
  return {
    mediaIds: current?.media?.map(ref => ref.assetId) ?? [],
    thumbnailIds: current?.media?.flatMap(ref => ref.thumbnailAssetId ? [ref.thumbnailAssetId] : []) ?? [],
  };
}

export function messageFiles(messages: Message[]): FileItem[] {
  return messages.flatMap(message => {
    if (message.isDeleted || message.metadata?.withdrawal?.withdrawn) return [];
    return (message.metadata?.attachments ?? []).flatMap(a => {
      if (a.status !== 'ready' || (!a.url && !a.checksum && !a.resourceKey && a.textContent == null)) return [];
      const label = { audio: '音乐/语音', video: '视频', sticker: '表情', image: '图片', file: '文件' }[a.kind];
      const resourceId = a.resourceId || (a.resourceKey ? legacyResourceId(a.resourceKey)
        : stableResourceId(JSON.stringify(['attachment', message.chatId, message.clientKey || message.id, a.id])));
      return [{
        resourceId, versionId: a.versionId || initialVersionId(a.resourceKey || resourceId + '/' + (a.checksum || a.generationJobId || a.assetId || a.createdAt)),
        resourceKey: a.resourceKey, libraryId: a.libraryId, semanticSummary: a.semanticSummary, videoDescription: a.videoDescription, videoInsight: a.videoInsight,
        id: a.assetId || `local-${message.id}-${a.id}`, attachmentId: a.id, checksum: a.checksum,
        name: a.fileName || (message.type === 'user' && a.altText) || label, url: a.url || '',
        textContent: a.textContent, mimeType: a.mimeType || '', sizeBytes: a.sizeBytes || 0,
        kind: a.kind, category: a.kind, createdAt: a.createdAt || message.timestamp, deletedAt: null,
        chatId: message.chatId, messageId: message.id, description: a.semanticSummary || a.videoDescription || a.caption,
        promptText: a.promptText, sourceType: message.type === 'user' ? 'upload' : message.type === 'ai' ? 'ai' : 'chat',
        syncStatus: a.assetId ? 'synced' : 'local-only',
      }];
    });
  });
}
export function resourceTabs(rows: { type: ResourceType; origin: Origin }[], uploads = true) {
  return Object.entries({ all: '全部', upload: '上传', ...Object.fromEntries(Object.entries(resourceTypes).slice(1)) })
    .filter(([key]) => key === 'all' || (key === 'upload' ? uploads && rows.some(row => row.origin === 'upload') : rows.some(row => row.type === key)));
}
