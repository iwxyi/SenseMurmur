import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { readAuthSnapshot } from './authSnapshot';
import { isCloudSyncEnabled } from './cloudSyncPreference';
import { api } from './api';

export const resourceEvent = 'resource-library-changed';
export const resourceError = 'resource-library-error';
export function resourceOwner() {
  const session = readAuthSnapshot();
  return session.mode === 'cloud' ? session.user?.id : undefined;
}
export function resourcePath(owner: string, path = '') {
  return '/resources' + path + '?account=' + encodeURIComponent(owner);
}
export function syncOptions(owner: string) {
  const raw = localStorage.getItem('resource-options:' + owner);
  const values = raw ? JSON.parse(raw) : {};
  return { files: values.files === true, extensions: values.extensions !== false };
}
export function setSyncOptions(owner: string, value: ReturnType<typeof syncOptions>) {
  localStorage.setItem('resource-options:' + owner, JSON.stringify({ files: value.files, extensions: value.extensions }));
  window.dispatchEvent(new Event(resourceEvent));
}
export type FileOrigin = { source?: 'upload' | 'chat' | 'export'; chatId?: string };
export type LibraryFile = FileOrigin & { key: string; name: string; sizeBytes: number; updatedAt: number; pending: boolean; uploaded?: boolean };
const maxFileSize = 10 * 1024 * 1024;

async function fileStore<T>(owner: string, operation: (meta: IDBObjectStore, data: IDBObjectStore) => IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    const open = indexedDB.open('resource-files:' + owner, 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore('files');
      open.result.createObjectStore('data');
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(['files', 'data'], 'readwrite');
      tx.onabort = () => reject(tx.error || new Error('保存文件失败'));
      try {
        const request = operation(tx.objectStore('files'), tx.objectStore('data'));
        tx.oncomplete = () => resolve(request.result);
      } catch (error) {
        tx.abort();
        reject(error);
      } finally {
        db.close();
      }
    };
  });
}

export function listLocalFiles(owner: string): Promise<LibraryFile[]> {
  return fileStore(owner, meta => meta.getAll());
}
export function forgetLocalFile(owner: string, key: string) {
  return fileStore(owner, (meta, data) => {
    data.delete(key);
    return meta.delete(key);
  });
}
export function markUploaded(owner: string, file: LibraryFile) {
  return fileStore(owner, meta => meta.put({ ...file, pending: false, uploaded: true }, file.key));
}
export async function fileKey(file: Blob) {
  return bytesToHex(sha256(new Uint8Array(await file.arrayBuffer())));
}
export async function saveLibraryFile(owner: string, name: string, blob: Blob, pending: boolean, origin: FileOrigin = { source: 'upload' }) {
  if (!blob.size || blob.size > maxFileSize) throw new Error('文件需大于 0 字节且不超过 10 MB');
  const key = await fileKey(blob);
  if (owner !== resourceOwner()) throw new Error('账号已切换');
  const item: LibraryFile = { key, name, sizeBytes: blob.size, updatedAt: Date.now(), source: origin.source, chatId: origin.chatId, pending };
  await fileStore(owner, (meta, data) => {
    data.put(blob, key);
    return meta.put(item, key);
  });
  window.dispatchEvent(new Event(resourceEvent));
}
export function queueGeneratedFile(name: string, blob: Blob) {
  const owner = resourceOwner();
  if (owner && syncOptions(owner).files) {
    void saveLibraryFile(owner, name, blob, true, { source: 'export' }).catch(() => window.dispatchEvent(new Event(resourceError)));
  }
}

export async function localFileData(owner: string, key: string) {
  const blob: Blob | undefined = await fileStore(owner, (_, data) => data.get(key));
  if (!blob) throw new Error('找不到本地文件');
  return blob;
}
export function encodeFile(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]!);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
export async function downloadResourceFile(owner: string, key: string, name: string) {
  let blob: Blob | undefined = await fileStore(owner, (_, data) => data.get(key));
  if (!blob) {
    if (!isCloudSyncEnabled() || resourceOwner() !== owner) throw new Error('请开启云同步');
    const { value } = await api.request<{ value: string }>('GET', resourcePath(owner, '/file/' + key), undefined, { signal: AbortSignal.timeout(60000) });
    blob = new Blob([Uint8Array.from(atob(value), c => c.charCodeAt(0))]);
    if (await fileKey(blob) !== key) throw new Error('文件校验失败');
  }
  if (resourceOwner() !== owner) throw new Error('账号已切换');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
