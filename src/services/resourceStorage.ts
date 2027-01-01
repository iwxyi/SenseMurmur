import { initialVersionId, stableResourceId, type FileVersion } from './resourceIdentity';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

// Array keys cannot collide with string blob keys. A committed write and its
// revision are visible together, including in other tabs using this library.
const revisionKey = ['metadata-revision'];
export function libraryRevision(owner: string): Promise<string | undefined> {
  return fileStore(owner, (_, data) => data.get(revisionKey));
}

export async function fileStore<T>(owner: string, operation: (meta: IDBObjectStore, data: IDBObjectStore) => IDBRequest<T>, write: boolean | 'original' = false) {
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
        if (write === true) tx.objectStore('data').put(bytesToHex(crypto.getRandomValues(new Uint8Array(16))), revisionKey);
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

export async function fileKey(file: Blob) {
  const hash = sha256.create();
  const chunk = 2 * 1024 * 1024;
  for (let offset = 0; offset < file.size; offset += chunk) {
    hash.update(new Uint8Array(await file.slice(offset, offset + chunk).arrayBuffer()));
  }
  return bytesToHex(hash.digest());
}

// Keep legacy SHA-256 blob keys. Array keys are a separate namespace in the
// same transaction, so an interrupted write never publishes a dangling alias.
type Original = { id: string; path: string; size: number; mimeType: string; links: string[] };
type Link = { id: string; version?: string; resourceId?: string; versions?: FileVersion[] };
export function resourceOwnerId(owner: string) {
  return owner === 'guest' ? 'local' : owner;
}
export function resourcePathFor(id: string, mimeType: string) {
  const kind = mimeType.split('/')[0];
  const dir = kind === 'image' ? 'images' : kind === 'video' ? 'videos' : kind === 'audio' ? 'audio' : 'files';
  return 'resources/' + dir + '/' + id.slice(0, 2) + '/' + id;
}
function storeBlob(data: IDBObjectStore, id: string, blob: Blob, link?: string) {
  const request: IDBRequest<Original | undefined> = data.get(['original', id]);
  request.onsuccess = () => {
    const original = request.result || { id, path: resourcePathFor(id, blob.type), size: blob.size, mimeType: blob.type, links: [] as string[] };
    if (link && !original.links.includes(link)) original.links.push(link);
    data.put(original, ['original', id]);
    const exists = data.getKey(id);
    exists.onsuccess = () => { if (!exists.result) data.put(blob, id); };
  };
}
export function storeLibraryBlob(data: IDBObjectStore, id: string, blob: Blob) {
  storeBlob(data, id, blob);
}

function unlink(meta: IDBObjectStore, data: IDBObjectStore, id: string, link?: string) {
  const request: IDBRequest<Original | undefined> = data.get(['original', id]);
  request.onsuccess = () => {
    const original = request.result;
    if (original && link) original.links = original.links.filter(key => key !== link);
    if (original?.links.length) {
      data.put(original, ['original', id]);
      return;
    }
    const library = meta.get(id);
    library.onsuccess = () => {
      if (library.result && !library.result.remoteOnly) {
        if (original) data.put(original, ['original', id]);
        return;
      }
      data.delete(id);
      data.delete(['original', id]);
    };
  };
}

export function removeLibraryRecord(owner: string, id: string) {
  return fileStore(owner, (meta, data) => {
    return deleteContent(meta, data, id);
  }, true);
}

export async function saveOriginal(owner: string, link: string, blob: Blob, version?: string) {
  if (!blob.size) throw new Error('无法保存空文件');
  const id = await fileKey(blob);
  if (version && /^[a-f0-9]{64}$/.test(version) && version !== id) throw new Error('原件内容校验失败');
  await fileStore(resourceOwnerId(owner), (_, data) => {
    const prior: IDBRequest<Link | undefined> = data.get(['link', link]);
    prior.onsuccess = () => {
      const previous = prior.result;
      const resourceId = previous?.resourceId || stableResourceId('link/' + link);
      const snapshot = (checksum: string): FileVersion => ({
        versionId: initialVersionId(resourceId + '/' + checksum), checksum, createdAt: Date.now(),
      });
      const versions = previous?.versions ?? (previous ? [snapshot(previous.id)] : []);
      if (!versions.some(v => v.checksum === id)) versions.push(snapshot(id));
      storeBlob(data, id, blob, link);
      data.put({ id, version, resourceId, versions } satisfies Link, ['link', link]);
    };
    return prior;
  }, 'original');
  return id;
}

export async function readOriginal(owner: string, link: string, version?: string) {
  let blob: Blob | undefined;
  let adopt = false;
  await fileStore(resourceOwnerId(owner), (_, data) => {
    const request: IDBRequest<Link | undefined> = data.get(['link', link]);
    request.onsuccess = () => {
      const entry = request.result;
      const digest = version && /^[a-f0-9]{64}$/.test(version) ? version : undefined;
      const pinned = version && entry?.versions?.find(v => v.versionId === version);
      if (!digest && !pinned && version && (version.startsWith('ver_') || (entry?.version && version !== entry.version))) return;
      const id = digest || (pinned && pinned.checksum) || entry?.id;
      if (!id) return;
      adopt = entry?.id !== id && !entry?.versions?.some(v => v.checksum === id);
      const bytes: IDBRequest<Blob | undefined> = data.get(id);
      bytes.onsuccess = () => { if (bytes.result?.size) blob = bytes.result; };
    };
    return request;
  });
  if (blob && adopt) await saveOriginal(owner, link, blob, version);
  return blob;
}

export function removeOriginal(owner: string, link: string) {
  return fileStore(resourceOwnerId(owner), (meta, data) => {
    const prior: IDBRequest<Link | undefined> = data.get(['link', link]);
    prior.onsuccess = () => {
      if (!prior.result) return;
      data.delete(['link', link]);
      const hashes = prior.result.versions?.map(v => v.checksum) ?? [prior.result.id];
      for (const id of new Set(hashes)) unlink(meta, data, id, link);
    };
    return prior;
  }, 'original');
}

export function deleteContent(meta: IDBObjectStore, data: IDBObjectStore, id: string) {
  const request = meta.delete(id);
  unlink(meta, data, id);
  return request;
}
