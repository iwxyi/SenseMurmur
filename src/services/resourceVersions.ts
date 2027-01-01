import { v4 as uuid } from 'uuid';
import { initialVersionId, legacyResourceId, type FileVersion } from './resourceIdentity';
export { initialVersionId, legacyResourceId, type FileVersion } from './resourceIdentity';
import { deleteContent, fileKey, fileStore, storeLibraryBlob } from './resourceStorage';
import type { LibraryFile } from './resourceFiles';

export type ResourceIndex = {
  resourceId: string; name: string; versions: FileVersion[]; revision: number;
  dirty?: boolean; workspace?: LibraryFile['workspace']; deleted?: boolean;
};
export type VersionedFile = LibraryFile & { resourceId: string; versionId: string; versions: FileVersion[] };
const range = () => IDBKeyRange.bound(['resource'], ['resource', []]);
export function head(index: ResourceIndex) { return index.versions[index.versions.length - 1]; }

// Old clients only have the checksum. Derive the same initial identity on
// every device without rewriting old messages or duplicating their bytes.
export function indexFor(file: LibraryFile): ResourceIndex {
  return {
    resourceId: file.resourceId || legacyResourceId(file.key), name: file.name.split(/[\\/]/).pop() || '文件',
    versions: file.versions || [{ versionId: initialVersionId(file.key), checksum: file.key, createdAt: Number(file.updatedAt) }],
    revision: file.indexRevision ?? 0, workspace: file.workspace,
  };
}

export function createIndex(data: IDBObjectStore, file: LibraryFile) {
  const index = { ...indexFor({ ...file, versions: undefined }), resourceId: 'res_' + uuid(), dirty: file.pending };
  index.versions[0].versionId = 'ver_' + uuid();
  data.put(index, ['resource', index.resourceId]);
  return projectFiles([file], [index])[0];
}

export function indexes(owner: string): Promise<ResourceIndex[]> {
  return fileStore(owner, (_, data) => data.getAll(range()));
}

export function projectFiles(files: LibraryFile[], entries: ResourceIndex[]): VersionedFile[] {
  const byKey = new Map(files.map(file => [file.key, file]));
  const covered = new Set(entries.filter(i => !i.deleted).flatMap(item => item.versions.map(v => v.checksum)));
  const all = [...entries, ...files.filter(file => !covered.has(file.key)).map(indexFor)];
  return all.flatMap(index => {
    const current = head(index);
    const file = byKey.get(current.checksum);
    if (!file || index.deleted) return [];
    const edits = file.edits?.title && index.name !== file.name ? { ...file.edits, title: undefined } : file.edits;
    return [{ ...file, edits, name: index.name, workspace: index.workspace, resourceId: index.resourceId,
      versionId: current.versionId, versions: index.versions, indexRevision: index.revision,
      indexPending: index.dirty, key: current.checksum }];
  });
}

export async function catalogue(owner: string): Promise<VersionedFile[]> {
  let contents: LibraryFile[] = [];
  const entries: ResourceIndex[] = await fileStore(owner, (files, data) => {
    const read = files.getAll();
    read.onsuccess = () => { contents = read.result; };
    return data.getAll(range());
  });
  return projectFiles(contents, entries);
}

