import { afterEach, expect, it, vi } from 'vitest';
import { createTestChat, createTestCharacter } from '../test/fixtures';
import type { Message } from '../types/message';
import type { RuntimeEventV2 } from '../types/runtimeEvent';
import { DEFAULT_AI_PROFILE } from '../types/settings';
import { useChatStore } from '../stores/useChatStore';
import { useMessageStore } from '../stores/useMessageStore';
import { useCharacterStore } from '../stores/useCharacterStore';
import { useSettingsStore } from '../stores/useSettingsStore';
import { hasMultipleOpeningQuestions, planProactiveOpening, supportedShare } from './proactiveOpening';
import { runOpeningTick } from './proactiveOpeningRuntime';
import { getCompanionshipRuntimeConfig, setCompanionshipRuntimeConfig } from './companionshipRuntimeConfig';
import { updateSourceChatAfterPostMoment } from './directSessionRuntime';
import { generateResponse, generateJsonResponse } from './aiClient';

vi.mock('./aiClient', async original => ({ ...await original<typeof import('./aiClient')>(), generateResponse: vi.fn(),
  generateJsonResponse: vi.fn().mockResolvedValue('{"facts":[]}') }));
const now = new Date(2026, 5, 8, 16).getTime();
const start = now - 86400000;
const actor = createTestCharacter({ id: 'a' });
function setup() {
  const id = crypto.randomUUID();
  const event = { kind: 'artifact', conversationId: id, actorIds: ['user'], targetIds: ['a'], createdAt: start };
  const events = [{ ...event, id: 'phase', summary: '关系阶段', payload: { eventType: 'companionship_phase_event',
    characterId: 'a', userId: 'user', action: 'set', phase: 'fond', style: 'friend', confidence: 0.99, decisionSource: 'model' } },
  { ...event, id: 'care', summary: '陶艺课', payload: { eventType: 'companionship_care_topic', characterId: 'a',
    userId: 'user', action: 'opened', topicId: 'pottery', topicText: '第一次陶艺课', urgency: 'normal', feedback: 'welcome',
    dueAt: now - 60000, sourceMessageIds: ['u'], decisionSource: 'model' } }] as RuntimeEventV2[];
  const chat = createTestChat({ id, type: 'direct', memberIds: ['a'], lastMessageAt: start + 1, runtimeEventsV2: events });
  const user: Message = { type: 'user', senderId: 'user', senderName: '用户', chatId: id, id: 'u', timestamp: start,
    content: '明早去上第一次陶艺课，回来你可以问问我捏了什么。', metadata: { memoryAudience: ['user', 'a'] }, isDeleted: false, emotion: 0 };
  const messages: Message[] = [user, { ...user, type: 'ai', senderId: 'a', timestamp: start + 1, id: 'a', content: '好呀。' }];
  const group = createTestChat({ id: 'group', memberIds: ['a'] });
  const plan = (visible = messages) => planProactiveOpening(chat, actor, messages, [chat, group], now, () => visible);
  return { chat, user, messages, plan, group };
}

const config = getCompanionshipRuntimeConfig();
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setCompanionshipRuntimeConfig(config);
});

it('requires an attributable source, respects space and does not chase silence', () => {
  const { user, messages, plan } = setup();
  expect(plan()?.topic?.id).toBe('pottery');
  expect(plan()?.instruction).toContain('不列举各种可能');
  expect(plan()?.instruction).toContain('捏了什么');
  expect(plan()?.instruction).toContain('条件句');
  const generic = plan([{ ...user, content:'我明天想去陶艺课，回来可以问问我。' }]);
  expect(generic?.instruction).toContain('有没有成行');
  expect(generic?.instruction).not.toContain('不要先问是否成行');
  expect(plan()?.instruction).not.toContain('明早');
  expect(plan()?.instruction).toContain(new Date(start).toLocaleString('zh-CN'));
  expect(plan()?.instruction).toContain(new Date(now).toLocaleDateString('zh-CN'));
  expect(plan([])).toBeUndefined();
  messages[1].metadata = { proactiveOpening: true };
  expect(plan()).toBeUndefined();
  messages[1].metadata = {};
  setCompanionshipRuntimeConfig({ enableProactiveCare: false });
  expect(plan()).toBeUndefined();
  setCompanionshipRuntimeConfig(config);
  user.content = '今天想安静一下，先别问了。';
  expect(plan()).toBeUndefined();
});

it('only uses a related public post of this actor and a visible direct user message', () => {
  const { chat, user, group, plan } = setup();
  chat.runtimeEventsV2 = chat.runtimeEventsV2?.slice(0, 1);
  Object.assign(group, updateSourceChatAfterPostMoment(group, {
    eventKind: 'post_moment', initiatorId: 'a', participantIds: ['a'], targetIds: [], reasonType: 'celebration',
    confidence: 0.9, urgency: 'soon', seedIntent: '分享一件小事', visibilityPlan: 'public', expectedArtifacts: ['moment_text'],
    momentText: '窗台上晾着的茉莉花茶凉了。',
  }, actor.name, { createdAt: now - 3600000 }));
  expect(plan()).toBeUndefined();
  user.content = '我也在窗台边喝茉莉花茶。';
  expect(plan()?.instruction).toContain('茉莉花茶');
  expect(plan([])).toBeUndefined();
  group.deletedAt = now;
  expect(plan()).toBeUndefined();
});

