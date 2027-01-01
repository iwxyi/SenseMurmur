import { readOriginal, saveOriginal, removeOriginal, fileStore, resourceOwnerId } from './resourceStorage';
import { storageKey } from '../constants/brand';
import { getLocalDataUserId } from './authStorageScope';

type Store = 'videos' | 'posters' | 'queues';
let connection: Promise<IDBDatabase> | undefined;
function open() {
  return connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(storageKey('chat-video'), 1);
    request.onupgradeneeded = () => {
      for (const name of ['videos', 'posters', 'queues']) request.result.createObjectStore(name);
    };
    request.onerror = () => { connection = undefined; reject(request.error); };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); connection = undefined; };
      resolve(db);
    };
  });
}

export async function videoRecord<T>(store: Store, key: string, value?: T | null, owner = getLocalDataUserId()) {
  if (store !== 'videos') return legacyRecord<T>(store, key, value, owner);
  const link = 'videos/' + key;
  if (value === null) {
    await legacyRecord(store, key, null, owner);
    await removeOriginal(owner, link);
    return;
  }
  if (value instanceof Blob) {
    await saveOriginal(owner, link, value);
    return;
  }
  const current = await readOriginal(owner, link);
  if (current) return current as T;
  const old = await legacyRecord<Blob>(store, key, undefined, owner);
  if (old) {
    try {
      await saveOriginal(owner, link, old);
      await legacyRecord(store, key, null, owner);
    } catch (error) { console.warn('[video-migration]', error instanceof Error ? error.name : 'StorageError'); }
  }
  return old as T | undefined;
}

async function legacyRecord<T>(store: Store, key: string, value: T | null | undefined, owner: string) {
  const db = await open();
  return new Promise<T | undefined>((resolve, reject) => {
    const tx = db.transaction(store, value === undefined ? 'readonly' : 'readwrite');
    const table = tx.objectStore(store);
    const id = [owner, key];
    const read: IDBRequest<T | undefined> | undefined = value === undefined ? table.get(id) : undefined;
    if (value === null) table.delete(id);
    else if (value !== undefined) table.put(value, id);
    tx.oncomplete = () => resolve(read?.result);
    tx.onabort = () => reject(tx.error ?? new Error('本地视频存储失败'));
  });
}

export const localVideoPrefix = 'local-video:';
export function videoRef(chat: string, id: string) {
  return localVideoPrefix + JSON.stringify([chat, id]);
}
export async function deleteLocalVideo(ref: string, owner = getLocalDataUserId()) {
  if (!ref.startsWith(localVideoPrefix)) return;
  await Promise.all([videoRecord('videos', ref, null, owner), videoRecord('posters', ref, null, owner)]);
}

export async function clearChatVideos(chat: string, owner = getLocalDataUserId()) {
  if (typeof indexedDB === 'undefined') return;
  const db = await open();
  const prefix = JSON.stringify([chat]).slice(0, -1) + ',';
  const start = 'videos/' + localVideoPrefix + prefix;
  const links = await fileStore(resourceOwnerId(owner), (_, data) =>
    data.getAllKeys(IDBKeyRange.bound(['link', start], ['link', start + '\uffff'])));
  for (const link of links) if (Array.isArray(link)) await removeOriginal(owner, String(link[1]));
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(['queues', 'videos', 'posters'], 'readwrite');
    for (const name of ['queues', 'videos', 'posters']) {
      const key = name === 'queues' ? prefix : localVideoPrefix + prefix;
      tx.objectStore(name).delete(IDBKeyRange.bound([owner, key], [owner, key + '\uffff']));
    }
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
}

export function asVideoDataUrl(file: Blob, signal: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    signal.throwIfAborted();
    const reader = new FileReader();
    const abort = () => reader.abort();
    reader.onabort = () => reject(signal.reason);
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(String(reader.result));
    reader.onloadend = () => signal.removeEventListener('abort', abort);
    signal.addEventListener('abort', abort, { once: true });
    reader.readAsDataURL(file);
  });
}
