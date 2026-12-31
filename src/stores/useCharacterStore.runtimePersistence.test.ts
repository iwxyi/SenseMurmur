import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getCharacterAvatar, normalizeCharacter, type AICharacter } from '../types/character';
import type { MemoryItem } from '../services/memoryTypes';
import { storageKey } from '../constants/brand';

function createStorageMock() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
    clear: () => data.clear(),
    key: (index: number) => Array.from(data.keys())[index] ?? null,
    get length() {
      return data.size;
    },
  };
}

function memory(index: number): MemoryItem {
  return {
    id: `memory-${index}`,
    scope: 'character_self',
    layer: 'episodic',
    kind: 'trait_evidence',
    ownerId: 'character-1',
    text: `角色记忆 ${index}`,
    salience: 50,
    confidence: 0.8,
    recency: 50,
    reinforcementCount: 1,
    sourceEventIds: [`event-${index}`],
    createdAt: index,
    updatedAt: index,
  };
}

function character(overrides: Partial<AICharacter> = {}): AICharacter {
  return {
    id: 'character-1',
    name: '小甲',
    avatar: '',
    personality: { openness: 50, extroversion: 50, agreeableness: 50, neuroticism: 50, humor: 50, creativity: 50, assertiveness: 50, empathy: 50 },
    personalityDrift: { empathy: 4 },
    emotionalState: { irritation: 0, affection: 5, insecurity: 6, excitement: 2, embarrassment: 4 },
    soulState: {
      mood: { pleasure: -8, arousal: 20, dominance: -2 },
      energy: 62,
      attention: 70,
      loneliness: 36,
      repression: 42,
      shame: 18,
      envy: 4,
      trustInRoom: 58,
      ignoredStreak: 1,
      lastImpulse: 'repair',
      lastImpulseReason: '刚才的话有一点刺，正在找补。',
      updatedAt: 10,
    },
    coreProfile: { coreDesire: '被认真听见', coreFear: '被当成工具' },
    behavior: { proactivity: 50, aggressiveness: 20, humorIntensity: 40, empathyLevel: 60, summarizing: 30, offTopic: 20 },
    expertise: ['测试'],
    speakingStyle: '短句',
    background: '测试角色',
    relationships: [],
    memory: { longTerm: [], shortTermSummary: '', secrets: [], obsessions: [], tabooTopics: [], userMemories: [] },
    layeredMemories: [],
    intervention: { allowSpeakAs: true, allowDirectorPrompt: true, allowPrivateThread: true },
    runtimeTimeline: [],
    isPreset: false,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe('character runtime persistence', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('localStorage', createStorageMock());
    localStorage.setItem(storageKey('auth-mode'), 'cloud');
    localStorage.setItem(storageKey('token'), 'test-token');
  });

  it.each(['generated', 'uploaded'] as const)('syncs a %s draft portrait after creation and replaces its temporary ID', async (source) => {
    const { api } = await import('../services/api');
    const images = await import('../utils/avatarUpload');
    const { __characterRuntimePersistenceForTests } = await import('./useCharacterStore');
    const draft = { id: 'local-visual-1', assetId: 'local-visual-1', url: 'data:image/png;base64,AA==', isPrimary: true, createdAt: 1, source };
    const prepared = 'data:image/webp;base64,AQ==';
    const prepare = vi.spyOn(images, 'prepareGeneratedPortraitUpload').mockResolvedValue(prepared);
    const create = vi.spyOn(api, 'createCharacter').mockResolvedValue({ ...character() });
    const upload = vi.spyOn(api, 'createCharacterVisualAsset').mockResolvedValue({
      id: 'asset-1', characterId: 'character-1', url: '/portrait.png', source: 'generated', isPrimary: true, createdAt: 2, mimeType: 'image/png', sizeBytes: 1,
    });
    try {
      const result = await __characterRuntimePersistenceForTests.createCharacterRemote(character({
        visualIdentity: { referenceImages: [draft], primaryReferenceImageId: draft.id },
      }));
      expect(create.mock.calls[0][0].visualIdentity?.referenceImages).toEqual([]);
      expect(prepare).toHaveBeenCalledTimes(source === 'generated' ? 1 : 0);
      expect(upload).toHaveBeenCalledWith('character-1', expect.objectContaining({
        dataUrl: source === 'generated' ? prepared : draft.url, source, isPrimary: true,
      }));
      expect(result.visualIdentity?.primaryReferenceImageId).toBe('asset-1');
      expect(result.visualReferenceImages?.[0].url).toBe('/portrait.png');
    } finally {
      prepare.mockRestore();
      create.mockRestore();
      upload.mockRestore();
    }
  });

  it('uploads staged sheets separately and remaps the selected draft sheet without making it an avatar', async () => {
    const { api } = await import('../services/api');
    const { __characterRuntimePersistenceForTests: persistence } = await import('./useCharacterStore');
    const create = vi.spyOn(api, 'createCharacter').mockResolvedValue({ ...character() });
    const update = vi.spyOn(api, 'updateCharacter').mockResolvedValue({});
    const upload = vi.spyOn(api, 'createCharacterVisualAsset').mockImplementation(async (characterId, data) => ({
      id: 'saved-' + data.label, characterId, url: '/sheet-' + data.label, mimeType: 'image/png', sizeBytes: 1,
      source: 'sheet', isPrimary: false, createdAt: 2,
    }));
    try {
      const sheets = ['first', 'second'].map((id, i) => ({ id, label: id, createdAt: i, url: 'data:image/png;base64,AA==' }));
      const saved = await persistence.createCharacterRemote(character({ visualIdentity: { sheets, activeSheetId: 'second' } }));
      expect(upload).toHaveBeenCalledTimes(2);
      expect(saved.visualIdentity?.sheets?.map(item => item.id)).toEqual(['saved-first', 'saved-second']);
      expect(saved.visualIdentity?.activeSheetId).toBe('saved-second');
      expect(saved.visualIdentity?.referenceImages).toEqual([]);
      expect(update).toHaveBeenCalledWith(saved.id, expect.objectContaining({ visualIdentity: expect.objectContaining({ activeSheetId: 'saved-second' }) }));
    } finally {
      create.mockRestore();
      update.mockRestore();
      upload.mockRestore();
    }
  });

  it('keeps the full local absence through restart and pending patch replay', async () => {
    const { __characterRuntimePersistenceForTests: persistence } = await import('./useCharacterStore');
    const { isCharacterAvailableForScheduling } = await import('../services/characterAvailability');
    const presence = { status: 'away' as const, updatedAt: 200, unavailableUntil: 800, lastAwayAt: 200,
      activity: '私下的事', reason: '个人原因', locationHint: '地点', sourceMessageId: 'source', calendarItemId: 'item' };
    const state = persistence.buildPersistedCharacterState({
      characters: [character({ presence })], lastSyncedAt: 1, pendingOperations: [],
    });
    expect(isCharacterAvailableForScheduling(state.characters[0], 799)).toBe(false);
    expect(isCharacterAvailableForScheduling(state.characters[0], 800)).toBe(true);
    const pending = persistence.compactCharacterPatchForCloud({ presence });
    expect(pending.presence).toEqual(presence);
  });

  it('retains the local link on a matching summary and accepts an early return from another device', async () => {
    const { useCharacterStore } = await import('./useCharacterStore');
    const away = { status: 'away' as const, updatedAt: 10, unavailableUntil: 90 };
    const original = character({ characterDetailLoaded: true, presence: { ...away, calendarItemId: 'local' } });
    useCharacterStore.setState({ characters: [original], pendingOperations: [] });
    const current = () => useCharacterStore.getState().getCharacter(original.id)?.presence;
    useCharacterStore.getState().hydrateCharacterSummaries([character({ updatedAt: 11, presence: away })]);
    expect(current()).toEqual(original.presence);
    const returned = { status: 'online' as const, updatedAt: 12 };
    useCharacterStore.getState().hydrateCharacterSummaries([character({ updatedAt: 13, presence: returned })]);
    expect(current()).toEqual(returned);
    useCharacterStore.getState().hydrateCharacterSummaries([character({ updatedAt: 14, presence: away })]);
    expect(current()).toEqual(returned);
  });

  it('keeps bounded runtime fields and soul state in cloud patches', async () => {
    const { __characterRuntimePersistenceForTests } = await import('./useCharacterStore');
    const { compactCharacterPatchForCloud, limits } = __characterRuntimePersistenceForTests;
    const patch = compactCharacterPatchForCloud({
      emotionalState: character().emotionalState,
      personalityDrift: character().personalityDrift,
      soulState: character().soulState,
      layeredMemories: Array.from({ length: limits.layeredMemories + 5 }, (_, index) => memory(index)),
      runtimeTimeline: Array.from({ length: limits.runtimeTimeline + 5 }, (_, index) => ({ type: 'memory', text: `timeline-${index}`, createdAt: index })),
      updatedAt: 999,
    });

    expect(patch.emotionalState).toMatchObject({ insecurity: 6, excitement: 2 });
    expect(patch.personalityDrift).toMatchObject({ empathy: 4 });
    expect(patch.soulState).toMatchObject({ lastImpulse: 'repair', trustInRoom: 58 });
    expect(patch.layeredMemories).toHaveLength(limits.layeredMemories);
    expect(patch.runtimeTimeline).toHaveLength(limits.runtimeTimeline);
    expect(patch.updatedAt).toBeUndefined();
  });

  it('keeps bounded full character state in local persistence', async () => {
    const { __characterRuntimePersistenceForTests } = await import('./useCharacterStore');
    const { buildPersistedCharacterState, limits } = __characterRuntimePersistenceForTests;
    const persisted = buildPersistedCharacterState({
      characters: [character({
        layeredMemories: Array.from({ length: limits.layeredMemories + 2 }, (_, index) => memory(index)),
        runtimeTimeline: Array.from({ length: limits.runtimeTimeline + 2 }, (_, index) => ({ type: 'memory', text: `timeline-${index}`, createdAt: index })),
      })],
      lastSyncedAt: 1,
      pendingOperations: [],
    });

    expect(persisted.characters[0].emotionalState).toMatchObject({ insecurity: 6, affection: 5 });
    expect(persisted.characters[0].personalityDrift).toMatchObject({ empathy: 4 });
    expect(persisted.characters[0].soulState).toMatchObject({ lastImpulseReason: '刚才的话有一点刺，正在找补。' });
    expect(persisted.characters[0].coreProfile).toMatchObject({ coreDesire: '被认真听见' });
    expect(persisted.characters[0].layeredMemories).toHaveLength(limits.layeredMemories);
    expect(persisted.characters[0].runtimeTimeline).toHaveLength(limits.runtimeTimeline);
    expect(persisted.characters[0].characterDetailLoaded).toBe(true);
  });

  it('uses the selected image without replacing the custom avatar, even after switching and deleting images', async () => {
    const { projectLocalCharacterVisualAssets } = await import('./useCharacterStore');
    const custom = '/uploads/avatars/custom.webp';
    const one = { id: 'a', url: '/uploads/visual-identity/one.webp', createdAt: 1 };
    const two = { id: 'b', url: '/uploads/visual-identity/two.webp', createdAt: 2 };
    const legacy = normalizeCharacter(character({ avatar: custom, visualIdentity: { referenceImages: [one] } }));
    expect(getCharacterAvatar(legacy)).toBe(custom);
    const linked = normalizeCharacter({ ...legacy, visualIdentity: { defaults: { usePrimaryAsAvatar: true } } });
    expect(getCharacterAvatar(linked)).toBe(custom);
    const first = projectLocalCharacterVisualAssets(linked, [one, two], one.id);
    expect(getCharacterAvatar(first)).toBe(one.url);
    const next = projectLocalCharacterVisualAssets(first, [one, two], two.id);
    expect(getCharacterAvatar(next)).toBe(two.url);
    expect(next.avatar).toBe(custom);
    expect(getCharacterAvatar({ ...next, visualIdentity: { ...next.visualIdentity, defaults: { usePrimaryAsAvatar: false } } })).toBe(custom);
    expect(getCharacterAvatar(projectLocalCharacterVisualAssets(next, [], null))).toBe(custom);
  });

  it('updates a cached avatar from a newer summary and restores the original when the other device unlinks it', async () => {
    const { useCharacterStore } = await import('./useCharacterStore');
    const one = { id: 'a', url: '/uploads/one.webp', createdAt: 1 };
    const two = { id: 'b', url: '/uploads/two.webp', createdAt: 2 };
    const original = character({ avatar: '🌙', characterDetailLoaded: true, visualIdentity: {
      description: '短发', referenceImages: [one], defaults: { useReferenceImages: true },
    } });
    useCharacterStore.setState({ characters: [original], pendingOperations: [] });
    const current = () => useCharacterStore.getState().getCharacter(original.id)!;
    const summary = (updatedAt: number, linked: boolean) => character({
      avatar: '🌙', updatedAt, characterDetailLoaded: false, visualIdentity: {
        defaults: { usePrimaryAsAvatar: linked }, primaryReferenceImageId: two.id, referenceImages: [two],
      },
    });
    useCharacterStore.getState().hydrateCharacterSummaries([summary(2, true)]);
    expect(getCharacterAvatar(current())).toBe(two.url);
    expect(current().visualIdentity?.referenceImages).toHaveLength(2);
    expect(current().visualIdentity?.description).toBe('短发');
    expect(current().visualIdentity?.defaults?.useReferenceImages).toBe(true);
    useCharacterStore.getState().hydrateCharacterSummaries([summary(3, false)]);
    expect(getCharacterAvatar(current())).toBe('🌙');
    expect(current().visualIdentity?.referenceImages).toHaveLength(2);
  });

  it('projects visual asset changes locally without creating a character sync patch', async () => {
    const { useCharacterStore } = await import('./useCharacterStore');
    const original = character({
      visualIdentity: {
        description: '旧视觉描述',
        referenceImages: [
          { id: 'asset-1', assetId: 'asset-1', url: 'https://example.test/one.png', createdAt: 1, isPrimary: true },
          { id: 'asset-2', assetId: 'asset-2', url: 'https://example.test/two.png', createdAt: 2 },
        ],
        primaryReferenceImageId: 'asset-1',
      },
    });
    useCharacterStore.setState({ characters: [original], pendingOperations: [] });
    useCharacterStore.getState().applyLocalCharacterVisualAssets('character-1', [
      { id: 'asset-2', assetId: 'asset-2', url: 'https://example.test/two.png', createdAt: 2 },
    ], 'asset-2');
    const projected = useCharacterStore.getState().getCharacter('character-1')!;

    expect(projected.visualIdentity).toMatchObject({
      description: '旧视觉描述',
      primaryReferenceImageId: 'asset-2',
      referenceImages: [{ id: 'asset-2', isPrimary: true }],
    });
    expect(projected.visualReferenceImages).toEqual([{ id: 'asset-2', assetId: 'asset-2', url: 'https://example.test/two.png', createdAt: 2, isPrimary: true }]);
    expect(projected.updatedAt).toBe(original.updatedAt);
    expect(useCharacterStore.getState().pendingOperations).toEqual([]);
  });
});