it.each(['interrupted', 'normal', 'double', 'explicit-on', 'explicit-off'])('rechecks the background turn before commit (%s)', async scenario => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);
  vi.stubGlobal('document', { hidden: false });
  vi.stubGlobal('navigator', { onLine: true, locks: { request: async (_name: string, _options: unknown, callback: (lock: object) => Promise<unknown>) => callback({}) } });
  const { chat, messages } = setup();
  chat.lastMessageAt += 500; // Commit finished after the message timestamp.
  const saved = [useChatStore.getState(), useMessageStore.getState(), useSettingsStore.getState(), useCharacterStore.getState()] as const;
  try {
    vi.spyOn(useMessageStore.persist, 'hasHydrated').mockReturnValue(true);
    vi.spyOn(useSettingsStore.persist, 'hasHydrated').mockReturnValue(true);
    useChatStore.setState({ chats: [chat], currentChatId: null });
    if (scenario === 'explicit-on') setCompanionshipRuntimeConfig({ enableProactiveCare: false });
    const preference = scenario === 'explicit-on' ? 'on' : scenario === 'explicit-off' ? 'off' : 'follow_global';
    useCharacterStore.setState({ characters: [{ ...actor, generationPreferences: { companionship: preference } }] });
    useSettingsStore.setState({ aiProfiles: [DEFAULT_AI_PROFILE], enableStreamingDisplayAnimation: false });
    useMessageStore.setState({ messages: [], messageWindowsByChatId: { [chat.id]: { messages, lastSyncedAt: start, updatedAt: start } } });
    vi.mocked(generateJsonResponse).mockResolvedValue('{"facts":[]}');
    vi.mocked(generateResponse).mockReset().mockImplementationOnce(async () => {
      vi.setSystemTime(now + 5000);
      if (scenario === 'interrupted') useChatStore.setState({ currentChatId: chat.id });
      if (scenario === 'double') return '{"delivery":"send","messages":[{"content":"捏了什么？手酸不酸？"}],"careFollowUpQuote":"捏了什么？"}';
      return '{"delivery":"send","messages":[{"content":"陶艺课后来去了吗？"}],"careFollowUpQuote":"陶艺课后来去了吗？"}';
    });
    await runOpeningTick(new AbortController().signal);
    expect(generateResponse).toHaveBeenCalledTimes(scenario === 'explicit-off' ? 0 : 1);
    const sent = useMessageStore.getState().messageWindowsByChatId[chat.id].messages.filter(m => m.metadata?.proactiveOpening);
    const expected = scenario === 'normal' || scenario === 'explicit-on';
    expect(sent).toHaveLength(expected ? 1 : 0);
    if (expected) expect(sent[0].metadata?.careFollowUp?.asked).toBe(true);
  } finally {
    useChatStore.setState(saved[0]); useMessageStore.setState(saved[1]);
    useSettingsStore.setState(saved[2]); useCharacterStore.setState(saved[3]);
  }
});

