import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { storageKey } from '../constants/brand';

function createStorageMock() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
    clear: () => { data.clear(); },
    key: (index: number) => Array.from(data.keys())[index] ?? null,
    get length() { return data.size; },
  };
}

const apiMocks = vi.hoisted(() => ({
  getSyncChanges: vi.fn(),
  getSettings: vi.fn(),
  updateSettings: vi.fn(),
}));

vi.mock('../services/api', async () => {
  const actual = await vi.importActual<typeof import('../services/api')>('../services/api');
  return {
    ...actual,
    api: {
      ...actual.api,
      getSyncChanges: apiMocks.getSyncChanges,
      getSettings: apiMocks.getSettings,
      updateSettings: apiMocks.updateSettings,
    },
  };
});

describe('useSettingsStore', () => {
  beforeEach(() => {
    vi.resetModules();
    const storage = createStorageMock();
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('window', { localStorage: storage, addEventListener: vi.fn(), removeEventListener: vi.fn() });
    localStorage.setItem(storageKey('token'), 'token');
    localStorage.setItem(storageKey('auth-mode'), 'cloud');
    apiMocks.getSyncChanges.mockReset();
    apiMocks.getSettings.mockReset();
    apiMocks.updateSettings.mockReset().mockResolvedValue({});
  });

  afterEach(async () => {
    const { stopWorkspace } = await import('../services/workspaceLifecycle');
    stopWorkspace();
    vi.unstubAllGlobals();
  });

  it('does not rewrite local settings when the remote scope is not modified', async () => {
    apiMocks.getSyncChanges.mockResolvedValueOnce({
      status: 'not_modified',
      scope: 'settings.account',
      cursor: 'settings.account:rev-1',
      revision: 'rev-1',
      changes: [],
    });
    const { useSettingsStore } = await import('./useSettingsStore');
    useSettingsStore.setState({
      _loaded: true,
      lastSyncedAt: 1,
      syncStatus: 'idle',
      syncError: null,
      themeColor: '#315A9C',
    });
    let writes = 0;
    const unsubscribe = useSettingsStore.subscribe(() => {
      writes += 1;
    });

    await useSettingsStore.getState().loadSettings();

    unsubscribe();
    expect(writes).toBe(0);
    expect(apiMocks.getSyncChanges).toHaveBeenCalledWith({
      scope: 'settings.account',
      since: null,
    });
    expect(apiMocks.getSettings).not.toHaveBeenCalled();
  });

  it('persists custom and disabled reply preferences without restoring the default on rehydration', async () => {
    const { useSettingsStore, buildSettingsPayload } = await import('./useSettingsStore');
    const storageName = useSettingsStore.persist.getOptions().name!;
    for (const mode of ['custom', 'off'] as const) {
      useSettingsStore.getState().setChatReplyPreferences({ mode, text: '' });
      const persisted = useSettingsStore.persist.getOptions().storage?.getItem(storageName);
      useSettingsStore.setState({ chatReplyPreferences: { mode: 'default', text: '' } });
      const stored = await persisted;
      expect(stored?.state.chatReplyPreferences).toEqual({ mode, text: '' });
      if (stored) await useSettingsStore.persist.getOptions().storage?.setItem(storageName, stored);
      await useSettingsStore.persist.rehydrate();
      expect(useSettingsStore.getState().chatReplyPreferences).toEqual({ mode, text: '' });
      const payload = buildSettingsPayload(useSettingsStore.getState());
      expect(payload.chatReplyPreferences).toEqual({ mode, text: '' });
    }
  });

  it('updates subscribed display fields across tabs without persisting or syncing again', async () => {
    const page = new EventTarget();
    vi.stubGlobal('window', Object.assign(page, { localStorage }));
    const { useSettingsStore } = await import('./useSettingsStore');
    const { getSettingsStorageKey } = await import('./settingsStorage');
    const { CLIENT_STORE_SCHEMA_VERSION: version } = await import('./storeMigrations');
    const key = getSettingsStorageKey();
    const initial = useSettingsStore.getState();
    const notify = vi.fn();
    const unsubscribe = useSettingsStore.subscribe(notify);
    const newValue = JSON.stringify({ version, state: {
      theme: 'dark', chatAppearance: { ...initial.chatAppearance, iconPack: 'phosphor' },
      compactBubbleMode: true, compactPrivateBubbleMode: true, hidePrivateChatIdentity: false,
      enableStreamingDisplayAnimation: false, showVoiceTranscript: true, enableChatStickers: false,
      settingsDirty: true, developerMode: true, aiProfiles: [],
    } });
    const send = (storageKey: string) => page.dispatchEvent(Object.assign(new Event('storage'), { key: storageKey, newValue }));
    send(key); // A queued event whose value is no longer current.
    localStorage.setItem(key, newValue);
    send(key + '-other');
    expect(notify).not.toHaveBeenCalled();
    const writes = vi.spyOn(localStorage, 'setItem');
    send(key);
    send(key);
    expect(notify).toHaveBeenCalledTimes(1);
    const current = useSettingsStore.getState();
    expect(current).toMatchObject({
      theme: 'dark', chatAppearance: { iconPack: 'phosphor' },
      compactBubbleMode: true, compactPrivateBubbleMode: true, hidePrivateChatIdentity: false,
      enableStreamingDisplayAnimation: false, showVoiceTranscript: true, enableChatStickers: false,
      settingsDirty: initial.settingsDirty, developerMode: initial.developerMode,
    });
    expect(current.aiProfiles).toBe(initial.aiProfiles);
    expect(current.artifactAppearance).toBe(initial.artifactAppearance);
    expect(writes).not.toHaveBeenCalled();
    expect(apiMocks.updateSettings).not.toHaveBeenCalled();
    unsubscribe();
    writes.mockRestore();
  });

  it('merges a second tab’s chat display changes into a pending save without a second request', async () => {
    const page = new EventTarget();
    vi.stubGlobal('window', Object.assign(page, { localStorage }));
    const { useSettingsStore } = await import('./useSettingsStore');
    const { getSettingsStorageKey } = await import('./settingsStorage');
    const key = getSettingsStorageKey();
    vi.useFakeTimers();
    try {
      useSettingsStore.getState().setTheme('dark');
      const snapshot = JSON.parse(localStorage.getItem(key)!);
      snapshot.state.compactBubbleMode = true;
      const newValue = JSON.stringify(snapshot);
      localStorage.setItem(key, newValue);
      page.dispatchEvent(Object.assign(new Event('storage'), { key, newValue }));
      await vi.advanceTimersByTimeAsync(600);
      expect(apiMocks.updateSettings).toHaveBeenCalledTimes(1);
      expect(apiMocks.updateSettings).toHaveBeenCalledWith(expect.objectContaining({
        theme: 'dark', compactBubbleMode: true,
      }));
    } finally {
      vi.useRealTimers();
    }
  });

  it('defaults to Lucide and syncs the selected icon pack with account appearance', async () => {
    const { useSettingsStore } = await import('./useSettingsStore');
    expect(useSettingsStore.getState().chatAppearance.iconPack).toBe('lucide');
    apiMocks.getSyncChanges.mockResolvedValue({ status: 'modified', changes: [] });
    apiMocks.getSettings.mockResolvedValue({ chatAppearance: { iconPack: 'phosphor', voiceWaveformStyle: 'orbit' } });
    useSettingsStore.setState({ _loaded: false, settingsDirty: false });
    await useSettingsStore.getState().loadSettings();
    expect(useSettingsStore.getState().chatAppearance.iconPack).toBe('phosphor');
    useSettingsStore.getState().setChatAppearance({ iconPack: 'lucide' });
    await useSettingsStore.getState().loadSettings();
    expect(apiMocks.updateSettings).toHaveBeenCalledWith(expect.objectContaining({
      chatAppearance: expect.objectContaining({ iconPack: 'lucide', voiceWaveformStyle: 'orbit' }),
    }));
  });

  it('defaults to the home workbench and syncs its visibility with account appearance', async () => {
    const { useSettingsStore } = await import('./useSettingsStore');
    expect(useSettingsStore.getState().chatAppearance.showHomeWorkbench).toBe(true);
    apiMocks.getSyncChanges.mockResolvedValue({ status: 'modified', changes: [] });
    apiMocks.getSettings.mockResolvedValue({ chatAppearance: { showHomeWorkbench: false, voiceWaveformStyle: 'orbit' } });
    useSettingsStore.setState({ _loaded: false, settingsDirty: false });
    await useSettingsStore.getState().loadSettings();
    expect(useSettingsStore.getState().chatAppearance.showHomeWorkbench).toBe(false);
    useSettingsStore.getState().setChatAppearance({ showHomeWorkbench: true });
    await useSettingsStore.getState().loadSettings();
    expect(apiMocks.updateSettings).toHaveBeenCalledWith(expect.objectContaining({
      chatAppearance: expect.objectContaining({ showHomeWorkbench: true, voiceWaveformStyle: 'orbit' }),
    }));
  });

  it('loads chat preferences from the cloud', async () => {
    apiMocks.getSyncChanges.mockResolvedValueOnce({ status: 'modified', changes: [] });
    apiMocks.getSettings.mockResolvedValueOnce({
      chatReplyPreferences: { mode: 'custom', text: '语气克制，保留细节。' },
    });
    const { useSettingsStore } = await import('./useSettingsStore');
    useSettingsStore.setState({ _loaded: false, settingsDirty: false });
    await useSettingsStore.getState().loadSettings();
    expect(useSettingsStore.getState().chatReplyPreferences).toEqual({ mode: 'custom', text: '语气克制，保留细节。' });
  });

  it('saves the selected send animation before loading the cloud settings again', async () => {
    const { useSettingsStore } = await import('./useSettingsStore');
    apiMocks.getSyncChanges.mockResolvedValue({ status: 'modified', changes: [] });
    apiMocks.getSettings.mockResolvedValue({ chatAppearance: { sendAnimation: 'jelly' } });

    useSettingsStore.getState().setChatAppearance({ sendAnimation: 'glow' });
    expect(useSettingsStore.getState().settingsDirty).toBe(true);
    await useSettingsStore.getState().loadSettings();

    expect(useSettingsStore.getState().chatAppearance.sendAnimation).toBe('glow');
    expect(apiMocks.getSettings).not.toHaveBeenCalled();
    expect(apiMocks.updateSettings).toHaveBeenCalledWith(expect.objectContaining({
      chatAppearance: expect.objectContaining({ sendAnimation: 'glow' }),
    }));
  });

  it('ignores a cloud read started before a send animation edit even after that edit is saved', async () => {
    const { useSettingsStore } = await import('./useSettingsStore');
    const remote = Promise.withResolvers<{ chatAppearance: { sendAnimation: 'jelly' } }>();
    apiMocks.getSyncChanges.mockResolvedValue({ status: 'modified', changes: [] });
    apiMocks.getSettings.mockReturnValue(remote.promise);

    const loading = useSettingsStore.getState().loadSettings();
    await vi.waitFor(() => expect(apiMocks.getSettings).toHaveBeenCalled());
    useSettingsStore.getState().setChatAppearance({ sendAnimation: 'paper' });
    await useSettingsStore.getState().syncCurrentSettingsToServer();
    remote.resolve({ chatAppearance: { sendAnimation: 'jelly' } });
    await loading;

    expect(useSettingsStore.getState().chatAppearance.sendAnimation).toBe('paper');
  });

  it.each(['legacy', 'synced'])('keeps proactive care off for calls and text with a %s cloud snapshot', async (source) => {
    const { useSettingsStore, buildSettingsPayload } = await import('./useSettingsStore');
    const { getCompanionshipRuntimeConfig } = await import('../services/companionshipRuntimeConfig');
    const defaults = useSettingsStore.getState().companionship;
    if (source === 'legacy') {
      useSettingsStore.setState({ companionship: { ...defaults, enableProactiveCare: false } });
    }
    apiMocks.getSyncChanges.mockResolvedValueOnce({
      status: 'modified',
      changes: [{ entity: 'settings_account', op: 'upsert',
        patch: source === 'legacy' ? {} : { companionship: { enableProactiveCare: false } } }],
    });
    await useSettingsStore.getState().loadSettings();
    const saved = buildSettingsPayload(useSettingsStore.getState()).companionship;
    expect(saved).toEqual({ ...defaults, enableProactiveCare: false });
    expect(getCompanionshipRuntimeConfig()).toEqual(saved);
  });

  it('uses the latest animation from a batch of cloud settings changes', async () => {
    const { useSettingsStore } = await import('./useSettingsStore');
    apiMocks.getSyncChanges.mockResolvedValue({
      status: 'modified',
      changes: ['jelly', 'ink'].map((sendAnimation) => ({
        entity: 'settings_account', op: 'upsert', patch: { chatAppearance: { sendAnimation } },
      })),
    });
    await useSettingsStore.getState().loadSettings();
    expect(useSettingsStore.getState().chatAppearance.sendAnimation).toBe('ink');
  });

  it('writes rapid animation changes in order and keeps the latest choice dirty until its own save finishes', async () => {
    const { useSettingsStore } = await import('./useSettingsStore');
    const first = Promise.withResolvers<Record<string, unknown>>();
    const second = Promise.withResolvers<Record<string, unknown>>();
    apiMocks.updateSettings.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    useSettingsStore.getState().setChatAppearance({ sendAnimation: 'ink' });
    const firstSave = useSettingsStore.getState().syncCurrentSettingsToServer();
    await vi.waitFor(() => expect(apiMocks.updateSettings).toHaveBeenCalledTimes(1));
    useSettingsStore.getState().setChatAppearance({ sendAnimation: 'glow' });
    const secondSave = useSettingsStore.getState().syncCurrentSettingsToServer();
    await Promise.resolve();
    expect(apiMocks.updateSettings).toHaveBeenCalledTimes(1);

    first.resolve({});
    await firstSave;
    await vi.waitFor(() => expect(apiMocks.updateSettings).toHaveBeenCalledTimes(2));
    expect(useSettingsStore.getState().settingsDirty).toBe(true);
    expect(apiMocks.updateSettings).toHaveBeenLastCalledWith(expect.objectContaining({
      chatAppearance: expect.objectContaining({ sendAnimation: 'glow' }),
    }));
    second.resolve({});
    await secondSave;
    expect(useSettingsStore.getState().settingsDirty).toBe(false);
  });

  it('dispatches the newly saved preset on the next send', async () => {
    const { useSettingsStore } = await import('./useSettingsStore');
    const { createOutgoingMessageMotion } = await import('../components/chat/outgoingMessageMotion');
    const animate = vi.fn(() => ({ cancel: vi.fn() }));
    const bubble = { animate } as unknown as HTMLElement;

    for (const animation of ['jelly', 'ink', 'paper', 'glow', 'off'] as const) {
      useSettingsStore.getState().setChatAppearance({ sendAnimation: animation });
      await useSettingsStore.getState().loadSettings();
      animate.mockClear();
      createOutgoingMessageMotion('same-chat-message', {
        top: 580,
        time: performance.now(),
        animation: useSettingsStore.getState().chatAppearance.sendAnimation,
        wasAtTail: true,
      }).play(bubble);
      if (animation === 'off') {
        expect(animate).not.toHaveBeenCalled();
      } else {
        const expectedId = animation === 'jelly' ? 'jelly-send-reduced' : `${animation}-send-arrival`;
        expect(animate).toHaveBeenCalledWith(expect.any(Array), expect.objectContaining({ id: expectedId }));
      }
    }
  });

  it('keeps Off when another tab writes an old settings snapshot and the page rehydrates', async () => {
    const { useSettingsStore, getChatSendAnimation } = await import('./useSettingsStore');
    const storageName = useSettingsStore.persist.getOptions().name!;
    const storage = useSettingsStore.persist.getOptions().storage!;
    useSettingsStore.getState().setChatAppearance({ sendAnimation: 'jelly' });
    const staleTab = (await storage.getItem(storageName))!;
    useSettingsStore.getState().setChatAppearance({ sendAnimation: 'off' });

    await storage.setItem(storageName, staleTab);
    await useSettingsStore.persist.rehydrate();
    expect(useSettingsStore.getState().chatAppearance.sendAnimation).toBe('off');
    expect(getChatSendAnimation()).toBe('off');
    await useSettingsStore.getState().syncCurrentSettingsToServer();
    expect(apiMocks.updateSettings).toHaveBeenLastCalledWith(expect.objectContaining({
      chatAppearance: expect.objectContaining({ sendAnimation: 'off' }),
    }));
  });

  it('keeps the local choice against old cloud data and accepts a newer explicit choice', async () => {
    const { useSettingsStore, getChatSendAnimation } = await import('./useSettingsStore');
    useSettingsStore.getState().setChatAppearance({ sendAnimation: 'off' });
    const { sendAnimationUpdatedAt } = useSettingsStore.getState().chatAppearance;
    await useSettingsStore.getState().syncCurrentSettingsToServer();
    apiMocks.getSyncChanges.mockResolvedValue({ status: 'modified', changes: [] });
    apiMocks.getSettings
      .mockResolvedValueOnce({ chatAppearance: { sendAnimation: 'jelly' } })
      .mockResolvedValueOnce({ chatAppearance: { sendAnimation: 'lift', sendAnimationUpdatedAt: sendAnimationUpdatedAt! + 1 } });
    await useSettingsStore.getState().refreshSettingsFromCloud();
    expect(getChatSendAnimation()).toBe('off');
    await useSettingsStore.getState().refreshSettingsFromCloud();
    expect(getChatSendAnimation()).toBe('lift');
  });

  it('clears the video test result after changing the endpoint or credentials', async () => {
    const { useSettingsStore } = await import('./useSettingsStore');
    const { addAIProfile, updateAIProfile } = useSettingsStore.getState();
    addAIProfile();
    const id = useSettingsStore.getState().aiProfiles.at(-1)!.id;
    const read = () => useSettingsStore.getState().aiProfiles.find(item => item.id === id);
    updateAIProfile(id, { type: 'videoUnderstanding', provider: 'google', model: 'gemini-2.5-flash' });
    updateAIProfile(id, { videoInputVerified: true });
    updateAIProfile(id, { name: '视频' });
    expect(read()?.videoInputVerified).toBe(true);
    updateAIProfile(id, { apiKey: 'changed' });
    expect(read()?.videoInputVerified).toBeFalsy();
    updateAIProfile(id, { videoInputVerified: true });
    updateAIProfile(id, { baseUrl: 'https://example.test' });
    expect(read()?.videoInputVerified).toBeFalsy();
  });

  it('keeps a newly configured video profile when a stale cloud read arrives before saving', async () => {
    const { useSettingsStore } = await import('./useSettingsStore');
    const oldProfiles = useSettingsStore.getState().aiProfiles;
    useSettingsStore.getState().addAIProfile();
    const added = useSettingsStore.getState().aiProfiles.at(-1)!;
    useSettingsStore.getState().updateAIProfile(added.id, {
      type: 'video', provider: 'official-ace', baseUrl: '/api/ai', model: 'doubao-seedance-2-0-fast-260128',
    });
    expect(useSettingsStore.getState().settingsDirty).toBe(true);
    apiMocks.getSyncChanges.mockResolvedValueOnce({ status: 'modified', changes: [] });
    apiMocks.getSettings.mockResolvedValueOnce({ aiProfiles: oldProfiles });
    await useSettingsStore.getState().loadSettings();
    expect(useSettingsStore.getState().aiProfiles.find((profile) => profile.id === added.id)).toMatchObject({
      type: 'video', model: 'doubao-seedance-2-0-fast-260128',
    });
    expect(apiMocks.updateSettings).toHaveBeenCalledWith(expect.objectContaining({
      aiProfiles: expect.arrayContaining([expect.objectContaining({ id: added.id, type: 'video' })]),
    }));
    const storageName = useSettingsStore.persist.getOptions().name!;
    const persisted = await useSettingsStore.persist.getOptions().storage?.getItem(storageName);
    expect(persisted?.state.aiProfiles?.find((profile) => profile.id === added.id)?.type).toBe('video');
  });

  it('resumes a pending video profile save after rehydration before reading older cloud settings', async () => {
    const { useSettingsStore } = await import('./useSettingsStore');
    useSettingsStore.getState().addAIProfile();
    const added = useSettingsStore.getState().aiProfiles.at(-1)!;
    useSettingsStore.getState().updateAIProfile(added.id, {
      type: 'video', provider: 'official-ace', baseUrl: '/api/ai', model: 'MiniMax-H3',
    });
    const storageName = useSettingsStore.persist.getOptions().name!;
    const persisted = await useSettingsStore.persist.getOptions().storage?.getItem(storageName);
    if (persisted) await useSettingsStore.persist.getOptions().storage?.setItem(storageName, persisted);
    await useSettingsStore.persist.rehydrate();
    expect(useSettingsStore.getState().settingsDirty).toBe(true);
    await useSettingsStore.getState().loadSettings();
    expect(apiMocks.getSettings).not.toHaveBeenCalled();
    expect(apiMocks.updateSettings).toHaveBeenCalledWith(expect.objectContaining({
      aiProfiles: expect.arrayContaining([expect.objectContaining({ id: added.id, type: 'video', model: 'MiniMax-H3' })]),
    }));
    expect(useSettingsStore.getState().settingsDirty).toBe(false);
  });
});
