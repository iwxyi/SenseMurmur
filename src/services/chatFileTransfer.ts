import { isTextResource, readResourceText } from './resourceFormats';
import { fileKey, queueGeneratedFile } from './resourceFiles';
import type { ChatFileAttachment } from '../types/message';

export function downloadChatFile(file: Pick<ChatFileAttachment, 'name' | 'mimeType' | 'url' | 'textContent'>, exported = false) {
  if (typeof document === 'undefined') return false;
  const blob = file.textContent != null ? new Blob([file.textContent], { type: file.mimeType || 'text/plain;charset=utf-8' }) : undefined;
  if (exported && blob) queueGeneratedFile(file.name, blob);
  const href = blob ? URL.createObjectURL(blob) : file.url;
  if (!href) return false;
  const anchor = document.createElement('a');
  anchor.href = href;
  anchor.download = file.name || 'download';
  anchor.rel = 'noopener';
  anchor.click();
  if (blob) URL.revokeObjectURL(href);
  return true;
}

export async function readUploadedChatFiles(files: File[], limits: { maxFiles?: number; maxBytes?: number } = {}): Promise<ChatFileAttachment[]> {
  const maxFiles = Math.max(1, Math.min(limits.maxFiles || 12, 40));
  const maxBytes = Math.max(1024, Math.min(limits.maxBytes || 1_000_000, 5_000_000));
  const result: ChatFileAttachment[] = [];
  for (const file of files.slice(0, maxFiles)) {
    if (file.size > maxBytes) continue;
    const isText = isTextResource(file.name, file.type);
    result.push({ id: `upload-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, checksum: await fileKey(file), source: 'message_upload', name: file.name, mimeType: file.type || undefined, sizeBytes: file.size, url: URL.createObjectURL(file), textContent: isText ? await readResourceText(file, maxBytes) : undefined, createdAt: Date.now() });
  }
  return result;
}
