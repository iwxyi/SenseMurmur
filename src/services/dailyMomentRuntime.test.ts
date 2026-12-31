import { createApplicationSocialScheduler } from '../hooks/useApplicationSocialFlow';
import { useMessageStore } from '../stores/useMessageStore';
import { applyPresenceUpdateToTransition } from './characterPresence';
import { bindContribution, projectGroupTexts } from './groupText';
import { useFactArchiveStore } from '../stores/useFactArchiveStore';
import { captureFactEvidence, currentActivityMessages, currentGroupTexts, peerActivityCue } from './factualMemory';
import { afterGroupSilence, clearQuietWake, diaryActivities, selectedInspiration, rememberInterest, requestPersonalTime } from './personalActivity';
import type { Message } from '../types/message';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GroupChat } from '../types/chat';
import { createTestChat, createTestCharacter } from '../test/fixtures';
import type { AICharacter } from '../types/character';
import { DEFAULT_AI_PROFILE, DEFAULT_IMAGE_AI_PROFILE, type AIModelProfile } from '../types/settings';
import type { MemoryItem } from './memoryTypes';
import { setAIGenerationRuntimeConfig } from './aiGenerationRuntimeConfig';
import { generateImageWithAdapter, generateJsonWithAdapter } from './aiGenerationAdapter';
import { persistGeneratedMomentMedia } from './momentMediaStorage';
import { DailyMomentFlowError, getDailyMomentMemories, runDailyMomentFlow, runQuietGroupPlan } from './dailyMomentRuntime';
import { projectWorldMoments } from './worldRuntimeProjection';
import { hasPendingAutoSocialEventCandidate } from '../hooks/useChatAutoSocialFlow';
import { retainRuntimeEvents } from './runtimeEventRetention';
import { resolvePostMomentPublishGuard } from './postMomentPublishPolicy';

vi.mock('./aiGenerationAdapter', () => ({ generateJsonWithAdapter: vi.fn(), generateImageWithAdapter: vi.fn() }));
vi.mock('./momentMediaStorage', () => ({ persistGeneratedMomentMedia: vi.fn() }));

