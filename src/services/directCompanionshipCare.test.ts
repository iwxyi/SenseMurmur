import { availableCareTopic, careExpression, careDueAt, planCareFollowUp, deliveredCareFollowUp, roomFollowUp, careDedupeKey } from './careFollowUp';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CHARACTER_BEHAVIOR, DEFAULT_CHARACTER_INTERVENTION, DEFAULT_EMOTIONAL_STATE, type AICharacter } from '../types/character';
import { normalizeConversation } from '../types/chat';
import type { Message } from '../types/message';
import type { RuntimeEventV2 } from '../types/runtimeEvent';
import { generateJsonResponse } from './aiClient';
import { parseCompanionshipDecision, normalizeModelCareDecision, readChatCareTopics, buildCompanionshipCareTopicEventsFromDecision, readDueCompanionshipCareTopicsFromEvents, buildCompanionshipCareTopicEventsFromDirectUserMessage, readActiveCompanionshipCareTopicsFromEvents, readStaleCompanionshipCareTopicsFromEvents, resolveCompanionshipCareTopicEventsFromDirectUserMessage } from './directCompanionshipCare';

vi.mock('./aiClient', () => ({
  generateJsonResponse: vi.fn(),
}));

const generateJsonResponseMock = vi.mocked(generateJsonResponse);
const textApiConfig = { provider: 'openai' as const, apiKey: 'key', baseUrl: 'https://example.test', model: 'model' };

beforeEach(() => {
  generateJsonResponseMock.mockReset();
});

function character(): AICharacter {
  return {
    id: 'char-a',
    name: '苏苏',
    avatar: '',
    personality: { openness: 50, extroversion: 50, agreeableness: 65, neuroticism: 45, humor: 50, creativity: 50, assertiveness: 42, empathy: 72 },
    emotionalState: DEFAULT_EMOTIONAL_STATE,
    relationships: [],
    layeredMemories: [],
    background: '',
    speakingStyle: '',
    expertise: [],
    coreProfile: { coreDesire: '', coreFear: '', valuePriority: [], socialMask: '', biases: [], interactionHabits: [] },
    group: '',
    behavior: DEFAULT_CHARACTER_BEHAVIOR,
    memory: { shortTermSummary: '', longTerm: [], secrets: [], obsessions: [], tabooTopics: [], userMemories: [] },
    intervention: DEFAULT_CHARACTER_INTERVENTION,
    isPreset: false,
    createdAt: 1,
    updatedAt: 1,
  };
}

function chat(runtimeEventsV2: RuntimeEventV2[] = []) {
  return normalizeConversation({
    id: 'chat-1',
    type: 'direct',
    mode: 'open_chat',
    modeConfig: { freeSpeaking: true, allowInterruptions: true, allowPrivateThreads: true, allowDirectorInterventions: true, showRoleActions: true },
    modeState: { phase: 'free', currentSpeakerId: null, currentTopicFocus: '', lastRelationshipEventAt: null },
    name: '测试单聊',
    topic: '',
    style: 'free',
    runtimeEvolutionIntensity: 'balanced',
    memberIds: ['char-a'],
    speed: 1,
    isActive: false,
    allowIntervention: true,
    topicSeed: '',
    runtimeEventsV2,
    governance: { ownerCharacterId: null, adminCharacterIds: [], autoModeration: false, allowMute: true, allowPrivateThreads: true },
    dramaRules: { allowCliques: false, allowMockery: false, allowAlliances: true, allowContempt: false },
    worldState: { phase: 'idle', mood: '', focus: '', recentEvent: '', conflictAxes: [] },
    directorControls: { allowSpeakAs: true, allowDirectorMode: true, allowEventInjection: true, allowForcedReply: true },
    createdAt: 1,
    updatedAt: 1,
    lastMessageAt: 1,
  });
}

