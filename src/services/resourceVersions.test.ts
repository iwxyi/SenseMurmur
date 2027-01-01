import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { catalogue, changeResource, head, indexes, legacyResourceId, mergeIndex, removeIndex } from './resourceVersions';
import { fileKey, fileStore } from './resourceStorage';
import { libraryRecord, resourceBlob, saveLibraryFile } from './resourceFiles';

const owner = 'local';
const blob = (value: string) => new Blob([value], { type: 'text/plain' });
beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('localStorage', { getItem: () => null });
  vi.stubGlobal('window', new EventTarget());
});
afterEach(() => vi.unstubAllGlobals());
async function legacy() {
  const bytes = blob('one');
  const key = await fileKey(bytes);
  await fileStore(owner, (files, data) => {
    data.put(bytes, key);
    return files.put({ key, name: 'a.txt', updatedAt: 1, sizeBytes: 3, pending: false }, key);
  }, true);
  return (await catalogue(owner))[0];
}

it('upgrades a legacy file in place, pins old messages and restores without duplicating bytes', async () => {
  const first = await legacy();
  expect(first.resourceId).toBe(legacyResourceId(first.key));
  const edited = await changeResource(owner, first, { blob: blob('two'), sync: false });
  expect(edited.resourceId).toBe(first.resourceId);
  expect(head(edited).versionId).not.toBe(first.versionId);
  expect(await (await resourceBlob(owner, first.resourceId)).text()).toBe('two');
  expect(await (await resourceBlob(owner, first.resourceId, undefined, first.versionId)).text()).toBe('one');
  expect(await (await resourceBlob(owner, first.key)).text()).toBe('one');
  await expect(changeResource(owner, first, { name: 'stale', sync: false })).rejects.toThrow('更新');
  const [current] = await catalogue(owner);
  const renamed = await changeResource(owner, current, { name: 'new.txt', blob: blob('two'), sync: false });
  expect(renamed.versions).toEqual(edited.versions);
  const restored = await changeResource(owner, (await catalogue(owner))[0], { blob: blob('one'), sync: true });
  expect(restored.versions).toHaveLength(3);
  expect(head(restored).versionId).not.toBe(first.versionId);
  expect((await fileStore(owner, (_, data) => data.getAllKeys())).filter(k => typeof k === 'string')).toHaveLength(2);
  expect((await fileStore(owner, files => files.getAll())).every(item => item.pending)).toBe(true);
  expect(await catalogue('other')).toEqual([]);
});

it('keeps copies independent, reuses the same content, and releases only the last reference', async () => {
  const saved = await saveLibraryFile(owner, 'first.txt', blob('one'), false);
  const copy = await saveLibraryFile(owner, 'copy.txt', blob('one'), false);
  expect(copy.resourceId).not.toBe(saved.resourceId);
  expect(copy.key).toBe(saved.key);
  expect(await removeIndex(owner, saved)).toEqual([]);
  expect(await (await resourceBlob(owner, copy.resourceId!)).text()).toBe('one');
  expect(await removeIndex(owner, copy)).toEqual([saved.key]);
  expect(await libraryRecord(owner, saved.key)).toBeUndefined();
});

it('retains local edits on concurrent cloud writes and ignores a late acknowledgement', async () => {
  const first = await legacy();
  const sent = await changeResource(owner, first, { name: 'sent', sync: true });
  const updated = await changeResource(owner, (await catalogue(owner))[0], { blob: blob('two'), sync: true });
  await mergeIndex(owner, { ...sent, revision: 1 }, sent);
  expect((await indexes(owner))[0]).toMatchObject({ dirty: true, revision: 1, versions: updated.versions });
  const remote = { ...sent, name: 'remote', revision: 2 };
  expect(await mergeIndex(owner, remote)).toBe(true);
  expect(await mergeIndex(owner, remote)).toBe(false);
  const rows = await catalogue(owner);
  expect(rows).toHaveLength(2);
  expect(rows.find(row => row.name === 'remote')?.resourceId).toBe(first.resourceId);
  expect(rows.find(row => row.name.startsWith('冲突副本'))?.key).toBe(head(updated).checksum);
});

it('retains the old resource when another legacy file is changed to matching content', async () => {
  const first = await legacy();
  const other = await saveLibraryFile(owner, 'second.txt', blob('two'), false);
  await changeResource(owner, other, { blob: blob('one'), sync: false });
  const files = await catalogue(owner);
  expect(files.map(f => f.resourceId).sort()).toEqual([first.resourceId, other.resourceId].sort());
  expect(new Set(files.map(f => f.key)).size).toBe(1);
});

