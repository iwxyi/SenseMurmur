import { displaySummary } from './resourcePolicy';
import { formatInsight } from './resourceInsights';
import { isTextResource, readResourceText } from './resourceFormats';
import type { Message, MessageAttachment } from '../types/message';
import { resourceType, type FileItem } from './resourceCatalog';
import { controlResource, fileKey, libraryOwner, listLocalFiles, resourceBlob } from './resourceFiles';

export type PickerLimits = { images: boolean; files: boolean; video: boolean; remaining: number; empty: boolean };
export type ResourceSource = { artifactId?: string; chatId: string; messageId?: string; time: number; name?: string };
export function sourceKey(item: FileItem) {
  return item.libraryFile?.key || item.resourceKey || item.libraryId || (item.kind === 'file' && item.checksum) || item.id;
}

export function resourceSources(item: FileItem, messages: Message[], remote: ResourceSource[]) {
  const key = sourceKey(item);
  const sources = new Map<string, ResourceSource>();
  for (const source of remote) sources.set(source.chatId + '/' + source.messageId, source);
  for (const message of messages) {
    const messageId = message.serverId || message.id;
    const id = message.chatId + '/' + messageId;
    if (message.isDeleted || message.metadata?.withdrawal?.withdrawn) { sources.delete(id); continue; }
    if (message.metadata?.attachments?.some(a => a.status !== 'deleted' &&
      ((item.libraryFile?.resourceId && a.resourceId === item.libraryFile.resourceId) || a.assetId === key || a.resourceKey === key || a.libraryId === key || a.checksum === key ||
      key === `local-${message.id}-${a.id}`))) {
      sources.set(id, { chatId: message.chatId, messageId, time: message.timestamp, name: sources.get(id)?.name });
    }
  }
  if (item.chatId && item.artifactId) {
    sources.set('original', { chatId: item.chatId, artifactId: item.artifactId, time: item.createdAt });
  } else if (item.chatId && ![...sources.values()].some(source => source.chatId === item.chatId &&
    (!item.messageId || source.messageId === item.messageId || messages.some(m => m.id === item.messageId && m.serverId === source.messageId)))) {
    sources.set('original', { chatId: item.chatId, messageId: item.messageId, time: item.createdAt });
  }
  return [...sources.values()].sort((a,b) => b.time - a.time);
}

export function attachmentType(item: FileItem) {
  return resourceType(item.libraryFile?.name || item.name, item.category, item.mimeType);
}

export function selectionProblem(item: FileItem, limits: PickerLimits, selected: FileItem[]) {
  const type = attachmentType(item);
  if (item.libraryFile?.edits?.access?.scope === 'blocked') return '此文件已禁止 AI 使用';
  if (selected.length >= limits.remaining) return '附件数量已达上限';
  if ((type === 'video' && (!limits.empty || selected.length)) || selected.some(i => attachmentType(i) === 'video')) return '视频需单独发送';
  if (type === 'video' && !limits.video) return '当前会话不支持视频';
  if (type === 'image' && !limits.images) return '当前模型不支持这类图片';
  if (type !== 'image' && type !== 'video' && !limits.files) return '当前会话不支持文件';
  if (type === 'image' && !item.semanticSummary && !item.promptText) return '图片分析完成后才能发送';
  if (type === 'video' && !item.videoDescription && !item.semanticSummary) return '视频分析完成后才能发送';
  if (item.libraryFile?.analysis && !item.semanticSummary) return '基础分析完成后才能发送';
  if (!item.libraryFile && !item.resourceKey && !item.url && item.textContent == null) return '请先同步文件内容';
  return '';
}

export function libraryAttachment(item: FileItem, id: string): MessageAttachment {
  const type = attachmentType(item);
  const kind = type === 'image' || type === 'video' ? type : 'file';
  const resourceKey = item.libraryFile?.key || item.resourceKey;
  const now = Date.now();
  const document = item.libraryFile?.documentIndex;
  const summary = [item.libraryFile?.semanticSummary ? displaySummary(item.libraryFile) : item.semanticSummary,
    ...(document?.parts ?? []).map(part => '第 ' + part.number + (document?.pdf ? ' 页' : ' 段') + ' · ' + formatInsight(part))]
    .filter(Boolean).join('\n').slice(0, 3000) || undefined;
  return {
    id, kind, status: 'ready', createdAt: now, updatedAt: now, altText: item.name, fileName: item.name,
    resourceId: item.libraryFile?.resourceId || item.resourceId, versionId: item.libraryFile?.versionId || item.versionId,
    libraryId: sourceKey(item), resourceKey, checksum: resourceKey || item.checksum,
    assetId: !resourceKey && item.syncStatus !== 'local-only' && !item.characterId && !item.id.startsWith('artifact/') ? item.id : undefined,
    mimeType: item.mimeType, sizeBytes: item.sizeBytes, url: resourceKey ? undefined : item.url || undefined,
    textContent: resourceKey ? undefined : item.textContent, promptText: item.promptText,
    semanticSummary: kind !== 'video' ? summary : undefined,
    videoDescription: kind === 'video' ? item.videoDescription || summary : undefined,
  };
}

export async function libraryText(attachment: MessageAttachment) {
  if (!attachment.resourceKey || attachment.kind !== 'file') return attachment.textContent;
  const name = attachment.fileName || attachment.altText;
  if (attachment.semanticSummary) return attachment.semanticSummary;
  if (!isTextResource(name, attachment.mimeType)) return;
  const blob = await resourceBlob(libraryOwner(), attachment.resourceKey, attachment.mimeType);
  return readResourceText(blob, 1_000_000);
}


// Picking the same bytes from the system file chooser must respect the library's analysis gate too.
export async function existingMediaAttachment(file: File, id: string) {
  const owner = libraryOwner();
  const candidates = (await listLocalFiles(owner)).filter(row => row.sizeBytes === file.size);
  if (!candidates.length) return;
  const key = await fileKey(file);
  if (owner !== libraryOwner()) throw new Error('账号已切换');
  const stored = candidates.find(row => row.key === key);
  if (!stored) return;
  if (stored.edits?.access?.scope === 'blocked') throw new Error('此文件已禁止 AI 使用');
  const category = file.type.startsWith('video/') ? 'video' : 'image';
  if (!stored.semanticSummary && !stored.task?.hold) await controlResource(owner, stored.key, 'chat');
  if (!stored.semanticSummary) throw new Error((category === 'video' ? '视频' : '图片') + '分析完成后才能发送，请在资源库查看进度');
  return libraryAttachment({ id: 'file/' + key, name: stored.name, category, kind: 'file', mimeType: file.type,
    sizeBytes: file.size, createdAt: stored.updatedAt, deletedAt: null, url: '', libraryFile: stored }, id);
}