function message(content: string, id = 'msg-1', timestamp = 1000): Message {
  return {
    id,
    chatId: 'chat-1',
    type: 'user',
    senderId: 'user',
    senderName: '用户',
    content,
    emotion: 0,
    timestamp,
    isDeleted: false,
  };
}

describe('directCompanionshipCare', () => {
  it('does not open care topics from local text matching', () => {
    const events = buildCompanionshipCareTopicEventsFromDirectUserMessage({
      chat: chat(),
      character: character(),
      message: message('明天面试有点紧张。'),
    });

    expect(events).toEqual([]);
  });

  it('opens a runtime care topic from model-authored direct user plans or pressure', async () => {
    generateJsonResponseMock.mockResolvedValueOnce(JSON.stringify({
      shouldCreate: true,
      action: 'opened',
      topicText: '用户明天面试有点紧张。',
      urgency: 'high',
      dueInHours: 48,
      confidence: 0.88,
      reason: '用户明确提到自己的面试和紧张状态。',
      evidence: '明天面试有点紧张。',
    }));

    const events = await resolveCompanionshipCareTopicEventsFromDirectUserMessage({
      chat: chat(),
      character: character(),
      message: message('明天面试有点紧张。'),
      textApiConfig,
    });

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: 'artifact',
      visibility: 'pair_private',
      evidenceMessageIds: ['msg-1'],
      payload: {
        eventType: 'companionship_care_topic',
        characterId: 'char-a',
        action: 'opened',
        urgency: 'high',
        topicText: '用户明天面试有点紧张。',
      },
    });
  });

  it('closes an active runtime care topic when model reports it is done', async () => {
    generateJsonResponseMock.mockResolvedValueOnce(JSON.stringify({
      shouldCreate: true,
      action: 'opened',
      topicText: '用户明天面试有点紧张。',
      urgency: 'high',
      dueInHours: 48,
      confidence: 0.88,
      reason: '用户明确提到自己的面试和紧张状态。',
      evidence: '明天面试有点紧张。',
    }));
    const opened = await resolveCompanionshipCareTopicEventsFromDirectUserMessage({
      chat: chat(),
      character: character(),
      message: message('明天面试有点紧张。', 'msg-open', 1000),
      textApiConfig,
    });
    generateJsonResponseMock.mockResolvedValueOnce(JSON.stringify({
      shouldCreate: true,
      action: 'closed',
      existingTopicId: (opened[0]?.payload as { topicId: string }).topicId,
      topicText: '用户明天面试有点紧张。',
      urgency: 'high',
      confidence: 0.86,
      reason: '用户明确说面试已经搞定。',
      evidence: '面试结束了，已经搞定了。',
    }));
    const closed = await resolveCompanionshipCareTopicEventsFromDirectUserMessage({
      chat: chat(opened),
      character: character(),
      message: message('面试结束了，已经搞定了。', 'msg-close', 2000),
      textApiConfig,
    });

    expect(closed).toHaveLength(1);
    expect(closed[0]?.payload).toMatchObject({
      eventType: 'companionship_care_topic',
      action: 'closed',
      topicId: (opened[0]?.payload as { topicId: string }).topicId,
    });
    expect(readActiveCompanionshipCareTopicsFromEvents(chat([...opened, ...closed]), 'char-a', 3000)).toEqual([]);
  });

  it('blocks an active runtime care topic when model reports user rejects reminders', async () => {
    generateJsonResponseMock.mockResolvedValueOnce(JSON.stringify({
      shouldCreate: true,
      action: 'opened',
      topicText: '用户周末要去复查。',
      urgency: 'medium',
      dueInHours: 96,
      confidence: 0.86,
      reason: '用户明确提到自己的复查计划。',
      evidence: '周末要去复查。',
    }));
    const opened = await resolveCompanionshipCareTopicEventsFromDirectUserMessage({
      chat: chat(),
      character: character(),
      message: message('周末要去复查。', 'msg-open', 1000),
      textApiConfig,
    });
    generateJsonResponseMock.mockResolvedValueOnce(JSON.stringify({
      shouldCreate: true,
      action: 'blocked',
      existingTopicId: (opened[0]?.payload as { topicId: string }).topicId,
      topicText: '用户周末要去复查。',
      urgency: 'medium',
      confidence: 0.88,
      reason: '用户明确拒绝提醒和追问。',
      evidence: '这件事不用提醒，也别问了。',
    }));
    const blocked = await resolveCompanionshipCareTopicEventsFromDirectUserMessage({
      chat: chat(opened),
      character: character(),
      message: message('这件事不用提醒，也别问了。', 'msg-block', 2000),
      textApiConfig,
    });

    expect(blocked[0]?.payload).toMatchObject({
      eventType: 'companionship_care_topic',
      action: 'blocked',
      topicId: (opened[0]?.payload as { topicId: string }).topicId,
    });
    expect(readActiveCompanionshipCareTopicsFromEvents(chat([...opened, ...blocked]), 'char-a', 3000)).toEqual([]);
  });

  it('reads overdue care topics as stale after their useful follow-up window', async () => {
    generateJsonResponseMock.mockResolvedValueOnce(JSON.stringify({
      shouldCreate: true,
      action: 'opened',
      topicText: '用户明天面试有点紧张。',
      urgency: 'high',
      dueInHours: 48,
      confidence: 0.88,
      reason: '用户明确提到自己的面试和紧张状态。',
      evidence: '明天面试有点紧张。',
    }));
    const opened = await resolveCompanionshipCareTopicEventsFromDirectUserMessage({
      chat: chat(),
      character: character(),
      message: message('明天面试有点紧张。', 'msg-open', 1000),
      textApiConfig,
    });
    const dueAt = (opened[0]?.payload as { dueAt?: number }).dueAt || 0;
    const staleTopics = readStaleCompanionshipCareTopicsFromEvents(chat(opened), 'char-a', dueAt + 8 * 24 * 60 * 60_000);

    expect(staleTopics[0]).toMatchObject({
      id: (opened[0]?.payload as { topicId: string }).topicId,
      status: 'stale',
      restraintReason: 'care topic is past its useful follow-up window',
    });
  });

  it('uses model judgment to open care topic when text api config exists', async () => {
    generateJsonResponseMock.mockResolvedValueOnce(JSON.stringify({
      shouldCreate: true,
      action: 'opened',
      topicText: '用户明天下午要面试，显得有点紧张。',
      urgency: 'high',
      dueInHours: 36,
      confidence: 0.88,
      reason: '用户明确提到自己的面试和紧张状态。',
      evidence: '明天下午面试，有点紧张',
    }));

    const events = await resolveCompanionshipCareTopicEventsFromDirectUserMessage({
      chat: chat(),
      character: character(),
      message: message('明天下午面试，有点紧张。'),
      textApiConfig,
    });

    expect(generateJsonResponseMock).toHaveBeenCalledTimes(1);
    expect(events[0]?.payload).toMatchObject({
      eventType: 'companionship_care_topic',
      action: 'opened',
      topicText: '用户明天下午要面试，显得有点紧张。',
      urgency: 'high',
      confidence: 0.88,
      decisionSource: 'model',
    });
  });

  it('trusts conservative model rejection to avoid local keyword false positives', async () => {
    generateJsonResponseMock.mockResolvedValueOnce(JSON.stringify({
      shouldCreate: false,
      action: 'none',
      confidence: 0.2,
      reason: '用户在说压力锅，不是自己的压力事项。',
      evidence: '',
    }));

    const events = await resolveCompanionshipCareTopicEventsFromDirectUserMessage({
      chat: chat(),
      character: character(),
      message: message('这个压力锅最近真的很好用。'),
      textApiConfig,
    });

    expect(events).toEqual([]);
  });

  it('does not open local care topics from ambiguous keyword matches', () => {
    expect(buildCompanionshipCareTopicEventsFromDirectUserMessage({
      chat: chat(),
      character: character(),
      message: message('这个压力锅最近真的很好用。'),
    })).toEqual([]);
    expect(buildCompanionshipCareTopicEventsFromDirectUserMessage({
      chat: chat(),
      character: character(),
      message: message('这个游戏的紧张刺激做得很不错。'),
    })).toEqual([]);
    expect(buildCompanionshipCareTopicEventsFromDirectUserMessage({
      chat: chat(),
      character: character(),
      message: message('他说自己最近不舒服。'),
    })).toEqual([]);
  });

  it('skips care-topic write when model judgment fails', async () => {
    generateJsonResponseMock.mockRejectedValueOnce(new Error('model unavailable'));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const events = await resolveCompanionshipCareTopicEventsFromDirectUserMessage({
      chat: chat(),
      character: character(),
      message: message('明天面试有点紧张。'),
      textApiConfig,
    });

    expect(events).toEqual([]);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('[recoverable-warning] companionship:care-topic-model'), expect.objectContaining({
      messagePreview: '明天面试有点紧张。',
    }));
    warnSpy.mockRestore();
  });
});

