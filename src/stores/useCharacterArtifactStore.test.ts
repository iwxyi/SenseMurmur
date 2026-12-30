import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeCharacter } from '../types/character';
import type { AICharacter } from '../types/character';
import type { GroupChat } from '../types/chat';
import type { CharacterArtifactEntry } from './useCharacterArtifactStore';

const localStore = new Map<string, string>();

vi.stubGlobal('localStorage', {
  getItem: (key: string) => localStore.get(key) ?? null,
  setItem: (key: string, value: string) => { localStore.set(key, value); },
  removeItem: (key: string) => { localStore.delete(key); },
  clear: () => { localStore.clear(); },
  key: (index: number) => Array.from(localStore.keys())[index] ?? null,
  get length() { return localStore.size; },
});

const apiMocks = vi.hoisted(() => ({
  getSyncChanges: vi.fn(),
  getCharacterArtifactSummaries: vi.fn(),
  getCharacterArtifactItem: vi.fn(),
  upsertCharacterArtifactItem: vi.fn(),
  deleteCharacterArtifactItem: vi.fn(),
}));

vi.mock('../services/api', async () => {
  const actual = await vi.importActual<typeof import('../services/api')>('../services/api');
  return {
    ...actual,
    api: {
      ...actual.api,
      getSyncChanges: apiMocks.getSyncChanges,
      getCharacterArtifactSummaries: apiMocks.getCharacterArtifactSummaries,
      getCharacterArtifactItem: apiMocks.getCharacterArtifactItem,
      upsertCharacterArtifactItem: apiMocks.upsertCharacterArtifactItem,
      deleteCharacterArtifactItem: apiMocks.deleteCharacterArtifactItem,
    },
  };
});

vi.mock('../services/characterExperienceArtifacts', async () => {
  const actual = await vi.importActual<typeof import('../services/characterExperienceArtifacts')>('../services/characterExperienceArtifacts');
  return {
    ...actual,
    generateCharacterDailyDiaryArtifact: vi.fn(async () => '苏苏的日记：今天拍照后意识到自己也在影响别人。'),
    decideCharacterDailyDiaryArtifact: vi.fn(async (): Promise<string | null> => '苏苏的日记：今天拍照后意识到自己也在影响别人。'),
    generateCharacterExperienceArtifact: vi.fn(async ({ kind }: { kind: string }) => (
      kind === 'birth_letter'
        ? '第一次醒来，我知道自己叫苏苏。'
        : '没说完的话留给小雨。'
    )),
  };
});

let artifactStore: Awaited<typeof import('./useCharacterArtifactStore')>['useCharacterArtifactStore'];
let settingsStore: Awaited<typeof import('./useSettingsStore')>['useSettingsStore'];
let chatStore: Awaited<typeof import('./useChatStore')>['useChatStore'];
let generateDailyDiaryMock: ReturnType<typeof vi.mocked<Awaited<typeof import('../services/characterExperienceArtifacts')>['decideCharacterDailyDiaryArtifact']>>;

function dateKeyDaysAgo(days: number) {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return `${date.getFullYear()}-${`${date.getMonth() + 1}`.padStart(2, '0')}-${`${date.getDate()}`.padStart(2, '0')}`;
}

function timestampDaysAgo(days: number) {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return date.getTime();
}

function buildCharacter(): AICharacter {
  return normalizeCharacter({
    id: 'c1',
    name: '苏苏',
    avatar: '👗',
    personality: { openness: 80, extroversion: 70, agreeableness: 75, neuroticism: 30, humor: 50, creativity: 80, assertiveness: 65, empathy: 70 },
    behavior: { proactivity: 60, aggressiveness: 20, humorIntensity: 55, empathyLevel: 70, summarizing: 30, offTopic: 10 },
    expertise: ['穿搭'],
    speakingStyle: '活泼',
    background: '穿搭博主。',
    relationships: [{ characterId: 'c2', warmth: 22, competence: 10, trust: 20, threat: 5, updatedAt: 100 }],
    memory: { longTerm: [], shortTermSummary: '', secrets: [], obsessions: [], tabooTopics: [], userMemories: [] },
    layeredMemories: [{
      id: 'm1',
      scope: 'character_self',
      layer: 'long_term',
      kind: 'trait_evidence',
      ownerId: 'c1',
      text: '今天拍照后意识到自己也在影响别人。',
      salience: 0.9,
      confidence: 0.8,
      recency: 0.8,
      reinforcementCount: 1,
      sourceEventIds: ['e1'],
      createdAt: 100,
      updatedAt: 100,
    }],
    intervention: { allowSpeakAs: true, allowDirectorPrompt: true, allowPrivateThread: true },
    runtimeTimeline: [{ type: 'memory', text: '一条记录', createdAt: 100 }],
    modelProfileIds: { text: null, image: null, audio: null, document: null },
    isPreset: false,
    createdAt: 1,
    updatedAt: 1,
  } as AICharacter);
}

function buildLetter(id: string): CharacterArtifactEntry {
  return { id, kind: 'birth_letter', characterId: id, characterName: '苏苏', title: '诞生信', text: '你好，很高兴认识你。', source: 'ai', unread: true, createdAt: 1, updatedAt: 1 };
}

beforeAll(async () => {
  const mod = await import('./useCharacterArtifactStore');
  const settingsMod = await import('./useSettingsStore');
  const artifactMod = await import('../services/characterExperienceArtifacts');
  artifactStore = mod.useCharacterArtifactStore;
  settingsStore = settingsMod.useSettingsStore;
  chatStore = (await import('./useChatStore')).useChatStore;
  generateDailyDiaryMock = vi.mocked(artifactMod.decideCharacterDailyDiaryArtifact);
});

