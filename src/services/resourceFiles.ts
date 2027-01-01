import type { AnalysisStamp, ResourceEdits, ResourceTask } from './resourcePolicy';
import { isTextResource } from './resourceFormats';
import { analysisSettings, type DocumentIndex, type Insight } from './resourceInsights';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { readAuthSnapshot } from './authSnapshot';
import { isCloudSyncEnabled } from './cloudSyncPreference';
import { resourceType } from './resourceCatalog';
import { api } from './api';

export const analysisEvent = 'resource-analysis-changed';
export const resourceEvent = 'resource-library-changed';
export const resourceError = 'resource-library-error';
export function resourceOwner() {
  const session = readAuthSnapshot();
  return session.mode === 'cloud' ? session.user?.id : undefined;
}
export function libraryOwner() {
  return resourceOwner() ?? 'local';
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
export type LibraryFile = FileOrigin & {
  stamp?: AnalysisStamp;
  edits?: ResourceEdits;
  task?: ResourceTask;
  sharedRevision?: number;
  remoteOnly?: boolean;
  sharedAt?: number;
  syncedAt?: number;
  callUses?: { count: number; last: number; recent?: { chat: string; speaker: string; call: string; at: number; part?: string }[] };
  semanticSummary?: string;
  insight?: Insight;
  documentIndex?: DocumentIndex;
  deepAnalysis?: 'queued' | 'running' | 'failed' | 'model';
  analysis?: 'queued' | 'running' | 'failed' | 'model';
  analysisRequestId?: string;
  key: string; name: string; sizeBytes: number; updatedAt: number; pending: boolean; uploaded?: boolean; mimeType?: string; workspace?: { directoryId: string; path: string } };
const maxFileSize = 10 * 1024 * 1024;

// Array keys cannot collide with string blob keys. A committed write and its
// revision are visible together, including in other tabs using this library.
const revisionKey = ['metadata-revision'];
export function libraryRevision(owner: string): Promise<string | undefined> {
  return fileStore(owner, (_, data) => data.get(revisionKey));
}

async function fileStore<T>(owner: string, operation: (meta: IDBObjectStore, data: IDBObjectStore) => IDBRequest<T>, write = false) {
  return new Promise<T>((resolve, reject) => {
    const open = indexedDB.open('resource-files:' + owner, 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore('files');
      open.result.createObjectStore('data');
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(['files', 'data'], write ? 'readwrite' : 'readonly');
      tx.onabort = () => reject(tx.error || new Error('保存文件失败'));
      try {
        if (write) tx.objectStore('data').put(bytesToHex(crypto.getRandomValues(new Uint8Array(16))), revisionKey);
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
export function libraryRecord(owner: string, key: string): Promise<LibraryFile | undefined> {
  return fileStore(owner, meta => meta.get(key));
}
export async function rememberCloudFile(owner: string, file: LibraryFile) {
  await fileStore(owner, meta => {
    const read = meta.get(file.key);
    read.onsuccess = () => {
      if (!read.result) meta.put({ ...file, remoteOnly: true, uploaded: true, pending: false },file.key);
    };
    return read;
  }, true);
}
export function forgetLocalFile(owner: string, key: string) {
  return fileStore(owner, (meta, data) => {
    data.delete(key);
    return meta.delete(key);
  }, true);
}
export async function patchLibraryFile(owner: string, key: string, patch: Partial<LibraryFile> | ((current: LibraryFile) => Partial<LibraryFile>), original?: LibraryFile) {
  // Read and update in one transaction. A late model or sync response cannot recreate a deleted entry.
  await fileStore(owner, meta => {
    const read: IDBRequest<LibraryFile | undefined> = meta.get(key);
    read.onsuccess = () => {
      const file = read.result;
      if (file && (!original || file.updatedAt === original.updatedAt)) meta.put({
        ...file, ...(typeof patch === 'function' ? patch(file) : patch),
      }, key);
    };
    return read;
  }, true);
}
export const taskEvent = 'resource-task-control';
export async function controlResource(owner: string, key: string, command: 'now' | 'chat' | 'pause' | 'resume' | 'cancel' | 'refresh' | 'backfill') {
  if (owner !== libraryOwner()) throw new Error('账号已切换');
  await patchLibraryFile(owner, key, file => {
    if (command === 'pause' || command === 'cancel') return { task: { ...file.task, hold: command === 'pause' ? 'paused' : 'cancelled' } };
    const refresh = command === 'refresh' || command === 'backfill' || file.task?.refresh;
    const deep = file.semanticSummary && !refresh && file.documentIndex;
    return { task: { priority: command === 'chat' ? 'chat' : command === 'backfill' ? 'backfill' : 'now', refresh },
      ...(deep ? { deepAnalysis: 'queued' as const } : { analysis: 'queued' as const }),
      ...(command === 'refresh' && { analysisRequestId: undefined }) };
  });
  window.dispatchEvent(new CustomEvent(taskEvent, { detail: { key, command } }));
  notifyLibrary();
}
export async function queueDeepAnalysis(owner: string, key: string) {
  const file: LibraryFile | undefined = await fileStore(owner, meta => meta.get(key));
  if (!file?.documentIndex || owner !== libraryOwner() || file.deepAnalysis === 'running') return;
  await patchLibraryFile(owner, key, { documentIndex: { ...file.documentIndex, manual: true }, task: { priority: 'now' }, deepAnalysis: 'queued' }, file);
  notifyLibrary();
}
export function markUploaded(owner: string, file: LibraryFile) {
  return patchLibraryFile(owner, file.key, { pending: false, uploaded: true }, file);
}
export function analysisKind(file: Pick<LibraryFile, 'name' | 'mimeType'>) {
  const type = resourceType(file.name, '', file.mimeType || '');
  if (type === 'image' || type === 'video') return type;
  if (isTextResource(file.name, file.mimeType) || /\.(docx|xlsx|pdf)$/i.test(file.name) || file.mimeType === 'application/pdf') return 'document';
}
export function notifyLibrary() {
  window.dispatchEvent(new Event(resourceEvent));
}
export async function queueAnalysis(owner: string, file: LibraryFile) {
  if (file.semanticSummary || !analysisKind(file) || owner !== libraryOwner()) return;
  await patchLibraryFile(owner, file.key, { analysis: 'queued', task: { priority: 'now' } }, file);
  notifyLibrary();
}
export async function fileKey(file: Blob) {
  return bytesToHex(sha256(new Uint8Array(await file.arrayBuffer())));
}
export async function saveLibraryFile(owner: string, name: string, blob: Blob, pending: boolean, origin: FileOrigin = { source: 'upload' }) {
  if (!blob.size || blob.size > maxFileSize) throw new Error('文件需大于 0 字节且不超过 10 MB');
  const key = await fileKey(blob);
  if (owner !== libraryOwner()) throw new Error('账号已切换');
  const existing: LibraryFile | undefined = await fileStore(owner, meta => meta.get(key));
  if (existing && !existing.remoteOnly) {
    if (pending && !existing.uploaded) await patchLibraryFile(owner, key, { pending: true });
    if (origin.source === 'upload' && existing.source !== 'upload') {
      await patchLibraryFile(owner, key, { source: 'upload', chatId: undefined });
    }
    notifyLibrary();
    return existing;
  }
  const item: LibraryFile = { ...existing, remoteOnly: false, key, name, mimeType: blob.type, sizeBytes: blob.size, updatedAt: Date.now(), source: origin.source, chatId: origin.chatId, pending };
  if (!item.semanticSummary && analysisKind(item) && (origin.source === 'upload' || (origin.source === 'chat' && analysisKind(item) === 'document')) && analysisSettings(owner).basic) item.analysis = 'queued';
  await fileStore(owner, (meta, data) => {
    data.put(blob, key);
    return meta.put(item, key);
  }, true);
  notifyLibrary();
  return item;
}
export function queueGeneratedFile(name: string, blob: Blob) {
  const owner = resourceOwner();
  if (owner && syncOptions(owner).files) {
    void saveLibraryFile(owner, name, blob, true, { source: 'export' }).catch(() => window.dispatchEvent(new Event(resourceError)));
  }
}

export async function uploadLibraryFile(owner: string, file: File) {
  const { useLocalWorkspaceStore } = await import('../stores/useLocalWorkspaceStore');
  const directory = useLocalWorkspaceStore.getState().getDefaultDirectory();
  const pending = owner === resourceOwner() && syncOptions(owner).files;
  if (!directory) return saveLibraryFile(owner, file.name, file, pending);
  if (!file.size || /[\\/]/.test(file.name)) throw new Error('无法保存空文件或无效文件名');
  const key = await fileKey(file);
  if (owner !== libraryOwner()) throw new Error('账号已切换');
  const existing: LibraryFile | undefined = await fileStore(owner, meta => meta.get(key));
  if (existing && !existing.remoteOnly) return existing;
  const { writeBinaryFileToLocalWorkspace } = await import('./localWorkspaceService');
  const { path } = await writeBinaryFileToLocalWorkspace({ directory, path: file.name, content: file });
  const item: LibraryFile = { ...existing, remoteOnly: false, key, name: path, mimeType: file.type, sizeBytes: file.size, updatedAt: Date.now(),
    source: 'upload', pending: pending && file.size <= maxFileSize, workspace: { directoryId: directory.id, path } };
  if (!item.semanticSummary && analysisKind(item) && analysisSettings(owner).basic) item.analysis = 'queued';
  await fileStore(owner, meta => meta.put(item, key), true);
  notifyLibrary();
  return item;
}

export async function removeWorkspaceCopy(file: LibraryFile) {
  if (!file.workspace) return;
  const { workspaceLibraryEntry } = await import('./localWorkspaceService');
  const entry = await workspaceLibraryEntry(file.workspace.directoryId, file.workspace.path, true);
  if (await fileKey(entry.file) !== file.key) throw new Error('工作区文件已修改，已停止删除');
  await entry.remove();
}

export async function localFileData(owner: string, key: string) {
  const item: LibraryFile | undefined = await fileStore(owner, meta => meta.get(key));
  if (item?.workspace) {
    const { workspaceLibraryEntry } = await import('./localWorkspaceService');
    const { file } = await workspaceLibraryEntry(item.workspace.directoryId, item.workspace.path);
    if (await fileKey(file) !== key) throw new Error('工作区文件已修改');
    return file;
  }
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
export async function resourceBlob(owner: string, key: string, mimeType?: string) {
  const local = await fileStore(owner, meta => meta.get(key));
  let blob = local && !local.remoteOnly ? await localFileData(owner, key) : undefined;
  if (!blob) {
    if (!isCloudSyncEnabled() || resourceOwner() !== owner) throw new Error('请开启云同步');
    const { value } = await api.request<{ value: string }>('GET', resourcePath(owner, '/file/' + key), undefined, { signal: AbortSignal.timeout(60000) });
    blob = new Blob([Uint8Array.from(atob(value), c => c.charCodeAt(0))], { type: mimeType });
    if (await fileKey(blob) !== key) throw new Error('文件校验失败');
  }
  if (libraryOwner() !== owner) throw new Error('账号已切换');
  return blob;
}
export async function downloadResourceFile(owner: string, key: string, name: string) {
  const blob = await resourceBlob(owner, key);
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