describe('追问时机与送达', () => {
  const hour = 3600000;
  const start = new Date(2026, 8, 10, 20).getTime();
  const due = start + 21 * hour;
  const actor = character();
  const source = message('明天下午面试。', 'source', start);
  const opened = () => buildCompanionshipCareTopicEventsFromDecision({
    chat: chat(), character: actor, message: source, activeTopics: [],
    decision: { action: 'opened', topicText: '面试', urgency: 'medium', confidence: 0.95, reason: '本人安排',
      dueAt: due, evidence: source.content, decisionSource: 'model' },
  });
  it('仅允许多一个尾括号的完整评估，拒绝截断和多个对象', () => {
    expect(parseCompanionshipDecision('{"holdRecall":true}}')).toEqual({ holdRecall: true });
    expect(() => parseCompanionshipDecision('{"holdRecall":')).toThrow();
    expect(() => parseCompanionshipDecision('{}{}')).toThrow();
  });

  it('长期目标跨月继续，旧节点过期后仅用户自己接回时可用，不循环催促', () => {
    const later = start + 90 * 24 * hour;
    expect(careDueAt({ action: 'opened', ongoing: true, dueInHours: 90 * 24 }, start)).toBe(later);
    expect(careDueAt({ action: 'opened', dueInHours: 90 * 24 }, start)).toBeUndefined();
    const events = buildCompanionshipCareTopicEventsFromDecision({
      chat: chat(), character: actor, message: source, activeTopics: [],
      decision: { action: 'opened', ongoing: true, topicText: '考研备考', urgency: 'medium',
        confidence: 1, dueAt: due, decisionSource: 'model', reason: '持续', evidence: '备考' },
    });
    const room = chat(events);
    const topics = readChatCareTopics(room, actor.id, later);
    expect(topics).toHaveLength(1);
    expect(availableCareTopic(room, actor.id, topics, [], later)).toBeUndefined();
    expect(availableCareTopic(room, actor.id, topics, [], later, true)).toEqual(topics[0]);
    const turn = message('这次考研数学有进步了。', 'update', later);
    const input = { scope: 'history' as const, chat: room, actor: actor.id, speaker: actor, turn, messages: [turn],
      topics: [{ ...topics[0], feedback: 'space' as const }] };
    expect(planCareFollowUp(input)?.instruction).toContain('不追问细节');
    const oldWelcome = planCareFollowUp({ ...input, topics: [{ ...topics[0], feedback: 'welcome' }] });
    expect(oldWelcome?.instruction).toContain('只接对方主动说的近况');
    expect(oldWelcome?.instruction).not.toMatch(/欢迎你|问一句进展|简短问进度/);
    expect(planCareFollowUp({ ...input, turn: { ...turn, content: '这次心情好多了。' } })).toBeUndefined();
    expect(planCareFollowUp({ ...input, turn: { ...turn, content: '考，研究一下。' } })).toBeUndefined();
    expect(readChatCareTopics(room, actor.id, later + 100 * 24 * hour)).toEqual([]);
  });

  it('用户主动报进展不能撤销留白偏好，重新邀请询问要有当轮原话', () => {
    const room = chat(opened());
    const topic = readActiveCompanionshipCareTopicsFromEvents(room, actor.id, due)[0];
    const update = (text: string, welcomeQuote?: string) => {
      const decision = normalizeModelCareDecision({ shouldCreate: true, action: 'opened', existingTopicId: 'c0',
        topicText: '面试有进展', confidence: 0.95, evidence: '有进展了', feedback: 'welcome', welcomeQuote }, text, due)!;
      const events = buildCompanionshipCareTopicEventsFromDecision({ chat: room, character: actor, decision,
        activeTopics: [{ ...topic, feedback: 'space' }], message: message(text, 'later', due) });
      return events[0].payload;
    };
    expect(update('有进展了')).toMatchObject({ feedback: 'space' });
    expect(update('有进展了', '以后可以问我')).toMatchObject({ feedback: 'space' });
    expect(update('有进展了，以后可以问我。', '以后可以问我')).toMatchObject({ feedback: 'welcome' });
  });

  it('只学习该角色实际关心后有原文依据的回应，显式偏好优先', () => {
    const events = opened();
    const text = '这件事过两天再聊吧';
    const raw = { action: 'opened', shouldCreate: true, ongoing: true, topicText: '面试',
      reaction: 'deferred', confidence: 0.95, evidence: text };
    expect(normalizeModelCareDecision({ ...raw, feedback: 'space' }, '别人的话', start)?.feedback).toBeUndefined();
    expect(normalizeModelCareDecision({ ...raw, existingTopicId: 'c0' }, '今天心情不错', start)).toBeNull();
    for (let i = 0; i < 3; i++) {
      const now = due + i * hour;
      const room = chat(events);
      const activeTopics = readActiveCompanionshipCareTopicsFromEvents(room, actor.id, now);
      const topic = activeTopics[0];
      const turn = message(text, 'turn' + i, now);
      const decision = normalizeModelCareDecision({ ...raw, existingTopicId: topic.id, dueInHours: 1 }, text, now)!;
      const answer: Message = { ...turn, id: 'asked' + i, type: 'ai', senderId: i === 0 ? 'other' : actor.id,
        timestamp: now - 1, metadata: { careFollowUp: deliveredCareFollowUp(topic, '面试呢', '面试呢') } };
      events.push(...buildCompanionshipCareTopicEventsFromDecision({ chat: room, character: actor, message: turn,
        activeTopics, decision, recentMessages: [answer, turn] }));
      const saved = readChatCareTopics(chat(events), actor.id, now + hour);
      expect(saved[0].reception || 0).toBe(i === 0 ? 0 : -i);
      expect(Boolean(availableCareTopic(chat(events), actor.id, saved, [], now + hour))).toBe(i < 2);
      expect(availableCareTopic(chat(events), actor.id, [{ ...saved[0], feedback: 'welcome' }], [], now + hour)).toBeDefined();
    }
    const topic = readChatCareTopics(chat(events), actor.id, due + 4 * hour)[0];
    expect(careExpression(actor, topic)).toContain('不追问');
    const direct = { personality: { ...actor.personality, assertiveness: 95, empathy: 45 } };
    expect(careExpression(direct, { ...topic, reception: 0 })).toContain('直率');
    expect(careExpression(direct, { ...topic, feedback: 'space' })).toContain('不追问');
  });
  it('按本地日期安排，保留旧格式，忽略无效日期与过早时间', () => {
    const timing = (followUpLocal: string) => careDueAt({ action: 'opened', followUpLocal }, start);
    expect(timing('2026-09-11 17:00')).toBe(due);
    expect(timing('2026-09-31 17:00')).toBeUndefined();
    expect(timing('2026-09-10 18:00')).toBeUndefined();
    expect(careDueAt({ action: 'opened', dueInHours: 21 }, start)).toBe(due);
    expect(careDueAt({ action: 'closed', dueInHours: 21 }, start)).toBeUndefined();
  });
  it('新计划不会挤掉本轮可能问到的已到期事项', () => {
    const later = Array.from({ length: 5 }, (_, i) => buildCompanionshipCareTopicEventsFromDecision({
      chat: chat(), character: actor, message: message('新计划', 'plan-' + i, start + i + 1), activeTopics: [],
      decision: { action: 'opened', topicText: '新计划' + i, urgency: 'medium', confidence: 0.95,
        dueAt: due + hour, evidence: '新计划', decisionSource: 'model', reason: '本人安排' },
    })).flat();
    const room = chat([...opened(), ...later]);
    const active = readActiveCompanionshipCareTopicsFromEvents(room, actor.id, due);
    expect(active).toHaveLength(5);
    expect(active).toContainEqual(readDueCompanionshipCareTopicsFromEvents(room, actor.id, due)[0]);
  });
  it('到点后仍能关闭、改期或拒绝，未知标识不能误关其他事项', () => {
    const original = opened();
    const room = chat(original);
    expect(readDueCompanionshipCareTopicsFromEvents(room, actor.id, due - 1)).toEqual([]);
    const activeTopics = readActiveCompanionshipCareTopicsFromEvents(room, actor.id, due + hour);
    expect(activeTopics).toHaveLength(1);
    const change = (action: 'opened' | 'closed' | 'blocked', topicId = activeTopics[0].id) =>
      buildCompanionshipCareTopicEventsFromDecision({ chat: room, character: actor, message: message('改期', 'new', due + hour),
        activeTopics, decision: { action, topicId, topicText: '面试改期', urgency: 'medium', confidence: 1,
          dueAt: due + 48 * hour, decisionSource: 'model', reason: '后续', evidence: '改期' } });
    expect(change('closed', 'unknown')).toEqual([]);
    for (const action of ['blocked', 'closed', 'opened'] as const) {
      const updated = chat([...original, ...change(action)]);
      expect(readDueCompanionshipCareTopicsFromEvents(updated, actor.id, due + 2 * hour)).toEqual([]);
      expect(readDueCompanionshipCareTopicsFromEvents(updated, actor.id, due + 49 * hour)).toHaveLength(action === 'opened' ? 1 : 0);
    }
    expect(readDueCompanionshipCareTopicsFromEvents(room, actor.id, due + 15 * 24 * hour)).toEqual([]);
  });
  it('区分关系与语境，拒绝串角色、串房间、已撤回来源和重复关心', () => {
    const room = chat(opened());
    const topics = readDueCompanionshipCareTopicsFromEvents(room, actor.id, due);
    const turn = message('回来啦', 'next', due);
    const input = { chat: room, messages: [source, turn], actor: actor.id, turn, topics, scope: 'history' as const,
      relationship: { phase: 'fond' as const, boundaryReasons: [] } };
    expect(planCareFollowUp(input)?.instruction).toContain('面试');
    expect(planCareFollowUp({ ...input, turn: { ...turn, content: '嗯嗯，面试结束啦' } })?.instruction).toContain('面试');
    const welcomed = planCareFollowUp({ ...input, topics: [{ ...topics[0], feedback: 'welcome' }] });
    expect(welcomed?.instruction).toContain('已到可以关心');
    expect(welcomed?.instruction).not.toContain('原定时间为');
    const space = planCareFollowUp({ ...input, turn: { ...turn, content: '面试有新进展了' },
      topics: [{ ...topics[0], feedback: 'space' }] });
    expect(space?.instruction).toContain('只接对方主动说的近况');
    expect(space?.instruction).not.toContain('已到可以关心');
    expect(welcomed?.instruction).toContain('用自己的话点明那件事');
    expect(welcomed?.instruction).toContain('对方不想聊就不问');
    expect(welcomed?.instruction).toContain('整轮只留一个问题');
    expect(welcomed?.instruction).toContain('同一个短气泡');
    const early = { ...input, relationship: { phase: 'stranger' as const, boundaryReasons: [] } };
    expect(planCareFollowUp(early)).toBeUndefined();
    expect(planCareFollowUp({ ...early, turn: { ...turn, content: '面试结束了。' } })).toBeDefined();
    expect(planCareFollowUp({ ...input, relationship: { phase: 'crisis', boundaryReasons: [] } })).toBeUndefined();
    expect(planCareFollowUp({ ...input, relationship: { phase: 'deep', boundaryReasons: ['user prefers low proactive contact'] } })).toBeUndefined();
    expect(planCareFollowUp({ ...input, messages: [{ ...source, isDeleted: true }] })).toBeUndefined();
    expect(planCareFollowUp({ ...input, scope: 'story' })).toBeUndefined();
    expect(planCareFollowUp({ ...input, chat: { ...room, type: 'group' } })).toBeUndefined();
    expect(readDueCompanionshipCareTopicsFromEvents(room, 'other', due)).toEqual([]);
    const response: Message = { ...turn, type: 'ai', senderId: actor.id, content: '面试怎么样？', metadata: {
      careFollowUp: deliveredCareFollowUp(topics[0], '面试怎么样？', '面试怎么样？'),
    } };
    const later = { ...input, turn: { ...turn, timestamp: due + 24 * hour } };
    expect(planCareFollowUp({ ...later, messages: [response] })).toBeUndefined();
    response.metadata = { careFollowUp: deliveredCareFollowUp(topics[0], '不存在', response.content) };
    expect(response.metadata.careFollowUp?.asked).toBeNull();
    expect(planCareFollowUp({ ...later, messages: [response] })).toBeUndefined();
    response.metadata = { careFollowUp: deliveredCareFollowUp(topics[0], null, response.content) };
    expect(response.metadata.careFollowUp?.asked).toBe(false);
    expect(planCareFollowUp({ ...input, messages: [response] })).toBeUndefined();
    expect(planCareFollowUp({ ...later, messages: [response] })).toBeDefined();
    const artifact: RuntimeEventV2 = { ...opened()[0], createdAt: due, payload: { artifactType: 'check_in_note',
      dedupeKey: careDedupeKey(room.id, actor.id, topics[0]) } };
    expect(planCareFollowUp({ ...later, chat: chat([artifact]) })).toBeUndefined();
  });
  it('按玩法只使用本房间的待办信号', () => {
    const room = chat(opened());
    room.type = 'group';
    expect(roomFollowUp('history', room, actor.id, due)).toBe('');
    room.worldState = { ...room.worldState, conversationContinuity: { items: [{ kind: 'commitment', status: 'open',
      summary: '一起复盘', key: 'review', participantIds: ['user', actor.id], evidenceText: '回头复盘', updatedAt: start, sourceMessageIds: [] }] } };
    expect(roomFollowUp('history', room, actor.id, due)).toContain('公开约定');
    expect(roomFollowUp('history', room, 'other', due)).toBe('');
    room.scenarioState = { phase: 'review', openQuestions: ['信在哪'], learning: { goal: '复习', knowledgeItems: [],
      attempts: [{ id: 'exercise', createdAt: start, status: 'needs_review' }] } };
    expect(roomFollowUp('study', room, actor.id, due)).toContain('复习');
    expect(roomFollowUp('story', room, actor.id, due)).toContain('悬念');
    expect(roomFollowUp('game', room, actor.id, due)).toBe('');
  });
});