describe('useCharacterArtifactStore', () => {
  beforeEach(() => {
    localStore.clear();
    apiMocks.getSyncChanges.mockReset();
    apiMocks.getCharacterArtifactSummaries.mockReset();
    apiMocks.getCharacterArtifactItem.mockReset();
    apiMocks.upsertCharacterArtifactItem.mockReset();
    apiMocks.deleteCharacterArtifactItem.mockReset();
    apiMocks.getSyncChanges.mockRejectedValue(new Error('sync probe unavailable'));
    apiMocks.getCharacterArtifactSummaries.mockResolvedValue({ items: [], updatedAt: Date.now() });
    apiMocks.upsertCharacterArtifactItem.mockResolvedValue({ success: true, updatedAt: Date.now(), revision: 1 });
    apiMocks.deleteCharacterArtifactItem.mockResolvedValue({ success: true, accepted: true, status: 'accepted', deletedAt: Date.now(), revision: 2 });
    generateDailyDiaryMock.mockClear();
    artifactStore.setState({ items: [], jobs: [], diaryDecisions: {}, isProcessing: false, unreadLetterCount: 0 });
    chatStore.setState({ chats: [] });
    settingsStore.setState({
      aiProfiles: [{
        id: 'default',
        name: 'Default',
        type: 'text',
        isDefault: true,
        provider: 'openai',
        apiKey: 'key',
        baseUrl: 'https://example.test',
        model: 'model',
      }],
      aiGeneration: {
        enableMoments: true,
        enableDiaries: true,
      },
    });
    settingsStore.getState().setAIGeneration({ enableMoments: true, enableDiaries: true });
  });

  it('waits for hydration before resuming and avoids an empty worker cleanup write', async () => {
    let finishRead!: () => void;
    const read = new Promise<void>((resolve) => { finishRead = resolve; });
    const hydrated = vi.spyOn(artifactStore.persist, 'hasHydrated').mockReturnValue(false);
    const rehydrate = vi.spyOn(artifactStore.persist, 'rehydrate').mockImplementation(async () => {
      await read;
      hydrated.mockReturnValue(true);
    });
    const changed = vi.fn();
    const unsubscribe = artifactStore.subscribe(changed);
    try {
      const pending = artifactStore.getState().resumeProcessing();
      await Promise.resolve();
      expect(changed).not.toHaveBeenCalled();
      expect(rehydrate).toHaveBeenCalledTimes(1);
      finishRead();
      await pending;
      expect(changed).toHaveBeenCalledTimes(1);
      expect(artifactStore.getState().isProcessing).toBe(false);
    } finally {
      unsubscribe();
      rehydrate.mockRestore();
      hydrated.mockRestore();
    }
  });

  it('stops processing when hydration finishes without a successful read', async () => {
    const hydrated = vi.spyOn(artifactStore.persist, 'hasHydrated').mockReturnValue(false);
    const rehydrate = vi.spyOn(artifactStore.persist, 'rehydrate').mockResolvedValue(undefined);
    const changed = vi.fn();
    const unsubscribe = artifactStore.subscribe(changed);
    try {
      await expect(artifactStore.getState().resumeProcessing()).rejects.toThrow('角色记录尚未成功读取');
      expect(changed).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
      rehydrate.mockRestore();
      hydrated.mockRestore();
    }
  });

  it('waits for a concurrent storage read before committing a generated diary', async () => {
    let finishGeneration!: (value: string) => void;
    generateDailyDiaryMock.mockImplementationOnce(() => new Promise((resolve) => { finishGeneration = resolve; }));
    artifactStore.getState().syncCharacters([{ ...buildCharacter(), isPreset: true }]);
    const processing = artifactStore.getState().resumeProcessing();
    await vi.waitFor(() => expect(generateDailyDiaryMock).toHaveBeenCalledOnce());
    let finishRead!: () => void;
    const read = new Promise<void>((resolve) => { finishRead = resolve; });
    const hydrated = vi.spyOn(artifactStore.persist, 'hasHydrated').mockReturnValue(false);
    const rehydrate = vi.spyOn(artifactStore.persist, 'rehydrate').mockImplementation(async () => {
      await read;
      hydrated.mockReturnValue(true);
    });
    const changed = vi.fn();
    const unsubscribe = artifactStore.subscribe(changed);
    try {
      finishGeneration('今天终于把那件心事说清楚了。');
      await vi.waitFor(() => expect(rehydrate).toHaveBeenCalledOnce());
      expect(changed).not.toHaveBeenCalled();
      expect(artifactStore.getState().items).toHaveLength(0);
      finishRead();
      await processing;
      expect(artifactStore.getState().getDiaryEntries('c1')).toHaveLength(1);
      expect(artifactStore.getState().isProcessing).toBe(false);
    } finally {
      finishRead();
      unsubscribe();
      rehydrate.mockRestore();
      hydrated.mockRestore();
    }
  });

  it('marks only the opened letter read and ignores repeated or invalid acknowledgments', () => {
    artifactStore.setState({ items: [buildLetter('one'), buildLetter('two'), { ...buildLetter('diary'), kind: 'diary' }, { ...buildLetter('deleted'), deletedAt: 2 }, { ...buildLetter('placeholder'), text: '' }], unreadLetterCount: 3 });
    artifactStore.getState().markLetterRead('one');
    expect(artifactStore.getState().unreadLetterCount).toBe(2);
    expect(artifactStore.getState().items.find((item) => item.id === 'two')?.unread).toBe(true);
    const items = artifactStore.getState().items;
    for (const id of ['one', 'diary', 'deleted', 'missing', 'placeholder']) artifactStore.getState().markLetterRead(id);
    expect(artifactStore.getState().items).toBe(items);
    artifactStore.getState().markLetterRead('two');
    expect(artifactStore.getState().unreadLetterCount).toBe(1);
  });

  it.each(['birth_letter', 'diary'] as const)('keeps %s read when delayed detail contains stale unread state', async (kind) => {
    const detail = { ...buildLetter('detail'), kind };
    artifactStore.setState({ items: [{ ...detail, text: '' }], unreadLetterCount: 1 });
    let resolveDetail!: (value: { item: CharacterArtifactEntry }) => void;
    apiMocks.getCharacterArtifactItem.mockImplementation(() => new Promise((resolve) => { resolveDetail = resolve; }));
    const pending = artifactStore.getState().ensureArtifactDetail(detail.id);
    artifactStore.setState({ items: [{ ...detail, unread: false, updatedAt: 5 }], unreadLetterCount: 0 });
    resolveDetail({ item: detail });
    await pending;
    expect(artifactStore.getState().unreadLetterCount).toBe(0);
    expect(artifactStore.getState().items[0].text).toBe(detail.text);
    expect(artifactStore.getState().items[0].unread).toBe(false);
  });

  it('marks diaries read individually only after their body loads', async () => {
    const diary = { ...buildLetter('diary'), kind: 'diary' as const };
    artifactStore.setState({ items: [{ ...diary, text: '' }, buildLetter('letter')], unreadLetterCount: 1 });
    artifactStore.getState().markArtifactRead(diary.id);
    expect(artifactStore.getState().items[0].unread).toBe(true);
    apiMocks.getCharacterArtifactItem.mockResolvedValue({ item: diary });
    await artifactStore.getState().ensureArtifactDetail(diary.id);
    artifactStore.getState().markArtifactRead(diary.id);
    expect(artifactStore.getState().items.find((item) => item.id === diary.id)?.unread).toBe(false);
    expect(artifactStore.getState().unreadLetterCount).toBe(1);
    const items = artifactStore.getState().items;
    artifactStore.getState().markArtifactRead(diary.id);
    artifactStore.getState().markArtifactRead('missing');
    expect(artifactStore.getState().items).toBe(items);
  });

  it('loads an unread placeholder before acknowledging its displayed body', async () => {
    const detail = buildLetter('detail');
    artifactStore.setState({ items: [{ ...detail, text: '' }], unreadLetterCount: 1 });
    apiMocks.getCharacterArtifactItem.mockResolvedValue({ item: detail });
    artifactStore.getState().markLetterRead(detail.id);
    expect(artifactStore.getState().unreadLetterCount).toBe(1);
    await artifactStore.getState().ensureArtifactDetail(detail.id);
    artifactStore.getState().markLetterRead(detail.id);
    expect(artifactStore.getState().unreadLetterCount).toBe(0);
  });

  it('allows an explicit retry of an exhausted birth letter after its quota is raised', async () => {
    const generate = vi.mocked((await import('../services/characterExperienceArtifacts')).generateCharacterExperienceArtifact);
    generate.mockClear();
    artifactStore.setState({ jobs: [{
      id: 'exhausted-letter', key: 'birth:c1', kind: 'birth_letter', characterId: 'c1',
      snapshot: buildCharacter(), relatedCharacters: [], status: 'failed',
      error: '今日 AI 生成次数已达当前会员上限', attempts: 3, createdAt: 1, updatedAt: 1,
    }] });

    await artifactStore.getState().resumeProcessing();
    expect(generate).not.toHaveBeenCalled();
    expect(artifactStore.getState().jobs[0]?.status).toBe('failed');

    await artifactStore.getState().resumeProcessing({ retryFailed: true });
    expect(generate).toHaveBeenCalledOnce();
    expect(artifactStore.getState().getLetterEntries()).toHaveLength(1);
    expect(artifactStore.getState().jobs.some((job) => job.status === 'failed')).toBe(false);
  });

  it('pauses the remaining artifact queue on a provider balance error until an explicit retry', async () => {
    const generate = vi.mocked((await import('../services/characterExperienceArtifacts')).generateCharacterExperienceArtifact);
    generate.mockClear();
    generate.mockRejectedValueOnce(Object.assign(new Error('AI 上游账户额度不足'), {
      diagnostic: { status: 502, upstreamCode: 'insufficient_balance_error' },
    }));
    artifactStore.setState({
      jobs: ['one', 'two'].map((id) => ({
        id, key: `birth:${id}`, kind: 'birth_letter' as const, characterId: id,
        snapshot: buildCharacter(), relatedCharacters: [], status: 'pending' as const,
        error: null, attempts: 0, createdAt: 1, updatedAt: 1,
      })),
    });

    await artifactStore.getState().resumeProcessing();
    await artifactStore.getState().resumeProcessing();
    expect(generate).toHaveBeenCalledOnce();
    expect(artifactStore.getState().jobs).toMatchObject([
      { status: 'failed', requiresManualRetry: true, attempts: 1 },
      { status: 'failed', requiresManualRetry: true, attempts: 0 },
    ]);
    await artifactStore.getState().resumeProcessing({ retryFailed: true });
    expect(generate).toHaveBeenCalledTimes(3);
    expect(artifactStore.getState().getLetterEntries()).toHaveLength(2);
  });

  it('keeps the automatic retry limit when an explicit retry still fails', async () => {
    const generate = vi.mocked((await import('../services/characterExperienceArtifacts')).generateCharacterExperienceArtifact);
    generate.mockClear();
    generate.mockRejectedValueOnce(new Error('今日 AI 生成次数已达当前会员上限'));
    artifactStore.setState({ jobs: [{
      id: 'still-exhausted-letter', key: 'birth:c1', kind: 'birth_letter', characterId: 'c1',
      snapshot: buildCharacter(), relatedCharacters: [], status: 'failed',
      error: '今日 AI 生成次数已达当前会员上限', attempts: 3, createdAt: 1, updatedAt: 1,
    }] });

    await artifactStore.getState().resumeProcessing({ retryFailed: true });
    expect(artifactStore.getState().jobs[0]).toMatchObject({ status: 'failed', attempts: 4 });
    await artifactStore.getState().resumeProcessing();
    expect(generate).toHaveBeenCalledOnce();
    expect(artifactStore.getState().jobs[0]).toMatchObject({ status: 'failed', attempts: 4 });
  });

  it.each(['unchanged', 'queued', 'in flight'])('checks a private diary source again (%s)', async mode => {
    const { createTestChat } = await import('../test/fixtures');
    const { collectCharacterDiarySnapshot } = await import('./useCharacterArtifactStore');
    const character = buildCharacter();
    const at = timestampDaysAgo(1);
    const room = createTestChat({ id: 'home', memberIds: [character.id, 'c2'], scenarioState: { allowQuietPlans: 'follow' },
      runtimeEventsV2: [{ id: 'draft', conversationId: 'home', kind: 'artifact', createdAt: at, actorIds: [character.id],
        visibility: 'role_private', summary: '私人草稿', evidenceMessageIds: [], payload: {
          artifactType: 'life_step', choice: 'draft', text: '桥下有一条细细的月光。', personalTime: true, branchName: 'main',
        } }] });
    chatStore.setState({ chats: [room] });
    const snapshot = collectCharacterDiarySnapshot(character, [room]);
    expect(snapshot.layeredMemories?.at(-1)?.sourceTag).toBe('private_draft');
    artifactStore.setState({ jobs: [{ id: 'pending', key: 'diary:c1', characterId: character.id, kind: 'diary',
      dateKey: dateKeyDaysAgo(1), snapshot, relatedCharacters: [], status: 'pending', error: null, attempts: 0,
      createdAt: at, updatedAt: at }] });
    const remove = () => chatStore.setState({ chats: [{ ...room, runtimeEventsV2: [] }] });
    if (mode === 'queued') remove();
    if (mode === 'in flight') generateDailyDiaryMock.mockImplementationOnce(async () => {
      remove();
      return '我写了一小段。';
    });
    await artifactStore.getState().resumeProcessing();
    expect(generateDailyDiaryMock).toHaveBeenCalledTimes(mode === 'queued' ? 0 : 1);
    expect(artifactStore.getState().getDiaryEntries(character.id)).toHaveLength(mode === 'unchanged' ? 1 : 0);
    expect(artifactStore.getState().jobs).toHaveLength(0);
    expect(artifactStore.getState().diaryDecisions).toEqual({});
  });

  it('persists a declined diary decision and reconsiders only changed material', async () => {
    const character = { ...buildCharacter(), isPreset: true };
    generateDailyDiaryMock.mockResolvedValueOnce(null);
    artifactStore.getState().syncCharacters([character]);
    await artifactStore.getState().resumeProcessing();
    expect(artifactStore.getState().getDiaryEntries(character.id)).toEqual([]);
    expect(Object.keys(artifactStore.getState().diaryDecisions || {})).toHaveLength(1);
    artifactStore.getState().syncCharacters([character]);
    await artifactStore.getState().resumeProcessing();
    expect(generateDailyDiaryMock).toHaveBeenCalledOnce();
    const tomorrow = timestampDaysAgo(-1);
    const futureMemory = { ...character.layeredMemories![0], id: 'future-memory', text: '未来日期的新经历不应让旧日记重新判断。', createdAt: tomorrow, updatedAt: tomorrow };
    artifactStore.getState().syncCharacters([{ ...character, layeredMemories: [...character.layeredMemories!, futureMemory] }]);
    await artifactStore.getState().resumeProcessing();
    expect(generateDailyDiaryMock).toHaveBeenCalledOnce();
    character.layeredMemories = character.layeredMemories!.map((memory) => ({ ...memory, text: '终于向朋友说出了困扰自己很久的心事。' }));
    artifactStore.getState().syncCharacters([character]);
    await artifactStore.getState().resumeProcessing();
    expect(generateDailyDiaryMock).toHaveBeenCalledTimes(2);
    expect(artifactStore.getState().getDiaryEntries(character.id)).toHaveLength(1);
  });

  it('queues 100 diaries inside one bounded window and preserves appointments on resync', async () => {
    const characters = Array.from({ length: 100 }, (_, index) => ({ ...buildCharacter(), id: `actor-${index}`, isPreset: true }));
    artifactStore.getState().syncCharacters(characters);
    await artifactStore.getState().resumeProcessing();
    const appointments = artifactStore.getState().jobs.map((job) => job.readyAt!);
    expect(appointments).toHaveLength(100);
    expect(Math.min(...appointments)).toBeGreaterThan(Date.now());
    expect(Math.max(...appointments)).toBeLessThanOrEqual(Date.now() + 45 * 60_000);
    artifactStore.getState().syncCharacters(characters);
    await artifactStore.getState().resumeProcessing();
    expect(artifactStore.getState().jobs.map((job) => job.readyAt)).toEqual(appointments);
    expect(generateDailyDiaryMock).not.toHaveBeenCalled();
  });

  it('creates diary entries, birth letters, and final letters', async () => {
    const character = buildCharacter();
    artifactStore.getState().syncCharacters([character]);
    await artifactStore.getState().resumeProcessing();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const diaries = artifactStore.getState().getDiaryEntries(character.id);
    expect(diaries.length).toBeGreaterThan(0);
    expect(diaries[0]?.kind).toBe('diary');
    expect(diaries[0]?.unread).toBe(true);
    expect(diaries[0]?.generationSnapshot?.character.name).toBe('苏苏');
    expect(diaries[0]?.generationSnapshot?.character.visualIdentity?.referenceImages?.[0]?.url).toBeUndefined();

    artifactStore.getState().enqueueBirthLetter(character, [{ id: 'c2', name: '小雨' }]);
    await artifactStore.getState().resumeProcessing();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const birthLetter = artifactStore.getState().getLetterEntries().find((item) => item.kind === 'birth_letter');
    expect(birthLetter?.title).toContain('诞生信');
    expect(birthLetter?.unread).toBe(true);

    artifactStore.getState().enqueueFinalLetter(character, [{ id: 'c2', name: '小雨' }]);
    await artifactStore.getState().resumeProcessing();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const letters = artifactStore.getState().getLetterEntries();
    const finalLetter = letters.find((item) => item.kind === 'final_letter');
    expect(finalLetter).toBeTruthy();
    expect(finalLetter?.text).toContain('没说完的话留给小雨');
    expect(artifactStore.getState().unreadLetterCount).toBe(2);
  });

  it('does not enqueue diary jobs when global diary generation is disabled', async () => {
    const character = buildCharacter();
    settingsStore.getState().setAIGeneration({ enableDiaries: false });
    artifactStore.getState().syncCharacters([character]);
    await artifactStore.getState().resumeProcessing();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(artifactStore.getState().jobs.some((job) => job.kind === 'diary')).toBe(false);
    expect(artifactStore.getState().getDiaryEntries(character.id)).toHaveLength(0);
  });

  it('enqueues diary jobs when global diary generation is disabled but character override is on', async () => {
    const character = normalizeCharacter({
      ...buildCharacter(),
      generationPreferences: {
        moments: 'follow_global',
        diaries: 'on',
      },
    } as AICharacter);
    settingsStore.getState().setAIGeneration({ enableDiaries: false });
    artifactStore.getState().syncCharacters([character]);
    await artifactStore.getState().resumeProcessing();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(artifactStore.getState().getDiaryEntries(character.id).length).toBeGreaterThan(0);
  });

  it('does not enqueue diary jobs when global diary generation is enabled but character override is off', async () => {
    const character = normalizeCharacter({
      ...buildCharacter(),
      generationPreferences: {
        moments: 'follow_global',
        diaries: 'off',
      },
    } as AICharacter);
    settingsStore.getState().setAIGeneration({ enableDiaries: true });
    artifactStore.getState().syncCharacters([character]);
    await artifactStore.getState().resumeProcessing();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(artifactStore.getState().jobs.some((job) => job.kind === 'diary')).toBe(false);
    expect(artifactStore.getState().getDiaryEntries(character.id)).toHaveLength(0);
  });

  it('regenerates an artifact from its saved generation snapshot', async () => {
    const character = buildCharacter();
    artifactStore.getState().syncCharacters([character]);
    await artifactStore.getState().resumeProcessing();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const diary = artifactStore.getState().getDiaryEntries(character.id)[0];
    expect(diary?.generationSnapshot).toBeTruthy();

    vi.mocked((await import('../services/characterExperienceArtifacts')).generateCharacterDailyDiaryArtifact).mockResolvedValueOnce('苏苏的日记：这是新版提示词重新生成的内容。');
    const regenerated = await artifactStore.getState().regenerateArtifact({ itemId: diary!.id });

    expect(regenerated.id).toBe(diary!.id);
    expect(regenerated.text).toContain('新版提示词');
    expect(regenerated.updatedAt).toBeGreaterThan(diary!.updatedAt);
    expect(regenerated.generationSnapshot?.promptVersion).toBe('character-experience-artifacts-v2');
    expect(artifactStore.getState().getDiaryEntries(character.id)[0]?.text).toContain('新版提示词');
  });

  it('keeps letters queued until a text model becomes available', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    settingsStore.setState({
      aiProfiles: [{
        id: 'default',
        name: 'Default',
        type: 'text',
        isDefault: true,
        provider: 'openai',
        apiKey: '',
        baseUrl: 'https://example.test',
        model: 'model',
      }],
    });
    const character = buildCharacter();

    artifactStore.getState().enqueueBirthLetter(character, [{ id: 'c2', name: '小雨' }]);
    artifactStore.getState().enqueueFinalLetter(character, [{ id: 'c2', name: '小雨' }]);
    await artifactStore.getState().resumeProcessing();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(artifactStore.getState().getLetterEntries()).toHaveLength(0);
    expect(artifactStore.getState().jobs).toHaveLength(2);
    expect(artifactStore.getState().jobs.every((job) => job.status === 'failed')).toBe(true);
    expect(errorLog).toHaveBeenCalledWith('[character-artifact] text model unavailable', expect.any(Object));

    settingsStore.setState({ aiProfiles: [{
      id: 'default', name: 'Default', type: 'text', isDefault: true,
      provider: 'openai', apiKey: 'key', baseUrl: 'https://example.test', model: 'model',
    }] });
    await artifactStore.getState().resumeProcessing();
    expect(artifactStore.getState().getLetterEntries()).toHaveLength(2);
    expect(artifactStore.getState().jobs).toHaveLength(0);
    errorLog.mockRestore();
  });

  it('backfills a missing birth letter only once', async () => {
    const character = buildCharacter();
    artifactStore.getState().syncCharacters([character]);
    await artifactStore.getState().resumeProcessing();
    expect(artifactStore.getState().getLetterEntries().filter((item) => item.kind === 'birth_letter')).toHaveLength(1);

    artifactStore.setState((state) => ({ items: state.items.map((item) => item.kind === 'birth_letter'
      ? { ...item, sourceKey: null } : item) }));

    artifactStore.getState().syncCharacters([character]);
    await artifactStore.getState().resumeProcessing();
    expect(artifactStore.getState().getLetterEntries().filter((item) => item.kind === 'birth_letter')).toHaveLength(1);
  });

  it('writes a diary from the character’s own group memory without mixing in other subjects', async () => {
    const source = buildCharacter();
    const character = normalizeCharacter({ ...source, layeredMemories: [], relationships: [], runtimeTimeline: [] });
    const memory = { ...source.layeredMemories[0], id: 'own-memory', text: '昨天第一次赢得比赛。',
      createdAt: timestampDaysAgo(1), updatedAt: timestampDaysAgo(1) };
    chatStore.setState({ chats: [{ id: 'room', type: 'group', memberIds: [character.id],
      layeredMemories: [memory, { ...memory, id: 'other-memory', ownerId: 'c2', text: '其他角色的秘密。' },
        { ...memory, id: 'user-memory', subjectOwner: 'user', text: '用户的秘密。' },
        { ...memory, id: 'private-memory', visibility: 'never_surface', text: '不可呈现的秘密。' }],
    } as GroupChat] });

    artifactStore.getState().syncCharacters([character]);
    await artifactStore.getState().resumeProcessing();

    expect(artifactStore.getState().getDiaryEntries(character.id)).toHaveLength(1);
    const generatedCharacter = generateDailyDiaryMock.mock.calls[0]?.[0].character;
    expect(generatedCharacter?.layeredMemories?.map((item) => item.id)).toEqual(['own-memory']);
    expect(artifactStore.getState().getDiaryEntries(character.id)[0]?.dateKey).toBe(dateKeyDaysAgo(1));
  });

  it('regenerates diary entries that accidentally stored raw context', async () => {
    const character = buildCharacter();
    artifactStore.setState({
      items: [{
        id: 'raw-diary',
        kind: 'diary',
        characterId: character.id,
        characterName: character.name,
        dateKey: '1970-01-01',
        sourceKey: null,
        title: '苏苏 · 1970-01-01',
        text: JSON.stringify({ profile: { name: '苏苏' }, memories: [], relationships: [], innerResidues: [] }),
        source: 'ai',
        unread: false,
        createdAt: 1,
        updatedAt: 1,
      }],
      jobs: [],
      isProcessing: false,
      unreadLetterCount: 0,
    });

    artifactStore.getState().syncCharacters([character]);
    await artifactStore.getState().resumeProcessing();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const diaries = artifactStore.getState().getDiaryEntries(character.id);
    expect(diaries).toHaveLength(1);
    expect(diaries[0]?.id).not.toBe('raw-diary');
    expect(diaries[0]?.text).toContain('苏苏的日记');
  });

  it('limits diary backfill to the recent window plus the previous available day', async () => {
    const character = {
      ...buildCharacter(),
      layeredMemories: [20, 10, 3].map((days) => ({
        id: `m-${days}`,
        scope: 'character_self' as const,
        layer: 'long_term' as const,
        kind: 'trait_evidence' as const,
        ownerId: 'c1',
        text: `第 ${days} 天前的记忆`,
        salience: 0.9,
        confidence: 0.8,
        recency: 0.8,
        reinforcementCount: 1,
        sourceEventIds: [`e-${days}`],
        createdAt: timestampDaysAgo(days),
        updatedAt: timestampDaysAgo(days),
      })),
      relationships: [],
      runtimeTimeline: [],
    };

    artifactStore.getState().syncCharacters([character]);
    await artifactStore.getState().resumeProcessing();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const generatedDateKeys = generateDailyDiaryMock.mock.calls.map(([params]) => params.dateKey);
    expect(generatedDateKeys).toEqual([dateKeyDaysAgo(3)]);
  });

  it('keeps an old previous available diary day and queues diary generation by date before character order', async () => {
    const olderCharacter = {
      ...buildCharacter(),
      id: 'c-old',
      name: '旧日角色',
      layeredMemories: [{
        id: 'm-old',
        scope: 'character_self' as const,
        layer: 'long_term' as const,
        kind: 'trait_evidence' as const,
        ownerId: 'c-old',
        text: '很久以前的记忆',
        salience: 0.9,
        confidence: 0.8,
        recency: 0.8,
        reinforcementCount: 1,
        sourceEventIds: ['e-old'],
        createdAt: timestampDaysAgo(20),
        updatedAt: timestampDaysAgo(20),
      }],
      relationships: [],
      runtimeTimeline: [],
    };
    const recentCharacter = {
      ...buildCharacter(),
      id: 'c-recent',
      name: '近事角色',
      layeredMemories: [{
        id: 'm-recent',
        scope: 'character_self' as const,
        layer: 'long_term' as const,
        kind: 'trait_evidence' as const,
        ownerId: 'c-recent',
        text: '最近的记忆',
        salience: 0.9,
        confidence: 0.8,
        recency: 0.8,
        reinforcementCount: 1,
        sourceEventIds: ['e-recent'],
        createdAt: timestampDaysAgo(2),
        updatedAt: timestampDaysAgo(2),
      }],
      relationships: [],
      runtimeTimeline: [],
    };

    artifactStore.getState().syncCharacters([recentCharacter, olderCharacter]);
    await artifactStore.getState().resumeProcessing();
    const diaryJobs = artifactStore.getState().jobs.filter((job) => job.kind === 'diary');
    expect(diaryJobs).toHaveLength(2);
    expect(diaryJobs.every((job) => job.readyAt! <= Date.now() + 45 * 60_000)).toBe(true);
    expect(diaryJobs[0].readyAt).not.toBe(diaryJobs[1].readyAt);
    artifactStore.setState((state) => ({ jobs: state.jobs.map((job) => ({ ...job, readyAt: 0 })) }));
    await artifactStore.getState().resumeProcessing();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const generatedDateKeys = generateDailyDiaryMock.mock.calls.map(([params]) => params.dateKey);
    expect(generatedDateKeys).toEqual([dateKeyDaysAgo(20), dateKeyDaysAgo(2)]);
    expect(artifactStore.getState().getDiaryEntries('c-old')[0]?.dateKey).toBe(dateKeyDaysAgo(20));
  });

  it('preserves reading during a cloud detail request and uploads the acknowledgment', async () => {
    localStore.set('pneumata-token', 'token');
    localStore.set('pneumata-auth-mode', 'cloud');
    const letter = buildLetter('cloud-read');
    artifactStore.setState({ items: [letter], unreadLetterCount: 1 });
    const remote = { ...letter, updatedAt: Date.now() + 1000, revision: 3 };
    apiMocks.getCharacterArtifactSummaries.mockResolvedValueOnce({ items: [remote], updatedAt: remote.updatedAt });
    let resolveDetail!: (value: { item: CharacterArtifactEntry }) => void;
    const requested = new Promise<void>((resolveRequested) => {
      apiMocks.getCharacterArtifactItem.mockImplementationOnce(() => {
        resolveRequested();
        return new Promise((resolve) => { resolveDetail = resolve; });
      });
    });
    const sync = artifactStore.getState().syncCloud({ characterId: letter.characterId });
    await requested;
    artifactStore.getState().markLetterRead(letter.id);
    resolveDetail({ item: remote });
    await sync;
    expect(artifactStore.getState().unreadLetterCount).toBe(0);
    expect(artifactStore.getState().items[0].unread).toBe(false);
    expect(apiMocks.upsertCharacterArtifactItem).toHaveBeenCalledWith(expect.objectContaining({ id: letter.id, unread: false, baseRevision: 3 }));
  });

  it('applies remote artifact tombstones without fetching detail or reuploading the local snapshot', async () => {
    localStore.set('pneumata-token', 'token');
    localStore.set('pneumata-auth-mode', 'cloud');
    artifactStore.setState({
      items: [{
        id: 'letter-1',
        kind: 'final_letter',
        characterId: 'c1',
        characterName: '苏苏',
        dateKey: null,
        sourceKey: 'final',
        title: '苏苏的信',
        text: '本地还保留着这封信。',
        source: 'ai',
        unread: true,
        createdAt: 100,
        updatedAt: 200,
      }],
      jobs: [],
      isProcessing: false,
      unreadLetterCount: 1,
    });
    apiMocks.getCharacterArtifactSummaries.mockResolvedValueOnce({
      updatedAt: 500,
      items: [{
        id: 'letter-1',
        kind: 'final_letter',
        characterId: 'c1',
        characterName: '苏苏',
        dateKey: null,
        sourceKey: 'final',
        title: '苏苏的信',
        source: 'ai',
        unread: false,
        createdAt: 100,
        updatedAt: 500,
        deletedAt: 450,
        revision: 2,
      }],
    });

    await artifactStore.getState().syncCloud({ kind: 'final_letter' });

    const tombstone = artifactStore.getState().items.find((item) => item.id === 'letter-1');
    expect(apiMocks.getCharacterArtifactSummaries).toHaveBeenCalledWith({ kind: 'final_letter', includeDeleted: true });
    expect(apiMocks.getCharacterArtifactItem).not.toHaveBeenCalled();
    expect(apiMocks.upsertCharacterArtifactItem).not.toHaveBeenCalled();
    expect(tombstone?.deletedAt).toBe(450);
    expect(tombstone?.text).toContain('本地还保留');
    expect(tombstone?.unread).toBe(false);
    expect(artifactStore.getState().getLetterEntries()).toHaveLength(0);
    expect(artifactStore.getState().unreadLetterCount).toBe(0);
  });

  it('keeps a newer local artifact when remote tombstone is older or equal and uses canonical summary scope', async () => {
    localStore.set('pneumata-token', 'token');
    localStore.set('pneumata-auth-mode', 'cloud');
    artifactStore.setState({
      items: [{
        id: 'letter-newer',
        kind: 'final_letter',
        characterId: 'c1',
        characterName: '苏苏',
        dateKey: null,
        sourceKey: 'final',
        title: '本地新版',
        text: '本地刚刚修改过。',
        source: 'ai',
        unread: true,
        createdAt: 100,
        updatedAt: 450,
      }],
      jobs: [],
      isProcessing: false,
      unreadLetterCount: 1,
    });
    apiMocks.getCharacterArtifactSummaries.mockResolvedValueOnce({
      updatedAt: 450,
      items: [{
        id: 'letter-newer',
        kind: 'final_letter',
        characterId: 'c1',
        characterName: '苏苏',
        dateKey: null,
        sourceKey: 'final',
        title: '远端删除',
        source: 'ai',
        unread: false,
        createdAt: 100,
        updatedAt: 450,
        deletedAt: 450,
        revision: 2,
      }],
    });

    await artifactStore.getState().syncCloud({ kind: 'birth_letter', includeDeleted: true });

    const item = artifactStore.getState().items.find((entry) => entry.id === 'letter-newer');
    expect(apiMocks.getSyncChanges).toHaveBeenCalledWith({
      scope: 'artifacts.summary:kind:birth_letter',
      since: null,
    });
    expect(apiMocks.getCharacterArtifactSummaries).toHaveBeenCalledWith({ kind: 'birth_letter', includeDeleted: true });
    expect(item?.deletedAt).toBeUndefined();
    expect(item?.title).toBe('本地新版');
    expect(item?.text).toContain('本地刚刚');
    expect(artifactStore.getState().getLetterEntries()).toHaveLength(1);
    expect(artifactStore.getState().unreadLetterCount).toBe(1);
  });

  it('hydrates remote artifact summaries as lightweight placeholders and fetches text on demand', async () => {
    localStore.set('pneumata-token', 'token');
    localStore.set('pneumata-auth-mode', 'cloud');
    artifactStore.setState({
      items: [],
      jobs: [],
      isProcessing: false,
      unreadLetterCount: 0,
    });
    apiMocks.getCharacterArtifactSummaries.mockResolvedValueOnce({
      updatedAt: 500,
      items: [{
        id: 'remote-letter',
        kind: 'final_letter',
        characterId: 'c1',
        characterName: '苏苏',
        dateKey: null,
        sourceKey: 'final',
        title: '远端信件',
        source: 'ai',
        unread: true,
        createdAt: 100,
        updatedAt: 500,
        deletedAt: null,
        revision: 2,
      }],
    });
    apiMocks.getCharacterArtifactItem.mockResolvedValueOnce({
      item: {
        id: 'remote-letter',
        kind: 'final_letter',
        characterId: 'c1',
        characterName: '苏苏',
        dateKey: null,
        sourceKey: 'final',
        title: '远端信件',
        text: '这是按需加载的远端正文。',
        source: 'ai',
        unread: true,
        createdAt: 100,
        updatedAt: 500,
        deletedAt: null,
        revision: 2,
      },
    });

    await artifactStore.getState().syncCloud();

    expect(apiMocks.getCharacterArtifactItem).not.toHaveBeenCalled();
    expect(artifactStore.getState().items[0]).toMatchObject({
      id: 'remote-letter',
      title: '远端信件',
      text: '',
    });

    await artifactStore.getState().ensureArtifactDetail('remote-letter');

    expect(apiMocks.getCharacterArtifactItem).toHaveBeenCalledWith('remote-letter');
    expect(artifactStore.getState().items[0]?.text).toBe('这是按需加载的远端正文。');
  });

  it('submits newer local artifact tombstones with a conditional delete operation', async () => {
    localStore.set('pneumata-token', 'token');
    localStore.set('pneumata-auth-mode', 'cloud');
    artifactStore.setState({
      items: [{
        id: 'letter-deleted-local',
        kind: 'final_letter',
        characterId: 'c1',
        characterName: '苏苏',
        dateKey: null,
        sourceKey: 'final',
        title: '本地删除',
        text: '本地保留删除前快照。',
        source: 'ai',
        unread: false,
        createdAt: 100,
        updatedAt: 600,
        deletedAt: 600,
        revision: 3,
      }],
      jobs: [],
      isProcessing: false,
      unreadLetterCount: 0,
    });
    apiMocks.getCharacterArtifactSummaries.mockResolvedValueOnce({
      updatedAt: 500,
      items: [{
        id: 'letter-deleted-local',
        kind: 'final_letter',
        characterId: 'c1',
        characterName: '苏苏',
        dateKey: null,
        sourceKey: 'final',
        title: '云端旧版',
        source: 'ai',
        unread: true,
        createdAt: 100,
        updatedAt: 500,
        deletedAt: null,
        revision: 2,
      }],
    });

    await artifactStore.getState().syncCloud({ kind: 'final_letter', characterId: 'c1', includeDeleted: true });

    expect(apiMocks.upsertCharacterArtifactItem).not.toHaveBeenCalled();
    expect(apiMocks.deleteCharacterArtifactItem).toHaveBeenCalledWith('letter-deleted-local', {
      operationId: 'artifact-delete:letter-deleted-local:600',
      baseRevision: 3,
      deletedAt: 600,
    });
  });

  it('ignores stale sync cursors when the local artifact view is empty', async () => {
    localStore.set('pneumata-token', 'token');
    localStore.set('pneumata-auth-mode', 'cloud');
    localStore.set('pneumata-artifact-sync-scopes-guest', JSON.stringify({
      scopes: {
        'artifacts.summary': {
          lastCheckedAt: 100,
          lastAppliedAt: 100,
          cursor: 'artifacts.summary:stale',
          revision: 'artifact-rev-stale',
          lastError: null,
          errorCount: 0,
          retryAt: 0,
        },
      },
      updatedAt: 100,
    }));
    apiMocks.getSyncChanges.mockResolvedValueOnce({
      status: 'not_modified',
      scope: 'artifacts.summary',
      cursor: 'artifacts.summary:current',
      revision: 'artifact-rev-current',
      changes: [],
    });

    await artifactStore.getState().syncCloud();

    expect(apiMocks.getSyncChanges).toHaveBeenCalledWith({
      scope: 'artifacts.summary',
      since: null,
    });
  });
});
