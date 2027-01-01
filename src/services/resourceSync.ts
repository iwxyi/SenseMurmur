import { create } from 'zustand';
import { api, ApiError } from './api';
import { readAuthSnapshot } from './authSnapshot';
import { isCloudSyncBootstrapLocked } from './cloudSyncBootstrapLock';
import { isCloudSyncEnabled } from './cloudSyncPreference';
import { isAssistantArtifactCloudSyncEnabled, setAssistantArtifactCloudSyncEnabled } from './assistantArtifactCloudSyncPreference';
import { listAssistantSkills, parseAssistantSkill, saveAssistantSkills, skillLibraryEvent, type AssistantSkill } from './assistantSkills';
import { normalizeSkillConfigField, validateSkillConfigValue } from './assistantSkillConfig';
import { extensionStorageKey, parsePlugin, readExtensions } from './chatExtensions';
import { workflowJsonDigest } from './workflowToolRequest';
import { indexes, mergeIndex, removeIndex, type ResourceIndex } from './resourceVersions';
import { listContentFiles, patchLibraryFile, removeWorkspaceCopy, encodeFile, forgetLocalFile, listLocalFiles, localFileData, markUploaded, resourceError, resourceEvent,
  resourceOwner, resourcePath, setSyncOptions, syncOptions, type LibraryFile } from './resourceFiles';

type Kind = 'preferences' | 'skill' | 'plugin';
export type Entry = Pick<LibraryFile, 'source' | 'chatId' | 'semanticSummary' | 'mimeType'> & { analysisRevision?: number; kind: Kind | 'file'; key: string; name: string; sizeBytes: number; revision: number; updatedAt: number; deletedAt: number | null };
type Summary = {
  catalogue?: ResourceIndex[];
  used: number; limit: number; totals: Record<string, number>; items: Entry[];
  artifacts: { mediaIds?: string[]; thumbnailIds?: string[]; id: string; title: string; kind: string; chatId: string; sizeBytes: number; updatedAt: number }[];
};
type Change = { kind: Kind; key: string; name: string; value: Record<string, unknown> };
type Stamp = { revision: number; hash: string };
type Conflict = { id: string; name: string; revision: number; hash: string };
type State = { owner: string; busy: boolean; error: string; summary?: Summary; files: LibraryFile[]; conflict?: Conflict };
const initial: State = { owner: '', busy: false, error: '', files: [] };
export const useResourceSync = create<State>(() => initial);
const idOf = (item: Pick<Entry, 'kind' | 'key'>) => item.kind + '/' + item.key;
const hash = (change?: Change) => change ? workflowJsonDigest(change.value) : '';
const accountName = (owner: string) => 'cloud:' + owner;
const read = (owner: string) => readExtensions(localStorage.getItem(extensionStorageKey(accountName(owner))));
const stampKey = (owner: string) => 'resource-versions:' + owner;
export function canSync(owner: string) {
  return owner === resourceOwner() && !isCloudSyncBootstrapLocked() && isCloudSyncEnabled() && readAuthSnapshot().user?.cloudSyncEntitled !== false;
}
function check(owner: string) {
  if (!canSync(owner)) throw new Error('账号或同步设置已变化');
}

// Free-form fields can contain credentials or machine-local paths.
export function syncableConfig(skill: AssistantSkill) {
  return Object.fromEntries(Object.entries(skill.config ?? {}).filter(([key, value]) => {
    const field = normalizeSkillConfigField(skill.configFields?.[key]);
    return field && field.type !== 'text' && !/secret|token|password|api.?key|path|密钥|密码/i.test(key + field.label)
      && validateSkillConfigValue(field, value) !== undefined;
  }));
}
export function localChanges(owner: string): Change[] {
  const settings = read(owner);
  const options = syncOptions(owner);
  const changes: Change[] = [{ kind: 'preferences', key: 'account', name: '账号配置',
    value: { preferences: settings.preferences ?? {}, ...options, artifacts: isAssistantArtifactCloudSyncEnabled() } }];
  if (options.extensions) {
    for (const plugin of settings.plugins) changes.push({ kind: 'plugin', key: plugin.language, name: plugin.name, value: { ...plugin } });
    for (const skill of listAssistantSkills(accountName(owner))) changes.push({ kind: 'skill', key: skill.name, name: skill.name,
      value: { files: skill.files, enabled: skill.enabled !== false, config: syncableConfig(skill) } });
  }
  return changes;
}

