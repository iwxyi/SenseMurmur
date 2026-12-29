export type FileItem = { id: string; name: string; url: string; mimeType: string; sizeBytes: number; kind: string; category: string; createdAt: number; deletedAt: number | null; chatId?: string; messageId?: string; attachmentId?: string; checksum?: string; characterId?: string; characterName?: string; sourceType?: string; description?: string; promptText?: string; syncStatus?: string };

export const resourceTypes = {
  all: '全部', image: '图片', av: '音视频', document: '文档', interactive: '交互', extension: '扩展', other: '其他',
};
export type ResourceType = Exclude<keyof typeof resourceTypes, 'all'>;
export const origins = {
  ai: 'AI 生成', upload: '用户上传', chat: '聊天附件', export: '应用导出', character: '角色形象', extension: '导入扩展', unknown: '来源未知',
};
export type Origin = keyof typeof origins;
export const storageStates = { local: '仅本机', synced: '已同步', pending: '待同步', remote: '仅云端' };
export type StorageState = keyof typeof storageStates;
export function resourceType(name: string, kind = '', mime = ''): ResourceType {
  const ext = name.toLowerCase().split('.').pop();
  if (['html', 'web', 'diagram', 'canvas', 'whiteboard', 'svg'].includes(kind)
    || /html|svg/.test(mime) || /\.(html?|svg|excalidraw|drawio|canvas|mmd)$/i.test(name)) return 'interactive';
  if (['image','sticker','character','avatar','background'].includes(kind) || mime.startsWith('image/')
    || /\.(jpe?g|png|bmp|gif|webp|avif|heic|tiff?)$/i.test(name)) return 'image';
  if (['audio','video'].includes(kind) || /^(audio|video)\//.test(mime)
    || /\.(mp3|wav|ogg|opus|aac|m4a|flac|mp4|webm|mov|avi|mkv|m4v)$/i.test(name)) return 'av';
  if (['document','code','table','text','json'].includes(kind) || /text\/|pdf|office|excel|word|json/.test(mime)
    || (name.includes('.') && /^(docx?|pptx?|xlsx?|od[stp]|pdf|txt|rtf|mdx?|markdown|tsv|csv|json|xml|ya?ml|epub|pages|numbers|log|py|js|ts)$/.test(ext || ''))) return 'document';
  return 'other';
}
export function mediaOrigin(item: FileItem): Origin {
  if (item.category === 'character' || item.characterId && item.category === 'avatar') return 'character';
  if (item.promptText || /generated|^ai-|^ai$/.test(item.sourceType || '')) return 'ai';
  if (item.sourceType === 'upload') return 'upload';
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
