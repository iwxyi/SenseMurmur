import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from './api';
import { isAssistantArtifactCloudSyncEnabled, setAssistantArtifactCloudSyncEnabled } from './assistantArtifactCloudSyncPreference';
import { extensionStorageKey, readExtensions } from './chatExtensions';
import { listAssistantSkills, parseAssistantSkill, saveAssistantSkills } from './assistantSkills';
import { localChanges, reconcile, syncableConfig, syncResources, useResourceSync } from './resourceSync';
import { setSyncOptions, syncOptions } from './resourceFiles';

const artifacts = vi.hoisted(() => ({
  items: [] as { id:string; chatId:string; updatedAt:number; revision?:number; deletedAt?:number }[],
  remote: [] as { id:string; updatedAt:number }[],
  pushArtifactsToCloud: vi.fn(async (_chatId:string, _ids:string[]) => undefined),
}));
vi.mock('../stores/useAssistantArtifactStore', () => ({
  ensureAssistantArtifactStoreHydrated: () => Promise.resolve(),
  useAssistantArtifactStore: { getState: () => artifacts },
}));
const session = vi.hoisted(() => ({ mode: 'cloud', user: { id: 'alice', assistantArtifactCloudSyncEntitled: true } }));
vi.mock('./authSnapshot', async original => ({ ...await original<typeof import('./authSnapshot')>(), readAuthSnapshot: () => session }));
vi.mock('./resourceFiles', async original => ({
  ...await original<typeof import('./resourceFiles')>(),
  listLocalFiles: async () => [],
}));
function device() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  };
}
const plugin = { name: '旅行', language: 'x-trip', type: 'choice-list', enabled: true, multiple: true, prefix: '去' };
const skill = parseAssistantSkill({ 'SKILL.md': '---\nname: brief\ndescription: 总结内容\n---\n简明摘要', 'details.md': '例子' });
const key = extensionStorageKey('cloud:alice');
const prefs = { global: { office: true }, 'mode:agent': { board: false }, 'role:actor': { board: true }, 'chat:room': { flow: false } };
const server = new Map<string, { kind: string; key: string; name: string; value: unknown; revision: number; deletedAt: number | null }>();
beforeEach(() => {
  session.user.id = 'alice';
  server.clear();
  artifacts.items = [];
  artifacts.remote = [];
  artifacts.pushArtifactsToCloud.mockClear();
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('localStorage', device());
  useResourceSync.setState({ owner: 'alice', conflict: undefined, summary: undefined, error: '' });
  vi.spyOn(api, 'request').mockImplementation(async <T>(method: string, path: string, body?: unknown) => {
    const url = new URL(path, 'https://example.test');
    expect(url.searchParams.get('account')).toBe(session.user.id);
    const id = url.pathname.slice('/resources/'.length);
    const row = server.get(id);
    if (method === 'GET') return (id ? row : { items: [...server.values()], artifacts: artifacts.remote }) as T;
    const data = body as { revision: number; value: unknown; name: string; remove?: boolean };
    expect(data.revision).toBe(row?.revision ?? 0);
    const [kind, resourceKey] = id.split('/');
    const entry = { kind: kind!, key: resourceKey!, name: data.name, revision: data.revision + 1, value: data.value, deletedAt: data.remove ? Date.now() : null };
    server.set(id, entry);
    return { revision: entry.revision } as T;
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('restores settings, active packages and deletions on an independent device without reuploading', async () => {
  const first = localStorage;
  first.setItem(key, JSON.stringify({ preferences: prefs, plugins: [plugin] }));
  saveAssistantSkills('cloud:alice', [{ ...skill, enabled: false }]);
  setSyncOptions('alice', { extensions: true, files: true });
  setAssistantArtifactCloudSyncEnabled(true);
  await syncResources('alice');
  expect(server.size).toBe(3);
  expect(readExtensions(null)).toEqual({ plugins: [] });
  vi.stubGlobal('localStorage', device());
  await syncResources('alice');
  expect(useResourceSync.getState().error).toBe('');
  expect(readExtensions(localStorage.getItem(key))).toMatchObject({ preferences: prefs, plugins: [plugin] });
  expect(readExtensions(null)).toEqual({ plugins: [] });
  expect(listAssistantSkills('cloud:alice')[0]).toMatchObject({ ...skill, enabled: false });
  expect(syncOptions('alice').files).toBe(true);
  expect(isAssistantArtifactCloudSyncEnabled()).toBe(true);
  await syncResources('alice');
  expect([...server.values()].every(item => item.revision === 1)).toBe(true);
  localStorage.setItem(key, JSON.stringify({ preferences: prefs, plugins: [] }));
  await syncResources('alice');
  vi.stubGlobal('localStorage', first);
  await syncResources('alice');
  expect(readExtensions(first.getItem(key)).plugins).toEqual([]);
  expect(server.get('plugin/x-trip')?.deletedAt).toBeTruthy();
});
it('does not transmit packages on opt out or expose account data after switching', async () => {
  localStorage.setItem(key, JSON.stringify({ preferences: prefs, plugins: [plugin] }));
  setSyncOptions('alice', { extensions: false, files: false });
  setAssistantArtifactCloudSyncEnabled(true);
  await syncResources('alice');
  expect([...server.keys()]).toEqual(['preferences/account']);
  session.user.id = 'bob';
  expect(isAssistantArtifactCloudSyncEnabled()).toBe(false);
  vi.mocked(api.request).mockClear();
  await syncResources('alice');
  expect(api.request).not.toHaveBeenCalled();
});
it('asks before resolving simultaneous edits and can keep the local version', async () => {
  const first = localStorage;
  await syncResources('alice');
  vi.stubGlobal('localStorage', device());
  await syncResources('alice');
  setSyncOptions('alice', { files: true, extensions: true });
  await syncResources('alice');
  vi.stubGlobal('localStorage', first);
  first.setItem(key, JSON.stringify({ preferences: prefs, plugins: [] }));
  await syncResources('alice');
  const conflict = useResourceSync.getState().conflict;
  expect(conflict?.id).toBe('preferences/account');
  await syncResources('alice', { conflict: conflict!, keep: 'local' });
  expect(server.get('preferences/account')?.value).toMatchObject({ preferences: prefs });
});
it('does not sync free text, local paths and credential fields', () => {
  expect(syncableConfig({ ...skill, configFields: { location: '路径', key: '密码', count: { type: 'number', label: '数量' } },
    config: { location: 'private', key: 'sensitive', count: 5 } })).toEqual({ count: 5 });
});
it('never restores an unchanged deletion from a stale device', () => {
  expect(reconcile('old', { revision: 1, hash: 'old' }, { revision: 2, deletedAt: 1 })).toBe('pull');
});

it('excludes local extensions from the outgoing changes when extension sync is off', async () => {
  localStorage.setItem(key, JSON.stringify({ plugins: [plugin] }));
  saveAssistantSkills('cloud:alice', [skill]);
  setSyncOptions('alice', { extensions: false, files: false });
  await syncResources('alice');
  expect([...server.keys()]).toEqual(['preferences/account']);
  expect(localChanges('alice').map(item => item.kind)).toEqual(['preferences']);
});

it('catches up missed uploads by chat only when AI artifact sync is enabled', async () => {
  artifacts.items = [
    { id:'offline',chatId:'a',updatedAt:10 },
    { id:'edited',chatId:'a',updatedAt:20,revision:2 },
    { id:'synced',chatId:'b',updatedAt:20 },
    { id:'remote-deleted',chatId:'a',updatedAt:10,revision:3 },
    { id:'deleted',chatId:'b',updatedAt:10,deletedAt:20 },
  ];
  artifacts.remote = [{id:'edited',updatedAt:10},{id:'synced',updatedAt:20}];
  await syncResources('alice');
  expect(artifacts.pushArtifactsToCloud).not.toHaveBeenCalled();
  setAssistantArtifactCloudSyncEnabled(true);
  await syncResources('alice');
  expect(artifacts.pushArtifactsToCloud).toHaveBeenCalledExactlyOnceWith('a',['offline','edited']);
  artifacts.remote.push({id:'offline',updatedAt:10});
  artifacts.remote[0].updatedAt = 20;
  await syncResources('alice');
  expect(artifacts.pushArtifactsToCloud).toHaveBeenCalledOnce();
});

it('retries a failed artifact upload during the next resource sync', async () => {
  artifacts.items = [{ id:'retry',chatId:'a',updatedAt:10 }];
  artifacts.pushArtifactsToCloud.mockRejectedValueOnce(new TypeError('offline'));
  setAssistantArtifactCloudSyncEnabled(true);
  await syncResources('alice');
  expect(useResourceSync.getState().error).toContain('未能同步');
  await syncResources('alice');
  expect(artifacts.pushArtifactsToCloud).toHaveBeenCalledTimes(2);
  expect(useResourceSync.getState().error).toBe('');
});