function install(owner: string, kind: Kind, key: string, value?: Record<string, unknown>) {
  const account = accountName(owner);
  if (kind === 'skill') {
    const skills = listAssistantSkills(account);
    const previous = skills.find(skill => skill.name === key);
    const next = skills.filter(skill => skill.name !== key);
    if (value) {
      const skill = parseAssistantSkill(value.files as Record<string, string>);
      if (skill.name !== key || next.length >= 40) throw new Error('技能冲突或已达到安装上限');
      const config = syncableConfig({ ...skill, config: value.config as AssistantSkill['config'] });
      next.push({ ...skill, enabled: value.enabled === true, config: { ...previous?.config, ...config } });
    }
    saveAssistantSkills(account, next);
    return;
  }
  const settings = read(owner);
  if (kind === 'plugin') {
    settings.plugins = settings.plugins.filter(plugin => plugin.language !== key);
    if (value) {
      const plugin = parsePlugin(value);
      if (plugin.language !== key || settings.plugins.some(other => other.name === plugin.name)) throw new Error('插件名称冲突');
      settings.plugins.push({ ...plugin, enabled: value.enabled === true });
    }
  } else if (value) {
    settings.preferences = readExtensions(JSON.stringify({ preferences: value.preferences, plugins: [] })).preferences;
    setSyncOptions(owner, { extensions: value.extensions === true, files: value.files === true });
    setAssistantArtifactCloudSyncEnabled(value.artifacts === true && readAuthSnapshot().user?.assistantArtifactCloudSyncEntitled === true);
  }
  localStorage.setItem(extensionStorageKey(account), JSON.stringify(settings));
  window.dispatchEvent(new Event('chat-extensions-changed'));
}

function request<T>(owner: string, path = '', data?: unknown) {
  check(owner);
  return api.request<T>(data ? 'PUT' : 'GET', resourcePath(owner, path), data, { signal: AbortSignal.timeout(60000) });
}

export function reconcile(localHash: string, base: Stamp | undefined, remote?: Pick<Entry, 'revision' | 'deletedAt'>) {
  if (!remote) return localHash ? 'push' : 'none';
  if (base?.revision === remote.revision) return base.hash === localHash ? 'none' : 'push';
  if (!base || base.hash === localHash) return 'pull';
  return 'conflict';
}

let running: Promise<void> | undefined;
let queued = false;
export function syncResources(owner: string, choice?: { conflict: Conflict; keep: 'local' | 'cloud' }) {
  if (!canSync(owner)) return Promise.resolve();
  if (running) {
    queued = true;
    return running;
  }
  running = sync(owner, choice).finally(() => {
    running = undefined;
    if (queued) {
      queued = false;
      const next = useResourceSync.getState().owner;
      if (next) void syncResources(next);
    }
  });
  return running;
}

function errorText(error: unknown) {
  if (error instanceof ApiError) {
    if (error.code === 'CLOUD_STORAGE_QUOTA_EXCEEDED') return '云空间已满，未同步的内容保留在本机。';
    if (error.code === 'CLOUD_FILE_TOO_LARGE') return '文件超过账号的单文件大小限制。';
    if (error.status === 409) return '云端内容已更新，请重试。';
  }
  return '部分资源未能同步，请检查网络和本机存储后重试。';
}
// The cloud list excludes deleted artifacts. Never recreate a previously synced
// artifact solely because it disappeared from that list.
async function uploadPendingArtifacts(owner: string, remote: Summary['artifacts'], onFailure: (cause: unknown) => void) {
  const enabled = () => canSync(owner) && readAuthSnapshot().user?.assistantArtifactCloudSyncEntitled === true
    && isAssistantArtifactCloudSyncEnabled();
  if (!enabled()) return false;
  const { ensureAssistantArtifactStoreHydrated, useAssistantArtifactStore } = await import('../stores/useAssistantArtifactStore');
  await ensureAssistantArtifactStoreHydrated();
  if (!enabled()) return false;
  const times = new Map(remote.map(item => [item.id, item.updatedAt]));
  const batches = new Map<string,string[]>();
  for (const item of useAssistantArtifactStore.getState().items) {
    const known = times.get(item.id);
    if (item.deletedAt != null || (known == null ? !!item.revision : known >= item.updatedAt)) continue;
    const ids = batches.get(item.chatId) ?? [];
    ids.push(item.id);
    batches.set(item.chatId, ids);
  }
  let uploaded = false;
  for (const [chatId, ids] of batches) {
    if (!enabled()) break;
    try {
      await useAssistantArtifactStore.getState().pushArtifactsToCloud(chatId, ids);
      uploaded = true;
    } catch (cause) {
      check(owner);
      onFailure(cause);
      if (!(cause instanceof ApiError) || !cause.status || cause.status === 429 || cause.status >= 500) break;
    }
  }
  return uploaded;
}