export async function changeResource(owner: string, file: LibraryFile, change: {
  blob?: Blob; name?: string; copy?: boolean; sync: boolean; workspace?: boolean;
}) {
  const base = indexFor(file);
  const name = (change.name ?? base.name).trim();
  if (!name || name.length > 255 || /[\\/]/.test(name) || Array.from(name).some(c => c.charCodeAt(0) < 32)) throw new Error('文件名无效');
  if (change.blob && !change.blob.size) throw new Error('文件内容不能为空');
  const key = change.blob ? await fileKey(change.blob) : file.key;
  const now = Date.now();
  const changed = key !== file.key;
  const version = { versionId: 'ver_' + uuid(), checksum: key, createdAt: now };
  const next: ResourceIndex = change.copy
    ? { resourceId: 'res_' + uuid(), name, versions: [version], revision: 0 }
    : { ...base, name, versions: changed ? [...base.versions, version] : base.versions };
  if (!change.workspace && changed) next.workspace = undefined;
  if (next.versions.length > 1000) throw new Error('版本数量已达上限，请另存为副本');
  let conflict = false;
  await fileStore(owner, (files, data) => {
    const current: IDBRequest<ResourceIndex | undefined> = data.get(['resource', base.resourceId]);
    const source: IDBRequest<LibraryFile | undefined> = files.get(file.key);
    const all: IDBRequest<ResourceIndex[]> = data.getAll(range());
    const target: IDBRequest<LibraryFile | undefined> = files.get(key);
    target.onsuccess = () => {
      const live = current.result;
      if (!source.result || live?.deleted || (live && (head(live).versionId !== head(base).versionId || live.name !== base.name))
        || (!live && (file.indexRevision || base.resourceId !== legacyResourceId(file.key)))) { conflict = true; return; }
      const enrolled = live ? !!live.revision || !!live.dirty : !!source.result.uploaded || source.result.pending;
      const sync = change.sync || (!change.copy && enrolled);
      if (changed && target.result && !all.result.some(index => index.versions.some(v => v.checksum === key))) {
        const other = indexFor(target.result);
        data.put({ ...other, dirty: sync }, ['resource', other.resourceId]);
      }
      if (change.copy && live && !live.revision && sync && !live.dirty) data.put({ ...live, dirty: true }, ['resource', live.resourceId]);
      if (change.copy && !live) data.put({ ...base, dirty: sync || !!source.result.uploaded }, ['resource', base.resourceId]);
      if (!change.copy) next.revision = live?.revision ?? 0;
      next.dirty = sync;
      if (change.blob) {
        storeLibraryBlob(data, key, change.blob);
        const raw: LibraryFile = target.result || {
          key, name, sizeBytes: change.blob.size, mimeType: change.blob.type || file.mimeType,
          source: file.source, generated: file.generated, chatId: file.chatId, updatedAt: now,
          edits: source.result.edits && { ...source.result.edits, title: undefined }, pending: false,
        };
        files.put({ ...raw, workspace: undefined, remoteOnly: false, pending: raw.pending || (sync && !raw.uploaded) }, key);
      }
      if (sync) {
        for (const hash of new Set(next.versions.map(v => v.checksum))) {
          const get: IDBRequest<LibraryFile | undefined> = files.get(hash);
          get.onsuccess = () => {
            const item = get.result;
            if (item && !item.uploaded && !item.remoteOnly && !item.pending) files.put({ ...item, pending: true }, hash);
          };
        }
      }
      data.put(next, ['resource', next.resourceId]);
    };
    return current;
  }, true);
  if (conflict) throw new Error('文件已在其他窗口更新，请刷新后再保存');
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('resource-library-changed'));
  return next;
}

// Merge only against the exact head observed by the caller. A late cloud
// response must never mark a newer local revision as uploaded.
export async function mergeIndex(owner: string, remote: ResourceIndex, sent?: ResourceIndex) {
  let forked = false;
  await fileStore(owner, (_, data) => {
    const request: IDBRequest<ResourceIndex | undefined> = data.get(['resource', remote.resourceId]);
    request.onsuccess = () => {
      const local = request.result;
      if (local && local.revision >= remote.revision) return;
      if (local && sent && (local.name !== sent.name || head(local).versionId !== head(sent).versionId)) {
        data.put({ ...local, revision: remote.revision }, ['resource', local.resourceId]);
        return;
      }
      if (local?.dirty && !sent && (remote.deleted || local.name !== remote.name || head(local).versionId !== head(remote).versionId)) {
        const copy = { ...local, resourceId: 'res_' + uuid(), name: '冲突副本-' + local.name.slice(0, 244), revision: 0 };
        data.put(copy, ['resource', copy.resourceId]);
        forked = true;
      }
      data.put({ ...remote, workspace: local && head(local).checksum === head(remote).checksum ? local.workspace : undefined, dirty: false }, ['resource', remote.resourceId]);
    };
    return request;
  }, true);
  return forked;
}

// Remove bytes only after checking every surviving history in the same transaction.
export async function removeIndex(owner: string, file: LibraryFile) {
  const base = indexFor(file);
  const removed: string[] = [];
  let stale = false;
  await fileStore(owner, (files, data) => {
    const all: IDBRequest<ResourceIndex[]> = data.getAll(range());
    all.onsuccess = () => {
      const live = all.result.find(i => i.resourceId === base.resourceId);
      if ((!live && base.resourceId !== legacyResourceId(file.key)) || (live && (head(live).versionId !== head(base).versionId || live.name !== base.name))) {
        stale = true;
        return;
      }
      const used = new Set(all.result.filter(i => i.resourceId !== base.resourceId && !i.deleted)
        .flatMap(i => i.versions.map(v => v.checksum)));
      data.delete(['resource', base.resourceId]);
      for (const key of new Set(base.versions.map(v => v.checksum))) {
        if (used.has(key)) continue;
        deleteContent(files, data, key);
        removed.push(key);
      }
    };
    return all;
  }, true);
  if (stale) throw new Error('文件已更新，请刷新后重试');
  return removed;
}