describe('daily moments from character memories', () => {
  let chats: GroupChat[];
  let actor: AICharacter;
  let profiles: AIModelProfile[];
  const onImageError = vi.fn();
  const memory = (overrides: Partial<MemoryItem> = {}): MemoryItem => ({
    id: 'memory-1', ownerId: 'a', scope: 'conversation', layer: 'episodic', kind: 'bond',
    text: '今天在群里和朋友讨论了茶，记住了茉莉花香。', subjectIds: ['a'],
    visibility: 'public_safe', validity: 'active', privacyRisk: 0.1,
    salience: 0.8, confidence: 0.9, recency: 1, reinforcementCount: 1, sourceEventIds: [],
    createdAt: Date.now() - 3 * 60 * 60_000, updatedAt: Date.now() - 3 * 60 * 60_000, ...overrides,
  });
  const ops = () => ({
    isCurrentSource: () => true,
    getChats: () => chats, getCharacters: () => [actor], getProfiles: () => profiles,
    loadCharacter: vi.fn(async () => actor), onImageError,
    applyChatRuntimePatch: vi.fn(async (id: string, build: (chat: GroupChat) => Partial<GroupChat> | null) => {
      const index = chats.findIndex((chat) => chat.id === id);
      const patch = build(chats[index]);
      if (!patch) return false;
      chats[index] = { ...chats[index], ...patch };
      return true;
    }),
  });
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 14, 14));
    vi.clearAllMocks();
    setAIGenerationRuntimeConfig({ enableMoments: true, enableDiaries: true });
    actor = { id: 'a', name: '甲', layeredMemories: [memory()] } as AICharacter;
    chats = [createTestChat({ id: 'room-a', type: 'group', mode: 'open_chat', name: '茶友',
      memberIds: ['a'], isActive: true, runtimeEventsV2: [], createdAt: 1, updatedAt: 1, lastMessageAt: 1,
    })];
    profiles = [{ ...DEFAULT_AI_PROFILE, model: 'test-model', apiKey: 'test-key' }];
    vi.mocked(generateJsonWithAdapter).mockResolvedValue('{"publish":true,"text":"今天这缕茉莉花香，先记下来。"}');
    vi.mocked(generateImageWithAdapter).mockResolvedValue([{ dataUrl: 'data:image/png;base64,AQID', mimeType: 'image/png' }]);
    vi.mocked(persistGeneratedMomentMedia).mockResolvedValue({ assetId: 'local-image', thumbnailAssetId: 'local-image', url: 'local-image', thumbnailUrl: 'local-thumb', fullUrl: 'local-image', mimeType: 'image/png', sizeBytes: 3, alt: undefined, storage: 'local_indexeddb' });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('does not let a simulated room claim or delay ordinary life for the same character', async () => {
    const simulated = createTestChat({ ...chats[0], id: 'aaa', lastMessageAt: Date.now(),
      sessionKind: { scenarioId: 'world-simulation', family: 'simulation', topology: 'group', surfaceProfile: 'timeline' } });
    chats.push(simulated);
    await runDailyMomentFlow(simulated.id, ops());
    expect(generateJsonWithAdapter).not.toHaveBeenCalled();
    await runDailyMomentFlow('room-a', ops());
    expect(generateJsonWithAdapter).toHaveBeenCalledTimes(1);
    expect(simulated.runtimeEventsV2).toEqual([]);
  });

  it.each(['loaded', 'archived', 'withdrawn', 'edited', 'later edit', 'write now', 'copy', 'no follow', 'no source'] as const)(
    'uses the actual next shared version when its author revisits their own line (%s)', async mode => {
      const state = useMessageStore.getState();
      const archive = useFactArchiveStore.getState();
      const room = chats[0];
      room.memberIds = ['a','b'];
      room.scenarioState = { allowQuietPlans: 'follow' };
      actor = createTestCharacter({ id: 'a', name: '甲', generationPreferences: { diaries: 'on', moments: 'off' } });
      if (mode === 'no follow') room.scenarioState.allowQuietPlans = 'each';
      const writeNow = ['write now', 'copy', 'no follow', 'no source'].includes(mode);
      const draft = '车铃远了，街角的灯又亮了一盏。';
      const title = '窗边';
      const line = '一片梧桐叶落在门口。';
      const addition = '远处有人按响了车铃。';
      const audience = ['user','a','b'];
      const own: Message = { id: 'first', chatId: room.id, type: 'ai', senderId: 'a', senderName: '甲',
        content: line, timestamp: Date.now(), emotion: 0, isDeleted: false, metadata: { memoryAudience: audience,
          groupText: bindContribution({ title, baseVersion: 0, evidenceText: line }, []) } };
      const peer: Message = { ...own, id: 'next', senderId: 'b', senderName: '乙', timestamp: Date.now() + 3600000,
        content: '和作品无关的话。' + addition, metadata: { memoryAudience: audience, groupText: bindContribution({
          title, baseVersion: 1, evidenceText: addition }, projectGroupTexts(room, [own])) } };
      room.lastMessageAt = peer.timestamp;
      room.runtimeEventsV2 = rememberInterest(room, actor.id, [own], '梧桐叶')!.runtimeEventsV2.upserts;
      const edit = () => ({ ...peer, content: '屋里的灯亮了。', metadata: { ...peer.metadata,
        groupText: { ...peer.metadata!.groupText!, evidenceText: '屋里的灯亮了。' } } });
      try {
        captureFactEvidence(room, [], own);
        captureFactEvidence(room, [own], peer);
        useMessageStore.setState({ messages: mode === 'archived' || mode === 'write now' ? [] : [own, { ...peer, isDeleted: mode === 'withdrawn' || mode === 'no source' }], messageWindowsByChatId: {} });
        Object.assign(room, afterGroupSilence(room, room.lastMessageAt, currentActivityMessages));
        vi.setSystemTime(room.scenarioState!.quietPlanWake!.at);
        const infer = vi.mocked(generateJsonWithAdapter);
        infer.mockImplementation(async () => {
          if (mode === 'edited') useMessageStore.setState({ messages: [own, edit()] });
          if (writeNow) return JSON.stringify({ choice: 'draft', text: mode === 'copy' ? addition : draft, discuss: true, returnInDays: 2 });
          return JSON.stringify({ choice: 'plan', text: '我想试写一段街边的声音。', returnInDays: 2 });
        });
        await runQuietGroupPlan(room, ops(), new AbortController().signal);
        const input = JSON.parse(infer.mock.calls[0][0].messages[0].content as string);
        expect(input.continuation).toEqual(mode === 'withdrawn' || mode === 'no source' ? undefined : { title, revision: 2, addition });
        expect(JSON.stringify(input)).not.toMatch(/和作品无关的话|parentDigest|memoryAudience/);
        const result = chats[0].runtimeEventsV2?.find(e => 'artifactType' in e.payload && e.payload.artifactType === 'life_step');
        if (mode === 'edited') expect(result).toBeUndefined();
        else expect(result).toMatchObject({ visibility: 'role_private', evidenceMessageIds: mode === 'withdrawn' || mode === 'no source' ? ['first'] : ['first','next'] });
        if (writeNow) {
          expect(result?.payload).toMatchObject({ choice: mode === 'write now' ? 'draft' : 'rejected', discuss: false });
          expect(chats[0].scenarioState?.quietPlanWake?.followUpId).toBeUndefined();
          expect(currentGroupTexts(room, 'a')[0].versions).toHaveLength(mode === 'no source' ? 1 : 2);
          expect(infer).toHaveBeenCalledOnce();
        }
        if (mode === 'archived' || mode === 'loaded') {
          infer.mockResolvedValueOnce(JSON.stringify({ choice: 'draft', text: draft }));
          vi.setSystemTime(chats[0].scenarioState!.quietPlanWake!.at);
          await runQuietGroupPlan(chats[0], ops(), new AbortController().signal);
          expect(chats[0].runtimeEventsV2?.at(-1)?.payload).toMatchObject({ choice: 'draft', text: draft });
          expect(infer).toHaveBeenCalledTimes(2);
        }
        if (mode === 'archived' || mode === 'loaded' || mode === 'write now') {
          const drafts = (id: string) => diaryActivities(chats, id, Date.now(), currentActivityMessages)
            .filter(item => item.sourceTag === 'private_draft');
          expect(drafts('b')).toEqual([]);
          expect(drafts('a')).toEqual([expect.objectContaining({ ownerId: 'a', visibility: 'private', text: draft })]);
          useMessageStore.setState({ messages: [own, edit()] });
          expect(drafts('a')).toEqual([]);
          useMessageStore.setState({ messages: [own, { ...peer, isDeleted: true }] });
          expect(drafts('a')).toEqual([]);
        }
        if (mode === 'later edit') {
          useMessageStore.setState({ messages: [own, edit()] });
          vi.setSystemTime(chats[0].scenarioState!.quietPlanWake!.at);
          await runQuietGroupPlan(chats[0], ops(), new AbortController().signal);
          expect(infer).toHaveBeenCalledOnce();
        }
      } finally {
        useFactArchiveStore.setState(archive, true);
        useMessageStore.setState(state, true);
      }
    });

  it.each(['reply draft', 'prior', 'prior draft', 'prior copy', 'prior denied', 'prior edit', 'prior withdrawn', 'visible', 'late withdrawal', 'new values', 'restricted', 'unrelated', 'expired'])('checks public context again before a private choice (%s)', async mode => {
    const previous = useMessageStore.getState();
    const room = chats[0];
    room.memberIds = ['a', 'b'];
    const write = ['reply draft','prior draft','prior copy','prior denied'].includes(mode);
    room.scenarioState = { allowQuietPlans: write && mode !== 'prior denied' ? 'follow' : true };
    actor = createTestCharacter({ id: 'a', name: '甲', generationPreferences: { diaries: 'on', moments: 'off' },
      coreProfile: { values: ['节制用纸'] }, personalityDrift: { openness: 5 },
      emotionalState: { irritation: 80, affection: 0, insecurity: 0, excitement: 0, embarrassment: 0 },
      relationships: [{ characterId: 'b', warmth: 10, trust: 46, competence: 20, threat: 0, note: '私下的印泥配方' }] });
    const own: Message = { id: 'own', chatId: room.id, senderId: 'a', senderName: '甲', content: '棉纸印出来的纹路很有意思。',
      type: 'ai', metadata: { memoryAudience: ['user', 'a', 'b'] }, timestamp: Date.now(), emotion: 0, isDeleted: false };
    const reply: Message = { ...own, id: 'reply', senderId: 'b', senderName: '乙',
      content: mode === 'unrelated' ? '今天好热。' : '棉纸可以试试干印。',
      timestamp: own.timestamp + (mode.startsWith('prior') ? -1000 : mode === 'expired' ? 3600000 : 1000),
      metadata: { memoryAudience: mode === 'restricted' ? ['b'] : ['user','a','b'] } };
    room.lastMessageAt = Math.max(own.timestamp, reply.timestamp);
    const source = mode.startsWith('prior') ? selectedInspiration(room, actor.id, [reply], '可以试试干印') : undefined;
    room.runtimeEventsV2 = rememberInterest(room, actor.id, [own], '棉纸', source, [reply])!.runtimeEventsV2.upserts;
    if (mode === 'prior withdrawn') reply.isDeleted = true;
    Object.assign(room, afterGroupSilence(room, room.lastMessageAt));
    vi.mocked(generateJsonWithAdapter).mockImplementation(async () => {
      if (mode === 'prior edit') useMessageStore.setState({ messages: [{ ...reply, content: '还是可以试试干印。' }, own] });
      if (mode === 'new values') actor.coreProfile = { values: ['认真练习'] };
      if (mode === 'late withdrawal') useMessageStore.setState({ messages: [own, { ...reply, isDeleted: true }] });
      if (write) return JSON.stringify({ choice: 'draft', text: mode === 'prior copy' ? reply.content : '干印的纸背留着一行山脊。', discuss: true, returnInDays: 3 });
      return JSON.stringify({ choice: 'plan', text: '我想再研究一下。' });
    });
    try {
      useMessageStore.setState({ messages: [own, reply] });
      vi.setSystemTime(Date.now() + 2 * 86400000);
      await runQuietGroupPlan(room, ops(), new AbortController().signal);
      const input = JSON.stringify(vi.mocked(generateJsonWithAdapter).mock.calls[0][0].messages);
      expect(input).toContain(own.content);
      const witnessed = write || ['prior', 'prior edit', 'visible', 'late withdrawal', 'new values'].includes(mode);
      expect(input.includes(reply.content)).toBe(witnessed);
      expect(input).toContain('节制用纸');
      expect(input).toContain('烦躁');
      expect(input).toContain('开放性+5');
      expect(input.includes('信任 46')).toBe(witnessed);
      expect(input).not.toContain('私下的印泥配方');
      const result = chats[0].runtimeEventsV2?.find(e => 'artifactType' in e.payload && e.payload.artifactType === 'life_step');
      if (mode === 'prior edit' || mode === 'late withdrawal' || mode === 'new values') expect(result).toBeUndefined();
      else expect(result).toMatchObject({ visibility: 'role_private', evidenceMessageIds: witnessed ? ['own','reply'] : ['own'] });
      if (write) {
        expect(result?.payload).toMatchObject({ choice: mode === 'prior draft' || mode === 'reply draft' ? 'draft' : 'rejected', discuss: false });
        if (mode === 'reply draft') {
          const drafts = (id: string) => diaryActivities(chats, id, Date.now(), currentActivityMessages)
            .filter(item => item.sourceTag === 'private_draft');
          expect(drafts('a')).toMatchObject([{ text: '干印的纸背留着一行山脊。', visibility: 'private' }]);
          expect(drafts('b')).toEqual([]);
          useMessageStore.setState({ messages: [own, { ...reply, isDeleted: true }] });
          expect(drafts('a')).toEqual([]);
        }
        expect(chats[0].scenarioState?.quietPlanWake?.followUpId).toBeUndefined();
        expect(vi.mocked(generateJsonWithAdapter)).toHaveBeenCalledOnce();
      }
    } finally { useMessageStore.setState(previous); }
  });

  it.each(['draft', 'skip', 'action', 'manual', 'removed', 'revoked', 'late revoke', 'changed date',
    'message', 'different branch', 'expired'])('protects time requested without posting (%s)', async mode => {
    const room = chats[0];
    const start = Date.now();
    const day = 86400000;
    room.lastMessageAt = start;
    room.memberIds = ['a','b'];
    room.scenarioState = { allowQuietPlans: 'follow' };
    actor = createTestCharacter({ id: 'a', generationPreferences: { diaries: 'on', moments: 'off' } });
    expect(requestPersonalTime(room, 'a', 1, start, 'request')).toBeUndefined();
    expect(requestPersonalTime(room, 'user', 2, start, 'request')).toBeUndefined();
    expect(requestPersonalTime({ ...room, scenarioState: { allowQuietPlans: 'exchange' } }, 'a', 3, start, 'request')).toBeUndefined();
    Object.assign(room, requestPersonalTime(room, 'a', 3, start, 'request'));
    expect(requestPersonalTime(room, 'a', 2, start, 'second')).toBeUndefined();
    if (mode === 'manual') Object.assign(room, clearQuietWake(room));
    Object.assign(room, afterGroupSilence(room, start));
    expect(room.scenarioState?.personalTimeRequests).toBeUndefined();
    if (mode === 'manual') {
      expect(room.scenarioState?.quietPlanWake).toBeFalsy();
      return;
    }
    expect(room.scenarioState!.quietPlanWake!.at).toBe(start + 3 * day);
    // A main-branch appointment can omit the redundant outer branch name.
    if (mode === 'draft') delete room.scenarioState!.quietPlanWake!.branchName;
    const before = structuredClone(room);
    vi.setSystemTime(start + (mode === 'expired' ? 15 : 3) * day);
    if (mode === 'removed') room.memberIds = ['b'];
    if (mode === 'revoked') room.scenarioState!.allowQuietPlans = true;
    if (mode === 'message') room.lastMessageAt++;
    if (mode === 'changed date') room.scenarioState!.quietPlanWake!.personalTime!.days = 5;
    if (mode === 'different branch') room.messageBranchState = { ...room.messageBranchState!, activeBranchName: 'fork' };
    const draft = '纸上的影子比树先动。';
    vi.mocked(generateJsonWithAdapter).mockImplementation(async () => {
      if (mode === 'late revoke') chats[0].scenarioState!.allowQuietPlans = false;
      return JSON.stringify({ choice: mode === 'skip' ? 'skip' : mode === 'action' ? 'action' : 'draft',
        text: mode === 'action' ? '我刚去爬山了。' : draft, discuss: true, returnInDays: 2 });
    });
    const publish = vi.fn();
    const run = () => runQuietGroupPlan(before, ops(), new AbortController().signal, publish);
    await run();
    await run();
    expect(publish).not.toHaveBeenCalled();
    const ran = ['draft','skip','action','late revoke'].includes(mode);
    expect(generateJsonWithAdapter).toHaveBeenCalledTimes(ran ? 1 : 0);
    if (!ran || mode === 'late revoke') {
      expect(chats[0].runtimeEventsV2).toHaveLength(0);
      return;
    }
    expect(chats[0].runtimeEventsV2).toMatchObject([{ visibility: 'role_private', actorIds: ['a'], evidenceMessageIds: [],
      payload: { personalTime: true, choice: mode === 'action' ? 'rejected' : mode, discuss: false } }]);
    const diary = (id: string) => diaryActivities(chats, id, Date.now(), () => []);
    expect(diary('a').some(m => m.text === draft)).toBe(mode === 'draft');
    expect(diary('b')).toEqual([]);
  });

  it.each(['visible', 'deleted', 'edited', 'cancelled', 'late removal'])('keeps an independent booking when a competing plan is no longer usable (%s)', async mode => {
    const saved = useMessageStore.getState();
    const room = chats[0];
    const now = Date.now();
    room.lastMessageAt = now;
    room.scenarioState = { allowQuietPlans: 'follow' };
    actor = createTestCharacter({ id: 'a', generationPreferences: { diaries: 'on', moments: 'off' } });
    const rows: Message[] = [];
    function report(id: string, timestamp: number, content: string, status: 'planned' | 'cancelled') {
      const message: Message = { id, timestamp, chatId: room.id, senderId: 'a', senderName: '甲', type: 'ai',
        content, emotion: 0, isDeleted: false, metadata: { memoryAudience: ['user','a'],
          activityUpdate: { kind: 'activity', title: '整理照片', status, evidenceText: content } } };
      rows.push(message);
      Object.assign(room, applyPresenceUpdateToTransition({ chat: room, message, characters: [actor], now: timestamp,
        transition: { chatPatch: {}, characterPatches: [], runtimeEvents: [] } }).chatPatch);
    }
    report('plan', now - 1000, '我明天想整理照片。', 'planned');
    if (mode === 'cancelled') report('stop', now, '我不整理照片了。', 'cancelled');
    Object.assign(room, requestPersonalTime(room, 'a', 3, now, 'own-time'));
    try {
      useMessageStore.setState({ messages: mode === 'edited' ? [{ ...rows[0], content: '晚安。' }]
        : mode === 'deleted' ? [{ ...rows[0], isDeleted: true }] : rows });
      Object.assign(room, afterGroupSilence(room, now, currentActivityMessages));
      const wake = room.scenarioState!.quietPlanWake!;
      const personal = !['visible', 'late removal'].includes(mode);
      expect(wake.planId).toBe(personal ? 'own-time' : 'actor-activity-event-plan');
      if (mode === 'late removal') useMessageStore.setState({ messages: [] });
      vi.setSystemTime(wake.at);
      const infer = vi.mocked(generateJsonWithAdapter);
      infer.mockResolvedValueOnce(JSON.stringify({ choice: 'plan', text: '我想试写一首短诗。', returnInDays: 2 }));
      const run = () => runQuietGroupPlan(chats[0], ops(), new AbortController().signal);
      await run();
      if (mode === 'late removal') {
        expect(infer).not.toHaveBeenCalled();
        return;
      }
      expect(infer).toHaveBeenCalledOnce();
      expect(JSON.stringify(infer.mock.calls[0][0].messages).includes('照片')).toBe(!personal);
      if (!personal) return;
      const follow = chats[0].scenarioState!.quietPlanWake!;
      expect(follow.personalTime?.id).toBe('own-time');
      vi.setSystemTime(follow.at);
      infer.mockResolvedValueOnce(JSON.stringify({ choice: 'draft', text: '一粒星光落在屋檐。' }));
      await run();
      expect(JSON.stringify(infer.mock.calls[1][0].messages)).toContain('我想试写一首短诗。');
      expect(chats[0].runtimeEventsV2?.at(-1)).toMatchObject({ visibility: 'role_private',
        payload: { choice: 'draft', text: '一粒星光落在屋檐。' } });
    } finally { useMessageStore.setState(saved); }
  });

  it.each(['return', 'same day', 'cancelled', 'old permission', 'revoked', 'removed', 'late removal', 'earlier hidden', 'later hidden',
    'source changed', 'different activity', 'explicit plan', 'shared', 'stale', 'prompt copy'])('reviews repeated solo work without a pending goal (%s)', async mode => {
    const previous = useMessageStore.getState();
    const day = 86400000;
    const now = Date.now();
    const room = chats[0];
    room.memberIds = ['a', 'b'];
    room.lastMessageAt = now;
    room.scenarioState = { allowQuietPlans: mode === 'old permission' ? 'exchange' : 'follow' };
    actor = createTestCharacter({ id: 'a', generationPreferences: { diaries: 'on', moments: 'off' } });
    const rows: Message[] = [];
    function report(id: string, timestamp: number, content: string, title: string, status: 'completed' | 'planned' | 'cancelled') {
      const message: Message = { id, timestamp, chatId: room.id, senderId: 'a', senderName: '甲', type: 'ai',
        content, emotion: 0, isDeleted: false, metadata: { memoryAudience: ['user','a','b'],
          activityUpdate: { kind: 'activity', title, status, evidenceText: content,
            ...(mode === 'shared' && id === 'first' ? { participantIds: ['b'] } : {}) } } };
      rows.push(message);
      Object.assign(room, applyPresenceUpdateToTransition({ chat: room, message, characters: [actor], now: timestamp,
        transition: { chatPatch: {}, characterPatches: [], runtimeEvents: [] } }).chatPatch);
    }
    report('first', now - (mode === 'same day' ? 60000 : mode === 'stale' ? 15 * day : day), '我给薄荷换了盆。', '阳台园艺', 'completed');
    if (mode === 'cancelled') report('stop', now - 60000, '我不种了。', '阳台园艺', 'cancelled');
    report('last', now, '我把小苗移到了窗边。', mode === 'different activity' ? '整理书房' : '阳台园艺', 'completed');
    if (mode === 'explicit plan') report('plan', now, '我明天想整理照片。', '整理照片', 'planned');
    if (mode === 'earlier hidden' || mode === 'later hidden') {
      const hidden = mode === 'earlier hidden' ? 'first' : 'last';
      try {
        useMessageStore.setState({ messages: rows });
        expect(afterGroupSilence(room, now, currentActivityMessages).scenarioState?.quietPlanWake?.practiceSourceId)
          .toBe('actor-activity-event-first');
        useMessageStore.setState({ messages: rows.map(row => row.id === hidden
          ? { ...row, metadata: { ...row.metadata, memoryAudience: ['a'] } } : row) });
        expect(afterGroupSilence(room, now, currentActivityMessages).scenarioState?.quietPlanWake).toBeFalsy();
      } finally { useMessageStore.setState(previous); }
      return;
    }
    Object.assign(room, afterGroupSilence(room, now));
    const wake = room.scenarioState!.quietPlanWake;
    if (mode === 'explicit plan') {
      expect(wake?.planId).toBe('actor-activity-event-plan');
      return;
    }
    if (['old permission', 'cancelled', 'same day', 'different activity', 'shared', 'stale'].includes(mode)) {
      expect(wake).toBeFalsy();
      return;
    }
    expect(wake).toMatchObject({ actorId: 'a', practiceSourceId: 'actor-activity-event-first', at: now + 2 * day });
    expect(JSON.stringify(wake)).not.toContain('薄荷');
    const run = () => runQuietGroupPlan(chats[0], ops(), new AbortController().signal);
    try {
      useMessageStore.setState({ messages: mode === 'removed' ? rows.slice(1) : rows });
      if (mode === 'revoked') room.scenarioState!.allowQuietPlans = 'exchange';
      vi.setSystemTime(now + 2 * day);
      vi.mocked(generateJsonWithAdapter).mockImplementation(async params => {
        const input = JSON.stringify(params.messages);
        expect(input).toContain('薄荷');
        expect(input).toContain('小苗');
        if (mode === 'late removal') useMessageStore.setState({ messages: rows.slice(1) });
        if (mode === 'source changed') chats[0].runtimeEventsV2 = chats[0].runtimeEventsV2?.slice(1);
        if (input.includes('previousPlan')) return JSON.stringify({ choice: 'draft', text: '朝南的窗台，留半边给新芽。', discuss: true });
        return JSON.stringify({ choice: 'plan', text: mode === 'prompt copy' ? rows[0].content : '我想写点种植笔记。', returnInDays: 2 });
      });
      await run();
      const decisions = () => chats[0].runtimeEventsV2?.filter(e => 'artifactType' in e.payload && e.payload.artifactType === 'life_step');
      expect(generateJsonWithAdapter).toHaveBeenCalledTimes(['removed','revoked'].includes(mode) ? 0 : 1);
      if (mode === 'prompt copy') {
        expect(decisions()?.[0].payload).toMatchObject({ choice: 'rejected' });
      } else if (mode === 'return') {
        expect(decisions()?.[0]).toMatchObject({ visibility: 'role_private', evidenceMessageIds: ['last','first'], payload: { choice: 'plan' } });
        vi.setSystemTime(now + 4 * day);
        await run();
        expect(decisions()?.[1]).toMatchObject({ visibility: 'role_private', evidenceMessageIds: ['last','first'], payload: { choice: 'draft', discuss: false } });
        expect(chats[0].isActive).toBe(false);
        expect(useMessageStore.getState().messages).toHaveLength(2);
      } else expect(decisions()).toHaveLength(0);
    } finally { useMessageStore.setState(previous); }
  });

  it.each(['return', 'old permission', 'not requested', 'invalid', 'skip', 'withdrawn', 'revoked', 'peer withdrawn',
    'changed plan', 'public reply', 'room changed', 'replayed', 'draft', 'copied', 'unsafe', 'later skip'])('only follows the author’s chosen date once (%s)', async mode => {
    const previous = useMessageStore.getState();
    const room = chats[0];
    room.memberIds = ['a','b'];
    room.scenarioState = { allowQuietPlans: mode === 'old permission' ? 'exchange' : 'follow' };
    actor = createTestCharacter({ id: 'a', generationPreferences: { diaries: 'on', moments: 'off' } });
    const row: Message = { id: 'topic', chatId: room.id, senderId: 'a', senderName: '甲', type: 'ai', timestamp: Date.now(),
      content: '我喜欢棉纸。', metadata: { memoryAudience: ['user','a','b'] }, emotion: 0, isDeleted: false };
    const peer = { ...row, id: 'peer', senderId: 'b', senderName: '乙', content: '棉纸适合干印。', timestamp: row.timestamp + 1 };
    room.lastMessageAt = peer.timestamp;
    room.runtimeEventsV2 = rememberInterest(room, 'a', [row], '棉纸')!.runtimeEventsV2.upserts;
    Object.assign(room, afterGroupSilence(room, room.lastMessageAt));
    const source = ops();
    const run = (current: GroupChat) => runQuietGroupPlan(current, source, new AbortController().signal,
      async () => mode === 'public reply');
    const text = '我想试试棉纸干印。';
    const draft = '留白像一扇未关的窗，纸纹是风。';
    vi.mocked(generateJsonWithAdapter).mockImplementation(async () => {
      if (vi.mocked(generateJsonWithAdapter).mock.calls.length === 1) return JSON.stringify({
        choice: mode === 'skip' ? 'skip' : 'plan', text, discuss: mode === 'public reply',
        returnInDays: mode === 'not requested' ? undefined : mode === 'invalid' ? 1.5 : 3 });
      if (mode === 'later skip') return JSON.stringify({ choice: 'skip' });
      if (['draft','copied','unsafe'].includes(mode)) return JSON.stringify({ choice: 'draft',
        text: mode === 'copied' ? peer.content : mode === 'unsafe' ? '/tmp/raw' : draft, discuss: true, returnInDays: 3 });
      return JSON.stringify({ choice: 'plan', text: mode === 'replayed' ? text : '我想改用薄一点的纸。', returnInDays: 3 });
    });
    try {
      useMessageStore.setState({ messages: [row, peer] });
      vi.setSystemTime(row.timestamp + 2 * 86400000);
      await run(room);
      const wake = chats[0].scenarioState!.quietPlanWake!;
      expect(vi.mocked(generateJsonWithAdapter).mock.calls[0][0].systemPrompt.includes('returnInDays')).toBe(mode !== 'old permission');
      if (['old permission', 'not requested', 'invalid', 'skip', 'public reply'].includes(mode)) {
        expect(wake.followUpId).toBeUndefined();
        expect(wake.claimed).toBe(true);
        return;
      }
      expect(wake.at).toBe(row.timestamp + 5 * 86400000);
      expect(wake.followUpId).toBeTruthy();
      expect(JSON.stringify(wake)).not.toContain(text);
      chats[0] = structuredClone(chats[0]);
      vi.setSystemTime(wake.at - 1);
      await run(chats[0]);
      expect(generateJsonWithAdapter).toHaveBeenCalledTimes(1);
      if (mode === 'withdrawn') useMessageStore.setState({ messages: [peer] });
      if (mode === 'peer withdrawn') useMessageStore.setState({ messages: [row] });
      if (mode === 'revoked') chats[0].scenarioState!.allowQuietPlans = true;
      if (mode === 'room changed') chats[0].lastMessageAt++;
      if (mode === 'changed plan') chats[0].runtimeEventsV2 = chats[0].runtimeEventsV2?.filter(e => e.id !== wake.followUpId);
      vi.setSystemTime(wake.at);
      const restored = chats[0];
      await run(restored);
      await run(restored);
      vi.setSystemTime(wake.at + 3 * 86400000);
      await run(chats[0]);
      const returns = ['return','replayed','draft','copied','unsafe','later skip'].includes(mode);
      expect(generateJsonWithAdapter).toHaveBeenCalledTimes(returns ? 2 : 1);
      if (returns) {
        const follow = vi.mocked(generateJsonWithAdapter).mock.calls[1][0];
        expect(JSON.stringify(follow.messages)).toContain(text);
        expect(follow.systemPrompt).not.toContain('returnInDays');
        expect(chats[0].runtimeEventsV2?.at(-1)?.payload).toMatchObject({ choice: mode === 'return' ? 'plan' : mode === 'draft' ? 'draft' : mode === 'later skip' ? 'skip' : 'rejected' });
        const original = (id: string, visible = [row, peer]) => diaryActivities(chats, id, Date.now(), () => visible)
          .filter(item => item.sourceTag === 'private_decision' && item.text === text);
        if (['replayed', 'copied', 'unsafe'].includes(mode)) {
          expect(original('a')).toEqual([expect.objectContaining({ createdAt: row.timestamp + 2 * 86400000,
            visibility: 'private', sourceEventIds: [wake.planId, wake.followUpId] })]);
        } else expect(original('a')).toEqual([]);
        expect(original('b')).toEqual([]);
        expect(original('a', [row])).toEqual([]);
        expect(original('a', [peer])).toEqual([]);
        if (mode === 'draft') {
          expect(chats[0].runtimeEventsV2?.at(-1)).toMatchObject({ visibility: 'role_private',
            payload: { text: draft, discuss: false, followUpId: wake.followUpId } });
          const diary = (id: string) => diaryActivities(chats, id, Date.now(), () => [row, peer]);
          expect(diary('a')).toContainEqual(expect.objectContaining({ text: draft, visibility: 'private', sourceTag: 'private_draft' }));
          expect(JSON.stringify(diary('b'))).not.toContain(draft);
        }
        expect(chats[0].scenarioState!.quietPlanWake?.claimed).toBe(true);
      }
    } finally { useMessageStore.setState(previous); }
  });

  it.each(['crash', 'opening unknown', 'legacy claim', 'away', 'cloud cooldown', 'local cooldown', 'mixed cooldown', 'order', 'skip', 'trimmed', 'unavailable', 'published', 'new-message', 'manual', 'revoked', 'single', 'invalid'])('limits independent choices to one per actor until the room changes (%s)', async mode => {
    const previous = useMessageStore.getState();
    const room = chats[0];
    const actors = [actor, { ...actor, id: 'b', name: '乙' }];
    room.memberIds = ['a', 'b'];
    room.lastMessageAt = Date.now();
    room.scenarioState = { allowQuietPlans: mode === 'single' ? 'offer' : mode === 'order' ? 'follow' : 'each' };
    const rows = actors.map((person, i): Message => {
      person.generationPreferences = { diaries: 'on', moments: 'off' };
      const row: Message = { id: 'source' + i, chatId: room.id, senderId: person.id, senderName: person.name,
        type: 'ai', metadata: { memoryAudience: ['user','a','b'] }, content: i ? '松木' : '棉纸', timestamp: Date.now(), emotion: 0, isDeleted: false };
      room.runtimeEventsV2!.push(...rememberInterest(room, person.id, [row], row.content)!.runtimeEventsV2.upserts);
      return row;
    });
    Object.assign(room, afterGroupSilence(room, Date.now()));
    if (mode === 'trimmed') room.runtimeEventsV2 = retainRuntimeEvents(room.runtimeEventsV2!, 0);
    const source = { ...ops(), getCharacters: () => actors,
      loadCharacter: async (id: string) => mode === 'unavailable' && id === 'a' ? null : actors.find(c => c.id === id)! };
    const run = (chat: GroupChat) => runQuietGroupPlan(chat, source, new AbortController().signal, async () => {
      if (mode === 'opening unknown') throw new Error('unknown publication');
      if (mode === 'new-message') chats[0].lastMessageAt++;
      return mode === 'published';
    });
    vi.mocked(generateJsonWithAdapter).mockImplementation(async () => {
      if ((mode === 'crash' || mode === 'legacy claim') && vi.mocked(generateJsonWithAdapter).mock.calls.length === 1) {
        throw new Error('unknown invoice');
      }
      if (mode === 'opening unknown') return JSON.stringify({ choice: 'plan', text: '我想再试一次。', discuss: true });
      if (mode === 'order') {
        const call = vi.mocked(generateJsonWithAdapter).mock.calls.length;
        if (call <= 2) return JSON.stringify({ choice: 'plan', text: call === 1 ? '我想刻个小印。' : '我想做个书架。', returnInDays: 4 - call });
      }
      if (mode === 'manual') Object.assign(chats[0], clearQuietWake(chats[0]));
      if (mode === 'revoked') chats[0].scenarioState!.allowQuietPlans = false;
      if (mode === 'invalid') return JSON.stringify({ choice: 'action', text: '我刚做了个花盆。' });
      return mode === 'published' || mode === 'new-message' ? JSON.stringify({ choice: 'plan', text: '我想试一试。', discuss: true }) : '{"choice":"skip"}';
    });
    try {
      useMessageStore.setState({ messages: rows });
      vi.setSystemTime(Date.now() + 2 * 86400000);
      if (mode === 'away' || mode.endsWith('cooldown')) {
        const due = Date.now();
        if (mode === 'away') {
          actor.presence = { status: 'away', updatedAt: due, unavailableUntil: due + 9 * 3600000 };
          await run(room);
        } else {
          if (mode !== 'cloud cooldown') {
            chats.push(createTestChat({ ...room, id: 'elsewhere', memberIds: ['a'], scenarioState: {},
              runtimeEventsV2: [3, 9, 1].map(hour => ({
                id: 'choice-' + hour, conversationId: 'elsewhere', actorIds: ['a'], kind: 'artifact' as const,
                summary: '私人选择', visibility: 'role_private' as const, createdAt: due - (48 - hour) * 3600000,
                payload: { artifactType: 'life_step', choice: 'plan', text: '不应转交的私人内容' },
              })) }));
          }
          const quietDeferredUntil = mode === 'local cooldown' ? undefined : due + (mode === 'mixed cooldown' ? 2 : 9) * 3600000;
          await runQuietGroupPlan(room, { ...source, quietDeferredUntil }, new AbortController().signal);
        }
        expect(generateJsonWithAdapter).not.toHaveBeenCalled();
        expect(chats[0].scenarioState?.quietPlanWake?.actorId).toBe('b');
        await run(chats[0]);
        chats[0] = JSON.parse(JSON.stringify(chats[0]));
        const morning = due + 18 * 3600000;
        expect(chats[0].scenarioState?.quietPlanWake).toMatchObject({ actorId: 'a', at: due, notBefore: morning });
        expect(JSON.stringify(chats[0])).not.toContain('不应转交的私人内容');
        vi.setSystemTime(morning - 1);
        await run(chats[0]);
        expect(generateJsonWithAdapter).toHaveBeenCalledTimes(1);
        vi.setSystemTime(morning);
        await run(room);
        expect(generateJsonWithAdapter).toHaveBeenCalledTimes(1);
        await run(chats[0]);
        expect(generateJsonWithAdapter).toHaveBeenCalledTimes(2);
        expect(chats[0].runtimeEventsV2?.filter(e => 'artifactType' in e.payload && e.payload.artifactType === 'life_step')
          .map(e => e.actorIds?.[0])).toEqual(['b','a']);
        return;
      }
      if (['crash', 'opening unknown', 'legacy claim'].includes(mode)) {
        await expect(run(room)).rejects.toThrow(mode === 'opening unknown' ? 'unknown publication' : 'unknown invoice');
        const restored = structuredClone(chats[0]);
        const claim = restored.scenarioState!.quietPlanWake!;
        expect(claim.claimStage).toBe(mode === 'opening unknown' ? 'opening' : 'private');
        if (mode === 'legacy claim') delete claim.claimStage;
        chats[0] = restored;
        const host = createApplicationSocialScheduler();
        const onError = vi.fn();
        try {
          const resume = async (chat: GroupChat) => {
            await run(chat);
            host.update(chats, vi.fn(), onError, resume);
          };
          host.update(chats, vi.fn(), onError, resume);
          await vi.advanceTimersByTimeAsync(100);
          expect(onError).not.toHaveBeenCalled();
          expect(generateJsonWithAdapter).toHaveBeenCalledTimes(mode === 'crash' ? 2 : 1);
          expect(chats[0].scenarioState!.quietPlanWake?.actorId).toBe(mode === 'crash' ? 'b' : 'a');
          if (mode === 'crash') expect(chats[0].runtimeEventsV2?.at(-1)?.actorIds).toEqual(['b']);
        } finally { host.dispose(); }
        return;
      }
      await run(room);
      await run(room);
      await run(chats[0]);
      await run(chats[0]);
      if (mode === 'order') {
        for (const id of ['b', 'a']) {
          const wake = chats[0].scenarioState!.quietPlanWake!;
          expect(wake.actorId).toBe(id);
          expect(wake.followUpId).toBeTruthy();
          vi.setSystemTime(wake.at);
          await run(chats[0]);
          const prompt = JSON.stringify(vi.mocked(generateJsonWithAdapter).mock.calls.at(-1)![0].messages);
          expect(prompt).toContain(id === 'b' ? '书架' : '小印');
          expect(prompt).not.toContain(id === 'a' ? '书架' : '小印');
        }
        expect(generateJsonWithAdapter).toHaveBeenCalledTimes(4);
        return;
      }
      const count = mode === 'skip' || mode === 'trimmed' || mode === 'invalid' ? 2 : 1;
      expect(generateJsonWithAdapter).toHaveBeenCalledTimes(count);
      const results = chats[0].runtimeEventsV2?.filter(e => 'artifactType' in e.payload && e.payload.artifactType === 'life_step');
      if (mode === 'manual' || mode === 'revoked') expect(results).toHaveLength(0);
      else {
        expect(results?.map(e => e.actorIds?.[0])).toEqual(mode === 'unavailable' ? ['b'] : room.memberIds.slice(0, count));
        if (count === 2) {
          expect(results?.[0].payload).toMatchObject({ choice: mode === 'invalid' ? 'rejected' : 'skip' });
          expect(JSON.stringify(vi.mocked(generateJsonWithAdapter).mock.calls[1][0].messages)).not.toContain('棉纸');
        }
      }
    } finally { useMessageStore.setState(previous); }
  });

  it.each(['interest', 'interest-withdrawn', 'natural', 'willing', 'private-only', 'not-willing', 'disabled', 'manual', 'revoked', 'withdrawn', 'restarted', 'late', 'changed'])(
    'only reconsiders an authorized plan after natural silence (%s)', async mode => {
      const previous = useMessageStore.getState();
      const chat = chats[0];
      const content = '我想用棉纸试印藏书印。';
      const message: Message = { id: 'source', chatId: chat.id, type: 'ai', senderId: 'a', senderName: '甲',
        timestamp: Date.now(), content, emotion: 0, isDeleted: false, metadata: {
          memoryAudience: ['user', 'a'], activityUpdate: { title: '刻印', kind: 'activity',
            status: 'planned', durationMinutes: 30, evidenceText: content },
        } };
      actor.generationPreferences = { diaries: 'on', moments: 'off' };
      chat.lastMessageAt = message.timestamp;
      const offering = mode === 'willing' || mode === 'not-willing';
      const completes = offering || mode === 'interest' || mode === 'natural' || mode === 'private-only';
      chat.scenarioState = { allowQuietPlans: offering ? 'offer' : mode !== 'disabled' };
      const change = applyPresenceUpdateToTransition({ chat, message, characters: [actor],
        transition: { chatPatch: {}, characterPatches: [], runtimeEvents: [] } });
      if (mode.startsWith('interest')) {
        message.content = '棉纸的触感很特别。';
        delete message.metadata!.activityUpdate;
        const interest = rememberInterest(chat, actor.id, [message], '棉纸');
        expect(interest?.runtimeEventsV2.upserts[0]).toMatchObject({ visibility: 'role_private', actorIds: ['a'] });
        chat.runtimeEventsV2 = interest?.runtimeEventsV2.upserts;
      } else Object.assign(chat, change.chatPatch);
      Object.assign(chat, mode === 'manual' ? { isActive: false } : afterGroupSilence(chat, Date.now()));
      const wake = chat.scenarioState?.quietPlanWake;
      if (mode !== 'disabled' && mode !== 'manual') expect(wake?.at).toBe(Date.now() + 2 * 86400000);
      else expect(wake).toBeFalsy();
      const scheduler = createApplicationSocialScheduler();
      const publicFlow = vi.fn();
      const errors = vi.fn();
      const source = ops();
      const onWilling = vi.fn();
      const run = (room: GroupChat) => runQuietGroupPlan(room, source, new AbortController().signal, onWilling);
      const initial = structuredClone(chat);
      vi.mocked(generateJsonWithAdapter).mockImplementation(async () => {
        if (mode === 'late') Object.assign(chats[0], clearQuietWake(chats[0]));
        return JSON.stringify({ choice: 'plan', text: '我想先试一小块棉纸。', discuss: mode === 'willing' || mode === 'private-only' });
      });
      try {
        useMessageStore.setState({ messages: [message] });
        scheduler.update(chats, publicFlow, errors, run);
        await vi.advanceTimersByTimeAsync(2 * 86400000 - 1);
        expect(generateJsonWithAdapter).not.toHaveBeenCalled();
        if (mode === 'revoked') chat.scenarioState.allowQuietPlans = false;
        if (mode === 'withdrawn' || mode === 'interest-withdrawn') useMessageStore.setState({ messages: [{ ...message, isDeleted: true }] });
        if (mode === 'restarted') chat.isActive = true;
        if (mode === 'changed') chat.lastMessageAt++;
        scheduler.update(chats, publicFlow, errors, run);
        await vi.advanceTimersByTimeAsync(1);
        if (completes) expect(generateJsonWithAdapter).toHaveBeenCalledTimes(1);
        await run(initial);
        expect(errors).not.toHaveBeenCalled();
        expect(generateJsonWithAdapter).toHaveBeenCalledTimes(completes || mode === 'late' ? 1 : 0);
        expect(onWilling).toHaveBeenCalledTimes(mode === 'willing' ? 1 : 0);
        expect(publicFlow).not.toHaveBeenCalled();
        const choices = chats[0].runtimeEventsV2?.filter(e => 'artifactType' in e.payload && e.payload.artifactType === 'life_step');
        expect(choices).toHaveLength(completes ? 1 : 0);
        if (mode === 'interest') {
          expect(vi.mocked(generateJsonWithAdapter).mock.calls[0][0].systemPrompt).toContain('只是一个话题');
          expect(diaryActivities(chats, 'a', Date.now(), () => [message]).filter(m => m.sourceTag === 'private_decision')).toHaveLength(1);
          expect(diaryActivities(chats, 'a', Date.now(), () => [message]).some(m => m.sourceTag === 'personal_activity')).toBe(false);
        }
        if (mode === 'natural') {
          expect(choices?.[0]).toMatchObject({ visibility: 'role_private', actorIds: ['a'], evidenceMessageIds: ['source'] });
          expect(chats[0].isActive).toBe(false);
        }
      } finally {
        scheduler.dispose();
        useMessageStore.setState(previous, true);
      }
    });

  it.each(['private','discuss','withdraw','disabled','skip'])('advances a quiet plan once without a post (%s)', async mode => {
    const previous = useMessageStore.getState();
    const chat = chats[0];
    chat.memberIds = ['a','b'];
    const content = '下次想用棉纸试印藏书印。';
    const message: Message = { id: 'seed', chatId: chat.id, type: 'ai', senderId: 'a', senderName: '甲',
      content, isDeleted: false, emotion: 0, timestamp: Date.now(),
      metadata: { memoryAudience: ['user','a','b'], activityUpdate: { title: '刻藏书印', kind: 'activity',
        status: 'planned', durationMinutes: 30, evidenceText: content } } };
    actor.generationPreferences = { moments: 'off', diaries: mode === 'disabled' ? 'off' : 'on' };
    const change = applyPresenceUpdateToTransition({ chat, message, characters: [actor], now: Date.now(),
      transition: { chatPatch: {}, characterPatches: [], runtimeEvents: [] } });
    Object.assign(chat, change.chatPatch);
    chat.memberIds = ['a'];
    const text = '我刚用棉纸试印了一角。';
    vi.mocked(generateJsonWithAdapter).mockImplementation(async () => {
      if (mode === 'withdraw') useMessageStore.setState({ messages: [{ ...message, isDeleted: true }] });
      return JSON.stringify({ choice: mode === 'skip' ? 'skip' : 'action', text, discuss: mode === 'discuss' });
    });
    try {
      useMessageStore.setState({ messages: [message] });
      await runDailyMomentFlow(chat.id, ops());
      expect(generateJsonWithAdapter).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(3 * 86400000);
      await runDailyMomentFlow(chat.id, ops());
      await vi.advanceTimersByTimeAsync(3 * 86400000);
      await runDailyMomentFlow(chat.id, ops());
      expect(generateJsonWithAdapter).toHaveBeenCalledTimes(mode === 'disabled' ? 0 : 1);
      expect(projectWorldMoments(chats, [actor])).toEqual([]);
      const diary = () => diaryActivities(chats, 'a', Date.now(), currentActivityMessages).map(m => m.text);
      expect(diary().includes(text)).toBe(mode === 'private' || mode === 'discuss');
      const turn = { ...message, senderId: 'b', addressedTargetIds: ['a'], content: '上次说的藏书印后来怎么样了？', timestamp: Date.now() };
      expect((await peerActivityCue({ ...chats[0], memberIds: ['a','b'] }, 'a', turn, [], ['藏书印'])).includes(text)).toBe(mode === 'discuss');
      useMessageStore.setState({ messages: [] });
      expect(diary()).toEqual([]);
    } finally { useMessageStore.setState(previous, true); }
  });

  it('does not publish inferred perspectives or diary choices even if mislabelled public', () => {
    for (const sourceTag of ['private_decision','life_step','llm_memory_character_perspective','peer_exchange']) {
      expect(getDailyMomentMemories({ ...actor, layeredMemories: [memory({ sourceTag })] }, chats[0])).toEqual([]);
    }
  });

  it.each([true, false])('revisits a published personal plan once, without a self-sustaining loop (publish=%s)', async publish => {
    const text = '想试试在小陶盆里种薄荷。';
    vi.mocked(generateJsonWithAdapter).mockResolvedValueOnce(JSON.stringify({ publish: true, text, revisitDays: 3 }))
      .mockResolvedValueOnce(JSON.stringify({ publish, text: '换个主意，先试试水培。', privateNote: '我想先试试水培。', revisitDays: 2 }));
    if (publish) vi.mocked(generateJsonWithAdapter).mockResolvedValueOnce('{"supported":true}');
    await runDailyMomentFlow('room-a', ops());
    await vi.advanceTimersByTimeAsync(2 * 86400000);
    await runDailyMomentFlow('room-a', ops());
    expect(generateJsonWithAdapter).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(86400000);
    await runDailyMomentFlow('room-a', ops());
    expect(vi.mocked(generateJsonWithAdapter).mock.calls[1][0].messages[0].content).toContain(text);
    expect(projectWorldMoments(chats, [actor])).toHaveLength(publish ? 2 : 1);
    const { diaryDecisions } = await import('./publishedMomentMemory');
    expect(diaryDecisions(chats, actor.id, Date.now()).map(m => m.text)).toEqual(publish ? [] : ['我想先试试水培。']);
    expect(diaryDecisions(chats, 'other', Date.now())).toEqual([]);
    expect(JSON.stringify(projectWorldMoments(chats, [actor]))).not.toContain('我想先试试水培');
    expect(diaryDecisions(chats.map(c => ({ ...c, runtimeEventsV2: c.runtimeEventsV2?.filter(e =>
      (e.payload as Record<string, unknown>).artifactType !== 'moment_text') })), actor.id, Date.now())).toEqual([]);
    await vi.advanceTimersByTimeAsync(3 * 86400000);
    await runDailyMomentFlow('room-a', ops());
    expect(generateJsonWithAdapter).toHaveBeenCalledTimes(publish ? 3 : 2);
    expect(getDailyMomentMemories(actor, chats[0])).toEqual([]);
  });

  it('drops unsupported public progress before images and cannot retry the same post', async () => {
    vi.mocked(generateJsonWithAdapter).mockResolvedValueOnce('{"publish":true,"text":"想试试在小陶盆里种薄荷。","revisitDays":3}')
      .mockResolvedValueOnce('{"publish":true,"text":"已经换好盆了。","privateNote":"我想再换一个。"}')
      .mockResolvedValueOnce('{"supported":false}');
    await runDailyMomentFlow('room-a', ops());
    const images = vi.mocked(generateImageWithAdapter).mock.calls.length;
    await vi.advanceTimersByTimeAsync(4 * 86400000);
    await runDailyMomentFlow('room-a', ops());
    await runDailyMomentFlow('room-a', ops());
    expect(generateJsonWithAdapter).toHaveBeenCalledTimes(3);
    expect(generateImageWithAdapter).toHaveBeenCalledTimes(images);
    expect(projectWorldMoments(chats,[actor])).toHaveLength(1);
    expect(JSON.stringify(chats)).not.toContain('我想再换一个');
  });

  it('discards a removed source and ignores a joke or a temporary claim', async () => {
    vi.mocked(generateJsonWithAdapter).mockResolvedValueOnce('{"publish":true,"text":"打算种薄荷","revisitDays":2}');
    await runDailyMomentFlow('room-a', ops());
    chats[0] = { ...chats[0], runtimeEventsV2: chats[0].runtimeEventsV2?.filter(event =>
      (event.payload as Record<string, unknown>).artifactType !== 'moment_text') };
    await vi.advanceTimersByTimeAsync(3 * 86400000);
    actor.layeredMemories = [memory({ sourceType: 'joke' }), memory({ sourceType: 'temporary' })];
    await runDailyMomentFlow('room-a', ops());
    expect(generateJsonWithAdapter).toHaveBeenCalledOnce();
  });

  it('publishes actual generated text without user attention and does not replay its candidate', async () => {
    await runDailyMomentFlow('room-a', ops());
    expect(generateJsonWithAdapter).toHaveBeenCalledOnce();
    expect(vi.mocked(generateJsonWithAdapter).mock.calls[0][0].messages[0].content).toContain(actor.layeredMemories![0].text);
    expect(projectWorldMoments(chats, [actor])).toMatchObject([{ text: '今天这缕茉莉花香，先记下来。' }]);
    expect(hasPendingAutoSocialEventCandidate(chats[0])).toBe(false);
    await runDailyMomentFlow('room-a', ops());
    expect(generateJsonWithAdapter).toHaveBeenCalledOnce();
    expect(chats[0].lastMessageAt).toBe(1);
  });

  it('lets the model share ordinary daily life without requiring novelty', async () => {
    await runDailyMomentFlow('room-a', ops());
    const request = vi.mocked(generateJsonWithAdapter).mock.calls[0][0];
    expect(request.systemPrompt).toContain('朋友圈不需要重大事件、独特见解或新鲜感');
    expect(request.systemPrompt).toContain('闲着想找人聊两句');
    expect(request.systemPrompt).toContain('不补写拍照');
    expect(request.messages[0].content).not.toContain('拿不准就不发');
    expect(projectWorldMoments(chats, [actor])).toHaveLength(1);
  });

  it('reconsiders a legacy strict skip once and respects the new decline', async () => {
    vi.mocked(generateJsonWithAdapter).mockResolvedValue('{"publish":false,"text":""}');
    await runDailyMomentFlow('room-a', ops());
    chats[0] = { ...chats[0], runtimeEventsV2: chats[0].runtimeEventsV2!.map((event) => {
      if ((event.payload as { artifactType?: string }).artifactType !== 'daily_moment_skip') return event;
      return { ...event, payload: { ...event.payload, decisionPolicyVersion: undefined } };
    }).filter((event) => (event.payload as { artifactType?: string }).artifactType !== 'daily_moment_processed') };
    await runDailyMomentFlow('room-a', ops());
    expect(generateJsonWithAdapter).toHaveBeenCalledTimes(2);
    await runDailyMomentFlow('room-a', ops());
    expect(generateJsonWithAdapter).toHaveBeenCalledTimes(2);
    expect(projectWorldMoments(chats, [actor])).toEqual([]);
  });

  it('does not publish or reconsider unchanged memories when the model declines', async () => {
    vi.mocked(generateJsonWithAdapter).mockResolvedValue('{"publish":false,"text":""}');
    await runDailyMomentFlow('room-a', ops());
    expect(projectWorldMoments(chats, [actor])).toEqual([]);
    chats[0] = { ...chats[0], runtimeEventsV2: retainRuntimeEvents(chats[0].runtimeEventsV2 || [], 0) };
    await runDailyMomentFlow('room-a', ops());
    expect(generateJsonWithAdapter).toHaveBeenCalledOnce();
    actor.layeredMemories = [...actor.layeredMemories!, memory({ id: 'new-memory', updatedAt: Date.now() - 2 * 60 * 60_000,
      text: '今天完成一件值得纪念的事情。' })];
    await runDailyMomentFlow('room-a', ops());
    expect(generateJsonWithAdapter).toHaveBeenCalledTimes(2);
  });

  it('rejects malformed model decisions without publishing', async () => {
    vi.mocked(generateJsonWithAdapter).mockResolvedValue('{"publish":true,"text":""}');
    await expect(runDailyMomentFlow('room-a', ops())).rejects.toMatchObject({
      message: '每日朋友圈生成失败（a / 校验发布判断与正文）',
      failures: [{ actorId: 'a', stage: '校验发布判断与正文', error: expect.objectContaining({ message: '朋友圈模型未返回有效正文' }) }],
    });
    expect(projectWorldMoments(chats, [actor])).toEqual([]);
  });

  it('keeps old public memories but filters private, user, uncertain, archived and unrelated memories', () => {
    actor.layeredMemories = [memory(), memory({ visibility: 'private', text: '秘密' }),
      memory({ subjectIds: ['user'], text: '用户私事' }), memory({ subjectOwner: 'user', text: '用户资料' }),
      memory({ validity: 'uncertain', text: '不确定' }), memory({ archivedAt: 1, text: '归档' }),
      memory({ updatedAt: Date.now() - 86400000, text: '昨天' }),
      memory({ ownerId: 'b', subjectIds: ['b'], text: '旁人' })];
    expect(getDailyMomentMemories(actor, chats[0])).toEqual([actor.layeredMemories[0].text, '昨天']);
  });

  it('deduplicates public memories across the actor and room without disclosing private candidates', async () => {
    const text = actor.layeredMemories![0].text;
    chats[0].layeredMemories = [memory({ id: 'copy', text: ' ' + text }), memory({ id: 'secret', text: '私下的约定', visibility: 'pair_private' })];
    expect(getDailyMomentMemories(actor, chats[0])).toEqual([text]);
    await runDailyMomentFlow('room-a', ops());
    const input = vi.mocked(generateJsonWithAdapter).mock.calls[0][0].messages[0].content;
    expect(input).not.toContain('私下的约定');
    expect(input.split(text)).toHaveLength(2);
  });

  it('resumes memories after several closed days and displays a later historical time only once', async () => {
    const sourceAt = Date.now() - 5 * 86_400_000;
    actor.layeredMemories = [memory({ createdAt: sourceAt, updatedAt: sourceAt,
      text: '前些天在群里聊到茉莉花香。' })];
    await runDailyMomentFlow('room-a', ops());
    const moment = chats[0].runtimeEventsV2!.find((event) => (event.payload as { artifactType?: string }).artifactType === 'moment_text')!;
    expect(moment.createdAt).toBeGreaterThan(sourceAt);
    expect(moment.createdAt).toBeLessThan(Date.now() - 4 * 86_400_000);
    expect(moment.payload).toMatchObject({ processedAt: Date.now(), processedThroughAt: sourceAt });
    expect(vi.mocked(generateJsonWithAdapter).mock.calls[0][0].messages[0].content).toContain('前些天在群里聊到茉莉花香');
    chats[0].runtimeEventsV2 = retainRuntimeEvents(chats[0].runtimeEventsV2!, 0);
    await vi.advanceTimersByTimeAsync(86_400_000);
    await runDailyMomentFlow('room-a', ops());
    expect(generateJsonWithAdapter).toHaveBeenCalledOnce();
  });

  it('uses actual processing time for the daily limit when an old post is backdated', async () => {
    const sourceAt = Date.now() - 5 * 86_400_000;
    actor.layeredMemories = [memory({ createdAt: sourceAt, updatedAt: sourceAt })];
    await runDailyMomentFlow('room-a', ops());
    actor.layeredMemories = [...actor.layeredMemories!, memory({ id: 'today', createdAt: Date.now() - 60 * 60_000,
      updatedAt: Date.now() - 60 * 60_000, text: '今天又有了新想法。' })];
    await runDailyMomentFlow('room-a', ops());
    expect(generateJsonWithAdapter).toHaveBeenCalledOnce();
    const guard = resolvePostMomentPublishGuard({ chat: chats[0], actor,
      payload: { eventKind: 'post_moment', initiatorId: actor.id, participantIds: [actor.id], reasonType: 'test',
        confidence: 1, urgency: 'soon', seedIntent: 'test', visibilityPlan: 'public' } });
    expect(guard).toMatchObject({ allow: false, reasonType: 'world_attention_moment_spam_window' });
  });

  it('resumes an overdue appointment after five closed days with a short independent delay', async () => {
    const other = { ...actor, id: 'b', name: '乙', layeredMemories: [] } as AICharacter;
    const sharedOps = { ...ops(), getCharacters: () => [actor, other] };
    const first = await runDailyMomentFlow('room-a', sharedOps);
    expect(first?.nextCheckAt).toBeGreaterThan(Date.now());
    chats[0].runtimeEventsV2 = retainRuntimeEvents(chats[0].runtimeEventsV2!, 0);
    await vi.advanceTimersByTimeAsync(5 * 86_400_000);
    const resumed = await runDailyMomentFlow('room-a', sharedOps);
    expect(resumed?.nextCheckAt).toBeGreaterThan(Date.now());
    expect(resumed!.nextCheckAt! - Date.now()).toBeLessThan(15 * 60_000);
    expect(generateJsonWithAdapter).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(resumed!.nextCheckAt! - Date.now());
    await runDailyMomentFlow('room-a', sharedOps);
    expect(projectWorldMoments(chats, [actor])).toHaveLength(1);
  });

  it('staggered overdue appointments remain independent for multiple characters', async () => {
    const other = { ...actor, id: 'b', name: '乙', layeredMemories: [memory({
      id: 'memory-b', ownerId: 'b', subjectIds: ['b'], text: '乙在群里记录了一件小事。',
    })] } as AICharacter;
    chats[0].memberIds = ['a', 'b'];
    const sharedOps = { ...ops(), getCharacters: () => [actor, other],
      loadCharacter: vi.fn(async (id: string) => id === 'a' ? actor : other) };
    await runDailyMomentFlow('room-a', sharedOps);
    await vi.advanceTimersByTimeAsync(5 * 86_400_000);
    await runDailyMomentFlow('room-a', sharedOps);
    const appointments = chats[0].runtimeEventsV2!.filter((event) => {
      const payload = event.payload as { artifactType?: string; resumedAt?: number };
      return payload.artifactType === 'daily_moment_schedule' && payload.resumedAt;
    }).map((event) => (event.payload as { readyAt: number }).readyAt);
    expect(appointments).toHaveLength(2);
    expect(new Set(appointments).size).toBe(2);
    expect(appointments.every((readyAt) => readyAt > Date.now() && readyAt < Date.now() + 15 * 60_000)).toBe(true);
  });

  it('remembers an old declined batch across restarts and handles a new memory later', async () => {
    const sourceAt = Date.now() - 12 * 86_400_000;
    actor.layeredMemories = [memory({ createdAt: sourceAt, updatedAt: sourceAt })];
    vi.mocked(generateJsonWithAdapter).mockResolvedValueOnce('{"publish":false,"text":""}');
    await runDailyMomentFlow('room-a', ops());
    chats[0].runtimeEventsV2 = retainRuntimeEvents(chats[0].runtimeEventsV2!, 0);
    await vi.advanceTimersByTimeAsync(3 * 86_400_000);
    await runDailyMomentFlow('room-a', ops());
    expect(generateJsonWithAdapter).toHaveBeenCalledOnce();
    actor.layeredMemories = [...actor.layeredMemories!, memory({ id: 'new', createdAt: Date.now() - 3 * 60 * 60_000,
      updatedAt: Date.now() - 3 * 60 * 60_000, text: '后来又闻到茉莉花香。' })];
    await runDailyMomentFlow('room-a', ops());
    expect(generateJsonWithAdapter).toHaveBeenCalledTimes(2);
    expect(projectWorldMoments(chats, [actor])).toHaveLength(1);
  });

  it('continues a backlog beyond six memories without discarding older unprocessed entries', async () => {
    actor.layeredMemories = Array.from({ length: 8 }, (_, index) => memory({
      id: `backlog-${index}`, text: `第 ${index + 1} 条公开记忆`,
      createdAt: Date.now() - (20 - index) * 60 * 60_000,
      updatedAt: Date.now() - (20 - index) * 60 * 60_000,
    }));
    vi.mocked(generateJsonWithAdapter).mockResolvedValueOnce('{"publish":false,"text":""}');
    await runDailyMomentFlow('room-a', ops());
    expect(vi.mocked(generateJsonWithAdapter).mock.calls[0][0].messages[0].content).toContain('第 1 条公开记忆');
    expect(vi.mocked(generateJsonWithAdapter).mock.calls[0][0].messages[0].content).not.toContain('第 7 条公开记忆');
    await runDailyMomentFlow('room-a', ops());
    expect(vi.mocked(generateJsonWithAdapter).mock.calls[1][0].messages[0].content).toContain('第 7 条公开记忆');
    expect(projectWorldMoments(chats, [actor])).toHaveLength(1);
  });

  it('allows only one room to generate for a shared character', async () => {
    chats.push({ ...chats[0], id: 'room-b' });
    await Promise.all([runDailyMomentFlow('room-b', ops()), runDailyMomentFlow('room-a', ops()), runDailyMomentFlow('room-a', ops())]);
    expect(generateJsonWithAdapter).toHaveBeenCalledOnce();
    expect(projectWorldMoments(chats, [actor])).toHaveLength(1);
  });

  it('waits 18 minutes after the latest group message and then publishes', async () => {
    chats[0].lastMessageAt = Date.now();
    const first = await runDailyMomentFlow('room-a', ops());
    expect(first?.nextCheckAt).toBe(Date.now() + 18 * 60_000);
    expect(generateJsonWithAdapter).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(18 * 60_000);
    await runDailyMomentFlow('room-a', ops());
    expect(projectWorldMoments(chats, [actor])).toHaveLength(1);
  });

  it('keeps independent appointments across checks and retention without a serial character cooldown', async () => {
    const other = { ...actor, id: 'b', name: '乙', layeredMemories: [memory({
      id: 'memory-b', ownerId: 'b', subjectIds: ['b'],
    })] } as AICharacter;
    chats[0].memberIds = ['a', 'b'];
    const sharedOps = { ...ops(), getCharacters: () => [actor, other],
      loadCharacter: vi.fn(async (id: string) => id === 'a' ? actor : other) };
    const first = await runDailyMomentFlow('room-a', sharedOps);
    expect(projectWorldMoments(chats, [actor, other])).toHaveLength(0);
    const schedules = chats[0].runtimeEventsV2!.filter((event) => (event.payload as Record<string, unknown>).artifactType === 'daily_moment_schedule');
    expect(schedules).toHaveLength(2);
    expect(first?.nextCheckAt).toBeGreaterThan(Date.now());
    expect(first?.nextCheckAt).toBeLessThanOrEqual(Date.now() + 2 * 60 * 60_000);
    chats[0].runtimeEventsV2 = retainRuntimeEvents(chats[0].runtimeEventsV2!, 0);
    expect((await runDailyMomentFlow('room-a', sharedOps))?.nextCheckAt).toBe(first?.nextCheckAt);
    await vi.advanceTimersByTimeAsync(first!.nextCheckAt! - Date.now());
    const second = await runDailyMomentFlow('room-a', sharedOps);
    expect(projectWorldMoments(chats, [actor, other])).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(second!.nextCheckAt! - Date.now());
    await runDailyMomentFlow('room-a', sharedOps);
    expect(projectWorldMoments(chats, [actor, other])).toHaveLength(2);
  });

  it('saves appointments when randomUUID is unavailable in an insecure browser context', async () => {
    let byteSeed = 0;
    const getRandomValues = vi.fn((bytes: Uint8Array) => {
      for (let index = 0; index < bytes.length; index += 1) bytes[index] = byteSeed++;
      return bytes;
    });
    vi.stubGlobal('crypto', { randomUUID: undefined, getRandomValues });
    const other = { ...actor, id: 'b', name: '乙', layeredMemories: [memory({
      id: 'memory-b', ownerId: 'b', subjectIds: ['b'],
    })] } as AICharacter;
    chats[0].memberIds = ['a', 'b'];
    const sharedOps = { ...ops(), getCharacters: () => [actor, other],
      loadCharacter: vi.fn(async (id: string) => id === 'a' ? actor : other) };

    await expect(runDailyMomentFlow('room-a', sharedOps)).resolves.toMatchObject({ nextCheckAt: expect.any(Number) });
    const schedules = chats[0].runtimeEventsV2!.filter((event) => (event.payload as Record<string, unknown>).artifactType === 'daily_moment_schedule');
    expect(schedules).toHaveLength(2);
    expect(new Set(schedules.map((event) => event.id)).size).toBe(2);
    expect(getRandomValues).toHaveBeenCalledTimes(2);
  });

  it('rechecks chat activity when the model returns', async () => {
    vi.mocked(generateJsonWithAdapter).mockImplementationOnce(async () => {
      chats[0].lastMessageAt = Date.now();
      return '{"publish":true,"text":"暂缓发布"}';
    });
    const result = await runDailyMomentFlow('room-a', ops());
    expect(result?.nextCheckAt).toBe(Date.now() + 18 * 60_000);
    expect(projectWorldMoments(chats, [actor])).toEqual([]);
  });

  it('stores real image media on image days', async () => {
    vi.setSystemTime(new Date(2026, 9, 15, 14));
    actor.layeredMemories = [memory({ text: '群聊长期拉扯：甲与乙争论旧事。' })];
    profiles.push({ ...DEFAULT_IMAGE_AI_PROFILE, model: 'test-image', apiKey: 'test-key' });
    await runDailyMomentFlow('room-a', ops());
    expect(generateImageWithAdapter).toHaveBeenCalledOnce();
    const imagePrompt = vi.mocked(generateImageWithAdapter).mock.calls[0][0].prompt;
    expect(imagePrompt).toContain('今天这缕茉莉花香，先记下来');
    expect(imagePrompt).not.toContain('群聊长期拉扯');
    expect(persistGeneratedMomentMedia).toHaveBeenCalledOnce();
    expect(projectWorldMoments(chats, [actor])[0].media).toMatchObject([{ url: 'local-thumb', fullUrl: 'local-image', assetId: 'local-image' }]);
  });

  it('publishes text and reports image failure', async () => {
    vi.setSystemTime(new Date(2026, 9, 15, 14));
    actor.layeredMemories = [memory()];
    profiles.push({ ...DEFAULT_IMAGE_AI_PROFILE, model: 'test-image', apiKey: 'test-key' });
    vi.mocked(generateImageWithAdapter).mockRejectedValue(new Error('image unavailable'));
    await runDailyMomentFlow('room-a', ops());
    expect(onImageError).toHaveBeenCalledOnce();
    expect(projectWorldMoments(chats, [actor])).toHaveLength(1);
    expect(projectWorldMoments(chats, [actor])[0].media).toEqual([]);
  });

  it('keeps model failures retryable and never publishes template text', async () => {
    const cause = Object.assign(new Error('text unavailable'), { diagnostic: { status: 429, code: 'rate_limit' } });
    vi.mocked(generateJsonWithAdapter).mockRejectedValueOnce(cause);
    const error = await runDailyMomentFlow('room-a', ops()).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(DailyMomentFlowError);
    expect(error).toMatchObject({
      message: '每日朋友圈生成失败（a / 请求发布判断与正文：HTTP 429）',
      errors: [cause],
      failures: [{ actorId: 'a', stage: '请求发布判断与正文', error: cause, provider: profiles[0].provider, model: 'test-model' }],
    });
    expect(projectWorldMoments(chats, [actor])).toEqual([]);
    await runDailyMomentFlow('room-a', ops());
    expect(projectWorldMoments(chats, [actor])).toHaveLength(1);
  });

  it('rechecks feature settings when the model finishes', async () => {
    vi.mocked(generateJsonWithAdapter).mockImplementationOnce(async () => {
      actor = { ...actor, generationPreferences: { moments: 'off' } };
      return '{"publish":true,"text":"不应发布"}';
    });
    await runDailyMomentFlow('room-a', ops());
    expect(projectWorldMoments(chats, [actor])).toEqual([]);
  });

  it('discards a late publication when the room has become a closed scenario', async () => {
    vi.mocked(generateJsonWithAdapter).mockImplementationOnce(async () => {
      chats[0] = createTestChat({ ...chats[0], mode: 'werewolf', sessionKind: {
        topology: 'group', family: 'deduction', scenarioId: 'werewolf-classic', surfaceProfile: 'text',
      } });
      return '{"publish":true,"text":"不应发布"}';
    });
    await runDailyMomentFlow('room-a', ops());
    expect(generateJsonWithAdapter).toHaveBeenCalledOnce();
    expect(generateImageWithAdapter).not.toHaveBeenCalled();
    expect(projectWorldMoments(chats, [actor])).toEqual([]);
  });

  it('does not publish into a switched account after generation', async () => {
    let current = true;
    vi.mocked(generateJsonWithAdapter).mockImplementationOnce(async () => {
      current = false;
      return '{"publish":true,"text":"旧账号动态"}';
    });
    await runDailyMomentFlow('room-a', { ...ops(), isCurrentSource: () => current });
    expect(projectWorldMoments(chats, [actor])).toEqual([]);
    expect(generateImageWithAdapter).not.toHaveBeenCalled();
  });

  it('does not publish twice when ordinary runtime history is trimmed', async () => {
    await runDailyMomentFlow('room-a', ops());
    chats[0] = { ...chats[0], runtimeEventsV2: retainRuntimeEvents(chats[0].runtimeEventsV2 || [], 0) };
    expect(hasPendingAutoSocialEventCandidate(chats[0])).toBe(false);
    await runDailyMomentFlow('room-a', ops());
    expect(generateJsonWithAdapter).toHaveBeenCalledOnce();
    expect(projectWorldMoments(chats, [actor])).toHaveLength(1);
  });

  it.each([true, false])('lets the model decide at night for a daytime worker: publish=%s', async (publish) => {
    vi.setSystemTime(new Date(2026, 9, 14, 6));
    actor.background = '白天上班的普通职员';
    actor.layeredMemories = [memory()];
    vi.mocked(generateJsonWithAdapter).mockResolvedValue(JSON.stringify({ publish, text: publish ? '今天的小惊喜。' : '' }));
    await runDailyMomentFlow('room-a', ops());
    expect(generateJsonWithAdapter).toHaveBeenCalledOnce();
    expect(vi.mocked(generateJsonWithAdapter).mock.calls[0][0].messages[0].content).toContain('Current device-local time:');
    expect(projectWorldMoments(chats, [actor])).toHaveLength(publish ? 1 : 0);
  });
});
