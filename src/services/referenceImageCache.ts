import { fileKey, readOriginal, saveOriginal, removeOriginal } from './resourceStorage';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { storageKey } from '../constants/brand';
import { getLocalDataUserId } from './authStorageScope';
import { characterImageContentUrl } from './backendUrl';

import { isFetchFailure } from './networkError';
import { assertWorkspaceActive, getWorkspaceSignal, workspaceFetch } from './workspaceLifecycle';

const pending = new Map<string, Promise<Blob>>();
type Entry = { blob: Blob; saved: number; size: number; checksum?: string };

function referenceUrl(value: string) {
  // Chat assets have an authenticated content endpoint and need their original path.
  return value.startsWith('/uploads/media/') ? value : characterImageContentUrl(value);
}

export function cacheKey(url: string) {
  // Keep URL versions distinct without persisting signed query parameters.
  return bytesToHex(sha256(new TextEncoder().encode(url)));
}

function reportCacheError(error: unknown) {
  console.warn('[reference-image-cache]', error instanceof Error ? error.name : 'StorageError');
}

// v1 used address hashes and an expiry index. Adopt surviving originals on
// demand, even if their former cache lifetime elapsed. Never evict a pending job.
async function legacy(owner: string, key: string, remove: boolean) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(storageKey('reference-images:' + owner), 1);
    open.onupgradeneeded = () => open.result.createObjectStore('images').createIndex('age', ['saved', 'size']);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => resolve(open.result);
  });
  try {
    return await new Promise<Entry | undefined>((resolve, reject) => {
      const tx = db.transaction('images', remove ? 'readwrite' : 'readonly');
      const store = tx.objectStore('images');
      const read: IDBRequest<Entry | undefined> | undefined = remove ? undefined : store.get(key);
      if (remove) store.delete(key);
      tx.onabort = () => reject(tx.error);
      tx.oncomplete = () => resolve(read?.result);
    });
  } finally { db.close(); }
}

async function record(owner: string, key: string, value?: Blob | null, checksum?: string): Promise<Blob | undefined> {
  if (typeof indexedDB === 'undefined') return;
  const link = 'images/' + key;
  try {
    if (value === null) {
      await legacy(owner, key, true);
      await removeOriginal(owner, link);
      return;
    }
    if (value) {
      await saveOriginal(owner, link, value, checksum);
      return value;
    }
    const saved = await readOriginal(owner, link, checksum);
    if (saved) return saved;
    const old = await legacy(owner, key, false);
    if (!old?.blob?.size || old.blob.size !== old.size || !old.blob.type.startsWith('image/')) return;
    if (checksum && old.checksum && old.checksum !== checksum) return;
    if (checksum && /^[a-f0-9]{64}$/.test(checksum) && await fileKey(old.blob) !== checksum) return;
    try {
      await saveOriginal(owner, link, old.blob, old.checksum || checksum);
      await legacy(owner, key, true);
    } catch (error) { reportCacheError(error); }
    return old.blob;
  } catch (error) {
    reportCacheError(error);
    return undefined;
  }
}

export function originalBlob(dataUrl: string) {
  if (!/^data:(image|audio|video)\//.test(dataUrl)) return;
  try {
    const comma = dataUrl.indexOf(',');
    const header = dataUrl.slice(5, comma);
    if (!header.endsWith(';base64')) return;
    const binary = atob(dataUrl.slice(comma + 1));
    if (!binary.length) return;
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: header.split(';')[0] });
  } catch (error) {
    reportCacheError(error);
  }
}

export async function cacheUploadedReference(url: string, dataUrl: string, checksum?: string) {
  if (!url || !dataUrl.startsWith('data:image/') || typeof indexedDB === 'undefined') return;
  const blob = originalBlob(dataUrl);
  if (blob) await record(getLocalDataUserId(), cacheKey(referenceUrl(url)), blob, checksum);
}

// Keep pending originals out of message metadata, including on cloud sync.
// If storage is blocked, retain the most recent failed upload in this tab.
let volatileUpload: { owner: string; key: string; blob: Blob } | undefined;
export async function pendingImageUpload(chatId: string, attachmentId: string, jobId: string, dataUrl?: string | null) {
  const owner = getLocalDataUserId();
  const key = 'upload:' + cacheKey(JSON.stringify([chatId, attachmentId, jobId]));
  const matches = volatileUpload?.owner === owner && volatileUpload.key === key;
  if (dataUrl === undefined) return matches ? volatileUpload?.blob : record(owner, key);
  if (matches) volatileUpload = undefined;
  if (dataUrl === null) return record(owner, key, null);
  const blob = originalBlob(dataUrl);
  if (!blob?.type.startsWith('image/')) throw new Error('图片数据无效，无法保存原图。');
  if (!await record(owner, key, blob)) volatileUpload = { owner, key, blob };
  return blob;
}

export async function forgetReferenceImage(url: string) {
  const owner = getLocalDataUserId();
  const key = cacheKey(referenceUrl(url));
  const prefix = owner + ':' + key + ':';
  await Promise.allSettled([...pending].filter(([id]) => id.startsWith(prefix)).map(([, task]) => task));
  await record(owner, key, null);
}

async function download(url: string, fallbackMimeType: string) {
  try {
    const signal = AbortSignal.timeout(60_000);
    const response = url.startsWith('/uploads/media/')
      ? await (await import('./mediaAssetContent')).fetchMediaAssetContent(url, 'image', signal)
      : await workspaceFetch(url, { signal });
    if (!response.ok) throw new Error(`参考图读取失败（HTTP ${response.status}），未发起生图请求。请检查参考图是否可访问。`);
    const blob = await response.blob();
    if (!blob.size || (blob.type && !blob.type.startsWith('image/') && blob.type !== 'application/octet-stream')) {
      throw new Error('参考图为空或返回内容不是图片，未发起生图请求。请重新选择参考图。');
    }
    return blob.type.startsWith('image/') ? blob : blob.slice(0, blob.size, fallbackMimeType);
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') throw new Error('参考图下载超时，未发起生图请求。请稍后重试。', { cause: error });
    if (!isFetchFailure(error)) throw error;
    throw new Error('无法连接参考图地址，未发起生图请求。请检查网络和参考图是否可访问。', { cause: error });
  }
}

export async function readReferenceImage(value: string, fallbackMimeType = 'image/png', checksum?: string) {
  const signal = getWorkspaceSignal();
  assertWorkspaceActive(signal);
  if (value.startsWith('data:image/')) {
    const original = originalBlob(value);
    if (original) return original;
  }
  if (/^(data|blob):/i.test(value)) return download(value, fallbackMimeType);
  const url = referenceUrl(value);
  const owner = getLocalDataUserId();
  const key = cacheKey(url);
  const id = owner + ':' + key + ':' + (checksum || '');
  let task = pending.get(id);
  if (!task) {
    task = (async () => {
      const cached = await record(owner, key, undefined, checksum);
      assertWorkspaceActive(signal);
      if (cached) return cached;
      const blob = await download(url, fallbackMimeType);
      assertWorkspaceActive(signal);
      await record(owner, key, blob, checksum);
      return blob;
    })().finally(() => pending.delete(id));
    pending.set(id, task);
  }
  const result = await task;
  assertWorkspaceActive(signal);
  return result;
}