it.each([true, false])('rechecks the private room under its execution lock before saving a quiet choice (%s)', async interrupted => {
  const { runDirectLifeTick } = await import('./proactiveOpeningRuntime');
  const { applyPresenceUpdateToTransition } = await import('./characterPresence');
  const adapter = await import('./aiGenerationAdapter');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);
  vi.stubGlobal('document', { hidden: false });
  vi.stubGlobal('navigator', { onLine: true, locks: { request: async (_name: string, _options: unknown, callback: (lock: object) => Promise<unknown>) => callback({}) } });
  const { chat, messages } = setup();
  const character = createTestCharacter({ id: 'a', generationPreferences: { diaries: 'on', moments: 'off' } });
  chat.runtimeEventsV2 = chat.runtimeEventsV2?.slice(0,1);
  messages[0].content = '我喜欢刻藏书印，想听后续。';
  const seed = messages[1];
  seed.content = '下次想试试刻藏书印。';
  seed.timestamp = now - 3 * 86400000;
  messages[0].timestamp = seed.timestamp - 1;
  chat.lastMessageAt = seed.timestamp;
  seed.metadata = { ...seed.metadata, activityUpdate: { status: 'planned', title: '刻藏书印', kind: 'activity', evidenceText: seed.content } };
  Object.assign(chat, applyPresenceUpdateToTransition({ chat, message: seed, characters: [character], now: seed.timestamp,
    transition: { chatPatch: {}, characterPatches: [], runtimeEvents: [] } }).chatPatch);
  const saved = [useChatStore.getState(), useMessageStore.getState(), useSettingsStore.getState(), useCharacterStore.getState()] as const;
  try {
    vi.spyOn(useMessageStore.persist, 'hasHydrated').mockReturnValue(true);
    vi.spyOn(useSettingsStore.persist, 'hasHydrated').mockReturnValue(true);
    useChatStore.setState({ chats: [chat], currentChatId: null });
    useCharacterStore.setState({ characters: [character] });
    useSettingsStore.setState({ aiProfiles: [DEFAULT_AI_PROFILE] });
    useMessageStore.setState({ messages: [], messageWindowsByChatId: { [chat.id]: { messages, lastSyncedAt: start, updatedAt: start } } });
    const choose = vi.spyOn(adapter, 'generateJsonWithAdapter').mockImplementation(async () => {
      if (interrupted) useChatStore.setState({ currentChatId: chat.id });
      return '{"choice":"plan","text":"我想刻一只猫。","discuss":true}';
    });
    await runDirectLifeTick(new AbortController().signal);
    expect(choose).toHaveBeenCalledOnce();
    const room = useChatStore.getState().getChat(chat.id)!;
    expect(room.runtimeEventsV2?.filter(e => 'artifactType' in e.payload && e.payload.artifactType === 'life_step')).toHaveLength(interrupted ? 0 : 1);
    expect(useMessageStore.getState().messageWindowsByChatId[chat.id].messages).toHaveLength(2);
    if (!interrupted) {
      const opening = () => planProactiveOpening(room, character, messages, [room], now + 1, () => messages);
      expect(opening()?.instruction).toContain('我想刻一只猫');
      messages[0].content = '我不喜欢刻藏书印，不要告诉我。';
      expect(opening()).toBeUndefined();
    }
  } finally {
    useChatStore.setState(saved[0]); useMessageStore.setState(saved[1]);
    useSettingsStore.setState(saved[2]); useCharacterStore.setState(saved[3]);
  }
});

it('distinguishes a second request from excited punctuation or an offer of space', () => {
  expect(hasMultipleOpeningQuestions('下课没？捏了什么，说来听听。')).toBe(true);
  expect(hasMultipleOpeningQuestions('后来去成了吗？还是临时改主意了呀～')).toBe(true);
  expect(hasMultipleOpeningQuestions('有去成吗？还是等你想说再聊吧。')).toBe(false);
  expect(hasMultipleOpeningQuestions('捏了什么呀？？好好奇！')).toBe(false);
  expect(hasMultipleOpeningQuestions('今天过得怎么样？不想说就不用告诉我。')).toBe(false);
});

it('only projects a short invited question from an authorized matching message', () => {
  const { user, plan } = setup();
  const source = (content: string) => [{ ...user, content }];
  expect(plan(source('晚上记得问我哪本书最好看。顺便给家里打电话。'))?.instruction).toContain('哪本书最好看');
  expect(plan(source('晚上记得问我哪本书最好看。顺便给家里打电话。'))?.instruction).not.toContain('家里');
  expect(plan(source('不可以问我哪本书最好看。'))?.instruction).not.toContain('哪本书');
  expect(plan(source('记得问我密码是什么。'))?.instruction).not.toContain('密码');
  expect(plan([{ ...user, chatId: 'unrelated' }])).toBeUndefined();
  expect(plan([{ ...user, isDeleted: true }])).toBeUndefined();
});

it('rejects unsupported experience and assignments even when the answer also expresses interest', async () => {
  const check = (draft: string) => supportedShare(DEFAULT_AI_PROFILE, 'test-room', '一起试试刻印吗？',
    draft, new AbortController().signal, 'answer');
  const model = vi.mocked(generateJsonResponse);
  model.mockResolvedValueOnce('{"newFacts":true,"assignedRole":false,"supported":true}');
  expect(await check('好啊，我以前没碰过。')).toBe(false);
  model.mockResolvedValueOnce('{"newFacts":false,"assignedRole":true,"supported":true}');
  expect(await check('正好有人带。')).toBe(false);
  model.mockResolvedValueOnce('{"supported":true}');
  await expect(check('行。')).rejects.toThrow('缺少事实或分工');
  model.mockResolvedValueOnce('{"newFacts":false,"assignedRole":false,"supported":true}');
  expect(await check('我这次先不参加。')).toBe(true);
});

it.each(['discussion', 'discussionAnswer'] as const)('checks opinions without treating a reply as consent (%s)', async audience => {
  const check = () => supportedShare(DEFAULT_AI_PROFILE, 'room', '这个声音很特别。', '是有种陪伴感。',
    new AbortController().signal, audience);
  const model = vi.mocked(generateJsonResponse);
  model.mockResolvedValueOnce('{"supported":true,"newFacts":false,"assignedRole":true}');
  expect(await check()).toBe(false);
  model.mockResolvedValueOnce('{"supported":true,"newFacts":true,"assignedRole":false}');
  expect(await check()).toBe(false);
  model.mockResolvedValueOnce('{"supported":true}');
  await expect(check()).rejects.toThrow('缺少事实');
  model.mockResolvedValueOnce('{"supported":true,"newFacts":false,"assignedRole":false}');
  expect(await check()).toBe(true);
});
