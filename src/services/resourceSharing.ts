import { v4 as uuid } from 'uuid';
import { api } from './api';
import { canSync, syncResources, type Entry } from './resourceSync';
import { libraryRecord, listContentFiles, patchLibraryFile, rememberCloudFile, resourcePath, type LibraryFile } from './resourceFiles';

type Snapshot = Pick<LibraryFile,'insight'|'semanticSummary'|'documentIndex'|'edits'|'stamp'>;
type Change = { key: string; revision: number; data: Snapshot };
type Result = { revision?: number; busy?: boolean; conflict?: boolean };

function write(owner: string, file: LibraryFile, action: 'claim'|'release'|'save', lease?: string, signal?: AbortSignal) {
  if (!canSync(owner)) throw new Error('同步设置已变化');
  const { insight, semanticSummary, documentIndex, edits, stamp } = file;
  const data = action === 'save' ? { insight, semanticSummary, documentIndex, edits, stamp } : undefined;
  return api.request<Result>('PUT',resourcePath(owner,'/analysis/' + file.key),
    { action, lease, revision: file.sharedRevision ?? 0, data },
    { signal: signal ? AbortSignal.any([signal,AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000) });
}

export function mergeAnalysis(file: LibraryFile, change: Change): Partial<LibraryFile> {
  const { data, revision } = change;
  const ownEdits = (file.edits?.editedAt ?? 0) > (data.edits?.editedAt ?? 0);
  const ownAnalysis = (file.stamp?.time ?? 0) > (data.stamp?.time ?? 0);
  const latest = ownAnalysis ? file : data;
  let documentIndex = latest.documentIndex;
  const parts = new Map(data.documentIndex?.parts.map(p => [p.number,p]));
  const missing = file.documentIndex?.parts.filter(p => !parts.has(p.number)) ?? [];
  if (documentIndex && (missing.length || ownAnalysis)) documentIndex = { ...documentIndex, parts: [...parts.values(), ...missing] };
  const dirty = ownEdits || ownAnalysis || !!missing.length;
  const time = Math.max(data.stamp?.time ?? 0,data.edits?.editedAt ?? 0,file.sharedAt ?? 0);
  return { insight: latest.insight, stamp: latest.stamp, semanticSummary: latest.semanticSummary, documentIndex,
    edits: ownEdits ? file.edits : data.edits, sharedRevision: revision, sharedAt: time, syncedAt: dirty ? undefined : time,
    ...(latest.semanticSummary && !file.task?.refresh && { analysis: undefined, analysisRequestId: undefined }) };
}

async function publish(owner: string, file: LibraryFile, lease?: string) {
  const result = await write(owner,file,'save',lease);
  if (result.revision != null) await patchLibraryFile(owner,file.key,{ sharedRevision: result.revision, syncedAt: file.sharedAt },file);
  return result;
}

export async function syncAnalysis(owner: string, entries: Entry[]) {
  const files = new Map((await listContentFiles(owner)).map(f => [f.key,f]));
  const rows = entries.filter(row => row.kind === 'file' && !row.deletedAt);
  for (const row of rows) {
    // Keep the catalogue offline even when no analysis has run. The first
    // successful preview can then promote this row to a local original.
    if (!files.has(row.key)) await rememberCloudFile(owner, { ...row, pending: false });
  }
  const changes = rows.filter(row => (row.analysisRevision ?? 0) > (files.get(row.key)?.sharedRevision ?? 0));
  for (let offset = 0; offset < changes.length; offset += 12) {
    if (!canSync(owner)) return;
    const batch = changes.slice(offset,offset+12);
    const result = await api.request<{ items: Change[] }>('POST', resourcePath(owner,'/analysis/index'),
      { keys: batch.map(r => r.key) }, { signal: AbortSignal.timeout(15000) });
    if (!canSync(owner)) return;
    for (const change of result.items) {
      const row = batch.find(r => r.key === change.key);
      if (!row) continue;
      await patchLibraryFile(owner,row.key,current => (current.sharedRevision ?? 0) >= change.revision ? {} : mergeAnalysis(current,change));
    }
  }
  const keys = new Set(rows.map(r => r.key));
  for (const file of await listContentFiles(owner)) {
    if (keys.has(file.key) && file.sharedAt && file.sharedAt !== file.syncedAt) await publish(owner,file);
  }
}

export async function beginSharedAnalysis(owner: string, file: LibraryFile, signal: AbortSignal) {
  if (!canSync(owner)) return { release: undefined };
  if (file.pending) {
    await syncResources(owner);
    const current = await libraryRecord(owner,file.key);
    if (!current) return;
    if (current.pending) return { release: undefined };
    if (current.sharedRevision !== file.sharedRevision || current.semanticSummary !== file.semanticSummary) return;
  }
  const lease = uuid();
  const result = await write(owner,file,'claim',lease,signal);
  if (result.conflict) { await syncResources(owner); return; }
  if (result.busy) return;
  return { release: async () => {
    if (!canSync(owner)) return;
    const current = await libraryRecord(owner,file.key);
    if (current && current.updatedAt === file.updatedAt && current.sharedAt !== current.syncedAt) await publish(owner,current,lease);
    else await write(owner,file,'release',lease);
  } };
}