it('keeps a restored historical attachment pinned while the library moves to a new head', async () => {
  const file = await legacy();
  const { libraryAttachment } = await import('./libraryAttachments');
  const attachment = libraryAttachment({ libraryFile: file, id: file.resourceId, name: file.name, kind: 'file', category: 'document',
    mimeType: 'text/plain', url: '', createdAt: 1, sizeBytes: 3, deletedAt: null }, 'message-file');
  await changeResource(owner, file, { blob: blob('two'), sync: false });
  expect(attachment).toMatchObject({ resourceId: file.resourceId, versionId: file.versionId, resourceKey: file.key });
  expect(await (await resourceBlob(owner, attachment.resourceKey!)).text()).toBe('one');
});

it('retries the index after an interrupted upload and opens the same version on another device', async () => {
  const auth = await import('./authSnapshot');
  const { api } = await import('./api');
  const { syncResources, useResourceSync } = await import('./resourceSync');
  const user = 'device-owner';
  vi.spyOn(auth, 'readAuthSnapshot').mockReturnValue({ mode: 'cloud', user: { id: user } } as ReturnType<typeof auth.readAuthSnapshot>);
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => storage.set(k, v), removeItem: (k: string) => storage.delete(k) });
  vi.stubGlobal('FileReader', class {
    result = '';
    onload?: () => void;
    async readAsDataURL(bytes: Blob) {
      this.result = 'data:;base64,' + btoa(await bytes.text());
      this.onload?.();
    }
  });
  useResourceSync.setState({ owner: user });
  const bytes = new Map<string, string>();
  const records = new Map<string, Record<string, unknown>>();
  let fail = true;
  let uploads = 0;
  const request = vi.spyOn(api, 'request').mockImplementation(async <T>(method: string, url: string, payload?: unknown) => {
    const [, kind, key] = url.split('?')[0].slice(1).split('/');
    if (method === 'GET') {
      if (kind === 'file') return { value: bytes.get(key) } as T;
      return { items: Array.from(bytes.keys(), key => ({ key, kind: 'file', revision: 1, updatedAt: 1, name: 'a.txt' })),
        catalogue: [...records.values()], artifacts: [] } as T;
    }
    const data = payload as { value: string; revision: number };
    if (kind === 'file') { bytes.set(key, data.value); uploads++; }
    if (kind === 'file_index') {
      if (fail) throw new Error('offline');
      records.set(key, { ...data, resourceId: key, revision: data.revision + 1 });
    }
    return { revision: data.revision + 1 } as T;
  });
  try {
    const saved = await saveLibraryFile(user, 'a.txt', blob('one'), true);
    await changeResource(user, saved, { blob: blob('two'), sync: true });
    await syncResources(user);
    expect(uploads).toBe(2);
    expect((await catalogue(user))[0].indexPending).toBe(true);
    fail = false;
    await syncResources(user);
    expect(useResourceSync.getState().error).toBe('');
    expect(uploads).toBe(2);
    expect(records.size).toBe(1);
    vi.stubGlobal('indexedDB', new IDBFactory());
    await syncResources(user);
    expect(await catalogue(user)).toMatchObject([{ resourceId: saved.resourceId, indexRevision: 1, remoteOnly: true }]);
    expect(await (await resourceBlob(user, saved.resourceId!)).text()).toBe('two');
    request.mockClear();
    expect(await (await resourceBlob(user, saved.resourceId!)).text()).toBe('two');
    expect(request).not.toHaveBeenCalled();
  } finally { vi.restoreAllMocks(); }
});

it('imports a workspace edit without changing historical bytes and detaches on replacement', async () => {
  const initial = await legacy();
  const workspace = { directoryId: 'directory', path: 'folder/a.txt' };
  const bound = { ...initial, workspace };
  const result = await changeResource(owner, bound, { workspace: true, blob: blob('changed on disk'), sync: false });
  expect(result.workspace).toEqual(workspace);
  expect(await (await resourceBlob(owner, initial.key)).text()).toBe('one');
  const [current] = await catalogue(owner);
  expect(current.workspace).toEqual(workspace);
  const detached = await changeResource(owner, current, { blob: blob('changed in library'), sync: false });
  expect(detached.workspace).toBeUndefined();
  expect(detached.versions).toHaveLength(3);
});

it('does not recreate a deleted resource when a stale editor still has its shared blob', async () => {
  const file = await saveLibraryFile(owner, 'a.txt', blob('one'), false);
  await changeResource(owner, file, { copy: true, name: 'copy.txt', sync: false });
  expect(await removeIndex(owner, file)).toEqual([]);
  await expect(changeResource(owner, file, { name: 'stale.txt', sync: false })).rejects.toThrow('更新');
  expect(await catalogue(owner)).toMatchObject([{ name: 'copy.txt' }]);
});
