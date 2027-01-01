import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { fileKey, fileStore, readOriginal, removeLibraryRecord, removeOriginal, saveOriginal, storeLibraryBlob } from './resourceStorage';
import { cacheKey, pendingImageUpload, readReferenceImage } from './referenceImageCache';
import { getLocalDataUserId } from './authStorageScope';
import { storageKey } from '../constants/brand';
import { cacheSynthesizedAudio, readMediaOriginal } from './mediaOriginal';

const png = new Blob(['picture'], { type: 'image/png' });
beforeEach(() => { vi.stubGlobal('indexedDB', new IDBFactory()); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('keeps one content ID, a predictable location and independent references across modules', async () => {
  const id = await fileKey(png);
  await fileStore('a', (files, data) => {
    storeLibraryBlob(data, id, png);
    return files.put({ key: id }, id);
  }, true);
  expect(await saveOriginal('a', 'images/one', png)).toBe(id);
  await saveOriginal('a', 'images/two', png);
  expect(await fileStore('a', (_, data) => data.get(['original', id]))).toMatchObject({
    id, path: 'resources/images/' + id.slice(0, 2) + '/' + id, links: ['images/one', 'images/two'],
  });
  expect((await fileStore('a', (_, data) => data.getAllKeys())).filter(k => typeof k === 'string')).toEqual([id]);
  expect(await readOriginal('b', 'images/one', id)).toBeUndefined();
  await removeLibraryRecord('a', id);
  await removeOriginal('a', 'images/one');
  expect(await (await readOriginal('a', 'images/two'))?.text()).toBe('picture');
  await removeOriginal('a', 'images/two');
  expect(await fileStore('a', (_, data) => data.get(id))).toBeUndefined();
});

it('retains a legacy library blob when the last chat link is removed, and rejects a wrong digest', async () => {
  const id = await fileKey(png);
  await fileStore('a', (files, data) => {
    data.put(png, id);
    return files.put({ key: id }, id);
  }, true);
  await saveOriginal('a', 'one', png);
  await expect(saveOriginal('a', 'one', new Blob(['modified']), id)).rejects.toThrow('校验');
  await removeOriginal('a', 'one');
  expect(await (await fileStore('a', (_, data) => data.get(id))).text()).toBe('picture');
});

it('migrates expired v1 references and pending jobs offline without losing the only copy', async () => {
  const url = '/uploads/media/old.jpg';
  const owner = getLocalDataUserId();
  const keys = [cacheKey(url), 'upload:' + cacheKey(JSON.stringify(['chat', 'photo', 'job']))];
  const request = indexedDB.open(storageKey('reference-images:' + owner), 1);
  request.onupgradeneeded = () => request.result.createObjectStore('images').createIndex('age', ['saved', 'size']);
  await new Promise<void>((resolve, reject) => {
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const tx = request.result.transaction('images', 'readwrite');
      for (const key of keys) tx.objectStore('images').put({ saved: 1, size: png.size, blob: png }, key);
      tx.oncomplete = () => { request.result.close(); resolve(); };
      tx.onabort = () => reject(tx.error);
    };
  });
  const fetch = vi.fn().mockRejectedValue(new Error('offline'));
  vi.stubGlobal('fetch', fetch);
  expect(await (await readReferenceImage(url)).text()).toBe('picture');
  expect(await (await pendingImageUpload('chat', 'photo', 'job'))?.text()).toBe('picture');
  await pendingImageUpload('chat', 'photo', 'job', null);
  expect(await (await readReferenceImage(url)).text()).toBe('picture');
  expect(await pendingImageUpload('chat', 'photo', 'job')).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
});

it('plays the uploaded speech bytes without fetching the asset again', async () => {
  const url = '/uploads/media/chat/speech';
  const checksum = await fileKey(new Blob(['voice']));
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  await cacheSynthesizedAudio(url, 'data:audio/mpeg;base64,dm9pY2U=', checksum);
  expect(await (await readMediaOriginal(url, 'audio', checksum)).text()).toBe('voice');
  expect(fetch).not.toHaveBeenCalled();
});

it.each(['video', 'audio'] as const)('retains %s originals across repeated reads', async kind => {
  const url = '/uploads/media/chat/clip';
  const fetch = vi.fn().mockImplementation(() => new Response('bytes', { headers: { 'Content-Type': kind + '/mp4' } }));
  vi.stubGlobal('fetch', fetch);
  await Promise.all([readMediaOriginal(url, kind), readMediaOriginal(url, kind)]);
  expect(await (await readMediaOriginal(url, kind)).text()).toBe('bytes');
  expect(fetch).toHaveBeenCalledOnce();
});

it('lists a generated work without a chat window, and keeps its original out of the file upload queue', async () => {
  vi.stubGlobal('window', new EventTarget());
  const { saveGeneratedWork, listLocalFiles, localFileData, libraryOwner } = await import('./resourceFiles');
  const owner = libraryOwner();
  const key = await saveGeneratedWork(owner, 'chat', png);
  await saveGeneratedWork(owner, 'chat', png);
  expect(await listLocalFiles(owner)).toEqual([expect.objectContaining({
    key, chatId: 'chat', generated: true, pending: false, mimeType: 'image/png',
  })]);
  expect(await (await localFileData(owner, key)).text()).toBe('picture');
});

it('adopts a library original under a changed address and keeps it after removing the file entry', async () => {
  const id = await fileKey(png);
  await fileStore('a', (files, data) => {
    data.put(png, id);
    return files.put({ key: id }, id);
  }, true);
  expect(await (await readOriginal('a', 'new-path', id))?.text()).toBe('picture');
  await removeLibraryRecord('a', id);
  expect(await (await readOriginal('a', 'new-path'))?.text()).toBe('picture');
});

it('promotes an existing remote-only library record to a persistent local copy after verification', async () => {
  vi.stubGlobal('window', new EventTarget());
  const { resourceBlob, libraryOwner, libraryRecord, localFileData } = await import('./resourceFiles');
  const { api } = await import('./api');
  const { syncAnalysis } = await import('./resourceSharing');
  const owner = libraryOwner();
  const key = await fileKey(png);
  await syncAnalysis(owner, [{ kind: 'file', key, name: 'sample.png', revision: 1, deletedAt: null, updatedAt: 1, sizeBytes: png.size, mimeType: png.type }]);
  expect((await libraryRecord(owner, key))?.remoteOnly).toBe(true);
  await expect(localFileData(owner, key)).rejects.toThrow('找不到本地文件');
  const auth = await import('./authSnapshot');
  vi.spyOn(auth, 'readAuthSnapshot').mockReturnValue({ mode: 'cloud', user: { id: owner } } as ReturnType<typeof auth.readAuthSnapshot>);
  const request = vi.spyOn(api, 'request').mockResolvedValue({ value: btoa('picture') });
  expect(await (await resourceBlob(owner, key, png.type)).text()).toBe('picture');
  expect((await libraryRecord(owner, key))?.remoteOnly).toBe(false);
  expect(await (await resourceBlob(owner, key, png.type)).text()).toBe('picture');
  expect(request).toHaveBeenCalledOnce();
});

it('uses the existing background file queue only with sync enabled for that account', async () => {
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'resource-options:alice' ? '{"files":true}' : null });
  const auth = await import('./authSnapshot');
  vi.spyOn(auth, 'readAuthSnapshot').mockReturnValue({ mode: 'cloud', user: { id: 'alice' } } as ReturnType<typeof auth.readAuthSnapshot>);
  const { saveGeneratedWork, libraryRecord } = await import('./resourceFiles');
  const key = await saveGeneratedWork('alice', 'chat', png);
  expect(await libraryRecord('alice', key)).toMatchObject({ generated: true, pending: true });
  await expect(saveGeneratedWork('other', 'chat', png)).rejects.toThrow('当前账号');
  expect(await libraryRecord('other', key)).toBeUndefined();
});

it('keeps earlier versions of a mutable original and never rewinds on a pinned read', async () => {
  const first = await saveOriginal('a', 'avatar', png);
  const previous = await fileStore('a', (_, data) => data.get(['link', 'avatar']));
  await saveOriginal('a', 'avatar', new Blob(['new']));
  const next = await fileStore('a', (_, data) => data.get(['link', 'avatar']));
  expect(next.resourceId).toBe(previous.resourceId);
  expect(next.versions).toHaveLength(2);
  expect(await (await readOriginal('a', 'avatar', previous.versions[0].versionId))?.text()).toBe('picture');
  expect(await (await readOriginal('a', 'avatar', first))?.text()).toBe('picture');
  expect(await (await readOriginal('a', 'avatar'))?.text()).toBe('new');
  await removeOriginal('a', 'avatar');
  expect(await fileStore('a', (_, data) => data.get(first))).toBeUndefined();
});