async function sync(owner: string, choice?: { conflict: Conflict; keep: 'local' | 'cloud' }) {
  const update = (state: Partial<State>) => {
    if (canSync(owner) && useResourceSync.getState().owner === owner) useResourceSync.setState(state);
  };
  update({ busy: true, error: '', conflict: undefined });
  try {
    update({ files: await listLocalFiles(owner) });
    const summary = await request<Summary>(owner);
    check(owner);
    update({ summary });
    const versions: Record<string, Stamp> = JSON.parse(localStorage.getItem(stampKey(owner)) || '{}');
    const remote = new Map(summary.items.map(item => [idOf(item), item]));
    let changed = false;
    let conflict: Conflict | undefined;
    let error = '';
    async function apply(id: string, local?: Change) {
      check(owner);
      const row = remote.get(id);
      const [kind, key] = id.split('/') as [Kind, string];
      const current = hash(local);
      const base = versions[id];
      let action = reconcile(current, base, row);
      if (action === 'none') return;
      let revision = row?.revision ?? 0;
      let digest = current;
      const confirm = choice && choice.conflict.id === id && choice.conflict.hash === current && choice.conflict.revision === revision;
      if (confirm) action = choice.keep === 'local' ? 'push' : 'pull';
      if (action === 'push') {
        const result = await request<{ revision: number }>(owner, '/' + id, local
          ? { name: local.name, value: local.value, revision } : { remove: true, revision });
        revision = result.revision;
        changed = true;
      } else if (row) {
        const incoming = row.deletedAt ? undefined : await request<{ revision: number; value: Record<string, unknown> }>(owner, '/' + id);
        check(owner);
        if (hash(localChanges(owner).find(item => idOf(item) === id)) !== current || (incoming && incoming.revision !== revision)) {
          queued = true;
          return;
        }
        digest = incoming ? workflowJsonDigest(incoming.value) : '';
        if (digest !== current) {
          const initialPreferences = kind === 'preferences' && !base && !Object.keys(read(owner).preferences ?? {}).length
            && !localStorage.getItem('resource-options:' + owner) && !isAssistantArtifactCloudSyncEnabled();
          if (!confirm && (action === 'conflict' || (!base && current && !initialPreferences))) {
            conflict ??= { id, name: local?.name || row.name, revision, hash: current };
            return;
          }
          install(owner, kind, key, incoming?.value);
          digest = hash(localChanges(owner).find(item => idOf(item) === id));
        }
      }
      check(owner);
      versions[id] = { revision, hash: digest };
      localStorage.setItem(stampKey(owner), JSON.stringify(versions));
    }
    await apply('preferences/account', localChanges(owner)[0]);
    check(owner);
    const options = syncOptions(owner);
    if (options.extensions && !conflict) {
      const locals = new Map(localChanges(owner).slice(1).map(change => [idOf(change), change]));
      const ids = new Set([...remote.keys(), ...locals.keys()]);
      for (const id of ids) {
        if (!id.startsWith('skill/') && !id.startsWith('plugin/')) continue;
        try { await apply(id, locals.get(id)); }
        catch (cause) { check(owner); error = errorText(cause); }
      }
    }
    const files = await listLocalFiles(owner);
    update({ files, conflict, error });
    const contents = typeof indexedDB === 'undefined' ? files : await listContentFiles(owner);
    const localOnly = new Set(files.filter(f => f.indexPending === false && !f.indexRevision)
      .flatMap(f => f.versions?.map(v => v.checksum) ?? []));
    const protectedKeys = new Set(files.filter(f => f.indexPending).flatMap(f => f.versions?.map(v => v.checksum) ?? []));
    for (const file of contents) {
      check(owner);
      const id = 'file/' + file.key;
      const row = remote.get(id);
      if (row?.deletedAt && !file.pending && localOnly.has(file.key) && !protectedKeys.has(file.key)) {
        if (file.uploaded) await patchLibraryFile(owner, file.key, { uploaded: false }, file);
        continue;
      }
      if (row?.deletedAt && !file.pending && protectedKeys.has(file.key)) {
        if (!file.remoteOnly) await patchLibraryFile(owner, file.key, { uploaded: false, pending: true }, file);
        continue;
      }
      if (row?.deletedAt && !file.pending && file.uploaded) {
        await forgetLocalFile(owner, file.key);
      } else if (row?.semanticSummary && !row.deletedAt && !file.semanticSummary) {
        await patchLibraryFile(owner, file.key, { semanticSummary: row.semanticSummary, analysis: undefined, uploaded: true, pending: false }, file);
      } else if ((file.pending && (!row || row.deletedAt)) ||
          (row && !row.deletedAt && !row.semanticSummary && !file.sharedAt && file.semanticSummary && (file.uploaded || file.pending))) {
        try {
          if (row && !row.deletedAt) {
            await request(owner, '/' + id, { summaryOnly: true, semanticSummary: file.semanticSummary, revision: row.revision });
          } else {
            const value = await encodeFile(await localFileData(owner, file.key));
            await request(owner, '/' + id, { name: file.name.split(/[\\/]/).pop(), source: file.source, chatId: file.chatId,
              mimeType: file.mimeType?.split(';')[0], semanticSummary: file.semanticSummary, revision: row?.revision ?? 0, value });
          }
          changed = true;
          await markUploaded(owner, file);
        } catch (cause) { check(owner); error = errorText(cause); }
      } else if (file.pending && row) await markUploaded(owner, file);
    }
    if (!conflict && await uploadPendingArtifacts(owner, summary.artifacts, cause => { error = errorText(cause); })) changed = true;
    const latest = changed ? await request<Summary>(owner) : summary;
    if (changed) update({ summary: latest });
    if (latest.items.some(row => row.kind === 'file' && !row.deletedAt)) {
      const { syncAnalysis } = await import('./resourceSharing');
      await syncAnalysis(owner, latest.items);
    }
    if (latest.catalogue) {
      const known = new Map((await indexes(owner)).map(index => [index.resourceId, index]));
      for (const index of latest.catalogue) {
        check(owner);
        if ((known.get(index.resourceId)?.revision ?? 0) < index.revision) await mergeIndex(owner, index);
      }
      const available = new Set(latest.items.filter(row => row.kind === 'file' && !row.deletedAt).map(row => row.key));
      for (const index of await indexes(owner)) {
        if (!index.dirty || index.deleted || !index.versions.every(v => available.has(v.checksum))) continue;
        const { resourceId, name, versions, revision } = index;
        try {
          const ack = await request<{ revision: number }>(owner, '/file_index/' + resourceId, { name, versions, revision });
          check(owner);
          await mergeIndex(owner, { ...index, revision: ack.revision }, index);
        } catch (cause) { check(owner); error = errorText(cause); }
      }
    }
    update({ files: await listLocalFiles(owner), conflict, error });
  } catch (cause) {
    update({ error: errorText(cause) });
  } finally {
    update({ busy: false });
  }
}

export async function removeResource(owner: string, file: LibraryFile) {
  while (running) await running;
  const state = useResourceSync.getState();
  if (state.owner !== owner || state.busy) throw new Error('正在同步');
  const row = state.summary?.items.find(item => item.kind === 'file' && item.key === file.key);
  const current = file.resourceId && (await listLocalFiles(owner)).find(f => f.resourceId === file.resourceId);
  if (file.resourceId && (!current || current.versionId !== file.versionId || current.name !== file.name)) {
    throw new Error('文件已更新，请刷新后重试');
  }
  if (current) file = current;
  if (file.resourceId && file.indexRevision) {
    await request(owner, '/file_index/' + file.resourceId, { remove: true, revision: file.indexRevision });
  } else if (file.indexPending && row && !row.deletedAt) {
    throw new Error('请先完成文件版本同步再删除');
  } else if (file.indexPending === undefined && row && !row.deletedAt) await request(owner, '/file/' + file.key, { remove: true, revision: row.revision });
  await removeWorkspaceCopy(file);
  const removed = await removeIndex(owner, file);
  await syncResources(owner);
  return removed;
}

export function watchResources(owner: string) {
  let timer: number;
  useResourceSync.setState({ ...initial, owner }, true);
  const refresh = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (canSync(owner)) void syncResources(owner);
      else if (useResourceSync.getState().owner === owner) {
        useResourceSync.setState({ ...initial, owner }, true);
        void listLocalFiles(owner).then(files => {
          if (useResourceSync.getState().owner === owner && !canSync(owner)) useResourceSync.setState({ files });
        }).catch(() => {
          if (useResourceSync.getState().owner === owner) useResourceSync.setState({ error: '无法读取本机文件。' });
        });
      }
    }, 450);
  };
  const periodic = window.setInterval(() => {
    if (document.visibilityState === 'visible' && navigator.onLine && canSync(owner)) refresh();
  }, 120000);
  const failed = () => useResourceSync.setState({ error: '文件未能保存在本机，请检查存储空间。' });
  const artifactFailed = () => useResourceSync.setState({ error: '产物未能上传，请检查云空间和网络，恢复后会自动重试。' });
  window.addEventListener('artifact-upload-failed', artifactFailed);
  const events = ['artifact-upload-complete', skillLibraryEvent, 'chat-extensions-changed', resourceEvent, 'online', 'focus',
    'pneumata-cloud-sync-bootstrap-lock-changed', 'pneumata-cloud-sync-preference-changed', 'pneumata-assistant-artifact-cloud-sync-preference-changed'];
  events.forEach(event => window.addEventListener(event, refresh));
  window.addEventListener(resourceError, failed);
  refresh();
  return () => {
    window.clearTimeout(timer);
    window.clearInterval(periodic);
    events.forEach(event => window.removeEventListener(event, refresh));
    window.removeEventListener(resourceError, failed);
    window.removeEventListener('artifact-upload-failed', artifactFailed);
    useResourceSync.setState(initial, true);
  };
}
