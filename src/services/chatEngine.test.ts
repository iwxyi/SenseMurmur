import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AICharacter } from '../types/character';
import type { GroupChat } from '../types/chat';
import { DEFAULT_CONVERSATION_DIRECTOR_CONTROLS, DEFAULT_CONVERSATION_DRAMA_RULES, DEFAULT_CONVERSATION_GOVERNANCE, DEFAULT_CONVERSATION_WORLD_STATE } from '../types/chat';
import type { Message } from '../types/message';
import type { RuntimeEventV2 } from '../types/runtimeEvent';
import type { AIModelProfile } from '../types/settings';
import { __chatEngineTestUtils, generateSpeakerMessage, runOneRound } from './chatEngine';
import { evaluateDuplicateGuard } from './duplicateGuard';
import { directConversationInitiative } from './recallOpportunity';
import { applyPresenceUpdateToTransition } from './characterPresence';
import { buildInlineInteractionContract, parseInlineInteractionEnvelope } from './inlineInteractionHint';
import type { DirectorIntent } from './directorIntent';
import { callTimings, startTiming } from './callTiming';
import { useSettingsStore } from '../stores/useSettingsStore';
import { DEFAULT_CHAT_REPLY_PREFERENCES, DEFAULT_CHAT_REPLY_PREFERENCE_TEXT } from '../types/chatReplyPreferences';

const generateResponseMock = vi.hoisted(() => vi.fn());

vi.mock('./aiClient', () => ({
  generateJsonResponse: vi.fn(),
  generateResponse: (...args: unknown[]) => generateResponseMock(...args),
}));

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-06-01T14:00:00+08:00'));
});

afterEach(() => {
  vi.useRealTimers();
  useSettingsStore.setState({ developerMode: false, chatReplyPreferences: DEFAULT_CHAT_REPLY_PREFERENCES });
  delete (globalThis as { __AICHATGROUP_DEBUG_SCHEDULER__?: boolean }).__AICHATGROUP_DEBUG_SCHEDULER__;
});

const speaker = { name: '喜羊羊' } as AICharacter;

function buildCharacter(id: string, name: string, patch: Partial<AICharacter> = {}): AICharacter {
  return {
    id,
    name,
    avatar: '',
    personality: { openness: 50, extroversion: 50, agreeableness: 50, neuroticism: 50, humor: 50, creativity: 50, assertiveness: 50, empathy: 50 },
    behavior: { proactivity: 50, aggressiveness: 50, humorIntensity: 50, empathyLevel: 50, summarizing: 50, offTopic: 50 },
    expertise: [],
    speakingStyle: '',
    background: '',
    relationships: [],
    memory: { longTerm: [], shortTermSummary: '', secrets: [], obsessions: [], tabooTopics: [], userMemories: [] },
    intervention: { allowSpeakAs: true, allowDirectorPrompt: true, allowPrivateThread: true },
    isPreset: false,
    createdAt: 1,
    updatedAt: 1,
    ...patch,
  };
}

function buildChat(patch: Partial<GroupChat> = {}): GroupChat {
  return {
    id: 'chat-1',
    type: 'group',
    mode: 'open_chat',
    modeConfig: { freeSpeaking: true, allowInterruptions: true, allowPrivateThreads: true, allowDirectorInterventions: true, showRoleActions: true },
    modeState: { phase: 'free' },
    name: '羊村大家庭闲聊',
    topic: '最近有什么好玩的事？',
    style: 'free',
    runtimeEvolutionIntensity: 'balanced',
    memberIds: ['mei', 'hui'],
    speed: 1,
    isActive: true,
    allowIntervention: true,
    showRoleActions: true,
    topicSeed: '',
    sourceChatId: null,
    sourceMemberIds: [],
    runtimeTimeline: [],
    runtimeEventsV2: [],
    relationshipLedger: [],
    governance: DEFAULT_CONVERSATION_GOVERNANCE,
    dramaRules: DEFAULT_CONVERSATION_DRAMA_RULES,
    worldState: DEFAULT_CONVERSATION_WORLD_STATE,
    directorControls: DEFAULT_CONVERSATION_DIRECTOR_CONTROLS,
    createdAt: 1,
    updatedAt: 1,
    lastMessageAt: 1,
    ...patch,
  };
}

function buildProfiles(): AIModelProfile[] {
  return [
    {
      id: 'text-default',
      name: '默认文本',
      type: 'text',
      provider: 'openai',
      apiKey: 'text-key',
      baseUrl: 'https://example.test',
      model: 'text-model',
      isDefault: true,
    },
    {
      id: 'image-default',
      name: '默认图片',
      type: 'image',
      provider: 'openai',
      apiKey: 'image-key',
      baseUrl: 'https://example.test',
      model: 'image-model',
      isDefault: true,
    },
    {
      id: 'tts-default',
      name: '默认语音',
      type: 'tts',
      provider: 'official',
      apiKey: '',
      baseUrl: '/api',
      model: 'speech-tts',
      isDefault: true,
    },
  ];
}

function longStorySection(opening: string) {
  return `${opening}雨声贴着檐角往下落，旧宅门前的青苔被踩出一道深色的痕。阿梅没有立刻往前，她先把灯笼举高，让光从门缝里探进去；那点光没有照见人，只照见地上拖过的水印，像有人刚从后院井边回来。风从廊下穿过，带出一股潮湿的药味，和她袖口残留的艾草味搅在一起。她想起方才窗纸上那道影子退开时的停顿，忽然明白对方不是逃走，而是在等她做出判断。门内又响了一声，很轻，像指甲碰到木盒边缘。她的手指压住门环，没有推开，只让铁环在掌心里冷下去。这个停顿让院子里的每一处声音都变得清楚：远处巡夜人的梆子、墙根积水里落下的瓦灰、还有屋里某个人刻意压低的呼吸。等到那呼吸终于乱了一拍，阿梅才知道自己已经逼近了答案。她往后退了半步，故意让鞋底擦过碎瓦，给门里的人一个可以误判的声音。屋内果然有布料掠过桌角的窸窣，随后是一件硬物被仓促放回盒中的轻响。她没有急着拆穿，只把灯笼移向门轴，照见那里新蹭掉的一点漆皮；漆皮下面的木色很浅，说明这扇门刚被人从里面用力抵过。她伸手摸了摸门框，指腹沾到一点细粉，凉而干，不像墙灰，更像药柜里磨碎后没来得及收净的石灰。院外的梆子敲到第三下时，她终于把这些零散的线索拼在一起：屋里那个人不是被困住的受害者，而是在销毁某件能指向后院井口的东西。她抬眼看向门缝，声音压得很低，却足够让里面的人听见。门里没有立刻回应，只有木盒扣锁被慢慢压住的闷声。阿梅知道自己已经没有回头路，于是把灯笼挂到门侧铁钩上，空出右手去摸袖中的短刀。刀柄上的缠线被雨气浸得发冷，她握住它时，才发现自己的掌心也全是冷汗。她没有马上拔刀，只把呼吸放慢，等屋里的人先露出下一次破绽。`;
}

function buildAiMessage(senderId: string, senderName: string, content: string, timestamp = 1): Message {
  return {
    id: `msg-${senderId}-${timestamp}`,
    chatId: 'chat-1',
    type: 'ai',
    senderId,
    senderName,
    content,
    emotion: 0,
    timestamp,
    isDeleted: false,
  };
}

function buildUserMessage(content: string, timestamp = 1): Message {
  return {
    id: `user-${timestamp}`,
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

function buildMediaDirectorIntent(): DirectorIntent {
  return {
    source: 'user_message',
    beatType: 'answer',
    targetActorIds: ['mei'],
    pressure: 0.98,
    reason: '用户指定角色发送或创作图片。',
    userGuidance: {
      kind: 'media_request',
      rawText: '美羊羊发个灰太狼证件照的图片',
      actorIds: ['mei'],
      mentionedActorIds: ['mei', 'hui'],
      focusText: '美羊羊发个灰太狼证件照的图片',
      beatType: 'answer',
      pressure: 0.98,
      maxTurns: 1,
      reason: '用户指定角色发送或创作图片。',
      mediaRequest: {
        kind: 'image',
        subjectActorIds: ['hui'],
        subjectText: '灰太狼',
        actionText: '发个灰太狼证件照的图片',
      },
    },
  };
}

function buildGuidanceIntervention(
  guidance: NonNullable<DirectorIntent['userGuidance']>,
  createdAt: number,
): RuntimeEventV2 {
  return {
    id: `guidance-${createdAt}`,
    conversationId: 'chat-1',
    kind: 'director_intervention',
    createdAt,
    actorIds: ['user'],
    targetIds: guidance.actorIds,
    summary: guidance.reason,
    visibility: 'moderator_only',
    payload: {
      intent: guidance.beatType === 'invite' ? 'inject_event' : guidance.beatType === 'challenge' ? 'escalate' : 'force_reply',
      targetActorIds: guidance.actorIds,
      pressure: guidance.pressure,
      text: guidance.rawText,
      maxTurns: guidance.maxTurns,
      expiresAt: createdAt + 10 * 60_000,
      userGuidance: guidance as unknown as Record<string, unknown>,
    },
  };
}

describe('autonomous no-send delivery', () => {
  it('allows a member to leave an AI-only exchange without booking private work', async () => {
    generateResponseMock.mockReset().mockResolvedValueOnce(JSON.stringify({ delivery: 'send',
      messages: [{ content: '这点我还想再想想。' }], attention: 'leave', revisit: '再想想' }));
    const characters = [buildCharacter('mei', '小梅'), buildCharacter('hui', '小灰')];
    const result = await generateSpeakerMessage({ chat: buildChat(), speaker: characters[0], characters,
      messages: [], apiConfig: buildProfiles(), allowNoSend: true });
    const prompt = generateResponseMock.mock.calls[0][1];
    expect(prompt).toContain('attention');
    expect(prompt).not.toMatch(/revisit：|privateTimeDays/);
    expect(result.leaveAfterSend).toBe(true);
    expect(result.revisit).toBeUndefined();
    expect(result.privateTimeDays).toBeUndefined();
  });

  it('rejects the whole send when a second bubble imitates a file and retries without claiming delivery', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValueOnce(JSON.stringify({ delivery: 'send', messages: [
      { content: '行，那我就不修了，原样发。' }, { content: '[音频] 白鹭起飞_原声.m4a' },
    ], revisit: '原样发', attention: 'leave' })).mockResolvedValueOnce(JSON.stringify({
      delivery: 'send', messages: [{ content: '我这边传不了录音。' }],
    }));
    const characters = [buildCharacter('mei', '小梅'), buildCharacter('hui', '小灰')];
    const result = await generateSpeakerMessage({ chat: buildChat(), speaker: characters[0], characters,
      messages: [], apiConfig: buildProfiles() });
    expect(generateResponseMock).toHaveBeenCalledTimes(2);
    expect(generateResponseMock.mock.calls[1][1]).toContain('simulated attachment');
    expect(result.content).toBe('我这边传不了录音。');
    expect(result.revisit).toBeUndefined();
    expect(result.leaveAfterSend).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain('白鹭起飞');
  });

  it('stops after bounded retries when the model keeps inventing a voice card', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({ delivery: 'send', messages: [{ content: '[语音] 12秒' }] }));
    const characters = [buildCharacter('mei', '小梅'), buildCharacter('hui', '小灰')];
    await expect(generateSpeakerMessage({ chat: buildChat(), speaker: characters[0], characters,
      messages: [], apiConfig: buildProfiles() })).rejects.toMatchObject({ protocolReason: 'simulated_attachment' });
    expect(generateResponseMock).toHaveBeenCalledTimes(3);
  });

  it('carries distinct per-send recipients through generation and ignores legacy turn routing', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({ delivery: 'send',
      addressedTargets: { targetIds: ['hui'] }, replyDebtTargets: { targetIds: ['hui'] },
      messages: [
        { content: '嗯。', addressedTargets: null, replyDebtTargets: null },
        { content: '灰太狼，你几点过来？', addressedTargets: { targetIds: ['hui'], primaryTargetId: 'hui' }, replyDebtTargets: { targetIds: ['hui'] } },
        { content: '懒羊羊，带把伞。', addressedTargets: { targetIds: ['lan'] }, replyDebtTargets: null },
      ], conversationUpdate: null }));
    const characters = [buildCharacter('mei', '美羊羊'), buildCharacter('hui', '灰太狼'), buildCharacter('lan', '懒羊羊')];
    const result = await generateSpeakerMessage({ chat: buildChat({ memberIds: ['mei', 'hui', 'lan'] }),
      speaker: characters[0], characters, messages: [], apiConfig: buildProfiles() });
    expect(result.addressedTargetIds).toBeNull();
    expect(result.replyDebtTargetIds).toBeNull();
    expect(result.messageParts?.map((part) => part.addressedTargetIds)).toEqual([[], ['hui'], ['lan']]);
    expect(result.messageParts?.map((part) => part.replyDebtTargetIds)).toEqual([[], ['hui'], []]);
    expect(generateResponseMock).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('consumes a silent turn once without retries, rotation, state commits or messages (has AI history: %s)', async (hasAiHistory) => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue('{"delivery":"no_send","messages":[]}');
    const characters = [buildCharacter('mei', '美羊羊'), buildCharacter('hui', '灰太狼')];
    const selected = vi.fn();
    const complete = vi.fn();
    const silent = vi.fn();
    const error = vi.fn();
    const context = { allowNoSend: true, consumedSpeakerIds: new Set<string>() };
    const messages = hasAiHistory ? [{ ...buildAiMessage('mei', '美羊羊', '雨还没停。'), replyDebtTargetIds: [] }] : [];
    const callbacks = { onSpeakerSelected: selected, onMessageChunk: vi.fn(), onMessageComplete: complete, onNoSend: silent, onError: error, onQuiet: vi.fn() };
    await runOneRound(buildChat(), characters, messages, buildProfiles(), callbacks, undefined, context);
    expect(error).not.toHaveBeenCalled();
    expect(generateResponseMock).toHaveBeenCalledTimes(1);
    expect(complete).not.toHaveBeenCalled();
    expect(silent).toHaveBeenCalledWith({ delivery: 'no_send', speakerId: selected.mock.calls[0][0] });
    context.consumedSpeakerIds.add(selected.mock.calls[0][0]);
    await runOneRound(buildChat(), characters, messages, buildProfiles(), callbacks, undefined, context);
    expect(selected.mock.calls[1][0]).not.toBe(selected.mock.calls[0][0]);
    context.consumedSpeakerIds.add(selected.mock.calls[1][0]);
    await runOneRound(buildChat(), characters, messages, buildProfiles(), callbacks, undefined, context);
    expect(generateResponseMock).toHaveBeenCalledTimes(2);
    expect(callbacks.onQuiet).toHaveBeenCalledTimes(1);
    expect(generateResponseMock.mock.calls[0][1]).toContain('This is an autonomous opportunity to speak');
    expect(generateResponseMock.mock.calls[0][1]).toContain('不为填字段编计划');
    const task = (generateResponseMock.mock.calls[0][2] as Array<{ content: string }>).at(-1)?.content;
    if (hasAiHistory) expect(task).toContain('上次的话留作背景');
    else {
      expect(task).toContain('从自己的兴趣出发');
      expect(task).not.toContain('怕冷场');
    }
  });

  it('waits through the remaining speaker cooldown without claiming a refusal or stopping the group', async () => {
    generateResponseMock.mockReset();
    const characters = [buildCharacter('mei', '美羊羊'), buildCharacter('hui', '灰太狼')];
    const callbacks = { onSpeakerSelected: vi.fn(), onMessageChunk: vi.fn(), onMessageComplete: vi.fn(),
      onNoSend: vi.fn(), onError: vi.fn(), onQuiet: vi.fn(), onIdle: vi.fn() };
    const context = { allowNoSend: true, consumedSpeakerIds: new Set(['hui']) };
    await runOneRound(buildChat(), characters, [], buildProfiles(), callbacks, undefined, context, { mei: Date.now() });
    expect(callbacks.onQuiet).toHaveBeenCalledOnce();
    expect(callbacks.onIdle).not.toHaveBeenCalled();
    expect(callbacks.onNoSend).not.toHaveBeenCalled();
    expect(generateResponseMock).not.toHaveBeenCalled();
    generateResponseMock.mockResolvedValue('{"delivery":"no_send","messages":[]}');
    await runOneRound(buildChat(), characters, [], buildProfiles(), callbacks, undefined, context, { mei: Date.now() - 60000 });
    expect(callbacks.onSpeakerSelected).toHaveBeenCalledWith('mei', expect.anything());
    expect(callbacks.onNoSend).toHaveBeenCalledOnce();
  });

  it('reopens a consumed member only while an explicit reply debt targets them', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({ delivery: 'send', messages: [{ content: '我下午过去。', addressedTargets: null, replyDebtTargets: null }] }));
    const characters = [buildCharacter('mei', '美羊羊'), buildCharacter('hui', '灰太狼')];
    const request = { ...buildAiMessage('mei', '美羊羊', '灰太狼，你怎么看？'),
      replyDebtTargetIds: ['hui'], primaryReplyDebtTargetId: 'hui' };
    const selected = vi.fn();
    const complete = vi.fn();
    await runOneRound(buildChat(), characters, [request], buildProfiles(), {
      onSpeakerSelected: selected,
      onMessageChunk: vi.fn(),
      onMessageComplete: complete,
      onNoSend: vi.fn(),
      onError: vi.fn(),
      onQuiet: vi.fn(),
    }, undefined, { allowNoSend: true, consumedSpeakerIds: new Set(['mei', 'hui']) });
    expect(selected).toHaveBeenCalledWith('hui', expect.anything());
    expect(complete).toHaveBeenCalledWith(expect.objectContaining({ senderId: 'hui', content: '我下午过去。' }));
  });

  it('does not reopen a reply-debt member after that debt opportunity was consumed', async () => {
    generateResponseMock.mockReset();
    const characters = [buildCharacter('mei', '美羊羊'), buildCharacter('hui', '灰太狼')];
    const request = { ...buildAiMessage('mei', '美羊羊', '灰太狼，你怎么看？'),
      replyDebtTargetIds: ['hui'], primaryReplyDebtTargetId: 'hui' };
    const selected = vi.fn();
    const quiet = vi.fn();
    await runOneRound(buildChat(), characters, [request], buildProfiles(), {
      onSpeakerSelected: selected,
      onMessageChunk: vi.fn(),
      onMessageComplete: vi.fn(),
      onNoSend: vi.fn(),
      onError: vi.fn(),
      onQuiet: quiet,
    }, undefined, {
      allowNoSend: true,
      consumedSpeakerIds: new Set(['mei', 'hui']),
      consumedReplyDebtSpeakerIds: new Set(['hui']),
    });
    expect(selected).not.toHaveBeenCalled();
    expect(quiet).toHaveBeenCalledTimes(1);
    expect(generateResponseMock).not.toHaveBeenCalled();
  });

  it.each(['conversation_reply', 'user_message'] as const)('allows silence only for a peer request in an AI-only group (%s)', async source => {
    generateResponseMock.mockReset().mockResolvedValue('{"delivery":"no_send","messages":[]}');
    const characters = [buildCharacter('mei', '美羊羊'), buildCharacter('hui', '灰太狼')];
    const reply = generateSpeakerMessage({ chat: buildChat(), speaker: characters[0], characters,
      messages: [], apiConfig: buildProfiles(), allowNoSend: true,
      directorIntent: { source, targetActorIds: ['mei'], pressure: 0.9,
        beatType: 'answer', reason: '美羊羊，你什么时候过来？' },
    });
    if (source === 'conversation_reply') {
      await expect(reply).resolves.toMatchObject({ delivery: 'no_send' });
      expect(generateResponseMock).toHaveBeenCalledTimes(1);
    } else {
      await expect(reply).rejects.toMatchObject({ reason: 'output_protocol_invalid', protocolReason: 'invalid_delivery' });
      expect(generateResponseMock).toHaveBeenCalledTimes(3);
      expect(generateResponseMock.mock.calls[0][1]).toContain('This turn requires a delivered reply');
    }
  });

  it('does not allow manual generation to silently succeed', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue('{"delivery":"no_send","messages":[]}');
    const characters = [buildCharacter('mei', '美羊羊'), buildCharacter('hui', '灰太狼')];
    await expect(generateSpeakerMessage({ chat: buildChat(), speaker: characters[0], characters,
      messages: [], apiConfig: buildProfiles(),
    })).rejects.toMatchObject({ reason: 'output_protocol_invalid', protocolReason: 'invalid_delivery' });
  });

  it('does not record a cancelled response as silence', async () => {
    generateResponseMock.mockReset();
    const controller = new AbortController();
    generateResponseMock.mockImplementation(async () => {
      controller.abort();
      return '{"delivery":"no_send","messages":[]}';
    });
    const characters = [buildCharacter('mei', '美羊羊'), buildCharacter('hui', '灰太狼')];
    await expect(generateSpeakerMessage({ chat: buildChat(), speaker: characters[0], characters,
      messages: [], apiConfig: buildProfiles(), allowNoSend: true, signal: controller.signal,
    })).rejects.toMatchObject({ name: 'GenerationCancelledError' });
  });
});

describe('chatEngine reply preference injection', () => {
  it('applies a named skill to the current role reply without replaying it on an AI turn', async () => {
    const skill = { name: 'summary', description: '提炼', files: { 'SKILL.md': '只选出两个关键细节' } };
    vi.stubGlobal('localStorage', { getItem: (key: string) => key.startsWith('assistant-skills:v1:') ? JSON.stringify([skill]) : null });
    try {
      const speaker = buildCharacter('mei', '美羊羊');
      const params = { chat: buildChat(), speaker, characters: [speaker, buildCharacter('hui', '灰太狼')], apiConfig: buildProfiles() };
      const user = buildUserMessage('/summary 帮我概括一下');
      generateResponseMock.mockReset();
      generateResponseMock.mockResolvedValue(JSON.stringify({ content: '门口那辆车又来了。' }));
      await generateSpeakerMessage({ ...params, messages: [user] });
      expect(generateResponseMock.mock.calls[0]?.[1]).toContain('只选出两个关键细节');
      generateResponseMock.mockClear();
      await generateSpeakerMessage({ ...params, messages: [user, buildAiMessage('hui', '灰太狼', '我看到了。', 2)] });
      expect(generateResponseMock.mock.calls[0]?.[1]).not.toContain('只选出两个关键细节');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(['default', 'custom', 'off'] as const)('carries %s chat preferences into the final request', async (mode) => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({ content: '门口那辆车怎么又来了？' }));
    useSettingsStore.setState({ chatReplyPreferences: { mode, text: '必要时列出依据，避免过度客套。' } });
    const profiles = buildProfiles();
    profiles.push({ ...profiles[0], id: 'character-text', name: '角色模型', model: 'character-model', isDefault: false });
    const character = buildCharacter('mei', '美羊羊', { modelProfileIds: { text: 'character-text' } });
    await generateSpeakerMessage({ chat: buildChat(), speaker: character, characters: [character, buildCharacter('hui', '灰太狼')], messages: [], apiConfig: profiles });
    const prompt = String(generateResponseMock.mock.calls[0]?.[1] || '');
    expect(generateResponseMock.mock.calls[0]?.[0]).toMatchObject({ model: 'character-model' });
    expect(prompt).toContain('Current device-local time:');
    expect(prompt).toContain('Late hours do not imply fatigue');
    if (mode === 'off') {
      expect(prompt).not.toContain('## Chat preferences');
    } else {
      expect(prompt).toContain(mode === 'default' ? DEFAULT_CHAT_REPLY_PREFERENCE_TEXT : '必要时列出依据，避免过度客套。');
    }
  });
});

describe('chatEngine streaming preview', () => {
  it('carries authored personality and subjective biases into the generation request with preferences off', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({ content: '那双鞋你真能走一天？' }));
    useSettingsStore.setState({ chatReplyPreferences: { mode: 'off', text: '' } });
    const speaker = buildCharacter('mei', '美羊羊', {
      personality: { openness: 20, extroversion: 30, agreeableness: 15, neuroticism: 50, humor: 45, creativity: 40, assertiveness: 85, empathy: 35 },
      coreProfile: { biases: ['贵的鞋也可能磨脚'] },
    });
    await generateSpeakerMessage({ chat: buildChat(), speaker, characters: [speaker, buildCharacter('hui', '灰太狼')], messages: [], apiConfig: buildProfiles() });
    const prompt = String(generateResponseMock.mock.calls[0]?.[1] || '');
    expect(prompt).toContain('agreeableness 15');
    expect(prompt).toContain('assertiveness 85');
    expect(prompt).toContain('Subjective biases: 贵的鞋也可能磨脚');
    expect(prompt).toContain('This is an ongoing chat');
    expect(prompt).not.toContain('## Chat preferences');
    expect(generateResponseMock).toHaveBeenCalledTimes(1);
  });

  const knownContinuity = { items: [{ key: 'report', kind: 'commitment' as const, status: 'established' as const,
    summary: '美羊羊交回记录', participantIds: ['mei'], evidenceText: '我回来交记录',
    sourceMessageIds: ['seed'], updatedAt: 1 }] };

  it('keeps silence available when a voluntary send omitted the public state check', async () => {
    generateResponseMock.mockReset()
      .mockResolvedValueOnce(JSON.stringify({ messages: [{ content: '我还要再看看。' }] }))
      .mockResolvedValueOnce(JSON.stringify({ delivery: 'no_send', messages: [] }));
    const characters = [buildCharacter('mei', '美羊羊'), buildCharacter('hui', '灰太狼')];
    const result = await generateSpeakerMessage({
      chat: buildChat({ worldState: { ...DEFAULT_CONVERSATION_WORLD_STATE, conversationContinuity: knownContinuity } }),
      speaker: characters[0], characters, allowNoSend: true, messages: [buildAiMessage('hui', '灰太狼', '我先去吃饭了。')],
      apiConfig: buildProfiles(),
    });
    expect(result).toMatchObject({ delivery: 'no_send' });
    expect(generateResponseMock).toHaveBeenCalledTimes(2);
    for (const [, system, history] of generateResponseMock.mock.calls) {
      expect(system).toContain('仅发言时，顶层必须包含 conversationUpdate');
      expect(history.at(-1).content).toContain('Decide whether you want to say anything');
    }
    expect(generateResponseMock.mock.calls[1][1]).toContain('For a visible send with known public items');
  });

  it.each([null, { items: [{ key: 'report', kind: 'commitment', status: 'resolved',
    summary: '记录已交回', participantIds: ['mei'], evidenceText: '记录交回来了' }] }])(
    'requires an explicit judgement for known group items and retries the same speaker: %j', async (conversationUpdate) => {
      generateResponseMock.mockReset();
      generateResponseMock.mockResolvedValueOnce(JSON.stringify({ messages: [{ content: '记录交回来了。' }] }))
        .mockResolvedValueOnce(JSON.stringify({ messages: [{ content: '记录交回来了。' }], conversationUpdate }));
      const onChunk = vi.fn();
      const message = await generateSpeakerMessage({
        chat: buildChat({ worldState: { ...DEFAULT_CONVERSATION_WORLD_STATE, conversationContinuity: knownContinuity } }),
        speaker: buildCharacter('mei', '美羊羊'), characters: [buildCharacter('mei', '美羊羊'), buildCharacter('hui', '灰太狼')],
        messages: [], apiConfig: buildProfiles(), onChunk,
      });
      expect(generateResponseMock).toHaveBeenCalledTimes(2);
      expect(generateResponseMock.mock.calls[0]?.[1]).toContain('顶层必须包含 conversationUpdate');
      expect(generateResponseMock.mock.calls[1]?.[2]).toEqual(generateResponseMock.mock.calls[0]?.[2]);
      expect(generateResponseMock.mock.calls[1]?.[1]).toContain('explicitly include top-level conversationUpdate');
      expect(generateResponseMock.mock.calls[1]?.[1]).toContain('a missing or invalid conversationUpdate field in the JSON object');
      expect(generateResponseMock.mock.calls[1]?.[1]).toContain('"stage":"conversation_update","field":"conversationUpdate"');
      expect(generateResponseMock.mock.calls[1]?.[1]).not.toContain('previous attempt returned no valid JSON envelope');
      expect(onChunk).toHaveBeenCalledWith('');
      expect(message.content).toBe('记录交回来了。');
      if (conversationUpdate) expect(message.metadata?.conversationUpdate?.items[0]).toMatchObject({ key: 'report', status: 'resolved' });
      else expect(message.metadata?.conversationUpdate).toBeUndefined();
    });

  it('does not submit a turn that repeatedly skips the known-item judgement', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({ content: '记录交回来了。' }));
    const callbacks = { onSpeakerSelected: vi.fn(), onMessageChunk: vi.fn(), onMessageComplete: vi.fn(), onError: vi.fn() };
    await runOneRound(buildChat({ worldState: { ...DEFAULT_CONVERSATION_WORLD_STATE, conversationContinuity: knownContinuity } }),
      [buildCharacter('mei', '美羊羊'), buildCharacter('hui', '灰太狼')], [], buildProfiles(), callbacks);
    expect(generateResponseMock).toHaveBeenCalledTimes(3);
    expect(callbacks.onSpeakerSelected).toHaveBeenCalledTimes(1);
    expect(callbacks.onMessageComplete).not.toHaveBeenCalled();
    expect(callbacks.onError.mock.calls[0]?.[0]).toMatchObject({ reason: 'output_protocol_invalid', protocolReason: 'invalid_conversation_update' });
  });

  it.each(['in_progress', 'planned'] as const)('recalls %s evidence in an empty window and expands only actual work', async status => {
    const { useMessageStore } = await import('../stores/useMessageStore');
    const previous = useMessageStore.getState();
    const timestamp = Date.now() - 10000;
    const quote = '我试一个：';
    const draft = '信号从北边来，落在你调错的那个频率上';
    const chat = buildChat({ lastMessageAt: timestamp, runtimeEventsV2: [{
      id: 'writing', conversationId: 'chat-1', kind: 'calendar_item_patch', createdAt: timestamp,
      actorIds: ['mei'], evidenceMessageIds: ['draft'], visibility: 'public', summary: '试写片头',
      payload: { source: 'actor_activity', calendarItemId: 'intro', title: '试写片头', kind: 'activity',
        participantIds: ['mei'], status, evidenceText: quote },
    }] });
    const characters = [buildCharacter('mei', '美羊羊'), buildCharacter('hui', '灰太狼')];
    const row = { ...buildAiMessage('mei', '美羊羊', quote + '\n' + draft), id: 'draft', chatId: chat.id,
      timestamp, metadata: { memoryAudience: ['user', ...chat.memberIds] } };
    const request = async (speaker = characters[0]) => {
      generateResponseMock.mockReset().mockResolvedValue('{"delivery":"no_send","messages":[]}');
      await generateSpeakerMessage({ chat, speaker, characters, messages: [], apiConfig: buildProfiles(), allowNoSend: true });
      expect(generateResponseMock).toHaveBeenCalledTimes(1);
      const [, prompt, messages] = generateResponseMock.mock.calls[0];
      expect(JSON.stringify(messages)).not.toContain(draft);
      expect(JSON.stringify(messages)).not.toContain('安静了至少六小时');
      if (prompt.includes('你在本群提到过的个人近况')) {
        expect(messages.at(-1).content).toContain('记忆里的话已经发过');
        expect(messages.at(-1).content).not.toContain('从自己的兴趣出发');
      } else {
        expect(messages.at(-1).content).not.toContain('记忆里的话已经发过');
      }
      return prompt;
    };
    try {
      useMessageStore.setState({ messages: [row] });
      const own = await request();
      expect(own).toContain('你在本群提到过的个人近况');
      expect(own.includes(draft)).toBe(status === 'in_progress');
      expect(await request(characters[1])).not.toContain(draft);
      const later = { ...row, id: 'decision', timestamp: timestamp + 100, content: '行，那就巷口。' };
      const peer = { ...later, id: 'suggestion', senderId: 'hui', timestamp: timestamp + 200, content: '不如换成海边。' };
      const aside = { ...row, id: 'aside', timestamp: timestamp + 300, content: '记鸟是在窗边等吗？' };
      useMessageStore.setState({ messages: [row, aside, later, peer] });
      const recalled = await request();
      expect(recalled).toContain(later.content);
      expect(recalled.indexOf(aside.content)).toBeGreaterThan(recalled.indexOf(later.content));
      expect(recalled).not.toContain(peer.content);
      useMessageStore.setState({ messages: [row, { ...later, isDeleted: true }] });
      expect(await request()).not.toContain(later.content);
      useMessageStore.setState({ messages: [{ ...row, content: row.content + ' 验证码 123456' }] });
      expect(await request()).not.toContain('验证码 123456');
      useMessageStore.setState({ messages: [{ ...row, metadata: { ...row.metadata, withdrawal: { withdrawn: true } } }] });
      expect(await request()).not.toContain(draft);
    } finally {
      useMessageStore.setState(previous, true);
    }
  });

  it('keeps the invitee’s actual answer in the empty-window request without inferring it from a calendar', async () => {
    const { useMessageStore } = await import('../stores/useMessageStore');
    const previous = useMessageStore.getState();
    const time = Date.now() - 10000;
    const chat = buildChat({ lastMessageAt: time + 1, runtimeEventsV2: [{
      id: 'pair', conversationId: 'chat-1', kind: 'calendar_item_patch', createdAt: time,
      actorIds: ['mei'], visibility: 'public', summary: '一起做笔筒',
      payload: { calendarItemId: 'pencil', kind: 'activity', title: '做笔筒', participantIds: ['mei', 'hui'],
        participantStates: { mei: 'going', hui: 'invited' }, status: 'planned' },
    }] });
    const characters = [buildCharacter('mei', '美羊羊'), buildCharacter('hui', '灰太狼')];
    const rows = characters.map(({ id, name }, i) => {
      const content = i ? '行，那就先做最简单的。材料你定。' : '咱俩把最简单的做出来再说。';
      return { ...buildAiMessage(id, name, content), id: 'reply-' + i, chatId: chat.id, timestamp: time + i,
        metadata: { memoryAudience: ['user', ...chat.memberIds], outingReport: {
          key: 'pencil', title: '做笔筒', quote: content, invited: i ? [] : ['hui'], state: 'going' as const,
        } } };
    });
    const request = async () => {
      generateResponseMock.mockReset().mockResolvedValue('{"delivery":"no_send","messages":[]}');
      await generateSpeakerMessage({ chat, speaker: characters[0], characters, messages: [], apiConfig: buildProfiles(), allowNoSend: true });
      const [, prompt, messages] = generateResponseMock.mock.calls[0];
      expect(JSON.stringify(messages)).not.toContain('Room transcript');
      return prompt;
    };
    try {
      useMessageStore.setState({ messages: rows });
      expect(await request()).toContain('"灰太狼"回应"行，那就先做最简单的。材料你定。"');
      useMessageStore.setState({ messages: [rows[0], { ...rows[1], isDeleted: true }] });
      expect(await request()).not.toContain(rows[1].content);
    } finally {
      useMessageStore.setState(previous, true);
    }
  });

  it('distinguishes a recorded activity from newer circumstances in the actual model request', async () => {
    const now = Date.now();
    const chat = buildChat({ runtimeEventsV2: [{
      id: 'patrol-start', conversationId: 'chat-1', kind: 'calendar_item_patch', createdAt: now - 60_000,
      actorIds: ['mei'], visibility: 'public', summary: '巡城',
      payload: { calendarItemId: 'patrol', title: '巡城', kind: 'activity', status: 'in_progress',
        participantIds: ['mei'], startAt: now - 60_000, locationHint: '北门' },
    }] });
    const speaker = { ...buildCharacter('mei', '美羊羊'), background: '你正在巡城，刚从北门走到南门，仍在巡查，可以聊天。' };
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({ messages: [{ content: '刚到南门，还在巡城。' }],
      activityUpdate: { calendarItemId: 'patrol', title: '巡城', kind: 'activity', status: 'in_progress',
        locationHint: '南门', evidenceText: '刚到南门' } }));
    await generateSpeakerMessage({ chat, speaker, characters: [speaker, buildCharacter('hui', '灰太狼')],
      messages: [], apiConfig: buildProfiles() });
    const request = generateResponseMock.mock.calls[0]?.[1];
    expect(request).toContain('刚从北门走到南门');
    expect(request).toContain('Last recorded ongoing activity: 巡城 at 北门');
    expect(request).toContain('Explicit current circumstances or newer visible progress can supersede their location/status');
    expect(request).toContain('a visible report of a changed location, status or remaining duration updates that same activity');
    expect(request).toContain('Omit unchanged optional timing and participants');
    expect(request).not.toContain('Current activity: 巡城 at 北门');
  });

  it('retries malformed activity availability instead of silently removing it', async () => {
    generateResponseMock.mockReset();
    const activityUpdate = { title: '巡城', kind: 'activity', status: 'completed', evidenceText: '巡城走完了' };
    generateResponseMock
      .mockResolvedValueOnce(JSON.stringify({ messages: [{ content: '巡城走完了。' }], activityUpdate: { ...activityUpdate, availability: true } }))
      .mockResolvedValueOnce(JSON.stringify({ messages: [{ content: '巡城走完了。' }], activityUpdate }));
    const message = await generateSpeakerMessage({
      chat: buildChat(), speaker: buildCharacter('mei', '美羊羊'),
      characters: [buildCharacter('mei', '美羊羊'), buildCharacter('hui', '灰太狼')],
      messages: [], apiConfig: buildProfiles(),
    });
    expect(generateResponseMock).toHaveBeenCalledTimes(2);
    expect(generateResponseMock.mock.calls[1]?.[2]).toEqual(generateResponseMock.mock.calls[0]?.[2]);
    expect(message.metadata?.activityUpdate).toMatchObject({ status: 'completed' });
  });

  it('corrects non-member user routing with exact diagnostics and the same registry on retry', async () => {
    generateResponseMock.mockReset();
    generateResponseMock
      .mockResolvedValueOnce(JSON.stringify({ messages: [{ content: '今晚继续核账。',
        addressedTargets: { targetIds: ['user'], primaryTargetId: 'user' },
        replyDebtTargets: { targetIds: ['user'], primaryTargetId: 'user' },
      }] }))
      .mockResolvedValueOnce(JSON.stringify({ messages: [{ content: '今晚继续核账。', addressedTargets: null, replyDebtTargets: null }] }));
    const message = await generateSpeakerMessage({
      chat: buildChat({ memberIds: ['mei', 'hui'] }), speaker: buildCharacter('mei', '美羊羊'),
      characters: [buildCharacter('mei', '美羊羊'), buildCharacter('hui', '灰太狼')], messages: [], apiConfig: buildProfiles(),
    });
    expect(generateResponseMock).toHaveBeenCalledTimes(2);
    const retry = String(generateResponseMock.mock.calls[1]?.[1]);
    expect(retry).toContain('human is not a member');
    expect(retry).not.toContain('id=user;');
    expect(retry).not.toContain('"name":"用户/我","id":"user"');
    expect(retry).toContain('messages[0].addressedTargets.targetIds[0]');
    expect(retry).toContain('messages[0].replyDebtTargets.primaryTargetId');
    expect(retry).toContain('"value":"user"');
    expect(message.content).toBe('今晚继续核账。');
  });

  it('retries continuity updates that reference a member outside the supplied registry', async () => {
    generateResponseMock.mockReset();
    generateResponseMock
      .mockResolvedValueOnce(JSON.stringify({ messages: [{ content: '我接下巡城。' }], conversationUpdate: {
        items: [{ key: 'patrol', kind: 'commitment', status: 'established', summary: '接下巡城', participantIds: ['mei', '曹操'], evidenceText: '我接下巡城' }],
      } }))
      .mockResolvedValueOnce(JSON.stringify({ messages: [{ content: '我接下巡城。' }], conversationUpdate: {
        items: [{ key: 'patrol', kind: 'commitment', status: 'established', summary: '接下巡城', participantIds: ['mei'], evidenceText: '我接下巡城' }],
      } }));
    const message = await generateSpeakerMessage({
      chat: buildChat({ worldState: { ...DEFAULT_CONVERSATION_WORLD_STATE, conversationContinuity: knownContinuity } }),
      speaker: buildCharacter('mei', '美羊羊'), characters: [buildCharacter('mei', '美羊羊'), buildCharacter('hui', '灰太狼')],
      messages: [], apiConfig: buildProfiles(),
    });
    expect(generateResponseMock).toHaveBeenCalledTimes(2);
    expect(generateResponseMock.mock.calls[1]?.[1]).toContain('outside the supplied member list');
    expect(message.metadata?.conversationUpdate?.items[0]).toMatchObject({ participantIds: ['mei'] });
  });

  it('does not submit or rotate speakers when unknown continuity members exhaust protocol retries', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({ content: '我接下巡城。', conversationUpdate: {
      items: [{ key: 'patrol', kind: 'commitment', status: 'established', summary: '接下巡城', participantIds: ['unknown'], evidenceText: '我接下巡城' }],
    } }));
    const callbacks = { onSpeakerSelected: vi.fn(), onMessageChunk: vi.fn(), onMessageComplete: vi.fn(), onError: vi.fn() };
    await runOneRound(buildChat(), [buildCharacter('mei', '美羊羊'), buildCharacter('hui', '灰太狼')], [], buildProfiles(), callbacks);
    expect(generateResponseMock).toHaveBeenCalledTimes(3);
    expect(callbacks.onSpeakerSelected).toHaveBeenCalledTimes(1);
    expect(callbacks.onMessageComplete).not.toHaveBeenCalled();
    expect(callbacks.onError.mock.calls[0]?.[0]).toMatchObject({ reason: 'output_protocol_invalid' });
  });

  it.each(['direct', 'ai_direct'] as const)('keeps %s compatible when continuity state is present', async (type) => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({ content: '记录交回来了。' }));
    const message = await generateSpeakerMessage({
      chat: buildChat({ type, worldState: { ...DEFAULT_CONVERSATION_WORLD_STATE, conversationContinuity: knownContinuity } }),
      speaker: buildCharacter('mei', '美羊羊'), characters: [buildCharacter('mei', '美羊羊'), buildCharacter('hui', '灰太狼')],
      messages: [], apiConfig: buildProfiles(),
    });
    expect(generateResponseMock).toHaveBeenCalledTimes(1);
    expect(message.content).toBe('记录交回来了。');
  });

  it('withholds reserved tool protocol prefixes, including decoded JSON escapes', () => {
    for (const part of ['{', '{"mem', '{"memoryLookup":{"terms":[]}}']) {
      expect(__chatEngineTestUtils.buildStreamingDisplayContent('等一下。' + part, speaker)).toBeNull();
    }
    for (const opener of ['<||DSML||', '<\uFF5C\uFF5CDSML\uFF5C\uFF5C', '</||DSML||']) {
      for (let length = 1; length <= opener.length; length += 1) {
        const partial = opener.slice(0, length);
        expect(__chatEngineTestUtils.buildStreamingDisplayContent(partial, speaker)).toBeNull();
        expect(__chatEngineTestUtils.buildStreamingDisplayContent(JSON.stringify({ content: partial }), speaker)).toBeNull();
      }
    }
    expect(__chatEngineTestUtils.buildStreamingDisplayContent('{"content":"\\u003c\\u007c\\u007cDSML|| calls>"}', speaker)).toBeNull();
    expect(__chatEngineTestUtils.buildStreamingDisplayContent('{"content":"\\u003', speaker)).toBeNull();
    expect(__chatEngineTestUtils.buildStreamingDisplayContent('讨论 DSML 和 get_bot_profile', speaker)).toBe('讨论 DSML 和 get_bot_profile');
    expect(__chatEngineTestUtils.buildStreamingDisplayContent('<普通文字>', speaker)).toBe('<普通文字>');
  });

  it.each([
    '<||DSML|| invoke name="get_bot_profile">',
    '<\uFF5C\uFF5CDSML\uFF5C\uFF5C invoke name="get_bot_profile">',
    JSON.stringify({ content: '等等。{"memoryLookup":{"terms":[]}}' }),
    JSON.stringify({ content: '<||DSML|| calls>' }),
    JSON.stringify({ messages: [{ content: '先去看看。' }, { content: '<||DSML|| calls>' }] }),
    JSON.stringify({ content: '先去看看。', extraMessages: ['<||DSML|| calls>'] }),
    '{"content":"\\u003c\\u007c\\u007cDSML|| calls>"}',
  ])('rejects an entire invalid generation and retries the same speaker: %s', async (invalid) => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValueOnce(invalid).mockResolvedValueOnce(JSON.stringify({ content: '门口那辆车怎么又来了？' }));
    const mei = buildCharacter('mei', '美羊羊');
    const onChunk = vi.fn();
    const message = await generateSpeakerMessage({
      chat: buildChat(), speaker: mei, characters: [mei, buildCharacter('hui', '灰太狼')],
      messages: [], apiConfig: buildProfiles(), onChunk,
    });
    expect(generateResponseMock).toHaveBeenCalledTimes(2);
    expect(message.content).toBe('门口那辆车怎么又来了？');
    expect(onChunk).toHaveBeenCalledWith('');
    expect(String(generateResponseMock.mock.calls[1]?.[1])).toContain('Output protocol retry');
    expect(String(generateResponseMock.mock.calls[1]?.[1])).toContain('Do not repeat or continue the previous plain-text draft');
    expect(String(generateResponseMock.mock.calls[1]?.[1])).toContain('begin with the JSON object');
  });

  it('reports persistent protocol failure without completing a message or rotating speakers', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue('<||DSML|| calls>');
    const callbacks = {
      onSpeakerSelected: vi.fn(), onMessageChunk: vi.fn(), onMessageComplete: vi.fn(), onError: vi.fn(),
    };
    await runOneRound(buildChat(), [buildCharacter('mei', '美羊羊'), buildCharacter('hui', '灰太狼')],
      [buildUserMessage('你们继续聊。')], buildProfiles(), callbacks);
    expect(generateResponseMock).toHaveBeenCalledTimes(3);
    expect(callbacks.onSpeakerSelected).toHaveBeenCalledTimes(1);
    expect(callbacks.onMessageComplete).not.toHaveBeenCalled();
    expect(callbacks.onError).toHaveBeenCalledTimes(1);
    expect(callbacks.onError.mock.calls[0]?.[0]).toMatchObject({ reason: 'output_protocol_invalid' });
  });

  it.each([
    '二哥，我先去城头看看。', '{"messages":', '{"unrecognized":"台词"}',
    '{"messages":[{"content":"明早点卯，我接。"},{"content":"二哥，粮册你自己看。"}],"interactionHints":{"secondary":[{"targetId":"hui"}}]},"conversationUpdate":{"items":[]}}',
    '{"content":"明早点卯，我接。","conversationUpdate":',
  ])('retries incomplete ordinary group output without committing it: %s', async (invalid) => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValueOnce(invalid).mockResolvedValueOnce(JSON.stringify({
      messages: [{ content: '二哥，刀先借俺使使。' }, { content: '大哥那边俺自己去说。' }],
      conversationUpdate: null,
    }));
    const mei = buildCharacter('mei', '美羊羊');
    const onChunk = vi.fn();
    const profiles = buildProfiles().map((profile) => profile.type === 'text' ? { ...profile, provider: 'deepseek' as const } : profile);
    const message = await generateSpeakerMessage({
      chat: buildChat(), speaker: mei, characters: [mei, buildCharacter('hui', '灰太狼')],
      messages: [], apiConfig: profiles, onChunk,
    });
    expect(generateResponseMock).toHaveBeenCalledTimes(2);
    expect(message.content).toBe('二哥，刀先借俺使使。');
    expect(message.metadata?.conversationUpdate).toBeUndefined();
    expect(onChunk).toHaveBeenCalledWith('');
    expect(String(generateResponseMock.mock.calls[1]?.[1])).toContain('no valid JSON envelope');
    expect(generateResponseMock.mock.calls[1]?.[2]).toEqual(generateResponseMock.mock.calls[0]?.[2]);
  });

  it('accepts unique display names in continuity participantIds with a debug log and no retry', async () => {
    generateResponseMock.mockReset();
    const mei = buildCharacter('mei', '美羊羊');
    const hui = buildCharacter('hui', '灰太狼');
    const response = (participantIds: string[]) => JSON.stringify({
      messages: [{ content: '今晚我来核对账目。', addressedTargets: { targetIds: ['hui'], primaryTargetId: 'hui' } }],
      conversationUpdate: { items: [{ key: 'check-ledger', kind: 'commitment', status: 'established',
        summary: '今晚核对账目', participantIds, evidenceText: '今晚我来核对账目。' }] },
    });
    generateResponseMock.mockResolvedValueOnce(response(['美羊羊']))
      .mockResolvedValueOnce(response(['mei']));
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const message = await generateSpeakerMessage({ chat: buildChat(), speaker: mei,
        characters: [mei, hui], messages: [], apiConfig: buildProfiles() });
      expect(generateResponseMock).toHaveBeenCalledTimes(1);
      expect(message.metadata?.conversationUpdate?.items[0].participantIds).toEqual(['mei']);
      expect(debug).toHaveBeenCalledWith('[ai-generation-failure]', expect.objectContaining({
        reason: 'member_reference_name_fallback',
        details: { corrections: [{ field: 'conversationUpdate.items[0].participantIds[0]', value: '美羊羊', resolvedId: 'mei' }] },
      }));
      expect(warn).not.toHaveBeenCalled();
    } finally {
      debug.mockRestore();
      warn.mockRestore();
    }
  });

  it('retries wrong state evidence and keeps the valid result on the same speaker', async () => {
    generateResponseMock.mockReset();
    const update = (evidenceText: string) => ({ items: [{ key: 'report', kind: 'commitment', status: 'resolved',
      summary: '收到记录', participantIds: ['mei'], evidenceText }] });
    generateResponseMock.mockResolvedValueOnce(JSON.stringify({ content: '记录看过了。', conversationUpdate: update('记录给你') }))
      .mockResolvedValueOnce(JSON.stringify({ content: '记录看过了。', conversationUpdate: update('记录看过了') }));
    const mei = buildCharacter('mei', '美羊羊');
    const onChunk = vi.fn();
    const message = await generateSpeakerMessage({ chat: buildChat(), speaker: mei,
      characters: [mei, buildCharacter('hui', '灰太狼')], messages: [], apiConfig: buildProfiles(), onChunk });
    expect(generateResponseMock).toHaveBeenCalledTimes(2);
    expect(message.metadata?.conversationUpdate?.items[0]).toMatchObject({ key: 'report', status: 'resolved', evidenceText: '记录看过了' });
    expect(onChunk).toHaveBeenCalledWith('');
    expect(String(generateResponseMock.mock.calls[1]?.[1])).toContain('never from the earlier transcript');
    expect(generateResponseMock.mock.calls[1]?.[2]).toEqual(generateResponseMock.mock.calls[0]?.[2]);
  });

  it('repairs a stale attendance quote without recording a second arrival', async () => {
    const content = '我在摊位旁边等你。';
    generateResponseMock.mockReset()
      .mockResolvedValueOnce(JSON.stringify({ content, outingAttendance: { key: 'market', evidenceText: '上次到场原话' } }))
      .mockResolvedValueOnce(JSON.stringify({ content, outingAttendance: null }));
    const mei = buildCharacter('mei', '美羊羊');
    const result = await generateSpeakerMessage({ chat: buildChat(), speaker: mei,
      characters: [mei, buildCharacter('hui', '灰太狼')], messages: [], apiConfig: buildProfiles() });
    expect(generateResponseMock.mock.calls[1][1]).toContain('本轮没有新的现场动作');
    expect(generateResponseMock.mock.calls[1][1]).not.toContain('上次到场原话');
    expect(result.outingAttendance).toBeFalsy();
    expect(result.content).toBe(content);
  });

  it('fails repeated wrong evidence without submitting or rotating speakers', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({ content: '看过了。', conversationUpdate: {
      items: [{ key: 'report', kind: 'commitment', status: 'resolved', summary: '收到记录', participantIds: ['mei'], evidenceText: '记录给你' }],
    } }));
    const callbacks = { onSpeakerSelected: vi.fn(), onMessageChunk: vi.fn(), onMessageComplete: vi.fn(), onError: vi.fn() };
    await runOneRound(buildChat(), [buildCharacter('mei', '美羊羊'), buildCharacter('hui', '灰太狼')],
      [buildUserMessage('你们继续聊。')], buildProfiles(), callbacks);
    expect(generateResponseMock).toHaveBeenCalledTimes(3);
    expect(callbacks.onSpeakerSelected).toHaveBeenCalledTimes(1);
    expect(callbacks.onMessageComplete).not.toHaveBeenCalled();
    expect(callbacks.onError.mock.calls[0]?.[0]).toMatchObject({ reason: 'output_protocol_invalid' });
  });

  it('reports repeated plain text as protocol failure without sending or rotating speakers', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue('俺真走了，你们别送。');
    const callbacks = { onSpeakerSelected: vi.fn(), onMessageChunk: vi.fn(), onMessageComplete: vi.fn(), onError: vi.fn() };
    await runOneRound(buildChat(), [buildCharacter('mei', '美羊羊'), buildCharacter('hui', '灰太狼')],
      [buildUserMessage('你们继续聊。')], buildProfiles(), callbacks);
    expect(generateResponseMock).toHaveBeenCalledTimes(3);
    expect(callbacks.onSpeakerSelected).toHaveBeenCalledTimes(1);
    expect(callbacks.onMessageComplete).not.toHaveBeenCalled();
    expect(callbacks.onError.mock.calls[0]?.[0]).toMatchObject({ reason: 'output_protocol_invalid', protocolReason: 'missing_json_envelope' });
  });

  it.each(['private conversation prose', ' '.repeat(77), ''])('reports invalid envelope %j on every attempt outside developer mode without printing response text', async (raw) => {
    useSettingsStore.setState({ developerMode: false });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(raw);
    const callbacks = { onSpeakerSelected: vi.fn(), onMessageChunk: vi.fn(), onMessageComplete: vi.fn(), onError: vi.fn() };
    try {
      await runOneRound(buildChat(), [buildCharacter('mei', '美羊羊'), buildCharacter('hui', '灰太狼')],
        [buildUserMessage('你们继续聊。')], buildProfiles(), callbacks);
      const logs = warn.mock.calls.filter(([label]) => label === '[ai-generation-failure]')
        .map(([, payload]) => payload);
      for (const field of ['chatId', 'chatName', 'speakerId', 'speakerName']) {
        expect(logs[0]).not.toHaveProperty(field);
      }
      expect(logs).toHaveLength(3);
      expect(logs[2]).toMatchObject({ reason: 'missing_json_envelope',
        details: { responseLength: raw.length, parseFailure: { stage: 'json_extraction' } } });
      expect(logs[2].details.rawResponse).toBeUndefined();
      if (raw) expect(JSON.stringify(warn.mock.calls)).not.toContain(raw);
      expect(callbacks.onMessageComplete).not.toHaveBeenCalled();
      expect(callbacks.onError.mock.calls[0]?.[0]).toMatchObject({
        reason: 'output_protocol_invalid', protocolReason: 'missing_json_envelope',
      });
    } finally {
      warn.mockRestore();
    }
  });

  it('logs each rejected response with parser details and redacts credentials without truncating the tail', async () => {
    useSettingsStore.setState({ developerMode: true });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    const raw = JSON.stringify({ messages: [{ content: '看看这件。' }],
      activityUpdate: { title: '逛街', kind: 'activity', status: 'in_progress', evidenceText: '逛街', durationMinutes: '60' },
      token: 'private-test-secret', padding: 'x'.repeat(2500), tail: 'response-end' });
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(raw);
    const callbacks = { onSpeakerSelected: vi.fn(), onMessageChunk: vi.fn(), onMessageComplete: vi.fn(), onError: vi.fn() };
    try {
      await runOneRound(buildChat(), [buildCharacter('mei', '美羊羊'), buildCharacter('hui', '灰太狼')],
        [buildUserMessage('你们继续聊。')], buildProfiles(), callbacks);
      const logs = warn.mock.calls.filter(([label]) => label === '[ai-generation-failure:json]')
        .map(([, json]) => JSON.parse(String(json)));
      expect(logs).toHaveLength(3);
      expect(logs.map((entry) => entry.attempt)).toEqual([1, 2, 3]);
      expect(logs[2].details).toMatchObject({ responseLength: raw.length,
        parseFailure: { stage: 'activity_update', field: 'activityUpdate.durationMinutes' } });
      expect(logs[2].reason).toBe('invalid_activity_update');
      expect(generateResponseMock.mock.calls[1]?.[1]).toContain('"field":"activityUpdate.durationMinutes"');
      expect(logs[2].details.rawResponse).toContain('response-end');
      expect(JSON.stringify(warn.mock.calls)).not.toContain('private-test-secret');
      expect(JSON.stringify(debug.mock.calls)).not.toContain('private-test-secret');
      expect(logs[2].details.rawResponse).toContain('[REDACTED]');
      expect(callbacks.onMessageComplete).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      debug.mockRestore();
    }
  });

  it('does not commit a plain streamed draft when the final group response is blank', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockImplementationOnce(async (_api, _prompt, _messages, onRawChunk?: (chunk: string) => void) => {
      onRawChunk?.('俺这就走。');
      return '';
    }).mockResolvedValueOnce(JSON.stringify({ content: '门口那辆车还没走？' }));
    const mei = buildCharacter('mei', '美羊羊');
    const profiles = buildProfiles().map((profile) => profile.type === 'text' ? { ...profile, provider: 'deepseek' as const } : profile);
    const message = await generateSpeakerMessage({ chat: buildChat(), speaker: mei,
      characters: [mei, buildCharacter('hui', '灰太狼')], messages: [], apiConfig: profiles, onChunk: vi.fn() });
    expect(generateResponseMock).toHaveBeenCalledTimes(2);
    expect(message.content).toBe('门口那辆车还没走？');
  });

  it('discards the streamed draft when invalid protocol is followed by a blank final response', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockImplementationOnce(async (_api, _prompt, _messages, onRawChunk?: (chunk: string) => void) => {
      onRawChunk?.('先去看看。');
      onRawChunk?.('先去看看。<||DSML|| calls>');
      return '';
    }).mockResolvedValueOnce(JSON.stringify({ content: '你听见外头的动静了吗？' }));
    const mei = buildCharacter('mei', '美羊羊');
    const onChunk = vi.fn();
    const profiles = buildProfiles().map((profile) => profile.type === 'text' ? { ...profile, provider: 'deepseek' as const } : profile);
    const message = await generateSpeakerMessage({
      chat: buildChat(), speaker: mei, characters: [mei, buildCharacter('hui', '灰太狼')],
      messages: [], apiConfig: profiles, onChunk,
    });
    expect(generateResponseMock).toHaveBeenCalledTimes(2);
    expect(message.content).toBe('你听见外头的动静了吗？');
    expect(onChunk).toHaveBeenCalledWith('');
    expect(onChunk.mock.calls.some(([content]) => String(content).includes('DSML'))).toBe(false);
  });

  it.each(['provider unavailable', 'AbortError'])('propagates %s without protocol retries', async (reason) => {
    generateResponseMock.mockReset();
    const error = reason === 'AbortError' ? new DOMException('Cancelled', 'AbortError') : new Error(reason);
    generateResponseMock.mockRejectedValue(error);
    const mei = buildCharacter('mei', '美羊羊');
    await expect(generateSpeakerMessage({
      chat: buildChat(), speaker: mei, characters: [mei, buildCharacter('hui', '灰太狼')],
      messages: [], apiConfig: buildProfiles(),
    })).rejects.toBe(error);
    expect(generateResponseMock).toHaveBeenCalledTimes(1);
  });

  it('suppresses incomplete JSON envelope chunks before content is available', () => {
    expect(__chatEngineTestUtils.isPendingJsonEnvelopeChunk('{')).toBe(true);
    expect(__chatEngineTestUtils.isPendingJsonEnvelopeChunk('  {"content"')).toBe(true);
    expect(__chatEngineTestUtils.buildStreamingDisplayContent('{', speaker)).toBeNull();
    expect(__chatEngineTestUtils.buildStreamingDisplayContent('```json\n{', speaker)).toBeNull();
    expect(__chatEngineTestUtils.buildStreamingDisplayContent('{"content":"', speaker)).toBe('');
  });

  it('extracts visible content from partial JSON once content starts streaming', () => {
    expect(__chatEngineTestUtils.buildStreamingDisplayContent('{"content":"喜羊羊：先别急', speaker)).toBe('先别急');
    expect(__chatEngineTestUtils.buildStreamingDisplayContent('{"content":"那也不至于', speaker)).toBe('那也不至于');
    expect(__chatEngineTestUtils.buildStreamingDisplayContent('直接纯文本', speaker)).toBe('直接纯文本');
  });

  it('previews only the first send from a list-only streaming envelope', () => {
    expect(__chatEngineTestUtils.buildStreamingDisplayContent('{"messages":[', speaker)).toBeNull();
    expect(__chatEngineTestUtils.buildStreamingDisplayContent('{"messages":[{"content":"先别急', speaker)).toBe('先别急');
    expect(__chatEngineTestUtils.buildStreamingDisplayContent('{"messages":[{"content":"先别急"},{"content":"还没说完"}]}', speaker)).toBe('先别急');
  });

  it('keeps a natural multi-clause reply intact when finalizing the committed message', () => {
    const content = '谁站你这边了？我只是看喜羊羊不顺眼。';
    expect(__chatEngineTestUtils.finalizeResponse(content, speaker)).toBe(content);
  });

  it('builds world event context prompt from attention, calendar, and moments', () => {
    const now = Date.now();
    const chat = buildChat({
      memberIds: ['mei', 'hui', 'user'],
      runtimeEventsV2: [
        {
          id: 'evt-attn',
          conversationId: 'chat-1',
          kind: 'attention_candidate',
          actorIds: ['mei'],
          targetIds: ['user'],
          summary: '用户状态低落，想关心',
          visibility: 'derived_public',
          createdAt: now - 5 * 60_000,
          payload: { targetIds: ['user'], confidence: 0.9, reason: '用户状态低落，想关心' },
        } as never,
        {
          id: 'evt-cal',
          conversationId: 'chat-1',
          kind: 'event_candidate',
          actorIds: ['mei'],
          targetIds: ['mei', 'user'],
          summary: '准备一起吃饭',
          visibility: 'derived_public',
          createdAt: now - 3 * 60_000,
          payload: {
            eventKind: 'social_outing',
            title: '晚餐',
            activityType: '聚餐',
            participantIds: ['mei', 'user'],
            startAt: now + 60 * 60_000,
            timeHint: '今晚 19:00',
            locationHint: '徐汇',
          },
        } as never,
        {
          id: 'evt-moment',
          conversationId: 'chat-1',
          kind: 'artifact',
          actorIds: ['hui'],
          targetIds: ['mei'],
          summary: '灰太狼发了动态',
          visibility: 'derived_public',
          createdAt: now - 20 * 60_000,
          payload: { eventKind: 'post_moment', artifactType: 'moment_text', title: '今天不错', text: '工作收工了' },
        } as never,
      ],
    });
    const prompt = __chatEngineTestUtils.buildWorldEventContextPrompt({
      chat,
      speaker: buildCharacter('mei', '美羊羊'),
      members: [buildCharacter('mei', '美羊羊'), buildCharacter('hui', '灰太狼')],
      now,
    });
    expect(prompt).toContain('World event context:');
    expect(prompt).toContain('Attention context:');
    expect(prompt).toContain('not a new request or a need to speak');
    expect(prompt).not.toContain('可以在合适时自然接一下');
    expect(prompt).toContain('Upcoming schedule:');
    expect(prompt).toContain('Recent social signal:');
    expect(prompt).not.toContain('score');
    expect(prompt).not.toContain('restraint');
    expect(prompt).not.toContain('suggested actions');
  });

  it('reads current and untimed activities without treating them as imminent reminders', () => {
    const now = Date.now();
    const chat = buildChat({ runtimeEventsV2: [
      { id: 'current', conversationId: 'chat-1', kind: 'calendar_item_patch', createdAt: now - 60_000,
        actorIds: ['mei'], visibility: 'public', summary: '修器械',
        payload: { calendarItemId: 'current-item', title: '修器械', kind: 'activity', status: 'in_progress',
          participantIds: ['mei'], startAt: now - 60_000, endAt: now + 60_000, locationHint: '营里' } },
      { id: 'untimed', conversationId: 'chat-1', kind: 'calendar_item_patch', createdAt: now - 60_000,
        actorIds: ['mei'], visibility: 'public', summary: '等探路信',
        payload: { calendarItemId: 'untimed-item', title: '等探路信', kind: 'activity', status: 'planned',
          participantIds: ['mei'], timeHint: '三日之后' } },
      { id: 'completed', conversationId: 'chat-1', kind: 'calendar_item_patch', createdAt: now - 60_000,
        actorIds: ['mei'], visibility: 'public', summary: '旧活动',
        payload: { calendarItemId: 'done-item', title: '旧活动', kind: 'activity', status: 'completed', participantIds: ['mei'] } },
    ] });
    const input = { chat, speaker: buildCharacter('mei', '美羊羊'), members: [buildCharacter('mei', '美羊羊')], now };
    const prompt = __chatEngineTestUtils.buildWorldEventContextPrompt(input);
    expect(prompt).toContain('Last recorded ongoing activity: 修器械 at 营里');
    expect(prompt).toContain('Schedule with unconfirmed time: 等探路信 @ 三日之后');
    expect(prompt).not.toContain('旧活动');
    expect(__chatEngineTestUtils.buildWorldEventInfluenceRulesPrompt(input)).not.toContain('within 6 hours');
  });

  it('reads only the speaker accepted public activities from other rooms without granting writeback', () => {
    const now = Date.now();
    const event: RuntimeEventV2 = { id: 'other-activity', conversationId: 'other', kind: 'calendar_item_patch',
      createdAt: now - 1000, actorIds: ['mei'], visibility: 'public', summary: '修器械',
      payload: { calendarItemId: 'other-item', title: '修器械', kind: 'activity', status: 'in_progress',
        participantIds: ['mei'], participantStates: { mei: 'going' }, locationHint: '南营' } };
    const other = buildChat({ id: 'other', runtimeEventsV2: [event] });
    const input = { chat: buildChat(), speaker: buildCharacter('mei', '美羊羊'),
      members: [buildCharacter('mei', '美羊羊')], knownConversations: [other], now };
    const prompt = __chatEngineTestUtils.buildWorldEventContextPrompt(input);
    expect(prompt).toContain('Your public activity recorded elsewhere');
    expect(prompt).toContain('修器械');
    expect(prompt).toContain('update in its source conversation');
    expect(prompt).not.toContain('other-item');
    for (const source of [buildChat({ ...other, type: 'direct' }), buildChat({ ...other, mode: 'scripted_play' })]) {
      expect(__chatEngineTestUtils.buildWorldEventContextPrompt({ ...input, knownConversations: [source] }))
        .not.toContain('修器械');
    }
    for (const patch of [
      { visibility: 'pair_private' as const }, { visibleToIds: ['mei'] }, { visibleToRoles: ['moderator'] },
      { payload: { ...event.payload, participantStates: { mei: 'invited' } } },
      { payload: { ...event.payload, participantIds: ['hui'], participantStates: { hui: 'going' } } },
      { payload: { ...event.payload, status: 'completed' } },
    ]) expect(__chatEngineTestUtils.buildWorldEventContextPrompt({ ...input,
      knownConversations: [{ ...other, runtimeEventsV2: [{ ...event, ...patch }] }] })).not.toContain('修器械');
    expect(__chatEngineTestUtils.buildWorldEventContextPrompt({ ...input,
      knownConversations: [{ ...other, deletedAt: now }] })).not.toContain('修器械');
  });

  it('keeps an elapsed activity in generation context until completion is recorded', () => {
    const now = Date.now();
    const chat = buildChat({ runtimeEventsV2: [
      { id: 'patrol-start', conversationId: 'chat-1', kind: 'calendar_item_patch', createdAt: now - 120_000,
        actorIds: ['mei'], visibility: 'public', summary: '巡城',
        payload: { calendarItemId: 'patrol', title: '巡城', kind: 'activity', status: 'in_progress',
          participantIds: ['mei'], startAt: now - 120_000, endAt: now - 60_000, locationHint: '南门' } },
    ] });
    const input = { chat, speaker: buildCharacter('mei', '美羊羊'), members: [buildCharacter('mei', '美羊羊')], now };
    const elapsed = __chatEngineTestUtils.buildWorldEventContextPrompt(input);
    expect(elapsed).toContain('Recorded activity, current attendance or timing unconfirmed: 巡城');
    expect(elapsed).not.toContain('南门');
    expect(__chatEngineTestUtils.buildWorldEventContextPrompt({ ...input, now: now + 2 * 86400000 })).not.toContain('巡城');
    expect(__chatEngineTestUtils.buildWorldEventInfluenceRulesPrompt(input)).not.toContain('within 6 hours');
    chat.runtimeEventsV2 = [...(chat.runtimeEventsV2 || []),
      { id: 'patrol-done', conversationId: 'chat-1', kind: 'calendar_item_patch', createdAt: now,
        actorIds: ['mei'], visibility: 'public', summary: '巡城完成',
        payload: { calendarItemId: 'patrol', status: 'completed' } },
    ];
    expect(__chatEngineTestUtils.buildWorldEventContextPrompt(input)).not.toContain('巡城');
  });

  it('reads another member activity after production writeback without granting activity ownership', () => {
    const now = Date.now();
    const members = [buildCharacter('mei', '美羊羊'), buildCharacter('hui', '灰太狼')];
    const chat = buildChat({ memberIds: members.map((member) => member.id), runtimeEventsV2: [
      { id: 'patrol-start', conversationId: 'chat-1', kind: 'calendar_item_patch', createdAt: now - 120_000,
        actorIds: ['hui'], visibility: 'public', summary: '巡城',
        payload: { calendarItemId: 'patrol', title: '巡城', kind: 'activity', status: 'in_progress',
          participantIds: ['hui'], participantStates: { hui: 'going' }, startAt: now - 120_000,
          endAt: now - 60_000, locationHint: '北门' } },
    ] });
    const message: Message = { id: 'patrol-report', chatId: chat.id, type: 'ai', senderId: 'hui',
      senderName: '灰太狼', content: '刚到南门，还在巡城。', emotion: 0, timestamp: now, isDeleted: false,
      metadata: { activityUpdate: { calendarItemId: 'patrol', title: '巡城', kind: 'activity', status: 'in_progress',
        locationHint: '南门', evidenceText: '刚到南门，还在巡城' } } };
    const transition = applyPresenceUpdateToTransition({ chat, characters: members, message, now,
      transition: { chatPatch: {}, characterPatches: [], runtimeEvents: [] } });
    const updatedChat = { ...chat, ...transition.chatPatch };
    const input = { chat: updatedChat, speaker: members[0], members, now };
    const prompt = __chatEngineTestUtils.buildWorldEventContextPrompt(input);
    expect(prompt).toContain('Known public activity: 巡城; 灰太狼 (participating); recorded status: in_progress at 南门');
    expect(prompt).not.toContain('北门');
    expect(prompt).not.toContain('patrol-report');
    expect(prompt).not.toContain('patrol-start');
    const contract = buildInlineInteractionContract({ chat: updatedChat, speaker: members[0], characters: members,
      recentMessages: [message] });
    expect(contract).toContain('Known speaker activity records: []');
    expect(__chatEngineTestUtils.buildWorldEventInfluenceRulesPrompt(input)).not.toContain('within 6 hours');
    const completed = applyPresenceUpdateToTransition({ chat: updatedChat, characters: members, now: now + 1000,
      message: { ...message, id: 'patrol-result', content: '巡城走完了。',
        metadata: { activityUpdate: { calendarItemId: 'patrol', title: '巡城', kind: 'activity', status: 'completed',
          evidenceText: '巡城走完了' } } },
      transition: { chatPatch: {}, characterPatches: [], runtimeEvents: [] } });
    expect(__chatEngineTestUtils.buildWorldEventContextPrompt({ ...input, chat: { ...updatedChat, ...completed.chatPatch }, now: now + 1000 }))
      .toContain('recorded status: completed');
    expect(__chatEngineTestUtils.buildWorldEventContextPrompt({ ...input, chat: { ...updatedChat, ...completed.chatPatch }, now: now + 25 * 60 * 60_000 }))
      .not.toContain('巡城');
  });

  it('keeps public activity facts separate from invitations and private changes', () => {
    const now = Date.now();
    const members = [buildCharacter('mei', '美羊羊'), buildCharacter('hui', '灰太狼'), buildCharacter('lan', '懒羊羊')];
    const chat = buildChat({ memberIds: members.map((member) => member.id), runtimeEventsV2: [
      { id: 'outing', conversationId: 'chat-1', kind: 'calendar_item_patch', createdAt: now - 3000,
        actorIds: ['hui'], visibility: 'public', summary: '去河边',
        payload: { calendarItemId: 'outing-item', title: '河边散步', kind: 'activity', status: 'in_progress',
          participantIds: ['hui', 'lan'], participantStates: { hui: 'going', lan: 'invited' }, locationHint: '河边' } },
      { id: 'hidden-update', conversationId: 'chat-1', kind: 'calendar_item_patch', createdAt: now - 2000,
        actorIds: ['hui'], visibility: 'pair_private', summary: '秘密变更',
        payload: { calendarItemId: 'outing-item', locationHint: '秘密住所', status: 'cancelled' } },
      { id: 'hidden-source', conversationId: 'chat-1', kind: 'calendar_item_patch', createdAt: now - 1000,
        actorIds: ['hui'], visibility: 'role_private', summary: '私人探访',
        payload: { calendarItemId: 'hidden-item', title: '私人探访', kind: 'activity', status: 'in_progress',
          participantIds: ['hui'], locationHint: '秘密地点' } },
    ] });
    const prompt = __chatEngineTestUtils.buildWorldEventContextPrompt({ chat, speaker: members[0], members, now });
    expect(prompt).toContain('灰太狼 (participating), 懒羊羊 (invited)');
    expect(prompt).toContain('recorded status: in_progress at 河边');
    expect(prompt).not.toContain('秘密');
    expect(prompt).not.toContain('私人探访');
    expect(prompt).not.toContain('cancelled');
    expect(__chatEngineTestUtils.buildWorldEventContextPrompt({ chat: { ...chat, type: 'direct' }, speaker: members[0], members, now }))
      .not.toContain('Known public activity:');
  });

  it('builds world influence rules prompt for comfort-first and restraint', () => {
    const now = Date.now();
    const chat = buildChat({
      memberIds: ['mei', 'hui', 'user'],
      relationshipLedger: [{
        pairKey: 'mei->user',
        actorId: 'mei',
        targetId: 'user',
        current: { warmth: 16, competence: 4, trust: 12, threat: 0 },
        trend: 'up',
        recentEvents: [],
        lastUpdatedAt: now - 30 * 60_000,
      }] as never,
      runtimeEventsV2: [{
        id: 'evt-attn',
        conversationId: 'chat-1',
        kind: 'attention_candidate',
        actorIds: ['mei'],
        targetIds: ['user'],
        summary: '用户有点低落',
        visibility: 'derived_public',
        createdAt: now - 5 * 60_000,
        payload: { targetIds: ['user'], confidence: 0.96, reason: '用户有点低落' },
      } as never],
    });
    const prompt = __chatEngineTestUtils.buildWorldEventInfluenceRulesPrompt({
      chat,
      speaker: buildCharacter('mei', '美羊羊'),
      members: [buildCharacter('mei', '美羊羊'), buildCharacter('hui', '灰太狼')],
      now,
    });
    expect(prompt).toContain('World influence rules:');
    expect(prompt).toContain('caring move toward the user');
  });

  it('builds world influence rules for urgent calendar and conflicts', () => {
    const now = Date.now();
    const chat = buildChat({
      memberIds: ['mei', 'hui', 'user'],
      runtimeEventsV2: [
        {
          id: 'evt-1',
          conversationId: 'chat-1',
          kind: 'event_candidate',
          actorIds: ['mei'],
          targetIds: ['mei', 'hui'],
          summary: '约了晚餐',
          visibility: 'derived_public',
          createdAt: now - 60_000,
          payload: {
            eventKind: 'social_outing',
            dedupeKey: 'dinner-1',
            title: '晚餐',
            participantIds: ['mei', 'hui'],
            startAt: now + 2 * 60 * 60_000,
            durationMinutes: 120,
          },
        } as never,
        {
          id: 'evt-2',
          conversationId: 'chat-1',
          kind: 'event_candidate',
          actorIds: ['mei'],
          targetIds: ['mei', 'hui'],
          summary: '又约了电影',
          visibility: 'derived_public',
          createdAt: now - 30_000,
          payload: {
            eventKind: 'social_outing',
            dedupeKey: 'movie-1',
            title: '电影',
            participantIds: ['mei', 'hui'],
            startAt: now + 2.5 * 60 * 60_000,
            durationMinutes: 120,
          },
        } as never,
      ],
    });
    const prompt = __chatEngineTestUtils.buildWorldEventInfluenceRulesPrompt({
      chat,
      speaker: buildCharacter('mei', '美羊羊'),
      members: [buildCharacter('mei', '美羊羊'), buildCharacter('hui', '灰太狼')],
      now,
    });
    expect(prompt).toContain('upcoming schedule');
    expect(prompt).toContain('schedule conflict');
  });

  it('exposes image capability from the default image model when the character is not explicitly bound', () => {
    expect(__chatEngineTestUtils.buildMediaCapabilities({ id: 'char-1', modelProfileIds: {} } as AICharacter, [{
      id: 'image-default',
      name: '默认图片',
      type: 'image',
      provider: 'openai',
      apiKey: 'key',
      baseUrl: 'https://example.test',
      model: 'image-model',
      isDefault: true,
    }])).toMatchObject({ image: true, audio: false });
  });

  it('uses the model profile array as media profiles when generation receives profile-based api config', () => {
    const profiles: AIModelProfile[] = [{
      id: 'image-default',
      name: '默认图片',
      type: 'image',
      provider: 'openai',
      apiKey: 'key',
      baseUrl: 'https://example.test',
      model: 'image-model',
      isDefault: true,
    }];
    const resolved = __chatEngineTestUtils.resolveMediaProfiles(profiles, undefined);
    expect(resolved).toBe(profiles);
    expect(__chatEngineTestUtils.buildMediaCapabilities({ id: 'char-1', modelProfileIds: {} } as AICharacter, profiles)).toMatchObject({ image: true, audio: false });
  });

  it('requires a media decision in the prompt contract when image generation is available', () => {
    const contract = buildInlineInteractionContract({
      chat: { id: 'chat-1', memberIds: ['char-1'], runtimeEventsV2: [] } as never,
      speaker: { id: 'char-1', name: '美羊羊' } as AICharacter,
      characters: [{ id: 'char-1', name: '美羊羊' } as AICharacter],
      recentMessages: [
        buildUserMessage('美羊羊发个灰太狼证件照的图片', 1),
        buildAiMessage('char-1', '美羊羊', '来啦，我先构思一下。', 2),
      ],
      mediaCapabilities: { image: true, audio: false },
      mediaRequested: true,
    });

    expect(contract).toContain('"mediaDecision"');
    expect(contract).toContain('Media is optional');
    expect(contract).toContain('images is an array of 1-9 distinct image tasks');
    expect(contract).toContain('Text, audio, and images may be combined in one turn');
    expect(contract).toContain('including a single send');
    expect(contract).toContain('repeating wording, cadence, or a marker is the deliberate social move');
    expect(contract).toContain('do not use it to excuse template drift');
    expect(contract).toContain('socialEventHints reports either changes to a concrete shared social event OR the result of a known pending social intention');
    expect(contract).toContain('Recent transcript scope');
    expect(contract).toContain('Recorded sends are context, not output examples');
    expect(contract).not.toContain('美羊羊发个灰太狼证件照的图片');
    expect(contract).not.toContain('来啦，我先构思一下');
    expect(contract).not.toContain('一句自然的群聊回复');
  });

  it('makes the story output contract follow the current beat choice policy', () => {
    const contract = buildInlineInteractionContract({
      chat: buildChat({
        memberIds: ['narrator'],
        mode: 'scripted_play',
        sessionKind: { family: 'conversation', scenarioId: 'story-reader', surfaceProfile: 'hybrid', topology: 'group' },
        runtimeEventsV2: [],
      }),
      speaker: { id: 'narrator', name: '旁白' } as AICharacter,
      characters: [{ id: 'narrator', name: '旁白' } as AICharacter],
      recentMessages: [],
    });

    expect(contract).toContain('This is the required shape for story-reader turns');
    expect(contract).toContain('"storyEvents": [');
    expect(contract).toContain('Do not copy the JSON shape with storyEvents=null');
    expect(contract).toContain('must include at least one visible narration or speech event');
    expect(contract).toContain('Story-reader turns must use storyEvents as the authoritative visible story body');
    expect(contract).toContain('choicePolicy=forbid');
    expect(contract).toContain('This beat forbids choice_point');
    expect(contract).not.toContain('"type":"choice_point"');
    expect(contract).toContain('Speech text must be chat-like');
    expect(contract).toContain('A common speech event is 1-3 sentences');
    expect(contract).toContain('suggested event counts are guidance, not enforcement');
    expect(contract).toContain("Do not let one character inherit another character's private object");
    expect(contract).toContain('Do not output alternate rewrites of the same moment');
    expect(contract).toContain('keep only the final version; do not include both drafts in storyEvents');
    expect(contract).toContain('Write visible scene execution, not author notes');
    expect(contract).toContain('If the user just chose a branch, first show what immediately changes on screen');
    expect(contract).toContain('storyEvents.choice_point is the source of truth');
    expect(contract).toContain('Do not output top-level storyChoices for the primary path');
    expect(contract).not.toContain('"content": ""');
    expect(contract).not.toContain('"extraMessages": null');
    expect(contract).not.toContain('"narrativeText": null');
    expect(contract).not.toContain('"narrativeBlocks": null');
    expect(contract).not.toContain('narrativeBlocks');
    expect(contract).not.toContain('narrativeText');
    expect(contract).not.toContain('按当前请求自然作答');
    expect(contract).not.toContain('content is the first visible chat bubble');
    expect(contract).not.toContain('extraMessages is optional. Use null for one bubble');
    expect(contract).not.toContain('"storyChoices": null');
    expect(contract).not.toContain('storyChoices drives the UI');
  });

  it('asks the model to judge counterpart interaction hints in AI private chats', () => {
    const contract = buildInlineInteractionContract({
      chat: { id: 'chat-1', type: 'ai_direct', memberIds: ['char-1', 'char-2'], runtimeEventsV2: [] } as never,
      speaker: { id: 'char-1', name: '甲' } as AICharacter,
      characters: [{ id: 'char-1', name: '甲' } as AICharacter, { id: 'char-2', name: '乙' } as AICharacter],
      recentMessages: [
        buildAiMessage('char-2', '乙', '我刚才那句话可能有点重。', 1),
      ],
    });

    expect(contract).toContain('In AI direct chats, target the other participant');
    expect(contract).toContain('do not target the speaker or the user unless the user is an actual participant');
    expect(contract).toContain('id=char-2; name=乙');
  });

  it('lists user as a valid structured event participant when user is a member', () => {
    const contract = buildInlineInteractionContract({
      chat: buildChat({ memberIds: ['char-1', 'user'] }),
      speaker: { id: 'char-1', name: '甲' } as AICharacter,
      characters: [{ id: 'char-1', name: '甲' } as AICharacter],
      recentMessages: [],
    });

    expect(contract).toContain('- id=user; name=用户/我; aliases=用户,我');
    expect(contract).toContain('Include "user" when invited or participating');
  });

  it('does not list non-members as valid structured event participants', () => {
    const contract = buildInlineInteractionContract({
      chat: buildChat({ memberIds: ['char-1', 'char-2'] }),
      speaker: { id: 'char-1', name: '甲' } as AICharacter,
      characters: [
        { id: 'char-1', name: '甲' } as AICharacter,
        { id: 'char-2', name: '乙' } as AICharacter,
        { id: 'char-outside', name: '场外角色' } as AICharacter,
      ],
      recentMessages: [],
    });

    expect(contract).toContain('- id=char-2; name=乙');
    expect(contract).not.toContain('char-outside');
  });

  it('does not treat invite beat guidance as a required social outing', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '今晚九点半，后巷蓝布门帘那家旧茶馆，大家来不来随意。',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const luxun = buildCharacter('luxun', '鲁迅');
    const chat = buildChat({ memberIds: ['luxun', 'user'] });
    const directorIntent: DirectorIntent = {
      source: 'user_message',
      beatType: 'invite',
      targetActorIds: ['luxun'],
      pressure: 0.9,
      reason: '用户要求安排活动',
      userGuidance: {
        kind: 'direct_reply',
        rawText: '鲁迅，主动安排一个今晚大家可以一起参加的具体活动。',
        actorIds: ['luxun'],
        mentionedActorIds: ['luxun'],
        focusText: '主动安排一个今晚大家可以一起参加的具体活动',
        beatType: 'invite',
        pressure: 0.9,
        maxTurns: 1,
        reason: '用户要求角色安排活动',
      },
    };

    const message = await generateSpeakerMessage({
      chat,
      speaker: luxun,
      characters: [luxun],
      messages: [
        buildUserMessage('鲁迅，主动安排一个今晚大家可以一起参加的具体活动。', 1),
      ],
      apiConfig: buildProfiles(),
      directorIntent,
    });
    const trace = message.metadata?.runtimeDecision?.generationRuntime?.trace as { policyHits?: string[]; guidanceValidation?: string } | undefined;

    expect(trace?.policyHits).toContain('structured_output:json_envelope_parsed');
    expect(trace?.policyHits).not.toContain('structured_output:invite_guidance_without_social_outing');
    expect(trace?.guidanceValidation).not.toContain('inviteGuidanceSocialOuting=missing');
  });

  it('does not locally force detailed chat requests into a professional longform surface', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '我会这么拆：每个实例单独分支，提交前只 stage 自己改的文件，再 rebase 或 merge 回主线。',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const linus = buildCharacter('linus', 'Linus', { expertise: ['Git', '代码管理'] });

    const message = await generateSpeakerMessage({
      chat: buildChat({ memberIds: ['linus'] }),
      speaker: linus,
      characters: [linus],
      messages: [
        buildUserMessage('详细讲讲你会怎么做？', 1),
      ],
      apiConfig: buildProfiles(),
    });
    const prompt = String(generateResponseMock.mock.calls[0]?.[1] || '');

    expect(prompt).toContain('## Turn Context');
    expect(prompt).toContain('轻松闲聊只说此刻真正想说的，不必把前面的观点逐项答完。说到这里够了就发送；若还有想说的，再自然接着发。');
    expect(prompt).not.toContain('Use the depth the moment needs');
    expect(prompt).not.toContain('Current speaking intent');
    expect(prompt).not.toContain('Professional form is available');
    expect(message.content).toContain('每个实例单独分支');
  });

  it('carries current emotion and asymmetric authority into the final ordinary-group prompt', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '属下记得。只是这回若还按旧例查，恐怕又要漏掉门里那个人。',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const subordinate = buildCharacter('niu-tou', '牛头', {
      background: '幽都夜巡差役，重实证，也在意自己是否只被当成跑腿。',
      speakingStyle: '粗直具体，被反复差遣时会抱怨。',
      emotionalState: { irritation: 46, affection: 18, insecurity: 34, excitement: 20, embarrassment: 16 },
      relationships: [{ characterId: 'yan-jun', warmth: 8, competence: 72, trust: 48, threat: 28, attachment: 12, deference: 76, note: '敬畏阎君的裁决权，也怕当众答错后被追问。' }],
      coreProfile: {
        coreDesire: '让人看见跑腿不是没脑子的活。',
        coreFear: '出了力还要独自背锅。',
        valuePriority: ['实证', '担当', '体面'],
        interactionHabits: ['对阎君服从，但在意是否由对方承担后果'],
        sensitivities: ['被当成只有腿没有脑子'],
      },
    });
    const superior = buildCharacter('yan-jun', '阎君', {
      relationships: [{ characterId: 'niu-tou', warmth: 12, competence: 58, trust: 50, threat: 4, attachment: 10, deference: -62, note: '把牛头视为可用但需要约束的下属。' }],
    });
    const chat = buildChat({
      memberIds: ['niu-tou', 'yan-jun'],
      relationshipStructure: {
        version: 1,
        edges: [],
        updatedAt: 1,
        sharedFacts: [{ id: 'authority', memberIds: ['niu-tou', 'yan-jun'], kind: 'authority', statement: '阎君统辖幽都，牛头受其差遣并负责夜巡。', confidence: 0.98, evidence: '角色设定', updatedAt: 1 }],
      },
    });

    await generateSpeakerMessage({
      chat,
      speaker: subordinate,
      characters: [subordinate, superior],
      messages: [buildAiMessage('yan-jun', '阎君', '西巷又出了纰漏。牛头，你怎么交代？', 1)],
      apiConfig: buildProfiles(),
    });
    const prompt = String(generateResponseMock.mock.calls[0]?.[1] || '');

    expect(prompt).toContain('irritation 46');
    expect(prompt).toContain('insecurity 34');
    expect(prompt).not.toContain('Expression guidance:');
    expect(prompt).toContain('## Inner Life');
    expect(prompt).toContain('Recorded emotional lead:');
    expect(prompt).not.toContain('Current impulse:');
    expect(prompt).not.toContain('## Natural Chat Rhythm');
    expect(prompt).not.toContain('## Style Quarantine');
    expect(prompt).not.toContain('## Turn Plan');
    expect(prompt).toContain('You are this person in this room');
    expect(prompt).not.toContain('## Expression Surface Choice');
    expect(prompt).toContain('阎君统辖幽都，牛头受其差遣并负责夜巡');
    expect(prompt).not.toContain('Choose from the whole exchange');
    expect(prompt).toContain('Recorded emotional state:');
    expect(prompt).not.toContain('## Current speaking intent');
    expect(prompt.match(/## Turn Context/g)).toHaveLength(1);
    expect(prompt.match(/## Visible Message Surface Contract/g)).toHaveLength(1);
    expect(prompt).not.toContain('Optional attention cue');
    expect(prompt).not.toContain('- Live:');
    expect(prompt).not.toContain('Role actions:');
  });

  it('keeps scheduler reply debt as an optional attention cue in the model prompt', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '嗯，先放这儿。',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const source = buildCharacter('source', '甲');
    const target = buildCharacter('target', '乙');
    await generateSpeakerMessage({
      chat: buildChat({ memberIds: ['source', 'target'] }),
      speaker: target,
      characters: [source, target],
      messages: [buildAiMessage('source', '甲', '你这件事还没说完。', 1)],
      pendingReplyContext: {
        targetIds: ['target'],
        primaryTargetId: 'target',
        sourceSpeakerId: 'source',
        sourceMessageId: 'source-message',
        unmetTurns: 1,
        strength: 'strong',
      },
      apiConfig: buildProfiles(),
    });
    const prompt = String(generateResponseMock.mock.calls[0]?.[1] || '');
    expect(prompt).toContain('Recent social cue');
    expect(prompt).toContain('not a command');
    expect(prompt).toContain('let it pass');
    expect(prompt).toContain('Record the current visible addressee in addressedTargets');
    expect(prompt).toContain('Use replyDebtTargets separately only when the reply explicitly expects someone to answer next');
    expect(prompt).not.toContain('creates a new expectation for someone, return addressedTargets');
    expect(prompt).not.toContain('Pending reply expectation');
    expect(prompt).not.toContain('live social obligation');
    expect(prompt).not.toContain('Reply obligation');
  });

  it('projects structured room atmosphere into the final ordinary-group model prompt', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '屋里静了一瞬，没人接着刚才的话说。',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const source = buildCharacter('source', '甲');
    const target = buildCharacter('target', '乙');
    const chat = buildChat({
      memberIds: ['source', 'target'],
      worldState: {
        ...DEFAULT_CONVERSATION_WORLD_STATE,
        structuredRoomState: {
          heat: 72,
          cohesion: 18,
          topicDrift: 64,
          dominantThread: ['source', 'target'],
          alliances: [['source', 'target']],
          conflictPairs: [['source', 'target']],
          pileOnTarget: 'target',
          silencedActors: ['source'],
        },
      },
    });

    await generateSpeakerMessage({
      chat,
      speaker: target,
      characters: [source, target],
      messages: [buildAiMessage('source', '甲', '你刚才那句还没说完。', 1)],
      apiConfig: buildProfiles(),
    });

    const prompt = String(generateResponseMock.mock.calls[0]?.[1] || '');
    expect(prompt).toContain('Room:');
    expect(prompt).toContain('话题正在发散');
    expect(prompt).toContain('当前最集中的交流发生在甲与乙之间');
    expect(prompt).not.toContain('target is required to speak');
    expect(prompt).not.toContain('source is required to speak');
  });

  it('removes leaked runtime field names from generated visible content', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: 'eventType先按“未翻案、有人先试锋”落着，你别替任何人往下续。',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const empress = buildCharacter('empress', '太后');

    const message = await generateSpeakerMessage({
      chat: buildChat({ memberIds: ['empress'] }),
      speaker: empress,
      characters: [empress],
      messages: [
        buildUserMessage('继续说。', 1),
      ],
      apiConfig: buildProfiles(),
    });

    expect(message.content).toBe('先按“未翻案、有人先试锋”落着，你别替任何人往下续。');
    expect(message.content).not.toContain('eventType');
  });

  it('commits storyEvents as visible narrator content, narrative blocks, and choices when content is empty', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '',
      storyEvents: [
        { type: 'narration', text: longStorySection('雨水顺着医院旧楼的铁门往下流，门缝里传出断续的敲击声。') },
        { type: 'speech', characterId: 'lin', speakerName: '林医生', text: '不要开那扇门。' },
        {
          type: 'choice_point',
          choices: [
            { label: '让林医生去地下档案室查被撕掉的病历', prompt: '林医生进入地下档案室查病历', risk: '可能惊动门后的人', reward: '找到被撕病历' },
            { label: '让护士追问昨晚停电记录', prompt: '护士追问停电记录', risk: '暴露调查方向', reward: '确认敲门时间' },
          ],
        },
      ],
      storyAssets: {
        currentScene: { location: '医院旧楼铁门', summary: '雨夜里门后传来敲击声，林医生阻止众人开门。' },
        openQuestions: ['门后是谁在敲击？'],
        clues: ['门缝里的断续敲击声'],
        stakes: ['贸然开门会惊动未知的人'],
      },
      storyChoices: null,
      extraMessages: null,
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const narrator = buildCharacter('narrator', '旁白');
    const lin = buildCharacter('lin', '林医生');

    const message = await generateSpeakerMessage({
      chat: buildChat({
        mode: 'scripted_play',
        sessionKind: { family: 'conversation', scenarioId: 'story-reader', surfaceProfile: 'hybrid', topology: 'group' },
        memberIds: ['lin'],
        scenarioState: { phase: 'scene', sceneBeatCount: 3, choiceEpoch: 1, branches: [] },
      }),
      speaker: narrator,
      characters: [lin],
      messages: [
        buildAiMessage('narrator', '旁白', '旧楼尽头的灯忽明忽暗。', 1),
        buildUserMessage('开始故事', 2),
      ],
      apiConfig: buildProfiles(),
    });

    const prompt = String(generateResponseMock.mock.calls[0]?.[1] || '');
    expect(prompt).toContain('You are the story-reader narrative engine');
    expect(prompt).toContain('## Chat preferences');
    expect(prompt).toContain(DEFAULT_CHAT_REPLY_PREFERENCE_TEXT);
    expect(prompt).toContain('## Prompt Play Mode');
    expect(prompt).toContain('Mode: story_reader');
    expect(prompt).toContain('Story reader prioritizes committed scene continuation');
    expect(prompt).toContain('Return exactly one valid JSON object');
    expect(prompt).toContain('"storyEvents": [');
    expect(prompt).not.toContain('Reply as a chat message');
    expect(prompt).not.toContain('Current speaking intent');
    expect(prompt).not.toContain('Hard constraints for this reply');
    expect(prompt).not.toContain('Response surface:');
    expect(prompt).not.toContain('mediaDecision');
    expect(generateResponseMock.mock.calls[0]?.[4]).toEqual(expect.objectContaining({ responseFormat: 'json' }));
    const chatMessages = (generateResponseMock.mock.calls[0]?.[2] || []) as Array<{ role: string; content: string }>;
    expect(chatMessages).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: 'user', content: expect.stringContaining('旁白: 旧楼尽头的灯忽明忽暗。') }),
    ]));
    expect(chatMessages.some((item) => item.role === 'assistant')).toBe(false);

    expect(message.senderId).toBe('narrator');
    expect(message.content).toContain('雨水顺着医院旧楼的铁门往下流');
    expect(message.content).toContain('林医生：“不要开那扇门。”');
    expect(message.metadata?.storyEvents).toHaveLength(3);
    expect(message.metadata?.storyQuality).toEqual(expect.objectContaining({
      score: expect.any(Number),
      labels: expect.arrayContaining(['has_narration', 'has_speech', 'has_choice_point', 'concrete_scene', 'has_story_hook']),
    }));
    expect(message.metadata?.storyQuality?.gaps).not.toContain('missing_story_hook');
    expect(message.metadata?.storyChoices).toEqual([
      { label: '让林医生去地下档案室查被撕掉的病历', prompt: '林医生进入地下档案室查病历', risk: '可能惊动门后的人', reward: '找到被撕病历' },
      { label: '让护士追问昨晚停电记录', prompt: '护士追问停电记录', risk: '暴露调查方向', reward: '确认敲门时间' },
    ]);
    expect(message.metadata?.narrativeTurn?.povActorId).toBe('narrator');
    expect(message.metadata?.narrativeTurn?.blocks).toEqual([
      expect.objectContaining({ actorKind: 'narrator', displayMode: 'paragraph' }),
      expect.objectContaining({ actorKind: 'character', displayMode: 'bubble', characterId: 'lin' }),
      expect.objectContaining({ actorKind: 'system', displayMode: 'system_panel', text: expect.stringContaining('新的抉择点') }),
    ]);
  });

  it('retries story-reader generations that restart the scene instead of continuing the latest beat', async () => {
    generateResponseMock.mockReset();
    generateResponseMock
      .mockResolvedValueOnce(JSON.stringify({
        content: '',
        storyEvents: [
          { type: 'narration', text: '前情：沈清婉发现枕下长剑，月奴站在门边等待她的命令。' },
          { type: 'narration', text: '她重新抬起眼，望向那扇半掩的门。' },
        ],
        storyChoices: null,
        extraMessages: null,
        interactionHints: null,
        socialEventHints: null,
        conflictFocus: null,
      }))
      .mockResolvedValueOnce(JSON.stringify({
        content: '',
        storyEvents: [
          { type: 'narration', text: longStorySection('影子退开后，门槛外反而传来一声极轻的衣料摩擦。沈清婉把剑柄压回袖中。') },
          { type: 'speech', characterId: 'nurse', speakerName: '月奴', text: '小姐，外头的人还没走远。' },
        ],
        storyChoices: null,
        extraMessages: null,
        interactionHints: null,
        socialEventHints: null,
        conflictFocus: null,
      }));
    const narrator = buildCharacter('narrator', '旁白');
    const nurse = buildCharacter('nurse', '月奴');
    const previousBeat: Message = {
      id: 'prev-story',
      chatId: 'chat-1',
      type: 'ai',
      senderId: 'narrator',
      senderName: '旁白',
      content: '',
      emotion: 0,
      timestamp: 2,
      isDeleted: false,
      metadata: {
        narrativeTurn: {
          turnId: 'turn-prev',
          turnKind: 'narrative_beat',
          sceneId: 'main',
          phase: 'scene',
          povActorId: 'narrator',
          blocks: [
            {
              id: 'p1',
              actorId: 'narrator',
              actorKind: 'narrator',
              kind: 'prose',
              displayMode: 'paragraph',
              text: '烛火又跳了一下，门外那道影子终于从窗纸上退开。',
            },
            {
              id: 's1',
              actorId: 'nurse',
              actorKind: 'character',
              kind: 'dialogue',
              displayMode: 'bubble',
              characterId: 'nurse',
              text: '小姐，奴婢不是不肯说，是不能在这里说。',
            },
          ],
        },
      },
    };

    const message = await generateSpeakerMessage({
      chat: buildChat({
        mode: 'scripted_play',
        sessionKind: { family: 'conversation', scenarioId: 'story-reader', surfaceProfile: 'hybrid', topology: 'group' },
        memberIds: ['nurse'],
        scenarioState: { phase: 'scene', choiceEpoch: 1, branches: [] },
      }),
      speaker: narrator,
      characters: [nurse],
      messages: [buildUserMessage('继续故事', 1), previousBeat],
      apiConfig: buildProfiles(),
    });

    expect(generateResponseMock).toHaveBeenCalledTimes(2);
    const firstPrompt = String(generateResponseMock.mock.calls[0]?.[1] || '');
    expect(firstPrompt).toContain('A short charged exchange can stand on its own');
    expect(firstPrompt).toContain('Use as many narration and speech events as the current story beat needs');
    expect(firstPrompt).toContain('Reserve room for the complete choice_point');
    expect(firstPrompt).not.toContain('900-1600 Chinese characters');
    expect(firstPrompt).not.toContain('1200-2200 Chinese characters');
    expect(firstPrompt).toContain('Suggested ranges are guidance, not enforcement');
    const retryPrompt = String(generateResponseMock.mock.calls[1]?.[1] || '');
    expect(retryPrompt).toContain('故事房下一节没有按小说连续阅读接续');
    expect(retryPrompt).toContain('Story continuity retry');
    expect(retryPrompt).toContain('Start after the final visible moment');
    expect(retryPrompt).not.toContain('Previous visible beat ended at');
    expect(retryPrompt).not.toContain('门外那道影子终于从窗纸上退开');
    expect(retryPrompt).not.toContain('Rejected draft:');
    expect(message.content).toContain('影子退开后');
    expect(message.content).not.toContain('前情');
  });

  it('does not infer semantic duplication from wording overlap', () => {
    const result = evaluateDuplicateGuard({
      content: '先单开一个分支，提交前只暂存你自己的文件。',
      messages: [
        buildAiMessage('mei', '美羊羊', '先开独立分支，提交前只 stage 自己改动的文件。', 1),
      ],
      speakerId: 'mei',
    });
    expect(result.blocked).toBe(false);
    expect(result.reason).toBeNull();
  });

  it('folds recent-airtime pressure into the ordinary group turn directive', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '先把最关键的一点说清楚。',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const analyst = buildCharacter('linus', 'Linus', { expertise: ['架构设计'] });

    await generateSpeakerMessage({
      chat: buildChat({ memberIds: ['linus', 'mei'] }),
      speaker: analyst,
      characters: [analyst, buildCharacter('mei', '美羊羊')],
      messages: [
        buildAiMessage('linus', 'Linus', '上一轮我先说。', 1),
        buildAiMessage('linus', 'Linus', '我再补一条。', 2),
        buildAiMessage('mei', '美羊羊', '我插一句。', 3),
        buildAiMessage('linus', 'Linus', '还有一个点。', 4),
        buildAiMessage('linus', 'Linus', '最后再补一句。', 5),
        buildUserMessage('详细分析一下这个取舍。', 6),
      ],
      apiConfig: buildProfiles(),
      generationContext: {
        promptContext: {
          styleProfile: 'analytical_room',
        },
      },
    });
    const prompt = String(generateResponseMock.mock.calls[0]?.[1] || '');

    expect(prompt).toContain('## Turn Context');
    expect(prompt).toContain('## Character Grounding');
    expect(prompt).toContain('You are this person in this room');
    expect(prompt).not.toContain('do not sprawl to keep airtime');
    expect(prompt).not.toContain('## Persona Activation');
    expect(prompt).not.toContain('## Live Presence');
    expect(prompt).not.toContain('## Character Background Reference');
    expect(prompt).not.toContain('Current speaking intent');
    expect(prompt).not.toContain('Focused Situational Job Contract');
    expect(prompt).not.toContain('Natural Chat Surface Contract');
    expect(prompt).not.toContain('Runtime Role Constraint');
  });

  it.each(['那双鞋在哪买的？', '嗯', '好的', '今天天气好好'])('preserves an ordinary utterance %s without prescribing a complete topical answer', async (content) => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({ content, interactionHints: null,
      socialEventHints: null, conflictFocus: null }));
    const speaker = buildCharacter('mei', '美羊羊');
    const generated = await generateSpeakerMessage({ chat: buildChat(), speaker, characters: [speaker],
      messages: [buildUserMessage('大家聊聊逛街穿什么', Date.now())], apiConfig: buildProfiles(),
      directorIntent: { source: 'user_message', beatType: 'invite', targetActorIds: [], pressure: 0.5,
        reason: '开放交流', userGuidance: { kind: 'topic_shift', rawText: '大家聊聊逛街穿什么',
          actorIds: [], mentionedActorIds: [], focusText: '逛街穿什么', beatType: 'invite',
          pressure: 0.5, maxTurns: 1, reason: '开放交流' } },
    });
    const prompt = String(generateResponseMock.mock.calls[0]?.[1] || '');
    expect(prompt).toContain('open invitation is not a questionnaire each member must complete');
    expect(prompt).not.toContain('Your first semantic move must directly answer');
    expect(prompt).not.toContain('Do not reply to the previous AI line first');
    expect(prompt).not.toContain('Requested actor(s):');
    expect(prompt).not.toContain('A current addressed need');
    expect(prompt).toContain('This is an ongoing chat');
    expect(prompt).toContain('Honor explicit requests for detailed work');
    expect(prompt).not.toContain('Other members can carry what remains');
    expect(prompt).not.toContain('Speech need not have a deliberate goal');
    expect(prompt).not.toContain('Let your present purpose determine');
    expect(prompt).not.toContain('only respond to something concrete');
    expect(generated.content).toBe(content);
    expect(generateResponseMock).toHaveBeenCalledTimes(1);
  });

  it('preserves deliverable-like generated text without requiring local surface classification', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '如果让我认真写，我会先说：AI不会简单地替代人类。\n\n它更像一面放大镜，把人的能力差异、制度漏洞和创造力一起放大。\n\n所以我不想只问它会不会抢走工作，而要问人类准备怎样重新安排自己的价值。',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const susu = buildCharacter('susu', '穿搭博主苏苏');
    const luxun = buildCharacter('luxun', '鲁智深');

    const message = await generateSpeakerMessage({
      chat: buildChat({ memberIds: ['susu', 'luxun'] }),
      speaker: susu,
      characters: [susu, luxun],
      messages: [
        buildUserMessage('你怎么看待AI在未来对人类的影响？每个人写一篇800字作文', Date.now()),
      ],
      apiConfig: buildProfiles(),
      speakerSelection: {
        speakerId: 'susu',
        policy: { source: 'user_guidance_lock', lockedActorIds: ['susu', 'luxun'] },
      },
      directorIntent: {
        source: 'user_message',
        beatType: 'answer',
        targetActorIds: ['susu', 'luxun'],
        pressure: 0.92,
        reason: '用户要求每个角色分别完成写作任务。',
        userGuidance: {
          kind: 'direct_reply', rawText: '你怎么看待AI在未来对人类的影响？每个人写一篇800字作文',
          actorIds: ['susu', 'luxun'], mentionedActorIds: [], focusText: '每个人分别写一篇800字作文',
          beatType: 'answer', pressure: 0.92, maxTurns: 2, minTargetTurns: 1,
          reason: '用户要求每个角色分别完成写作任务。',
        },
      },
    });
    const prompt = String(generateResponseMock.mock.calls[0]?.[1] || '');

    expect(prompt).toContain('## User Guidance Override');
    expect(prompt).toContain('Requested actor(s): 穿搭博主苏苏、鲁智深');
    expect(prompt).toContain('Honor explicit output form, quantity, and length requirements');
    expect(prompt).toContain('produce that deliverable');
    expect(prompt).toContain('escaped newline sequences');
    expect(prompt).toContain('Do not put a heading marker, separator, and the whole article on one line');
    expect(prompt).toContain('If the user explicitly asks each actor for a deliverable, each must complete their own');
    expect(prompt).not.toContain('their own substantive response for the same task');
    expect(message.content).toContain('\n\n它更像一面放大镜');
    expect(message.metadata?.runtimeDecision?.directorIntent?.targetActorIds).toEqual(['susu', 'luxun']);
    expect(message.metadata?.runtimeDecision?.speakerSelection).toMatchObject({
      speakerId: 'susu',
      policy: { source: 'user_guidance_lock', lockedActorIds: ['susu', 'luxun'] },
    });
    expect(message.metadata?.runtimeDecision?.responseSurface?.kind).toBe('chat');
    expect(message.metadata?.runtimeDecision?.responseSurface?.basis || []).not.toContain('topic:longform-writing-task');
  });

  it('prompts corrective speaker suppression and persists guidance trace fields', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '我明白，我自己来说。除了入口和客服，访谈里还有一个细节：老用户觉得改版前没人提前告诉他们。',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const anan = buildCharacter('anan', '安安');
    const zhou = buildCharacter('zhou', '周策');
    const mei = buildCharacter('mei', '梅青');
    const directorIntent: DirectorIntent = {
      source: 'user_message',
      beatType: 'answer',
      targetActorIds: ['anan'],
      pressure: 0.92,
      reason: '用户点名角色回应。',
      userGuidance: {
        kind: 'direct_reply',
        rawText: '我刚才是想听安安说，不是让周策替她做决定。',
        actorIds: ['anan'],
        mentionedActorIds: ['anan', 'zhou'],
        suppressedActorIds: ['zhou'],
        focusText: '我刚才是想听安安说，不是让周策替她做决定。',
        beatType: 'answer',
        pressure: 0.92,
        maxTurns: 5,
        reason: '用户点名角色回应。',
      },
    };

    const message = await generateSpeakerMessage({
      chat: buildChat({ memberIds: ['anan', 'zhou', 'mei'] }),
      speaker: anan,
      characters: [anan, zhou, mei],
      messages: [
        buildAiMessage('zhou', '周策', '我先补一句，流失不能简单归因到一个点。', 1),
        buildUserMessage('我刚才是想听安安说，不是让周策替她做决定。', 2),
      ],
      apiConfig: buildProfiles(),
      directorIntent,
    });
    const prompt = String(generateResponseMock.mock.calls[0]?.[1] || '');

    expect(prompt).toContain('Speaker suppression');
    expect(prompt).toContain('Correction handling');
    expect(prompt).toContain('answer in your own voice');
    expect(prompt).toContain('Being addressed gives you the floor');
    expect(prompt).not.toContain('answer the user-requested point first, then optionally react socially');
    expect(prompt).not.toContain('treat this as a direct task');
    expect(message.metadata?.runtimeDecision?.directorIntent?.userGuidance).toMatchObject({
      suppressedActorIds: ['zhou'],
    });
    expect(message.metadata?.runtimeDecision?.generationRuntime?.turnPlan).toMatchObject({ targetIds: [] });
    expect(message.metadata?.runtimeDecision?.generationRuntime?.trace).toMatchObject({ policyHits: expect.arrayContaining(['conversation_move_reason:explicit_user_guidance']) });
  });

  it('models targeted guidance as floor control without forcing every continuation to add a new thesis', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '我先把这点收住，别把我的意思又转成别人的口径。',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const anan = buildCharacter('anan', '安安');
    const zhou = buildCharacter('zhou', '周策');
    const now = Date.now();
    const userTurn = buildUserMessage('安安，你直接说吧，用户到底为什么不再用了？不用先照顾周策的汇报口径。', now - 2000);
    const priorAnswer = buildAiMessage('anan', '安安', '我自己说，访谈里最刺耳的是他们觉得被忽然丢下了。', now - 1000);
    priorAnswer.metadata = {
      runtimeDecision: {
        directorIntent: {
          source: 'user_message',
          beatType: 'answer',
          targetActorIds: ['anan'],
          pressure: 0.9,
          reason: '用户点名角色回应。',
          userGuidance: {
            kind: 'direct_reply',
            rawText: userTurn.content,
            actorIds: ['anan'],
            mentionedActorIds: ['anan', 'zhou'],
            suppressedActorIds: [],
            focusText: userTurn.content,
            beatType: 'answer',
            pressure: 0.9,
            maxTurns: 2,
            minTargetTurns: 2,
            reason: '用户点名角色回应。',
          },
        },
      },
    } as Message['metadata'];

    await generateSpeakerMessage({
      chat: buildChat({ memberIds: ['anan', 'zhou'] }),
      speaker: anan,
      characters: [anan, zhou],
      messages: [userTurn, priorAnswer],
      apiConfig: buildProfiles(),
      directorIntent: priorAnswer.metadata?.runtimeDecision?.directorIntent as DirectorIntent,
    });
    const prompt = String(generateResponseMock.mock.calls[0]?.[1] || '');

    expect(prompt).toContain('## Room Floor State');
    expect(prompt).toContain('Phase: continue the same floor');
    expect(prompt).toContain('Some real chat turns mainly change social temperature');
    expect(prompt).toContain('## Turn Context');
    expect(prompt).toContain('do not manufacture a new thesis');
    expect(prompt).not.toContain('可是');
    expect(prompt).not.toContain('唉');
  });

  it.each([0, 0.7])('only reconciles selected silence with real addressing (addressed=%s)', async (addressed) => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '那我只补一句：先让安安把访谈原话说完，其他结论晚点再收。',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const mei = buildCharacter('mei', '梅青', {
      behavior: { proactivity: 20, aggressiveness: 8, humorIntensity: 10, empathyLevel: 70, summarizing: 30, offTopic: 8 },
    });
    const message = await generateSpeakerMessage({
      chat: buildChat({ memberIds: ['anan', 'zhou', 'mei'] }),
      speaker: mei,
      characters: [buildCharacter('anan', '安安'), buildCharacter('zhou', '周策'), mei],
      messages: [
        buildAiMessage('anan', '安安', '我先说一个访谈细节。', 1),
      ],
      apiConfig: buildProfiles(),
      speakerScore: {
        actorId: 'mei',
        finalScore: 0.05,
        addressed,
        topicRelevance: 0,
        lineInvolvement: 0,
        emotionalPressure: 0,
        innerLifePressure: -0.18,
        relationshipPressure: 0,
        factionPressure: 0,
        personalityDrive: 0.3,
        knowledgeAccess: 0,
        novelty: 0,
        silencePressure: 0,
        cooldownPenalty: 0,
        repetitionPenalty: 0,
        reasons: ['inner:stay_silent'],
      },
    });

    expect(message.metadata?.runtimeDecision?.innerLife?.impulse).toBe(addressed ? 'answer' : 'stay_silent');
    expect(message.metadata?.runtimeDecision?.innerLife?.reason).not.toContain('调度最终选择');
    const reasons = message.metadata?.runtimeDecision?.speakerScore?.reasons;
    if (addressed) {
      expect(reasons).not.toContain('inner:stay_silent');
      expect(reasons).toContain('inner:answer_after_scheduler_selection');
    } else {
      expect(reasons).toContain('inner:stay_silent');
      expect(reasons).not.toContain('inner:answer_after_scheduler_selection');
    }
  });

  it('does not invent addressed targets from visible names when the model omits addressedTargets', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '御厨，今晚先把料备全，明日谁误了午市，朕拿你是问。',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const qin = buildCharacter('qin', '秦始皇');
    const chef = buildCharacter('chef', '御厨阿衡');
    const message = await generateSpeakerMessage({
      chat: buildChat({ memberIds: ['qin', 'chef'] }),
      speaker: qin,
      characters: [qin, chef],
      messages: [
        { ...buildAiMessage('chef', '御厨阿衡', '菜单我来定。', 1), chatId: 'chat-1' },
      ],
      apiConfig: buildProfiles(),
    });

    expect(message.addressedTargetIds).toBeNull();
    expect(message.primaryAddressedTargetId).toBeNull();
  });

  it('records the sole direct-chat partner without reading the reply wording', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '嗯，我在。',
      addressedTargets: null,
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const mei = buildCharacter('mei', '美羊羊');
    const message = await generateSpeakerMessage({
      chat: buildChat({ type: 'direct', memberIds: ['mei'] }),
      speaker: mei,
      characters: [mei],
      messages: [buildUserMessage('还在吗？', 1)],
      apiConfig: buildProfiles(),
    });

    expect(message.addressedTargetIds).toEqual(['user']);
    expect(message.primaryAddressedTargetId).toBe('user');
  });

  it('records the sole AI-private partner without reading the reply wording', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '嗯，我听见了。',
      addressedTargets: null,
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const a = buildCharacter('a', '甲');
    const b = buildCharacter('b', '乙');
    const message = await generateSpeakerMessage({
      chat: buildChat({ type: 'ai_direct', memberIds: ['a', 'b'] }),
      speaker: a,
      characters: [a, b],
      messages: [buildAiMessage('b', '乙', '我先说。', 1)],
      apiConfig: buildProfiles(),
    });

    expect(message.addressedTargetIds).toEqual(['b']);
    expect(message.primaryAddressedTargetId).toBe('b');
  });

  it('keeps model-addressed targets authoritative when other members are only mentioned', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '我先问的是程野。许棠，刚才我没问你。现在问，晚了吗？',
      addressedTargets: {
        targetIds: ['xutang'],
        primaryTargetId: 'xutang',
        confidence: 0.96,
        reason: '最后的问题明确交给许棠回答',
      },
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const wenxi = buildCharacter('wenxi', '闻溪');
    const chengye = buildCharacter('chengye', '程野');
    const xutang = buildCharacter('xutang', '许棠');
    const message = await generateSpeakerMessage({
      chat: buildChat({ memberIds: ['wenxi', 'chengye', 'xutang'] }),
      speaker: wenxi,
      characters: [wenxi, chengye, xutang],
      messages: [
        { ...buildAiMessage('xutang', '许棠', '你先问了他。', 1), chatId: 'chat-1' },
      ],
      apiConfig: buildProfiles(),
    });

    expect(message.addressedTargetIds).toEqual(['xutang']);
    expect(message.primaryAddressedTargetId).toBe('xutang');
  });

  it('keeps a direct reply separate from a new reply debt', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '大哥，这一趟我听明白了。',
      addressedTargets: { targetIds: ['liubei'], primaryTargetId: 'liubei', confidence: 0.9, reason: '正在回应大哥' },
      replyDebtTargets: null,
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const fei = buildCharacter('fei', '张飞');
    const liubei = buildCharacter('liubei', '刘备');
    const message = await generateSpeakerMessage({
      chat: buildChat({ memberIds: ['fei', 'liubei'] }),
      speaker: fei,
      characters: [fei, liubei],
      messages: [buildAiMessage('liubei', '刘备', '三弟，你怎么看？', 1)],
      apiConfig: buildProfiles(),
    });

    expect(message.addressedTargetIds).toEqual(['liubei']);
    expect(message.replyDebtTargetIds).toBeNull();
    expect(message.primaryReplyDebtTargetId).toBeNull();
  });

  it('uses an explicit reply-worthy interaction target when addressedTargets is omitted', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '博远，别把这件事一笑带过。你先说清楚。',
      addressedTargets: null,
      interactionHints: {
        primary: {
          targetId: 'boyuan',
          kind: 'challenge',
          tone: 'annoyed',
          intensity: 3,
          confidence: 0.9,
          evidenceText: '别把这件事一笑带过',
          reason: '明确要求博远回应',
        },
        secondary: [],
      },
      socialEventHints: null,
      conflictFocus: null,
    }));
    const mira = buildCharacter('mira', '米拉');
    const boyuan = buildCharacter('boyuan', '博远');
    const message = await generateSpeakerMessage({
      chat: buildChat({ memberIds: ['mira', 'boyuan'] }),
      speaker: mira,
      characters: [mira, boyuan],
      messages: [],
      apiConfig: buildProfiles(),
    });

    expect(message.addressedTargetIds).toEqual(['boyuan']);
    expect(message.primaryAddressedTargetId).toBe('boyuan');
  });

  it('uses one validated addressed-target result for message metadata and turn parameters', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '程野，这件事你先说。',
      addressedTargets: {
        targetIds: ['chengye', 'not-a-member', 'chengye'],
        primaryTargetId: 'not-a-member',
        confidence: 0.9,
        reason: '把话交给程野',
      },
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const wenxi = buildCharacter('wenxi', '闻溪', {
      memory: { longTerm: [], shortTermSummary: '', secrets: [], obsessions: [], tabooTopics: [], userMemories: [] },
    });
    const chengye = buildCharacter('chengye', '程野');
    const message = await generateSpeakerMessage({
      chat: buildChat({ memberIds: ['wenxi', 'chengye'] }),
      speaker: wenxi,
      characters: [wenxi, chengye],
      messages: [],
      apiConfig: buildProfiles(),
    });

    expect(message.addressedTargetIds).toEqual(['chengye']);
    expect(message.primaryAddressedTargetId).toBe('chengye');
  });

  it('allows a third-party floor guardian without pretending local text checks can judge its semantics', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '安安，你继续说完，我先不替你收口。',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const anan = buildCharacter('anan', '安安');
    const zhou = buildCharacter('zhou', '周策');
    const mei = buildCharacter('mei', '梅青');
    const directorIntent: DirectorIntent = {
      source: 'user_message',
      beatType: 'answer',
      targetActorIds: [],
      pressure: 0.92,
      reason: '用户点名角色回应。',
      userGuidance: {
        kind: 'direct_reply',
        rawText: '我刚才是想听安安说，不是让周策替她做决定。',
        actorIds: ['anan'],
        mentionedActorIds: ['anan', 'zhou'],
        suppressedActorIds: ['zhou'],
        focusText: '我刚才是想听安安说，不是让周策替她做决定。',
        beatType: 'answer',
        pressure: 0.92,
        maxTurns: 5,
        reason: '用户点名角色回应。',
      },
    };

    const message = await generateSpeakerMessage({
      chat: buildChat({ memberIds: ['anan', 'zhou', 'mei'] }),
      speaker: mei,
      characters: [anan, zhou, mei],
      messages: [
        buildUserMessage('我刚才是想听安安说，不是让周策替她做决定。', 1),
        buildAiMessage('anan', '安安', '我先把真实想法说完。', 2),
      ],
      apiConfig: buildProfiles(),
      directorIntent,
    });

    expect(generateResponseMock).toHaveBeenCalledTimes(1);
    expect(message.content).toBe('安安，你继续说完，我先不替你收口。');
    expect(message.metadata?.runtimeDecision?.guidanceExecution).toMatchObject({
      status: 'accepted',
      rejectedReasons: [],
      finalReason: 'matched',
    });
  });

  it('honors disabled role actions from mode config and strips visible action asides', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '（轻轻挠头）这个我先记下来，等会儿接着说。',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const xiao = buildCharacter('xiao', '潇潇');

    const message = await generateSpeakerMessage({
      chat: buildChat({
        memberIds: ['xiao'],
        showRoleActions: undefined,
        modeConfig: {
          freeSpeaking: true,
          allowInterruptions: true,
          allowPrivateThreads: true,
          allowDirectorInterventions: true,
          showRoleActions: false,
        },
      }),
      speaker: xiao,
      characters: [xiao],
      messages: [buildUserMessage('等下', 1)],
      apiConfig: buildProfiles(),
    });
    const prompt = String(generateResponseMock.mock.calls[0]?.[1] || '');

    expect(prompt).toContain('## Visible Message Surface Contract');
    expect(prompt).not.toContain('Role actions:');
    expect(prompt).toContain('write spoken words only, without parenthesized actions');
    expect(message.content).toBe('这个我先记下来，等会儿接着说。');
  });

  it('retries long stage-direction narration in analysis rooms instead of committing it as chat', async () => {
    generateResponseMock.mockReset();
    generateResponseMock
      .mockResolvedValueOnce(JSON.stringify({
        content: '（听完房东大姐那句“门不锁”，我把手边那张画到一半的草稿翻过来，沉默了几秒才抬头。）我觉得今晚这里像一盏灯。',
        deliberationArtifacts: { claims: [{ text: '今晚这里像一盏灯。', reason: '回应审议主题', confidence: 0.7 }] },
        interactionHints: null,
        socialEventHints: null,
        conflictFocus: null,
      }));
    const illustrator = buildCharacter('illustrator', '自由职业插画师');
    const landlord = buildCharacter('landlord', '房东大姐');
    const onLocalInterception = vi.fn();

    const message = await generateSpeakerMessage({
      chat: buildChat({
        mode: 'group_discussion',
        sessionKind: { topology: 'group', family: 'analysis', scenarioId: 'opinion-review', surfaceProfile: 'text' },
        memberIds: ['illustrator', 'landlord'],
      }),
      speaker: illustrator,
      characters: [illustrator, landlord],
      messages: [
        buildAiMessage('landlord', '房东大姐', '我这儿门不锁，最后走的那个帮我带一下。', 1),
      ],
      apiConfig: buildProfiles(),
      onLocalInterception,
    });

    expect(generateResponseMock).toHaveBeenCalledTimes(1);
    expect(onLocalInterception).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'surface_contract_warning',
      reason: expect.stringContaining('stage directions'),
      attempt: 1,
    }));
    expect(message.content).toContain('（听完房东大姐');
    expect(message.metadata?.deliberationArtifacts?.claims?.[0]?.text).toContain('今晚这里像一盏灯');
  });

  it('keeps and reports non-story drafts that include another character speaking inside one content field', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValueOnce(JSON.stringify({
      content: '这个结论我先放这儿：弱连接比合租更可行。资深北漂程序员: 我补一句，这个版本能跑就行。',
      deliberationArtifacts: { claims: [{ text: '弱连接比合租更可行', reason: '提出判断', confidence: 0.7 }] },
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const illustrator = buildCharacter('illustrator', '自由职业插画师');
    const programmer = buildCharacter('programmer', '资深北漂程序员');
    const onLocalInterception = vi.fn();

    const message = await generateSpeakerMessage({
      chat: buildChat({
        mode: 'group_discussion',
        sessionKind: { topology: 'group', family: 'analysis', scenarioId: 'opinion-review', surfaceProfile: 'text' },
        memberIds: ['illustrator', 'programmer'],
      }),
      speaker: illustrator,
      characters: [illustrator, programmer],
      messages: [buildAiMessage('programmer', '资深北漂程序员', '这一版能跑通就行。', 1)],
      apiConfig: buildProfiles(),
      onLocalInterception,
    });

    expect(onLocalInterception).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'surface_contract_warning',
      reason: expect.stringContaining('资深北漂程序员'),
      attempt: 1,
    }));
    expect(message.content).toContain('资深北漂程序员:');
  });

  it('preserves parsed image decisions and converts them into queued attachments', () => {
    const parsed = parseInlineInteractionEnvelope(JSON.stringify({
      content: '来啦，你看这杯杨枝甘露。',
      mediaDecision: {
        image: {
          shouldGenerate: true,
          reason: '用户明确想看图片',
          prompt: 'A cute WeChat-style photo of mango pomelo sago dessert on a table',
          altText: '一杯杨枝甘露甜品',
        },
      },
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const metadata = __chatEngineTestUtils.buildMessageMetadata({
      decision: parsed?.mediaDecision,
      capabilities: { image: true, audio: false },
      content: parsed?.content || '',
    });

    expect(metadata?.attachments).toHaveLength(1);
    expect(metadata?.attachments?.[0]).toMatchObject({
      kind: 'image',
      status: 'queued',
      quickImage: true,
      imageSize: '1K',
      promptText: 'A cute WeChat-style photo of mango pomelo sago dessert on a table',
      altText: '一杯杨枝甘露甜品',
    });
  });

  it('keeps per-segment image and audio decisions from the structured messages protocol', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      messages: [
        { content: '第一条', mediaDecision: null },
        { content: '第二条图片', mediaDecision: { images: [{ shouldGenerate: true, prompt: '一朵小花', altText: '小花' }] } },
        { content: '第三条语音', mediaDecision: { audio: { shouldGenerate: true, text: '语音内容',
          style: '带着笑；在「内容」前：停顿', voiceDelivery: { pace: 'slow', loudness: 'soft' } } } },
      ],
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const speaker = buildCharacter('speaker', '潇潇', {
      voiceConfig: { enabled: true, voiceName: 'zh_female_cancan' },
    });
    const message = await generateSpeakerMessage({
      chat: buildChat({ memberIds: ['speaker'] }),
      speaker,
      characters: [speaker],
      messages: [buildUserMessage('请分三条回复', 1)],
      apiConfig: buildProfiles(),
    });

    expect(generateResponseMock).toHaveBeenCalledTimes(1);
    expect(message.messageParts).toHaveLength(3);
    expect(message.metadata?.runtimeDecision?.turnPlan?.actualBubbleCount).toBe(3);
    expect(message.metadata?.runtimeDecision?.turnPlan?.maxBubbleCount).toBe(1);
    expect(message.messageParts?.[1]?.metadata?.attachments?.[0]).toMatchObject({ kind: 'image', status: 'queued' });
    expect(message.messageParts?.[2]?.metadata?.attachments?.[0]).toMatchObject({
      kind: 'audio', status: 'queued', promptText: '语音内容',
      ttsStyle: '带着笑；在「内容」前：停顿', ttsDelivery: { pace: 'slow', loudness: 'soft' },
    });
  });

  it('keeps text reading cues private and honors the requested voice on its own bubble', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({ messages: [
      { content: '我在。', sendAs: 'text', tone: '安静', mediaDecision: { audio: { shouldGenerate: true } } },
      { content: '慢慢说。', sendAs: 'requested_voice', tone: '放柔', voiceDelivery: { loudness: 'soft' } },
      { content: '等你。', tone: '平静' },
    ] }));
    const speaker = buildCharacter('speaker', '潇潇');
    const result = await generateSpeakerMessage({
      chat: buildChat({ type: 'direct', memberIds: [speaker.id] }), speaker, characters: [speaker],
      messages: [buildUserMessage('第二条想听你说。')], apiConfig: buildProfiles(),
    });
    expect(generateResponseMock).toHaveBeenCalledTimes(1);
    const parts = result.messageParts!;
    expect(parts[0].metadata?.readingStyle).toBe('安静');
    expect(parts[0].metadata?.attachments).toEqual([]);
    expect(parts[1].metadata?.attachments).toMatchObject([{ kind: 'audio', status: 'queued',
      promptText: '慢慢说。', ttsStyle: '放柔', ttsDelivery: { loudness: 'soft' } }]);
    expect(parts[2].metadata?.readingStyle).toBe('平静');
    expect(parts[2].metadata?.generation).toBeUndefined();
  });

  it('uses the call audio path for a spoken turn without queuing another voice message', async () => {
    const performance = { action: '轻轻点头' };
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      messages: [{ content: '我现在能听清。', mediaDecision: { audio: { shouldGenerate: true, text: '我现在能听清。' } } }],
      avatarPerformance: performance,
    }));
    const speaker = buildCharacter('speaker', '潇潇');
    const onAvatarPerformance = vi.fn();
    const message = await generateSpeakerMessage({
      chat: buildChat({ type: 'direct', memberIds: [speaker.id] }), speaker, characters: [speaker],
      messages: [buildUserMessage('你听得见吗？', 1)], apiConfig: buildProfiles(), onAvatarPerformance,
    });

    expect(message.content).toBe('我现在能听清。');
    expect(message.messageParts?.[0]?.metadata?.attachments ?? []).toEqual([]);
    expect(onAvatarPerformance).toHaveBeenCalledWith(performance);
  });

  it.each([1, 3, 6])('preserves %i model-selected sends even with a single-send plan', async (count) => {
    const contents = Array.from({ length: count }, (_, index) => `消息${index + 1}：内容独立`);
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: contents[0],
      messages: contents.map((content) => ({ content })),
    }));
    const speaker = buildCharacter('speaker', '潇潇');
    const message = await generateSpeakerMessage({
      chat: buildChat({ memberIds: ['speaker'] }),
      speaker,
      characters: [speaker],
      messages: [buildUserMessage('嗯', 1)],
      apiConfig: buildProfiles(),
    });

    expect(message.messageParts?.map((part) => part.content)).toEqual(contents);
    expect(message.content).toBe(contents[0]);
    expect(message.metadata?.runtimeDecision?.turnPlan?.actualBubbleCount).toBe(count);
    expect(message.metadata?.runtimeDecision?.turnPlan?.maxBubbleCount).toBe(1);
  });

  it('preserves all legacy extra text when defensive overflow merges the tail', async () => {
    const extras = Array.from({ length: 10 }, (_, index) => `补充${index + 1}：独立内容`);
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({ content: '先说第一件', extraMessages: extras }));
    const speaker = buildCharacter('speaker', '潇潇');
    const message = await generateSpeakerMessage({
      chat: buildChat({ memberIds: ['speaker'] }),
      speaker,
      characters: [speaker],
      messages: [buildUserMessage('嗯', 1)],
      apiConfig: buildProfiles(),
    });

    expect(message.extraMessages).toHaveLength(7);
    expect(message.extraMessages?.join('\n')).toBe(extras.join('\n'));
  });

  it('uses model-selected historical image refs for generated image attachments', () => {
    const parsed = parseInlineInteractionEnvelope(JSON.stringify({
      content: '我按上一张图重新做一个标题更大的版本。',
      mediaDecision: {
        image: {
          shouldGenerate: true,
          reason: '用户要求修改上一张图',
          prompt: 'Create a revised poster with a larger title while preserving the original layout',
          altText: '标题更大的海报版本',
          targetImageIds: ['message-image:image-1'],
          referenceImageIds: ['message-image:image-1'],
          styleImageIds: ['message-image:image-1'],
        },
      },
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const metadata = __chatEngineTestUtils.buildMessageMetadata({
      decision: parsed?.mediaDecision,
      capabilities: { image: true, audio: false },
      content: parsed?.content || '',
      activeMessages: [{
        id: 'message-image',
        chatId: 'chat-1',
        type: 'ai',
        senderId: 'char-1',
        senderName: '美羊羊',
        content: '上一张海报',
        emotion: 0,
        timestamp: 1,
        isDeleted: false,
        metadata: {
          attachments: [{
            id: 'image-1',
            kind: 'image',
            status: 'ready',
            altText: '原始海报',
            promptText: 'Original pastel poster with small title',
            url: 'data:image/png;base64,POSTER',
            mimeType: 'image/png',
            createdAt: 1,
            updatedAt: 1,
          }],
        },
      }],
    });

    expect(metadata?.attachments?.[0]).toMatchObject({
      kind: 'image',
      targetImageIds: ['message-image:image-1'],
      referenceImageIds: ['message-image:image-1'],
      styleImageIds: ['message-image:image-1'],
      referenceImages: [{
        url: 'data:image/png;base64,POSTER',
        mimeType: 'image/png',
        label: '原始海报',
      }],
    });
  });

  it('normalizes singleton social event hints from model envelopes', () => {
    const parsed = parseInlineInteractionEnvelope(JSON.stringify({
      content: '这事别在这里说，回头我单独找你。',
      interactionHints: null,
      socialEventHints: {
        eventKind: 'pair_private_thread',
        participantIds: ['a', 'b'],
        targetIds: ['b'],
        confidence: 90,
        visibilityPlan: 'conversation_private',
      },
      conflictFocus: null,
    }));

    expect(parsed?.socialEventHints).toEqual([expect.objectContaining({
      eventKind: 'pair_private_thread',
      participantIds: ['a', 'b'],
      targetIds: ['b'],
      confidence: 0.9,
      visibilityPlan: 'conversation_private',
    })]);
  });

  it('rejects story narrativeBlocks as a legacy body and retries with storyEvents', async () => {
    generateResponseMock.mockReset();
    generateResponseMock
      .mockResolvedValueOnce(JSON.stringify({
        narrativeText: '雨水从旧宅檐角连成一线。\n\n门缝里透出一截冷光。',
        narrativeBlocks: [
          { actorId: 'narrator', kind: 'prose', text: '雨水从旧宅檐角连成一线。' },
          { actorId: 'mei', actorName: '阿梅', kind: 'dialogue', text: '别靠太近。' },
          { actorId: 'narrator', kind: 'prose', text: '门缝里透出一截冷光。' },
        ],
        content: '',
        extraMessages: null,
        storyChoices: null,
        interactionHints: null,
        socialEventHints: null,
        conflictFocus: null,
      }))
      .mockResolvedValueOnce(JSON.stringify({
        narrativeText: null,
        storyEvents: [
          { type: 'narration', actorId: 'narrator', text: longStorySection('雨水从旧宅檐角连成一线。') },
          { type: 'speech', actorId: 'mei', actorName: '阿梅', text: '别靠太近。' },
          { type: 'narration', actorId: 'narrator', text: '门缝里透出一截冷光。' },
        ],
        narrativeBlocks: null,
        content: '',
        extraMessages: null,
        storyChoices: null,
        interactionHints: null,
        socialEventHints: null,
        conflictFocus: null,
      }));
    const narrator = buildCharacter('narrator', '旁白');
    const mei = buildCharacter('mei', '阿梅');

    const message = await generateSpeakerMessage({
      chat: buildChat({
        memberIds: ['narrator', 'mei'],
        mode: 'scripted_play',
        sessionKind: { family: 'conversation', scenarioId: 'story-reader', surfaceProfile: 'hybrid', topology: 'group' },
        scenarioState: { phase: 'scene', sceneBeatCount: 0, choiceEpoch: 1, branches: [], chapterMemory: '阿梅在旧宅门口听见门内有脚步声。', stakes: ['暴露位置'] },
      }),
      speaker: narrator,
      characters: [narrator, mei],
      messages: [buildUserMessage('继续推进', 1)],
      apiConfig: buildProfiles(),
    });

    expect(generateResponseMock).toHaveBeenCalledTimes(2);
    expect(generateResponseMock.mock.calls[1]?.[1]).toContain('old top-level body container');
    expect(generateResponseMock.mock.calls[1]?.[1]).not.toContain('legacy narrativeBlocks');
    expect(generateResponseMock.mock.calls[1]?.[1]).not.toContain('narrativeBlocks=null');
    expect(message.content).toBe('');
    expect(message.metadata?.narrativeTurn?.blocks).toEqual([
      expect.objectContaining({ actorKind: 'narrator', kind: 'prose', displayMode: 'paragraph', text: expect.stringContaining('雨水从旧宅檐角连成一线。') }),
      expect.objectContaining({ actorId: 'mei', actorName: '阿梅', actorKind: 'character', kind: 'dialogue', displayMode: 'bubble', text: '别靠太近。' }),
      expect.objectContaining({ actorKind: 'narrator', kind: 'prose', displayMode: 'paragraph', text: '门缝里透出一截冷光。' }),
    ]);
    expect(message.metadata?.contextText).toContain('别靠太近。');
  });

  it.each(['不行，这是母亲唯一留下的东西。', null])('carries the narrator’s response through generation and branch commit (%s)', async chapterMemory => {
    const { STORY_ENGINE } = await import('./engines/storyEngine');
    const choice = { branchId: 'loan', label: '阿梅向同伴借手札', choiceEpoch: 2 };
    const chat = buildChat({ memberIds: ['narrator', 'mei', 'hui'], mode: 'scripted_play',
      sessionKind: { family: 'conversation', scenarioId: 'story-reader', surfaceProfile: 'hybrid', topology: 'group' },
      scenarioState: { phase: 'branch', selectedChoice: choice, selectedChoiceEpoch: 2, choiceHistory: [choice] } });
    const characters = [buildCharacter('narrator', '旁白'), buildCharacter('mei', '阿梅'), buildCharacter('hui', '小灰')];
    generateResponseMock.mockReset().mockResolvedValue(JSON.stringify({ content: '', storyAssets: { chapterMemory },
      storyEvents: [
        { type: 'narration', actorId: 'narrator', text: longStorySection('阿梅向同伴借手札。') },
        { type: 'speech', actorId: 'hui', actorName: '小灰', text: chapterMemory ?? '你先等等。' },
      ] }));
    const message = await generateSpeakerMessage({ chat, speaker: characters[0], characters,
      messages: [buildUserMessage('继续推进', 1)], apiConfig: buildProfiles() });
    expect(message.metadata?.storyAssets?.chapterMemory).toBe(chapterMemory);
    const result = await STORY_ENGINE.onMessageCommitted({ conversation: chat, characters, message });
    const outcome = result.chatPatch.scenarioState?.choiceHistory?.[0].outcome;
    if (chapterMemory) expect(outcome).toContain(chapterMemory);
    else expect(outcome).toBeUndefined();
  });

  it('commits storyEvents as blocks and choice metadata', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      narrativeText: null,
      storyEvents: [
        { type: 'narration', actorId: 'narrator', text: longStorySection('门锁轻轻弹开。') },
        { type: 'speech', actorId: 'mei', actorName: '阿梅', text: '现在只能进去。' },
        { type: 'choice_point', choices: [
          { label: '让阿梅推门进入', prompt: '阿梅推门进入旧宅' },
          { label: '让阿梅先退回院子', prompt: '阿梅退回院子观察窗户' },
        ] },
      ],
      narrativeBlocks: null,
      content: '',
      extraMessages: null,
      storyChoices: null,
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const narrator = buildCharacter('narrator', '旁白');
    const mei = buildCharacter('mei', '阿梅');

    const message = await generateSpeakerMessage({
      chat: buildChat({
        memberIds: ['narrator', 'mei'],
        mode: 'scripted_play',
        sessionKind: { family: 'conversation', scenarioId: 'story-reader', surfaceProfile: 'hybrid', topology: 'group' },
        scenarioState: { phase: 'scene', sceneBeatCount: 3, choiceEpoch: 1, branches: [], chapterMemory: '阿梅在旧宅门口听见门内有脚步声。', stakes: ['暴露位置'] },
      }),
      speaker: narrator,
      characters: [narrator, mei],
      messages: [buildUserMessage('继续推进', 1)],
      apiConfig: buildProfiles(),
    });

    expect(message.content).toBe('');
    expect(message.metadata?.narrativeTurn?.blocks).toEqual([
      expect.objectContaining({ actorKind: 'narrator', kind: 'prose', displayMode: 'paragraph', text: expect.stringContaining('门锁轻轻弹开。') }),
      expect.objectContaining({ actorId: 'mei', actorName: '阿梅', actorKind: 'character', kind: 'dialogue', displayMode: 'bubble', text: '现在只能进去。' }),
      expect.objectContaining({ actorKind: 'system', kind: 'system_note', displayMode: 'system_panel', text: expect.stringContaining('新的抉择点') }),
    ]);
    expect(message.metadata?.narrativeTurn?.blocks.at(-1)?.text).toContain('当前压力已经形成，下一步会改变这一章的走向。');
    expect(message.metadata?.narrativeTurn?.blocks.at(-1)?.text).toContain('取舍：暴露位置');
    expect(message.metadata?.storyChoices).toEqual([
      { label: '让阿梅推门进入', prompt: '阿梅推门进入旧宅' },
      { label: '让阿梅先退回院子', prompt: '阿梅退回院子观察窗户' },
    ]);
  });

  it('retries a required decision beat when the model omits the choice point', async () => {
    generateResponseMock.mockReset();
    const section = longStorySection('门锁轻轻弹开。');
    const base = {
      narrativeText: null, narrativeBlocks: null, content: '', extraMessages: null,
      storyChoices: null, interactionHints: null, socialEventHints: null, conflictFocus: null,
    };
    generateResponseMock
      .mockResolvedValueOnce(JSON.stringify({ ...base, storyEvents: [
        { type: 'narration', actorId: 'narrator', text: section },
      ] }))
      .mockResolvedValueOnce(JSON.stringify({ ...base, storyEvents: [
        { type: 'narration', actorId: 'narrator', text: section },
        { type: 'choice_point', choices: [
          { label: '阿梅推门进入', prompt: '阿梅推门进入旧宅' },
          { label: '阿梅退回院子', prompt: '阿梅退回院子观察窗户' },
        ] },
      ] }));
    const narrator = buildCharacter('narrator', '旁白');
    const mei = buildCharacter('mei', '阿梅');
    const message = await generateSpeakerMessage({
      chat: buildChat({
        memberIds: ['narrator', 'mei'], mode: 'scripted_play',
        sessionKind: { family: 'conversation', scenarioId: 'story-reader', surfaceProfile: 'hybrid', topology: 'group' },
        scenarioState: { phase: 'scene', sceneBeatCount: 3, choiceEpoch: 1, branches: [], chapterMemory: '阿梅听见门内脚步声。', stakes: ['暴露位置'] },
      }),
      speaker: narrator, characters: [narrator, mei], messages: [buildUserMessage('继续推进', 1)],
      apiConfig: buildProfiles(),
    });
    expect(generateResponseMock).toHaveBeenCalledTimes(2);
    expect(generateResponseMock.mock.calls[1]?.[1]).toContain('requires storyEvents.choice_point');
    expect(message.metadata?.storyChoices).toHaveLength(2);
  });

  it('matches story event speech actors by actorName', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      narrativeText: null,
      storyEvents: [
        { type: 'narration', actorId: 'narrator', text: longStorySection('门轴上的水珠落了下来。') },
        { type: 'speech', actorName: '阿梅', text: '别碰那盏灯。' },
      ],
      narrativeBlocks: null,
      content: '',
      extraMessages: null,
      storyChoices: null,
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const narrator = buildCharacter('narrator', '旁白');
    const mei = buildCharacter('mei', '阿梅');

    const message = await generateSpeakerMessage({
      chat: buildChat({
        memberIds: ['narrator', 'mei'],
        mode: 'scripted_play',
        sessionKind: { family: 'conversation', scenarioId: 'story-reader', surfaceProfile: 'hybrid', topology: 'group' },
        scenarioState: { phase: 'scene', choiceEpoch: 1, branches: [] },
      }),
      speaker: narrator,
      characters: [narrator, mei],
      messages: [buildUserMessage('继续推进', 1)],
      apiConfig: buildProfiles(),
    });

    expect(message.metadata?.narrativeTurn?.blocks).toEqual(expect.arrayContaining([
      expect.objectContaining({ actorId: 'mei', actorName: '阿梅', actorKind: 'character', kind: 'dialogue', displayMode: 'bubble', text: '别碰那盏灯。' }),
    ]));
  });

  it('matches story dialogue actors by name without leaking unknown actor diagnostics in normal mode', async () => {
    generateResponseMock.mockReset();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    generateResponseMock.mockResolvedValue(JSON.stringify({
      narrativeText: null,
      storyEvents: [
        { type: 'narration', actorId: 'narrator', text: longStorySection('门轴上的水珠落了下来。') },
        { type: 'speech', actorId: '阿梅', text: '别碰那盏灯。' },
        { type: 'speech', actorId: 'ghost', actorName: '幽灵角色', text: '我也拿着她手里的当归。' },
      ],
      narrativeBlocks: null,
      content: '',
      extraMessages: null,
      storyChoices: null,
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const narrator = buildCharacter('narrator', '旁白');
    const mei = buildCharacter('mei', '阿梅');

    const message = await generateSpeakerMessage({
      chat: buildChat({
        memberIds: ['narrator', 'mei'],
        mode: 'scripted_play',
        sessionKind: { family: 'conversation', scenarioId: 'story-reader', surfaceProfile: 'hybrid', topology: 'group' },
        scenarioState: { phase: 'scene', choiceEpoch: 1, branches: [] },
      }),
      speaker: narrator,
      characters: [narrator, mei],
      messages: [buildUserMessage('继续推进', 1)],
      apiConfig: buildProfiles(),
    });

    expect(message.metadata?.narrativeTurn?.blocks).toEqual(expect.arrayContaining([
      expect.objectContaining({ actorId: 'mei', actorName: '阿梅', actorKind: 'character', kind: 'dialogue', displayMode: 'bubble', text: '别碰那盏灯。' }),
      expect.objectContaining({ actorId: 'narrator', actorKind: 'narrator', kind: 'prose', displayMode: 'paragraph', text: '我也拿着她手里的当归。' }),
    ]));
    expect(warnSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('logs unknown story dialogue actors only in developer mode', async () => {
    generateResponseMock.mockReset();
    useSettingsStore.setState({ developerMode: true });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
    generateResponseMock.mockResolvedValue(JSON.stringify({
      narrativeText: null,
      storyEvents: [
        { type: 'narration', actorId: 'narrator', text: longStorySection('门轴上的水珠落了下来。') },
        { type: 'speech', actorId: 'ghost', actorName: '幽灵角色', text: '我也拿着她手里的当归。' },
      ],
      narrativeBlocks: null,
      content: '',
      extraMessages: null,
      storyChoices: null,
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const narrator = buildCharacter('narrator', '旁白');
    const mei = buildCharacter('mei', '阿梅');

    await generateSpeakerMessage({
      chat: buildChat({
        memberIds: ['narrator', 'mei'],
        mode: 'scripted_play',
        sessionKind: { family: 'conversation', scenarioId: 'story-reader', surfaceProfile: 'hybrid', topology: 'group' },
        scenarioState: { phase: 'scene', choiceEpoch: 1, branches: [] },
      }),
      speaker: narrator,
      characters: [narrator, mei],
      messages: [buildUserMessage('继续推进', 1)],
      apiConfig: buildProfiles(),
    });

    expect(warnSpy).toHaveBeenCalledWith('[story-reader] Unknown narrative dialogue actor; downgraded to narrator prose.', expect.objectContaining({ actorId: 'ghost', actorName: '幽灵角色' }));
    debugSpy.mockRestore();
    warnSpy.mockRestore();
  });

  it('projects storyEvent speech with actor names as character bubbles', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      narrativeText: null,
      storyEvents: [
        { type: 'narration', actorId: 'narrator', text: longStorySection('门轴上的水珠落了下来。') },
        { type: 'speech', actorName: '江采薇', text: '皇后娘娘说的是……奴婢在针线房学过几年绣活。' },
      ],
      narrativeBlocks: null,
      content: '',
      extraMessages: null,
      storyChoices: null,
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const narrator = buildCharacter('narrator', '旁白');
    const caiwei = buildCharacter('caiwei', '江采薇', { group: '宫女' });

    const message = await generateSpeakerMessage({
      chat: buildChat({
        memberIds: ['narrator', 'caiwei'],
        mode: 'scripted_play',
        sessionKind: { family: 'conversation', scenarioId: 'story-reader', surfaceProfile: 'hybrid', topology: 'group' },
        scenarioState: { phase: 'scene', choiceEpoch: 1, branches: [] },
      }),
      speaker: narrator,
      characters: [narrator, caiwei],
      messages: [buildUserMessage('继续推进', 1)],
      apiConfig: buildProfiles(),
    });

    expect(message.metadata?.narrativeTurn?.blocks).toEqual(expect.arrayContaining([
      expect.objectContaining({ actorId: 'caiwei', actorName: '江采薇', actorKind: 'character', kind: 'dialogue', displayMode: 'bubble', text: '皇后娘娘说的是……奴婢在针线房学过几年绣活。' }),
    ]));
  });

  it('treats narrator dialogue blocks as prose without unknown actor warnings', async () => {
    generateResponseMock.mockReset();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    generateResponseMock.mockResolvedValue(JSON.stringify({
      narrativeText: null,
      storyEvents: [
        { type: 'speech', actorId: '旁白', text: longStorySection('门后的风忽然停了。') },
      ],
      narrativeBlocks: null,
      content: '',
      extraMessages: null,
      storyChoices: null,
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const narrator = buildCharacter('narrator', '旁白');
    const mei = buildCharacter('mei', '阿梅');

    const message = await generateSpeakerMessage({
      chat: buildChat({
        memberIds: ['narrator', 'mei'],
        mode: 'scripted_play',
        sessionKind: { family: 'conversation', scenarioId: 'story-reader', surfaceProfile: 'hybrid', topology: 'group' },
        scenarioState: { phase: 'scene', choiceEpoch: 1, branches: [] },
      }),
      speaker: narrator,
      characters: [narrator, mei],
      messages: [buildUserMessage('继续推进', 1)],
      apiConfig: buildProfiles(),
    });

    expect(message.metadata?.narrativeTurn?.blocks).toEqual([
      expect.objectContaining({ actorId: 'narrator', actorKind: 'narrator', kind: 'prose', displayMode: 'paragraph', text: expect.stringContaining('门后的风忽然停了。') }),
    ]);
    expect(warnSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('rejects story narrativeText instead of committing it as body text', async () => {
    generateResponseMock.mockReset();
    generateResponseMock
      .mockResolvedValueOnce(JSON.stringify({
        narrativeText: '走廊尽头的灯忽明忽暗，潮湿墙面渗出旧照片一样的阴影。',
        storyEvents: null,
        narrativeBlocks: null,
        content: '',
        extraMessages: null,
        storyChoices: null,
        interactionHints: null,
        socialEventHints: null,
        conflictFocus: null,
      }))
      .mockResolvedValueOnce(JSON.stringify({
        narrativeText: null,
        storyEvents: [
          { type: 'narration', actorId: 'narrator', text: longStorySection('走廊尽头的灯忽明忽暗，潮湿墙面渗出旧照片一样的阴影。') },
        ],
        narrativeBlocks: null,
        content: '',
        extraMessages: null,
        storyChoices: null,
        interactionHints: null,
        socialEventHints: null,
        conflictFocus: null,
      }));
    const narrator = buildCharacter('narrator', '旁白');

    const message = await generateSpeakerMessage({
      chat: buildChat({
        memberIds: ['narrator'],
        mode: 'scripted_play',
        sessionKind: { family: 'conversation', scenarioId: 'story-reader', surfaceProfile: 'hybrid', topology: 'group' },
        scenarioState: { phase: 'scene', choiceEpoch: 1, branches: [] },
      }),
      speaker: narrator,
      characters: [narrator],
      messages: [buildUserMessage('继续推进', 1)],
      apiConfig: buildProfiles(),
    });

    expect(generateResponseMock).toHaveBeenCalledTimes(2);
    expect(generateResponseMock.mock.calls[1]?.[1]).toContain('old top-level body container');
    expect(generateResponseMock.mock.calls[1]?.[1]).not.toContain('narrativeText');
    expect(generateResponseMock.mock.calls[1]?.[1]).not.toContain('legacy narrativeBlocks');
    expect(message.content).toBe('');
    expect(message.extraMessages).toBeNull();
    expect(message.metadata?.narrativeTurn?.blocks[0]?.text).toContain('走廊尽头的灯忽明忽暗，潮湿墙面渗出旧照片一样的阴影。');
    expect(message.metadata?.contextText).toContain('走廊尽头的灯忽明忽暗');
  });

  it('retries internally repetitive storyEvents without feeding the rejected draft back into the prompt', async () => {
    generateResponseMock.mockReset();
    generateResponseMock
      .mockResolvedValueOnce(JSON.stringify({
        narrativeText: null,
        storyEvents: [
          {
            type: 'narration',
            actorId: 'narrator',
            text: '沈清婉没有立刻接话，只把铜钱推到烛火边缘。月奴的目光从铜钱上移开，落在自己裙摆上那道白色粉末痕迹上。月奴的目光从铜钱上移开，落在自己裙摆上那道白色粉末痕迹上，像是又把半截话咽了回去。',
          },
        ],
        narrativeBlocks: null,
        content: '',
        extraMessages: null,
        storyChoices: null,
        interactionHints: null,
        socialEventHints: null,
        conflictFocus: null,
      }))
      .mockResolvedValueOnce(JSON.stringify({
        narrativeText: null,
        storyEvents: [
          { type: 'narration', actorId: 'narrator', text: longStorySection('沈清婉把梳子放回妆台，屋里安静得只剩烛芯轻响。') },
          { type: 'speech', actorId: 'mei', actorName: '阿梅', text: '别靠太近。' },
        ],
        narrativeBlocks: null,
        content: '',
        extraMessages: null,
        storyChoices: null,
        interactionHints: null,
        socialEventHints: null,
        conflictFocus: null,
      }));
    const narrator = buildCharacter('narrator', '旁白');
    const mei = buildCharacter('mei', '阿梅');
    const previousBeat: Message = {
      id: 'prev-story-repetition',
      chatId: 'chat-1',
      type: 'ai',
      senderId: 'narrator',
      senderName: '旁白',
      content: '',
      emotion: 0,
      timestamp: 2,
      isDeleted: false,
      metadata: {
        narrativeTurn: {
          turnId: 'turn-prev-repetition',
          turnKind: 'narrative_beat',
          sceneId: 'main',
          phase: 'scene',
          povActorId: 'narrator',
          blocks: [
            {
              id: 'p1',
              actorId: 'narrator',
              actorKind: 'narrator',
              kind: 'prose',
              displayMode: 'paragraph',
              text: '月奴说完这句话，终于抬起眼看向沈清婉。',
            },
            {
              id: 's1',
              actorId: 'mei',
              actorKind: 'character',
              kind: 'dialogue',
              displayMode: 'bubble',
              characterId: 'mei',
              text: '奴婢认得那道刻痕。',
            },
          ],
        },
      },
    };

    const message = await generateSpeakerMessage({
      chat: buildChat({
        memberIds: ['narrator', 'mei'],
        mode: 'scripted_play',
        sessionKind: { family: 'conversation', scenarioId: 'story-reader', surfaceProfile: 'hybrid', topology: 'group' },
        scenarioState: { phase: 'branch', choiceEpoch: 2, branches: [], selectedChoice: { branchId: 'b1', label: '追问月奴', prompt: '追问月奴' }, selectedChoiceEpoch: 2 },
      }),
      speaker: narrator,
      characters: [narrator, mei],
      messages: [buildUserMessage('我选择：追问月奴', 1), previousBeat],
      apiConfig: buildProfiles(),
    });

    expect(generateResponseMock).toHaveBeenCalledTimes(2);
    const retryPrompt = String(generateResponseMock.mock.calls[1]?.[1] || '');
    expect(retryPrompt).toContain('Story continuity retry');
    expect(retryPrompt).toContain('repeats_internal_story_beat');
    expect(retryPrompt).toContain('只沿当前分支');
    expect(retryPrompt).not.toContain('memoryLookup');
    expect(retryPrompt).not.toContain('Rejected draft:');
    expect(retryPrompt).not.toContain('Previous visible beat ended at');
    expect(retryPrompt).not.toContain('月奴说完这句话');
    expect(retryPrompt).not.toContain('奴婢认得那道刻痕');
    expect(retryPrompt).not.toContain('白色粉末痕迹');
    expect(message.metadata?.narrativeTurn?.blocks).toEqual([
      expect.objectContaining({ actorKind: 'narrator', displayMode: 'paragraph', text: expect.stringContaining('沈清婉把梳子放回妆台，屋里安静得只剩烛芯轻响。') }),
      expect.objectContaining({ actorId: 'mei', actorName: '阿梅', displayMode: 'bubble', text: '别靠太近。' }),
    ]);
  });

  it('accepts a short story exchange without padding to a character quota', async () => {
    generateResponseMock.mockReset();
    generateResponseMock
      .mockResolvedValueOnce(JSON.stringify({
        narrativeText: null,
        storyEvents: [
          { type: 'narration', actorId: 'narrator', text: '门锁响了一下。' },
          { type: 'speech', actorId: 'mei', actorName: '阿梅', text: '有人在里面。' },
        ],
        narrativeBlocks: null,
        content: '',
        extraMessages: null,
        storyChoices: null,
        interactionHints: null,
        socialEventHints: null,
        conflictFocus: null,
      }))
      .mockResolvedValueOnce(JSON.stringify({
        narrativeText: null,
        storyEvents: [
          { type: 'narration', actorId: 'narrator', text: longStorySection('门锁响了一下。') },
          { type: 'speech', actorId: 'mei', actorName: '阿梅', text: '有人在里面。' },
        ],
        narrativeBlocks: null,
        content: '',
        extraMessages: null,
        storyChoices: null,
        interactionHints: null,
        socialEventHints: null,
        conflictFocus: null,
      }));
    const narrator = buildCharacter('narrator', '旁白');
    const mei = buildCharacter('mei', '阿梅');

    const message = await generateSpeakerMessage({
      chat: buildChat({
        memberIds: ['narrator', 'mei'],
        mode: 'scripted_play',
        sessionKind: { family: 'conversation', scenarioId: 'story-reader', surfaceProfile: 'hybrid', topology: 'group' },
        scenarioState: { phase: 'scene', choiceEpoch: 1, branches: [] },
      }),
      speaker: narrator,
      characters: [narrator, mei],
      messages: [buildUserMessage('继续推进', 1)],
      apiConfig: buildProfiles(),
    });

    expect(generateResponseMock).toHaveBeenCalledTimes(1);
    expect(message.metadata?.runtimeDecision?.innerLife).toBeUndefined();
    expect(message.metadata?.narrativeTurn?.blocks).toEqual(expect.arrayContaining([
      expect.objectContaining({ actorKind: 'narrator', displayMode: 'paragraph', text: expect.stringContaining('门锁响了一下。') }),
      expect.objectContaining({ actorId: 'mei', actorName: '阿梅', displayMode: 'bubble', text: '有人在里面。' }),
    ]));
  });

  it('accepts a longer story section when every event advances the same committed beat', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValueOnce(JSON.stringify({
      narrativeText: null,
      storyEvents: [
        { type: 'narration', actorId: 'narrator', text: longStorySection('侯府东侧偏门半掩着，湿冷灯影照出一把新换的铜锁；锁舌边缘没有旧划痕，说明有人刚刚改过出入口。') },
        { type: 'speech', actorId: 'mei', actorName: '阿梅', text: '这把锁不是府里的旧物，钥匙孔还没磨出痕。' },
        { type: 'narration', actorId: 'narrator', text: '门槛下的泥点被雨水泡开，泥里混着细碎香灰，颜色却和祠堂后窗那一带的灰土完全不同。' },
        { type: 'narration', actorId: 'narrator', text: '巡夜声从远处压近，阿梅立刻收起灯笼，改用手背去试门缝里透出的温度。' },
        { type: 'speech', actorId: 'mei', actorName: '阿梅', text: '里面刚点过火，屋里的人没走多久。' },
        { type: 'narration', actorId: 'narrator', text: '门后的木案被拖动过，地上留下两道浅痕，一道朝内，一道朝井边，像有人临时改了搬运方向。' },
        { type: 'narration', actorId: 'narrator', text: '窗纸内侧有一枚半干的指印，指腹纹路被药粉糊住，只剩掌根的压痕，斜斜按在窗棂边。' },
        { type: 'speech', actorId: 'mei', actorName: '阿梅', text: '他不是从窗子逃的，是从窗子递了东西出去。' },
        { type: 'narration', actorId: 'narrator', text: '后院井绳轻轻晃动，水桶却停在井台外，绳尾沾着一截红线，和先前断在袖口的颜色相同。' },
        { type: 'narration', actorId: 'narrator', text: '阿梅把红线收进帕子，没有立刻追出去，因为墙外已经响起第二个人压低的咳声。' },
        { type: 'speech', actorId: 'mei', actorName: '阿梅', text: '有两个人，一个在屋里灭证，一个在墙外接应。' },
        { type: 'narration', actorId: 'narrator', text: '她退回门前，故意敲响铜环，让屋里的人以为自己还没发现井边红线。这个假动作给她争取到半息时间，也把门内门外两个人同时逼到必须回应的位置。屋内的人先沉不住气，木栓轻轻一跳；墙外那声咳嗽也戛然而止。阿梅没有立刻闯门，只把红线藏进袖中，等两边都以为她还在犹豫时，才把真正的退路锁死。' },
      ],
      narrativeBlocks: null,
      content: '',
      extraMessages: null,
      storyChoices: null,
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const narrator = buildCharacter('narrator', '旁白');
    const mei = buildCharacter('mei', '阿梅');

    const message = await generateSpeakerMessage({
      chat: buildChat({
        memberIds: ['narrator', 'mei'],
        mode: 'scripted_play',
        sessionKind: { family: 'conversation', scenarioId: 'story-reader', surfaceProfile: 'hybrid', topology: 'group' },
        scenarioState: { phase: 'scene', choiceEpoch: 1, branches: [] },
      }),
      speaker: narrator,
      characters: [narrator, mei],
      messages: [buildUserMessage('继续推进', 1)],
      apiConfig: buildProfiles(),
    });

    expect(generateResponseMock).toHaveBeenCalledTimes(1);
    expect(message.metadata?.narrativeTurn?.blocks).toHaveLength(12);
  });

  it('rejects story-reader JSON that puts visible story only in content', async () => {
    generateResponseMock.mockReset();
    generateResponseMock
      .mockResolvedValueOnce(JSON.stringify({
        narrativeText: null,
        storyEvents: null,
        narrativeBlocks: null,
        content: '门里传来脚步声。',
        extraMessages: null,
        storyChoices: null,
        interactionHints: null,
        socialEventHints: null,
        conflictFocus: null,
      }))
      .mockResolvedValueOnce(JSON.stringify({
        narrativeText: null,
        storyEvents: [
          { type: 'narration', actorId: 'narrator', text: longStorySection('门里传来脚步声。') },
        ],
        narrativeBlocks: null,
        content: '',
        extraMessages: null,
        storyChoices: null,
        interactionHints: null,
        socialEventHints: null,
        conflictFocus: null,
      }));
    const narrator = buildCharacter('narrator', '旁白');

    const message = await generateSpeakerMessage({
      chat: buildChat({
        memberIds: ['narrator'],
        mode: 'scripted_play',
        sessionKind: { family: 'conversation', scenarioId: 'story-reader', surfaceProfile: 'hybrid', topology: 'group' },
        scenarioState: { phase: 'scene', choiceEpoch: 1, branches: [] },
      }),
      speaker: narrator,
      characters: [narrator],
      messages: [buildUserMessage('继续推进', 1)],
      apiConfig: buildProfiles(),
    });

    expect(generateResponseMock).toHaveBeenCalledTimes(2);
    expect(message.content).toBe('');
    expect(message.metadata?.narrativeTurn?.blocks).toEqual([
      expect.objectContaining({ actorId: 'narrator', actorKind: 'narrator', kind: 'prose', displayMode: 'paragraph', text: expect.stringContaining('门里传来脚步声。') }),
    ]);
  });

  it('retries plain story text instead of committing it as a fallback bubble', async () => {
    generateResponseMock.mockReset();
    generateResponseMock
      .mockResolvedValueOnce('雨滴砸在青石阶上，门内传来一声很轻的咳嗽。')
      .mockResolvedValueOnce(JSON.stringify({
        narrativeText: null,
        storyEvents: [
          { type: 'narration', actorId: 'narrator', text: longStorySection('雨滴砸在青石阶上。') },
        ],
        narrativeBlocks: null,
        content: '',
        extraMessages: null,
        storyChoices: null,
        interactionHints: null,
        socialEventHints: null,
        conflictFocus: null,
      }));
    const narrator = buildCharacter('narrator', '旁白');

    const message = await generateSpeakerMessage({
      chat: buildChat({
        memberIds: ['narrator'],
        mode: 'scripted_play',
        sessionKind: { family: 'conversation', scenarioId: 'story-reader', surfaceProfile: 'hybrid', topology: 'group' },
        scenarioState: { phase: 'scene', choiceEpoch: 1, branches: [] },
      }),
      speaker: narrator,
      characters: [narrator],
      messages: [buildUserMessage('继续推进', 1)],
      apiConfig: buildProfiles(),
    });

    expect(generateResponseMock).toHaveBeenCalledTimes(2);
    const retryPrompt = String(generateResponseMock.mock.calls[1]?.[1] || '');
    expect(retryPrompt).toContain('Story protocol retry');
    expect(retryPrompt).toContain('old top-level body container');
    expect(retryPrompt).not.toContain('legacy narrativeBlocks');
    expect(message.content).toBe('');
    expect(message.metadata?.narrativeTurn?.blocks).toEqual([
      expect.objectContaining({ actorId: 'narrator', actorKind: 'narrator', kind: 'prose', displayMode: 'paragraph', text: expect.stringContaining('雨滴砸在青石阶上。') }),
    ]);
  });

  it('preserves narrative turn metadata without media decisions', () => {
    const metadata = __chatEngineTestUtils.buildMessageMetadata({
      decision: null,
      capabilities: { image: false, audio: false },
      content: '雨落在旧宅门前。',
      narrativeTurn: {
        turnId: 'turn-1',
        turnKind: 'narrative_beat',
        sceneId: 'main',
        povActorId: 'narrator',
        blocks: [{ id: 'block-1', actorId: 'narrator', actorKind: 'narrator', kind: 'prose', displayMode: 'paragraph', text: '雨落在旧宅门前。' }],
      },
    });

    expect(metadata?.narrativeTurn?.blocks[0]).toMatchObject({
      actorKind: 'narrator',
      kind: 'prose',
      displayMode: 'paragraph',
      text: '雨落在旧宅门前。',
    });
  });

  it('builds deterministic attachment ids when metadata now is fixed', () => {
    const decision = {
      image: {
        shouldGenerate: true,
        reason: '用户明确想看图片',
        prompt: 'A cute WeChat-style photo of mango pomelo sago dessert on a table',
        altText: '一杯杨枝甘露甜品',
      },
    };
    const first = __chatEngineTestUtils.buildMessageMetadata({
      decision,
      capabilities: { image: true, audio: false },
      content: '来啦，你看这杯杨枝甘露。',
      now: 1777000000000,
    });
    const second = __chatEngineTestUtils.buildMessageMetadata({
      decision,
      capabilities: { image: true, audio: false },
      content: '来啦，你看这杯杨枝甘露。',
      now: 1777000000000,
    });
    expect(first?.attachments?.[0]?.id).toBe(second?.attachments?.[0]?.id);
  });

  it('keeps all distinct images with an optional audio attachment for entitlement validation', () => {
    const images = Array.from({ length: 10 }, (_, index) => ({
      shouldGenerate: true,
      prompt: `food photo ${index + 1}`,
      altText: `第 ${index + 1} 张红烧肉照片`,
    }));
    const metadata = __chatEngineTestUtils.buildMessageMetadata({
      decision: {
        images,
        audio: { shouldGenerate: true, text: '今天的红烧肉外焦里嫩，酱汁也收得刚好。' },
      },
      capabilities: { image: true, audio: true },
      content: '我先用语音说，照片也给你发过来。',
      now: 1777000000000,
    });

    expect(metadata?.attachments?.filter((attachment) => attachment.kind === 'image')).toHaveLength(10);
    expect(metadata?.attachments?.find((attachment) => attachment.kind === 'audio')).toMatchObject({
      status: 'queued',
      promptText: '今天的红烧肉外焦里嫩，酱汁也收得刚好。',
    });
  });

  it.skip('legacy local media fallback is retired; the model must return mediaDecision', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '来啦，我把灰太狼先生的证件照画得超精神～',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const mei = buildCharacter('mei', '美羊羊', {
      visualIdentity: { description: '粉白色小羊，温柔爱画画', styleHint: '柔和童话插画' },
    });
    const hui = buildCharacter('hui', '灰太狼', {
      background: '灰太狼，经典狼族角色，戴黄色补丁帽，脸部有胡须和自信表情。',
      visualIdentity: { description: '灰色狼，黄色补丁帽，两撇胡子，表情夸张' },
    });

    const message = await generateSpeakerMessage({
      chat: buildChat(),
      speaker: mei,
      characters: [mei, hui],
      messages: [{
        id: 'guide',
        chatId: 'chat-1',
        type: 'god',
        senderId: 'user',
        senderName: '开发者',
        content: '美羊羊发个灰太狼证件照的图片',
        emotion: 0,
        timestamp: 10,
        isDeleted: false,
      }],
      apiConfig: buildProfiles(),
      directorIntent: buildMediaDirectorIntent(),
    });

    expect(generateResponseMock).toHaveBeenCalledTimes(1);
    expect(message.content).toBe('来啦，我把灰太狼先生的证件照画得超精神～');
    expect(message.metadata?.generationDecision?.image).toMatchObject({
      shouldGenerate: true,
      reason: '用户明确要求这个角色发送或创作图片。',
      altText: '美羊羊发来的灰太狼图片',
      referenceCharacterIds: ['hui'],
    });
    expect(message.metadata?.attachments).toHaveLength(1);
    expect(message.metadata?.attachments?.[0]).toMatchObject({
      kind: 'image',
      status: 'queued',
      altText: '美羊羊发来的灰太狼图片',
      referenceCharacterIds: ['hui'],
    });
    expect(message.metadata?.attachments?.[0]?.promptText).toContain('美羊羊发个灰太狼证件照的图片');
    expect(message.metadata?.attachments?.[0]?.promptText).toContain('灰太狼');
    expect(message.metadata?.runtimeDecision?.guidanceExecution).toMatchObject({
      status: 'accepted',
      validated: true,
      retryCount: 0,
      rejectedDraftCount: 0,
      finalReason: 'matched',
      forcedMediaQueued: true,
    });
  });

  it('drops extra messages already included in the streamed content to avoid duplicate bubbles', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '等下\n你刚说谁来着？',
      extraMessages: ['你刚说谁来着？'],
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const mei = buildCharacter('mei', '美羊羊');
    const hui = buildCharacter('hui', '灰太狼');

    const message = await generateSpeakerMessage({
      chat: buildChat(),
      speaker: mei,
      characters: [mei, hui],
      messages: [],
      apiConfig: buildProfiles(),
    });

    expect(message.content).toBe('等下\n你刚说谁来着？');
    expect(message.extraMessages ?? null).toBeNull();
  });

  it('keeps multiline chat available while ordinary group mode uses the unified directive', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '（轻叹一声，目光落向窗外竹影）\n\n热闹自有热闹的好，冷清也有冷清的趣。\n\n（转回视线，语气淡了几分）你且去别处热闹罢。',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const dai = buildCharacter('dai', '林黛玉');
    const lu = buildCharacter('lu', '鲁智深');

    const message = await generateSpeakerMessage({
      chat: buildChat({ memberIds: ['dai', 'lu'] }),
      speaker: dai,
      characters: [dai, lu],
      messages: [
        buildAiMessage('dai', '林黛玉', '（轻轻摇头）\n\n你且去菜园子里施展你的威风罢。\n\n（转身欲走）', 1),
        buildAiMessage('lu', '鲁智深', '那俺去菜园子里吼两嗓子。', 2),
        buildAiMessage('dai', '林黛玉', '（转身欲走，又停住脚步）\n\n你且去罢。\n\n（回头淡淡一笑）', 3),
      ],
      apiConfig: buildProfiles(),
    });
    const prompt = String(generateResponseMock.mock.calls[0]?.[1] || '');

    expect(prompt).toContain('## Turn Context');
    expect(prompt).toContain('This is an ongoing chat');
    expect(prompt).not.toContain('## Turn Format Variety');
    expect(message.content).toBe('（轻叹一声，目光落向窗外竹影）\n\n热闹自有热闹的好，冷清也有冷清的趣。\n\n（转回视线，语气淡了几分）你且去别处热闹罢。');
  });

  it('keeps ordinary user turns in transcript instead of elevating them into system-level guidance', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '那我直接说安排：八点到，锅底和蘸料分开带，谁迟到谁洗碗。',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const mei = buildCharacter('mei', '美羊羊');
    const hui = buildCharacter('hui', '灰太狼');

    const message = await generateSpeakerMessage({
      chat: buildChat(),
      speaker: mei,
      characters: [mei, hui],
      messages: [
        buildUserMessage('你们换一种接法，别再只换开头继续同一个套路。', 1),
        buildAiMessage('hui', '灰太狼', '那我也继续安排一下，八点羊肉火锅我来掌勺。', 2),
      ],
      apiConfig: buildProfiles(),
    });

    const prompt = String(generateResponseMock.mock.calls[0]?.[1] || '');
    const chatMessages = generateResponseMock.mock.calls[0]?.[2] as Array<{ role: string; content: string }>;
    expect(prompt).not.toContain('## Latest Human Turn Context');
    expect(prompt).not.toContain('你们换一种接法，别再只换开头继续同一个套路。');
    expect(JSON.parse(chatMessages[0].content.split('\n').slice(1).join('\n'))).toContainEqual({
      speaker: '用户', content: '你们换一种接法，别再只换开头继续同一个套路。',
    });
    expect((message.metadata?.runtimeDecision as Record<string, unknown> | undefined)?.latestHumanTurn).toBeUndefined();
  });

  it('preserves natural extra bubbles even when the turn plan leans toward one bubble', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '一',
      extraMessages: ['二', '三'],
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const mei = buildCharacter('mei', '美羊羊');
    const hui = buildCharacter('hui', '灰太狼');

    const message = await generateSpeakerMessage({
      chat: buildChat(),
      speaker: mei,
      characters: [mei, hui],
      messages: [],
      apiConfig: buildProfiles(),
    });

    expect(message.content).toBe('一');
    expect(message.extraMessages).toEqual(['二', '三']);
  });

  it.each(['deepseek', 'official-1'] as const)('requests native JSON and streams safe bubbles with %s group history', async (provider) => {
    generateResponseMock.mockReset();
    const raw = JSON.stringify({ messages: [{ content: '把袖口翻过来看看。' }, { content: '阿强，这里还能改吗？' }] });
    generateResponseMock.mockImplementation(async (_api, _prompt, _messages, onChunk?: (chunk: string) => void) => {
      onChunk?.(raw);
      return raw;
    });
    const a = buildCharacter('a', 'Lily');
    const b = buildCharacter('b', '阿强');
    const onChunk = vi.fn();
    const message = await generateSpeakerMessage({ chat: buildChat({ memberIds: ['a', 'b'] }),
      speaker: a, characters: [a, b],
      messages: [buildAiMessage('a', 'Lily', '这件先别扔。', 1), buildAiMessage('b', '阿强', '袖口还能改。', 2)],
      apiConfig: [{ id: 'text', name: 'DeepSeek', type: 'text', provider, apiKey: 'test',
        baseUrl: provider === 'official-1' ? '/api/ai' : 'https://api.deepseek.test', model: 'deepseek-v4-flash', isDefault: true }],
      onChunk,
    });
    expect(generateResponseMock.mock.calls[0]?.[4]).toMatchObject({ responseFormat: 'json' });
    const history = generateResponseMock.mock.calls[0]?.[2] as Array<{ role: string; content: string }>;
    expect(history).toHaveLength(2);
    expect(history.every(item => item.role === 'user')).toBe(true);
    expect(JSON.parse(history[0].content.split('\n').slice(1).join('\n'))).toEqual([
      { speaker: 'Lily', content: '这件先别扔。' },
      { speaker: '阿强', content: '袖口还能改。' },
    ]);
    expect(history[1].content).toContain('Current turn: Lily');
    expect(onChunk).toHaveBeenCalled();
    expect(onChunk.mock.calls.every(([chunk]) => !String(chunk).includes('"messages"'))).toBe(true);
    expect(message.messageParts?.map((part) => part.content)).toEqual(['把袖口翻过来看看。', '阿强，这里还能改吗？']);
  });

  it.each(['group', 'direct', 'ai_direct'] as const)('keeps DeepSeek protocol outside the %s transcript and preserves separate sends', async (type) => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      messages: [{ content: '嗯？' }, { content: '刚才不是还说不去吗。' }],
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const a = buildCharacter('a', '甲');
    const b = buildCharacter('b', '乙');
    const profiles: AIModelProfile[] = [{
      id: 'deepseek-text', name: 'DeepSeek', type: 'text', provider: 'deepseek',
      apiKey: 'test-key', baseUrl: 'https://api.deepseek.test', model: 'deepseek-chat', isDefault: true,
    }];
    const message = await generateSpeakerMessage({
      chat: buildChat({ type, memberIds: type === 'direct' ? ['a'] : ['a', 'b'] }),
      speaker: a,
      characters: [a, b],
      messages: [type === 'direct'
        ? buildUserMessage('我改主意了，一起去吧。', 1)
        : buildAiMessage('b', '乙', '我改主意了，一起去吧。', 1)],
      apiConfig: profiles,
    });
    expect(generateResponseMock).toHaveBeenCalledTimes(1);
    expect(generateResponseMock.mock.calls[0]?.[1]).toContain('格式校验');
    expect(generateResponseMock.mock.calls[0]?.[2]?.some((item: { content: string }) => item.content.includes('我改主意了，一起去吧。'))).toBe(true);
    expect(generateResponseMock.mock.calls[0]?.[2]?.some((item: { content: string }) => item.content.includes('格式校验'))).toBe(false);
    expect(message.content).toBe('嗯？');
    expect(message.messageParts?.map((part) => part.content)).toEqual(['嗯？', '刚才不是还说不去吗。']);
    expect(message.metadata?.runtimeDecision?.turnPlan?.actualBubbleCount).toBe(2);
  });

  it('does not reject a reply for sharing an opening or quoting part of a recent line', () => {
    const recent = '这件外套肩线可以收，袖长也可以改，但是领口歪了就别折腾。';
    const messages = [buildAiMessage('hui', '灰太狼', recent)];
    for (const draft of [
      '这件外套肩线可以收，袖长也可以改。',
      `${recent}你把衣服带来，我先看看里衬。`,
      '这件外套肩线可以收，袖长也可以改，但是下摆歪了就别折腾。',
    ]) {
      expect(__chatEngineTestUtils.evaluateHiddenEchoDraft(draft, messages, 'mei')).toBeNull();
    }
  });

  it('allows a requested replay of a call line without disabling the usual echo check', () => {
    const line = '我也有点想你。';
    const previous = buildAiMessage('mei', '小梅', line);
    previous.metadata = { avatarCall: { id: 'call', startedAt: 1 } };
    const check = (text: string) => __chatEngineTestUtils.evaluateHiddenEchoDraft(
      line, [previous, buildUserMessage(text, 2)], 'mei',
    );

    expect(check('你刚才在电话里说的最后一句，能再说一次吗？')).toBeNull();
    expect(check('再讲一遍吧。')).toBeNull();
    expect(check('刚才电话里那件事，后来呢？')).toBeTruthy();
    expect(check('别再说一遍了。')).toBeTruthy();
    expect(check('我再说一次，我要走了。')).toBeTruthy();
  });

  it('retries a draft that exactly repeats a recent room line', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValueOnce(JSON.stringify({
      content: '行行行，你俩一唱一和的，我投降。那件夹克改好了记得喊我去捡漏，二手还能省一笔呢～',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    })).mockResolvedValueOnce(JSON.stringify({
      content: '那我换个说法：夹克改完先别急着下手，叫我过去看一眼，能省就省。',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const mei = buildCharacter('mei', '美羊羊');
    const hui = buildCharacter('hui', '灰太狼');
    const onLocalInterception = vi.fn();

    const message = await generateSpeakerMessage({
      chat: buildChat(),
      speaker: mei,
      characters: [mei, hui],
      messages: [
        buildAiMessage('hui', '灰太狼', '行行行，你俩一唱一和的，我投降。那件夹克改好了记得喊我去捡漏，二手还能省一笔呢～'),
      ],
      apiConfig: buildProfiles(),
      onLocalInterception,
    });

    expect(generateResponseMock).toHaveBeenCalledTimes(2);
    expect(onLocalInterception).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'surface_echo_retry',
      speakerId: 'mei',
      speakerName: '美羊羊',
      draft: expect.stringContaining('捡漏'),
      reason: expect.stringContaining('exactly repeats'),
      attempt: 1,
    }));
    expect(message.content).toContain('换个说法');
  });

  it('skips exact room-line repeats after retry budget is exhausted', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '财富伦理师，你这句话其实比我之前那个功能模块的拆解更狠。',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const analyst = buildCharacter('analyst', '心理学家', { expertise: ['心理学'] });
    const ethicist = buildCharacter('ethicist', '财富伦理师', { expertise: ['伦理'] });
    const onLocalInterception = vi.fn();

    await expect(generateSpeakerMessage({
      chat: buildChat({ mode: 'group_discussion', memberIds: ['analyst', 'ethicist'] }),
      speaker: analyst,
      characters: [analyst, ethicist],
      messages: [
        buildAiMessage('ethicist', '财富伦理师', '财富伦理师，你这句话其实比我之前那个功能模块的拆解更狠。', 1),
      ],
      apiConfig: buildProfiles(),
      onLocalInterception,
    })).rejects.toMatchObject({ name: 'EmptyGeneratedResponseError', reason: 'duplicate_content' });

    expect(generateResponseMock).toHaveBeenCalledTimes(3);
    expect(onLocalInterception).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'surface_echo_retry',
      reason: expect.stringContaining('exactly repeats'),
      attempt: 1,
    }));
    expect(onLocalInterception).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'surface_echo_skip',
      reason: expect.stringContaining('exactly repeats'),
      attempt: 3,
    }));
  });

  it('requests strict JSON for analysis rooms so deliberation artifacts are stable', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '我先把边界说清楚：低成本合租只在公共资源冲突可预期时成立，反例是作息完全相反的人共用厨房。',
      deliberationArtifacts: {
        claims: [{ text: '低成本合租需要公共资源冲突可预期', stance: 'review', reason: '直接提出成立条件', confidence: 0.86 }],
        issues: [{ text: '作息相反且共用厨房会破坏低成本边界', targetActorId: null, reason: '给出需要回应的边界反例', confidence: 0.8 }],
      },
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const analyst = buildCharacter('analyst', '心理学家', { expertise: ['心理学'] });
    const ethicist = buildCharacter('ethicist', '财富伦理师', { expertise: ['伦理'] });

    const message = await generateSpeakerMessage({
      chat: buildChat({
        mode: 'group_discussion',
        sessionKind: { topology: 'group', family: 'analysis', scenarioId: 'opinion-review', surfaceProfile: 'text' },
        memberIds: ['analyst', 'ethicist'],
      }),
      speaker: analyst,
      characters: [analyst, ethicist],
      messages: [
        buildAiMessage('ethicist', '财富伦理师', '按需热闹听起来不错，但边界怎么保证？', 1),
      ],
      apiConfig: buildProfiles(),
    });

    const prompt = String(generateResponseMock.mock.calls[0]?.[1] || '');
    expect(generateResponseMock.mock.calls[0]?.[4]).toEqual(expect.objectContaining({ responseFormat: 'json' }));
    expect(prompt).toContain('## Prompt Play Mode');
    expect(prompt).toContain('Mode: analysis_room');
    expect(prompt).toContain('Analysis rooms are not ordinary group chat');
    expect(prompt).not.toContain('随口聊你的反应');
    expect(prompt).toContain('## Analysis Room Contract');
    expect(prompt).toContain('Visible content must do exactly one deliberative job');
    expect(message.metadata?.deliberationArtifacts?.claims?.[0]?.text).toContain('低成本合租');
    expect(message.metadata?.deliberationArtifacts?.issues?.[0]?.text).toContain('作息');
  });

  it('uses compact analysis prompt instead of companionship-heavy group chat prompt', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '我先拆一个前提：愿意费心不是常量，工作负荷会直接改变它能不能被执行。',
      deliberationArtifacts: {
        claims: [{ text: '工作负荷会改变愿意费心能否执行', stance: 'review', reason: '可见回复提出变量关系', confidence: 0.84 }],
      },
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const analyst = buildCharacter('analyst', '宠物猫舍主理人', {
      background: '在家养了五只猫的猫舍老板，擅长处理宠物与合租的矛盾。',
      speakingStyle: '温柔又带点行业老手的爽利。',
      expertise: ['猫行为学'],
      coreProfile: {
        coreDesire: '希望自己的身份和经历能在互动中被理解和承认。',
        socialMask: '习惯用玩笑和轻松语气遮住真实在意。',
      },
      memory: {
        shortTermSummary: '用户最近在调试审议房间。',
        longTerm: ['曾经和用户讨论过陪伴感。'],
        secrets: [],
        obsessions: [],
        tabooTopics: [],
        userMemories: ['用户希望被持续关心。'],
      },
      layeredMemories: [{
        id: 'm1',
        scope: 'character_self',
        kind: 'bias',
        layer: 'long_term',
        ownerId: 'analyst',
        text: '倾向用轻松感维持关系张力',
        salience: 0.7,
        confidence: 0.8,
        recency: 0.5,
        reinforcementCount: 1,
        sourceEventIds: [],
        createdAt: 1,
        updatedAt: 1,
      }],
    });
    const designer = buildCharacter('designer', '刚毕业的设计师');

    await generateSpeakerMessage({
      chat: buildChat({
        mode: 'group_discussion',
        sessionKind: { topology: 'group', family: 'analysis', scenarioId: 'opinion-review', surfaceProfile: 'text' },
        memberIds: ['analyst', 'designer'],
        runtimeEventsV2: [{
          id: 'event-1',
          conversationId: 'chat-1',
          kind: 'decision_trace',
          summary: 'companionship trace should not enter analysis prompt',
          actorIds: ['analyst'],
          payload: { eventType: 'companionship_check_in', characterId: 'analyst' },
          createdAt: 1,
        }],
      }),
      speaker: analyst,
      characters: [analyst, designer],
      messages: [
        buildAiMessage('designer', '刚毕业的设计师', '社会还生产多少愿意费心的人？', 1),
      ],
      apiConfig: buildProfiles(),
    });

    const prompt = String(generateResponseMock.mock.calls[0]?.[1] || '');
    expect(prompt).toContain('This is a structured analysis room');
    expect(prompt).toContain('## Analysis Speaker Rules');
    expect(prompt).toContain('You are a person with stakes in this decision');
    expect(prompt).toContain('Room topic:');
    expect(prompt).toContain('宠物与合租');
    expect(prompt).toContain('Character memory: 倾向用轻松感维持关系张力');
    expect(prompt).not.toContain('This is a public multi-party room');
    expect(prompt).not.toContain('## Deeper Motivation');
    expect(prompt).not.toContain('## Channel Bias');
    expect(prompt).not.toContain('## Reasoning Bias');
    expect(prompt).not.toContain('## Companionship Context');
    expect(prompt).toContain('## Inner Life');
  });

  it('retries deliberative analysis replies that omit deliberation artifacts', async () => {
    generateResponseMock.mockReset();
    generateResponseMock
      .mockResolvedValueOnce(JSON.stringify({
        content: '我先给一个阶段判断：半公共空间比传统合租更现实，但它成立的关键不是装修，而是谁持续承担运营成本。',
        interactionHints: null,
        socialEventHints: null,
        conflictFocus: null,
      }))
      .mockResolvedValueOnce(JSON.stringify({
        content: '我先给一个阶段判断：半公共空间比传统合租更现实，但它成立的关键不是装修，而是谁持续承担运营成本。',
        deliberationArtifacts: {
          verdicts: [{ text: '半公共空间比传统合租更现实', tendency: 'mixed', reason: '可见回复给出阶段判断', confidence: 0.82 }],
          issues: [{ text: '谁持续承担运营成本', targetActorId: null, reason: '可见回复指出成立条件仍待回答', confidence: 0.8 }],
        },
        interactionHints: null,
        socialEventHints: null,
        conflictFocus: null,
      }));
    const analyst = buildCharacter('analyst', '资深北漂程序员');
    const landlord = buildCharacter('landlord', '房东大姐');
    const onLocalInterception = vi.fn();

    const message = await generateSpeakerMessage({
      chat: buildChat({
        mode: 'group_discussion',
        sessionKind: { topology: 'group', family: 'analysis', scenarioId: 'opinion-review', surfaceProfile: 'text' },
        memberIds: ['analyst', 'landlord'],
      }),
      speaker: analyst,
      characters: [analyst, landlord],
      messages: [
        buildAiMessage('landlord', '房东大姐', '这种半耦合热闹真有人愿意多掏钱吗？', 1),
      ],
      apiConfig: buildProfiles(),
      onLocalInterception,
    });

    expect(generateResponseMock).toHaveBeenCalledTimes(2);
    expect(String(generateResponseMock.mock.calls[1]?.[1] || '')).toContain('Deliberation Artifact Retry');
    expect(onLocalInterception).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'analysis_artifacts_missing',
      reason: '本轮回复做了审议动作，但模型没有返回结构化审议产物。',
    }));
    expect(message.content).toContain('半公共空间');
    expect(message.metadata?.deliberationArtifacts?.verdicts?.[0]?.text).toContain('半公共空间');
  });

  it('keeps analysis replies even when deliberation artifacts are absent', async () => {
    generateResponseMock.mockReset();
    const onChunk = vi.fn();
    generateResponseMock.mockImplementation(async (_api, _prompt, _messages, onRawChunk?: (chunk: string) => void) => {
      onRawChunk?.('{"content":"第一稿缺少结构化产物，但现在应该保留。"');
      return JSON.stringify({
        content: '第一稿缺少结构化产物，但现在应该保留。',
        interactionHints: null,
        socialEventHints: null,
        conflictFocus: null,
      });
    });
    const analyst = buildCharacter('analyst', '资深北漂程序员');
    const designer = buildCharacter('designer', '刚毕业的设计师');
    const onLocalInterception = vi.fn();

    const message = await generateSpeakerMessage({
      chat: buildChat({
        mode: 'group_discussion',
        sessionKind: { topology: 'group', family: 'analysis', scenarioId: 'opinion-review', surfaceProfile: 'text' },
        memberIds: ['analyst', 'designer'],
      }),
      speaker: analyst,
      characters: [analyst, designer],
      messages: [
        buildAiMessage('designer', '刚毕业的设计师', '社会还生产多少愿意费心的人？', 1),
      ],
      apiConfig: buildProfiles(),
      onChunk,
      onLocalInterception,
    });

    expect(generateResponseMock).toHaveBeenCalledTimes(3);
    expect(generateResponseMock.mock.calls[0]?.[3]).toBeUndefined();
    expect(onChunk).toHaveBeenCalled();
    expect(message.content).toContain('第一稿缺少结构化产物');
    expect(onLocalInterception).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'analysis_artifacts_missing',
    }));
  });

  it('does not force json_object response format for DeepSeek analysis rooms', async () => {
    generateResponseMock.mockReset();
    const onChunk = vi.fn();
    generateResponseMock.mockImplementationOnce(async (_api, _prompt, _messages, onRawChunk?: (chunk: string) => void) => {
      onRawChunk?.('{"content":"这个反例要拆成资源压力和意愿压力两层。","deliberationArtifacts":{"claims":[{"text":"资源压力会削弱合租中的主动照顾","reason":"可见回复提出可审议判断","confidence":0.82}]}}');
      return JSON.stringify({
        content: '这个反例要拆成资源压力和意愿压力两层。',
        deliberationArtifacts: {
          claims: [{ text: '资源压力会削弱合租中的主动照顾', reason: '可见回复提出可审议判断', confidence: 0.82 }],
        },
        interactionHints: null,
        socialEventHints: null,
        conflictFocus: null,
      });
    });
    const analyst = buildCharacter('analyst', '资深北漂程序员');
    const designer = buildCharacter('designer', '刚毕业的设计师');
    const onLocalInterception = vi.fn();
    const deepseekProfiles: AIModelProfile[] = [{
      id: 'deepseek-text',
      name: 'DeepSeek',
      type: 'text',
      provider: 'deepseek',
      apiKey: 'deepseek-key',
      baseUrl: 'https://api.deepseek.test',
      model: 'deepseek-chat',
      isDefault: true,
    }];

    const message = await generateSpeakerMessage({
      chat: buildChat({
        mode: 'group_discussion',
        sessionKind: { topology: 'group', family: 'analysis', scenarioId: 'opinion-review', surfaceProfile: 'text' },
        memberIds: ['analyst', 'designer'],
      }),
      speaker: analyst,
      characters: [analyst, designer],
      messages: [
        buildAiMessage('designer', '刚毕业的设计师', '经济压力会不会让愿意费心的人也没电？', 1),
      ],
      apiConfig: deepseekProfiles,
      onChunk,
      onLocalInterception,
    });

    expect(generateResponseMock).toHaveBeenCalledTimes(1);
    expect(generateResponseMock.mock.calls[0]?.[3]).toEqual(expect.any(Function));
    expect(generateResponseMock.mock.calls[0]?.[4]).toMatchObject({ responseFormat: 'text' });
    expect(String(generateResponseMock.mock.calls[0]?.[1] || '')).toContain('格式校验');
    expect(generateResponseMock.mock.calls[0]?.[2]?.at(-1)).toMatchObject({
      role: 'user',
      content: expect.stringContaining('经济压力会不会让愿意费心的人也没电？'),
    });
    expect(generateResponseMock.mock.calls[0]?.[2]?.some((item: { content: string }) => item.content.includes('格式校验'))).toBe(false);
    expect(onChunk).toHaveBeenCalled();
    expect(message.metadata?.deliberationArtifacts?.claims?.[0]?.text).toBe('资源压力会削弱合租中的主动照顾');
    expect(onLocalInterception).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'analysis_artifacts_present',
      reason: expect.stringContaining('本轮回复返回了结构化审议产物：主张 1、证据 0、质询 0、裁决 0、总结 0'),
    }));
  });

  it('commits streamed visible draft when final provider response is blank', async () => {
    generateResponseMock.mockReset();
    const onChunk = vi.fn();
    const onLocalInterception = vi.fn();
    let blankAttempt = true;
    generateResponseMock.mockImplementation(async (_api, _prompt, _messages, onRawChunk?: (chunk: string) => void) => {
      if (blankAttempt) {
        blankAttempt = false;
        onRawChunk?.('{"content":"设计师这个区分可以继续拆：被动热闹依赖低警惕边界，主动连接依赖明确邀请。","deliberationArtifacts":{"claims":[{"text":"主动连接依赖明确邀请","reason":"拆分审议判断","confidence":0.7}]}}');
        return '          ';
      }
      return JSON.stringify({
        content: '设计师这个区分可以继续拆：被动热闹依赖低警惕边界，主动连接依赖明确邀请。',
        deliberationArtifacts: { claims: [{ text: '主动连接依赖明确邀请', reason: '拆分审议判断', confidence: 0.7 }] },
        interactionHints: null,
        socialEventHints: null,
        conflictFocus: null,
      });
    });
    const analyst = buildCharacter('analyst', '资深北漂程序员');
    const designer = buildCharacter('designer', '刚毕业的设计师');
    const deepseekFlashProfiles: AIModelProfile[] = [{
      id: 'deepseek-flash',
      name: 'DeepSeek Flash',
      type: 'text',
      provider: 'deepseek',
      apiKey: 'deepseek-key',
      baseUrl: 'https://api.deepseek.test',
      model: 'deepseek-v4-flash',
      advancedOptions: { reasoningMode: 'disabled' },
      isDefault: true,
    }];

    const message = await generateSpeakerMessage({
      chat: buildChat({
        mode: 'group_discussion',
        sessionKind: { topology: 'group', family: 'analysis', scenarioId: 'opinion-review', surfaceProfile: 'text' },
        memberIds: ['analyst', 'designer'],
      }),
      speaker: analyst,
      characters: [analyst, designer],
      messages: [
        buildAiMessage('designer', '刚毕业的设计师', '这两种热闹的价值不一样，我们是不是先把它们分开谈？', 1),
      ],
      apiConfig: deepseekFlashProfiles,
      onChunk,
      onLocalInterception,
    });

    expect(generateResponseMock).toHaveBeenCalledTimes(2);
    expect(generateResponseMock.mock.calls[0]?.[0]).toMatchObject({
      provider: 'deepseek',
      model: 'deepseek-v4-flash',
      advancedOptions: { reasoningMode: 'disabled' },
    });
    expect(onChunk).toHaveBeenCalledWith(expect.stringContaining('被动热闹依赖低警惕边界'));
    expect(message.content).toContain('被动热闹依赖低警惕边界');
    expect(onLocalInterception).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'streamed_draft_committed',
      reason: '最终结构化正文为空，但流式阶段已经产生可见内容；已保留并提交这段流式草稿。',
    }));
    expect(onLocalInterception).not.toHaveBeenCalledWith(expect.objectContaining({
      kind: 'empty_generation_skip',
    }));
  });

  it.each([
    '这个点我先放这儿：样本偏差需要单独看租客视角。我真走了，再不走赶不上二路汽车。',
    '我去年进店照了下价签就走了，多那800给的是话术，不是布料。',
  ])('does not infer missing presence metadata from visible prose: %s', async (content) => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValueOnce(JSON.stringify({
      content,
      deliberationArtifacts: {
        issues: [{ text: '样本偏差需要单独看租客视角', reason: '可见回复提出待检验视角', confidence: 0.8 }],
      },
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const landlord = buildCharacter('landlord', '房东大姐');
    const analyst = buildCharacter('analyst', '资深北漂程序员');
    const onLocalInterception = vi.fn();

    const message = await generateSpeakerMessage({
      chat: buildChat({
        mode: 'group_discussion',
        sessionKind: { topology: 'group', family: 'analysis', scenarioId: 'opinion-review', surfaceProfile: 'text' },
        memberIds: ['landlord', 'analyst'],
      }),
      speaker: landlord,
      characters: [landlord, analyst],
      messages: [
        buildAiMessage('analyst', '资深北漂程序员', '房东样本里可能有幸存者偏差。', 1),
      ],
      apiConfig: buildProfiles(),
      onLocalInterception,
    });

    expect(generateResponseMock).toHaveBeenCalledTimes(1);
    expect(onLocalInterception).not.toHaveBeenCalledWith(expect.objectContaining({
      kind: 'presence_metadata_missing',
    }));
    expect(message.content).toBe(content);
    expect(message.metadata?.presenceUpdate).toBeFalsy();
  });

  it('does not treat ordinary topic words like shower schedule as leaving intent', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValueOnce(JSON.stringify({
      content: '长期住得舒服的合租，常常只是互相知道对方几点洗澡、冰箱哪一层归谁，这不是离开房间，而是边界默契。',
      deliberationArtifacts: {
        claims: [{ text: '长期合租依赖边界默契', reason: '可见回复提出稳定条件', confidence: 0.8 }],
      },
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const analyst = buildCharacter('analyst', '宠物猫舍主理人');
    const designer = buildCharacter('designer', '刚毕业的设计师');
    const onLocalInterception = vi.fn();

    await generateSpeakerMessage({
      chat: buildChat({
        mode: 'group_discussion',
        sessionKind: { topology: 'group', family: 'analysis', scenarioId: 'opinion-review', surfaceProfile: 'text' },
        memberIds: ['analyst', 'designer'],
      }),
      speaker: analyst,
      characters: [analyst, designer],
      messages: [
        buildAiMessage('designer', '刚毕业的设计师', '热闹和边界是不是冲突？', 1),
      ],
      apiConfig: buildProfiles(),
      onLocalInterception,
    });

    expect(onLocalInterception).not.toHaveBeenCalledWith(expect.objectContaining({
      kind: 'presence_metadata_missing',
    }));
  });

  it('keeps JSON prompt protocol but avoids native json_object mode for DeepSeek chat analysis rooms', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '我补一个边界：如果私人工作区只能靠把东西塞回卧室维持，那这种热闹其实已经在消耗独处空间了。',
      deliberationArtifacts: {
        claims: [{ text: '需要靠卧室兜底的合租热闹会消耗独处空间', stance: 'review', reason: '提出合租边界判断', confidence: 0.84 }],
      },
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const analyst = buildCharacter('analyst', '宠物猫舍主理人', { expertise: ['猫行为学'] });
    const illustrator = buildCharacter('illustrator', '自由职业插画师');
    const deepseekProfiles: AIModelProfile[] = [{
      id: 'deepseek-text',
      name: 'DeepSeek',
      type: 'text',
      provider: 'deepseek',
      apiKey: 'deepseek-key',
      baseUrl: 'https://api.deepseek.test',
      model: 'deepseek-chat',
      isDefault: true,
    }];

    const message = await generateSpeakerMessage({
      chat: buildChat({
        mode: 'group_discussion',
        sessionKind: { topology: 'group', family: 'analysis', scenarioId: 'opinion-review', surfaceProfile: 'text' },
        memberIds: ['analyst', 'illustrator'],
      }),
      speaker: analyst,
      characters: [analyst, illustrator],
      messages: [
        buildAiMessage('illustrator', '自由职业插画师', '工作区全搬回房间以后，热闹和边界才算勉强平衡。', 1),
      ],
      apiConfig: deepseekProfiles,
    });

    const prompt = String(generateResponseMock.mock.calls[0]?.[1] || '');
    expect(generateResponseMock.mock.calls[0]?.[4]).toEqual(expect.objectContaining({ responseFormat: 'text' }));
    expect(prompt).toContain('Return exactly one JSON object');
    expect(prompt).toContain('deliberationArtifacts');
    expect(prompt).toContain('## Chat preferences');
    expect(prompt).toContain(DEFAULT_CHAT_REPLY_PREFERENCE_TEXT);
    expect(message.metadata?.deliberationArtifacts?.claims?.[0]?.text).toContain('独处空间');
  });

  it('does not request native JSON mode for DeepSeek flash models in analysis rooms', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '我先拆开两层：可控在场解决陪伴感，持续运营成本决定它能不能活过三个月。',
      deliberationArtifacts: {
        claims: [{ text: '可控在场解决陪伴感，运营成本决定持续性', stance: 'review', reason: '拆分两个判断条件', confidence: 0.86 }],
      },
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const analyst = buildCharacter('analyst', '资深北漂程序员');
    const landlord = buildCharacter('landlord', '房东大姐');
    const deepseekProfiles: AIModelProfile[] = [{
      id: 'deepseek-flash',
      name: 'DeepSeek Flash',
      type: 'text',
      provider: 'deepseek',
      apiKey: 'deepseek-key',
      baseUrl: 'https://api.deepseek.test',
      model: 'deepseek-v4-flash',
      isDefault: true,
    }];

    await generateSpeakerMessage({
      chat: buildChat({
        mode: 'group_discussion',
        sessionKind: { topology: 'group', family: 'analysis', scenarioId: 'opinion-review', surfaceProfile: 'text' },
        memberIds: ['analyst', 'landlord'],
      }),
      speaker: analyst,
      characters: [analyst, landlord],
      messages: [
        buildAiMessage('landlord', '房东大姐', '这种半耦合热闹到底谁付钱？', 1),
      ],
      apiConfig: deepseekProfiles,
    });

    expect(generateResponseMock.mock.calls[0]?.[4]).toEqual(expect.objectContaining({ responseFormat: 'text' }));
    expect(String(generateResponseMock.mock.calls[0]?.[1] || '')).toContain('Return exactly one JSON object');
  });

  it.each(['text', 'voice', 'video'])('shares conversational initiative and listening boundaries in %s', async (medium) => {
    const speaker = buildCharacter('friend', '小茶');
    const now = Date.now();
    const activity: RuntimeEventV2 = {
      id: 'music', conversationId: 'chat-1', kind: 'calendar_item_patch', createdAt: now - 60_000,
      actorIds: [speaker.id], visibility: 'public', summary: '把副歌改成三拍子，试弹了一遍。',
      payload: { calendarItemId: 'music', title: '改编老歌', status: 'completed', kind: 'activity', participantIds: [speaker.id] },
    };
    const chat = buildChat({ type: 'direct', memberIds: [speaker.id], runtimeEventsV2: [activity] });
    const promptFor = async (text: string) => {
      generateResponseMock.mockReset().mockResolvedValueOnce('{"delivery":"send","messages":[{"content":"我在呢。"}]}');
      await generateSpeakerMessage({ chat, speaker, characters: [speaker], messages: [buildUserMessage(text, now)],
        apiConfig: buildProfiles(), voiceCall: medium !== 'text', audioOnlyCall: medium === 'voice',
        onAvatarPerformance: medium === 'text' ? undefined : vi.fn() });
      expect(generateResponseMock).toHaveBeenCalledOnce();
      const [, system, records] = generateResponseMock.mock.calls[0];
      return system + records.at(-1).content;
    };
    const open = await promptFor('我还挺喜欢老歌重新编的。');
    expect(open).toContain(directConversationInitiative);
    // Voice and video receive their own scene via directUserReplyFlow.
    expect(open.includes('改成三拍子')).toBe(medium === 'text');
    const quiet = await promptFor('陪我安静一会儿。');
    expect(quiet).not.toContain(directConversationInitiative);
    expect(quiet).not.toContain('改成三拍子');
    if (medium === 'text') {
      chat.runtimeEventsV2 = [{ ...activity, visibility: 'role_private' }];
      expect(await promptFor('我还挺喜欢老歌重新编的。')).not.toContain('改成三拍子');
      chat.runtimeEventsV2 = [{ ...activity, createdAt: now - 2 * 86_400_000 }];
      expect(await promptFor('我还挺喜欢老歌重新编的。')).not.toContain('改成三拍子');
    }
  });

  it('keeps the casual listening choice next to the final contract without cutting an invited question', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({ content: '那天你最喜欢哪一张？' }));
    const speaker = buildCharacter('friend', '小茶');
    const message = await generateSpeakerMessage({
      chat: buildChat({ type: 'direct', memberIds: ['friend'] }),
      speaker, characters: [speaker], messages: [buildUserMessage('来问我一个拍照的问题。', 1)],
      apiConfig: buildProfiles(),
    });
    const [,system,records] = generateResponseMock.mock.calls[0];
    const prompt = system + records.at(-1).content;
    expect(records.at(-1).content).toContain('不预设后续');
    expect(prompt.match(/对方邀请你提问/g)).toHaveLength(1);
    expect(prompt).not.toContain('随口聊你的反应');
    expect(prompt.indexOf('对方邀请你提问')).toBeGreaterThan(prompt.indexOf('## Output Contract'));
    expect(message.content).toContain('那天你最喜欢哪一张？');
    expect(generateResponseMock).toHaveBeenCalledTimes(1);
  });

  it('lets short task-like questions use natural depth instead of one-sentence bias', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '合同违约责任不能只看有没有违约，还要看合同约定、损失证明、因果关系和可预见性；如果是格式条款，还要额外看提示说明义务是否履行。',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const lawyer = buildCharacter('lawyer', '冷淡律师', {
      expertise: ['合同法', '民事诉讼'],
      speakingStyle: '平时话少，但专业问题会把边界讲清楚。',
      speechProfile: { catchphrases: [], fillers: [], tabooPhrases: [], preferredOpeners: [], preferredClosers: [], sentenceLengthBias: 'short', questionBias: 30, sarcasmBias: 10 },
    });

    const message = await generateSpeakerMessage({
      chat: buildChat({ type: 'direct', memberIds: ['lawyer'] }),
      speaker: lawyer,
      characters: [lawyer],
      messages: [
        buildUserMessage('合同违约责任？', 1),
      ],
      generationContext: { promptContext: { additionalConstraints: ['正在接听咨询。'] } },
      apiConfig: buildProfiles(),
    });

    const prompt = String(generateResponseMock.mock.calls[0]?.[1] || '');
    expect(prompt.match(/## Chat protocol/g)).toHaveLength(1);
    expect(prompt.indexOf('## Chat protocol')).toBeLessThan(prompt.indexOf('冷淡律师'));
    expect(prompt.match(/正在接听咨询。/g)).toHaveLength(1);
    expect(prompt).toContain('## Output Contract');
    expect(prompt.indexOf('正在接听咨询。')).toBeGreaterThan(prompt.indexOf('## Output Contract'));
    expect(prompt).toContain('Mode: direct_private');
    expect(prompt).toContain('## Private Turn Priority');
    expect(prompt).toContain('This is a user direct chat');
    expect(prompt).toContain('## Turn Context');
    expect(prompt).not.toContain('Response surface: live chat');
    expect(prompt).toContain('private conversation between this person and the user');
    expect(prompt).toContain('explicit request for help or a deliverable');
    expect(prompt).toContain('Honor explicit requests for detailed work');
    expect(prompt).not.toContain('Usually write one sentence');
    expect(prompt).not.toContain('prefer concise, non-intrusive wording');
    expect(message.content).toContain('合同违约责任');
  });

  it('retries whitespace-only JSON output without feeding the blank draft back as repetitive content', async () => {
    generateResponseMock.mockReset();
    generateResponseMock
      .mockResolvedValueOnce('                                                                                                             ')
      .mockResolvedValueOnce(JSON.stringify({
        content: '我先把这个边界压实一点：合租能不能成立，可能不是看大家多想热闹，而是看公共资源冲突能不能被提前设计出来。',
        deliberationArtifacts: {
          claims: [{ text: '合租成立取决于公共资源冲突能否被提前设计', stance: 'review', reason: '直接提出判断标准', confidence: 0.84 }],
        },
        interactionHints: null,
        socialEventHints: null,
        conflictFocus: null,
      }));
    const analyst = buildCharacter('analyst', '刚毕业的设计师', { expertise: ['UI/UX'] });
    const landlord = buildCharacter('landlord', '房东大姐');

    const message = await generateSpeakerMessage({
      chat: buildChat({
        mode: 'group_discussion',
        sessionKind: { topology: 'group', family: 'analysis', scenarioId: 'opinion-review', surfaceProfile: 'text' },
        memberIds: ['analyst', 'landlord'],
      }),
      speaker: analyst,
      characters: [analyst, landlord],
      messages: [
        buildAiMessage('landlord', '房东大姐', '合租能实现，但不能照着电视剧那么来，得照着生活来。', 1),
      ],
      apiConfig: buildProfiles(),
    });

    const retryPrompt = String(generateResponseMock.mock.calls[1]?.[1] || '');
    expect(generateResponseMock).toHaveBeenCalledTimes(2);
    expect(retryPrompt).toContain('Empty-output retry');
    expect(retryPrompt).toContain('non-empty content string');
    expect(retryPrompt).not.toContain('Your previous draft was too close');
    expect(message.content).toContain('公共资源冲突');
  });

  it('prevents syntax contagion through prompt structure instead of local punctuation blacklists', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '这个问题的关键——不是她发了什么，而是谁替她决定了发什么。',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const analyst = buildCharacter('analyst', '心理学家', { expertise: ['心理学'] });
    const reporter = buildCharacter('reporter', '娱乐记者');
    const observer = buildCharacter('observer', '女权观察家');
    const onLocalInterception = vi.fn();

    const message = await generateSpeakerMessage({
      chat: buildChat({ memberIds: ['analyst', 'reporter', 'observer'] }),
      speaker: analyst,
      characters: [analyst, reporter, observer],
      messages: [
        buildAiMessage('reporter', '娱乐记者', '这话扎心——可它确实把问题摆上桌了。', 1),
        buildAiMessage('observer', '女权观察家', '我不同意——至少不该只看曝光量。', 2),
        buildAiMessage('reporter', '娱乐记者', '那就更微妙了——镜头到底对着谁？', 3),
        buildAiMessage('observer', '女权观察家', '问题就在这里——她的名字一直在后面。', 4),
      ],
      apiConfig: buildProfiles(),
      onLocalInterception,
    });

    const prompt = String(generateResponseMock.mock.calls[0]?.[1] || '');
    const chatMessages = generateResponseMock.mock.calls[0]?.[2] as Array<{ role: string; content: string }>;

    expect(generateResponseMock).toHaveBeenCalledTimes(1);
    expect(onLocalInterception).not.toHaveBeenCalled();
    expect(prompt).not.toContain('## Style Quarantine');
    expect(prompt).toContain('You are this person in this room');
    expect(prompt).not.toContain('Prefer sentence breaks, commas, or plain full stops over em dash');
    expect(prompt).toContain('The recent transcript is provided separately as chat messages');
    expect(prompt).not.toContain('这话扎心');
    expect(prompt).not.toContain('镜头到底对着谁');
    expect(chatMessages.every((item) => item.role === 'user')).toBe(true);
    expect(JSON.parse(chatMessages[0].content.split('\n').slice(1).join('\n'))).toEqual(
      expect.arrayContaining([expect.objectContaining({ speaker: '娱乐记者', content: expect.stringContaining('这话扎心') })]),
    );
    expect(message.content).toBe('这个问题的关键——不是她发了什么，而是谁替她决定了发什么。');
  });

  it('warns the model away from repeated self opening frames without local phrase blacklists', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '赔偿金额可以先从合同约定的定额违约金入手，再让法院按传播范围、过错程度和工资水平去调减。',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const lawyer = buildCharacter('lawyer', '专业律师', { expertise: ['合同法', '劳动争议'] });
    const onLocalInterception = vi.fn();

    const message = await generateSpeakerMessage({
      chat: buildChat({ memberIds: ['lawyer'] }),
      speaker: lawyer,
      characters: [lawyer],
      messages: [
        buildUserMessage('这种景区 NPC 保密违约金怎么写？', 1),
        buildAiMessage('lawyer', '专业律师', '你这个问题问到了实务中的痛点。景区要证明实际损失，确实不能靠模糊数据。', 2),
        buildUserMessage('点赞少是不是就很轻微？', 3),
        buildAiMessage('lawyer', '专业律师', '你这个问题问到了实务中的另一个关键点。点赞数量低不等于行为轻微。', 4),
        buildUserMessage('那赔偿金额怎么确定？', 5),
        buildAiMessage('lawyer', '专业律师', '你这个问题问到了实务中的核心困境。没有明确实际损失时，违约金需要看约定是否合理。', 6),
        buildUserMessage('如果法院要调低，景区要准备什么材料？', 7),
      ],
      apiConfig: buildProfiles(),
      onLocalInterception,
    });

    const prompt = String(generateResponseMock.mock.calls[0]?.[1] || '');

    expect(generateResponseMock).toHaveBeenCalledTimes(1);
    expect(onLocalInterception).not.toHaveBeenCalled();
    expect(prompt).toContain('## Turn Context');
    expect(prompt).toContain('This is an ongoing chat');
    expect(prompt).not.toContain('## Turn Length Variety');
    expect(prompt).not.toContain('你这个问题问到了实务中的痛点');
    expect(prompt).not.toContain('你这个问题问到了实务中的另一个关键点');
    expect(prompt).not.toContain('你这个问题问到了实务中的核心困境');
    expect(message.content).toBe('赔偿金额可以先从合同约定的定额违约金入手，再让法院按传播范围、过错程度和工资水平去调减。');
  });

  it('builds a focused situational contract for same-speaker unresolved pressure', () => {
    const laoli = buildCharacter('laoli', '老李');
    const prompt = __chatEngineTestUtils.buildFocusedSituationalJobContract([
      buildUserMessage('等一下，瑟瑟刚说她可能加班，这件事别跳过去，先确认她到底还能不能去。', 1),
      buildAiMessage('laoli', '老李', '行，那就先定这个。瑟瑟，加班的事到底有没有定数？', 2),
    ], laoli, { kind: 'chat', allowMarkdown: false, preserveParagraphs: false, roleFit: 'ordinary', basis: [] });

    expect(prompt).toContain('## Focused Situational Job Contract');
    expect(prompt).toContain('The previous visible speaker was also this speaker');
    expect(prompt).toContain('Preserve the current unresolved need');
    expect(prompt).toContain('Do not switch to a fresh logistical action');
    expect(prompt).toContain('1 recent own visible line');
    expect(prompt).not.toContain('瑟瑟，加班的事到底有没有定数');
  });

  it('warns selected non-target speakers to hand off when the user names someone else', () => {
    const zhou = buildCharacter('zhou', '周策');
    const prompt = __chatEngineTestUtils.buildFocusedSituationalJobContract([
      buildAiMessage('zhou', '周策', '这个方案不用讨论太久，今天先定第一版。', 1),
      buildUserMessage('安安，你怎么看？我想听你的意见。', 2),
    ], zhou, { kind: 'chat', allowMarkdown: false, preserveParagraphs: false, roleFit: 'ordinary', basis: [] });

    expect(prompt).toContain('appears to name someone else');
    expect(prompt).toContain('use a short clean handoff');
    expect(prompt).toContain('do not hijack');
  });

  it('keeps intentional repeat contexts available for chants and fixed answers', () => {
    const awan = buildCharacter('awan', '阿晚');
    const prompt = __chatEngineTestUtils.buildFocusedSituationalJobContract([
      buildUserMessage('我数三二一，大家一起说“出发！”', 1),
      buildAiMessage('sese', '瑟瑟', '出发！', 2),
    ], awan, { kind: 'chat', allowMarkdown: false, preserveParagraphs: false, roleFit: 'ordinary', basis: [] });

    expect(prompt).toContain('deliberate repeat, quote, chant, fixed answer, or call-and-response');
    expect(prompt).toContain('a concise intentional repeat is valid');
  });

  it('builds a natural chat surface contract for long-form and action drift', () => {
    const prompt = __chatEngineTestUtils.buildNaturalChatSurfaceContract([
      buildAiMessage('kangxi', '康熙帝', longStorySection('朕若得闲，'), 1),
      buildAiMessage('peter', '彼得大帝', longStorySection('落灰的东西就是废物。'), 2),
      buildAiMessage('napoleon', '拿破仑', longStorySection('彼得，'), 3),
    ], { kind: 'chat', allowMarkdown: false, preserveParagraphs: false, roleFit: 'ordinary', basis: [] }, true);

    expect(prompt).toContain('## Natural Chat Surface Contract');
    expect(prompt).toContain('Never mention a turn, round, speaker order, selection, prompt');
    expect(prompt).toContain('not an essay, speech, report, script page, or narrator prose');
    expect(prompt).toContain('Recent room replies are getting long');
    expect(prompt).toContain('use at most one brief beat');
    expect(prompt).toContain('Never use an action + speech + action + speech wrapper');
  });

  it('warns only when recent group chat overuses visible name-address openers', () => {
    const surface = { kind: 'chat' as const, allowMarkdown: false, preserveParagraphs: false, roleFit: 'ordinary' as const, basis: [] };
    const repeated = __chatEngineTestUtils.buildNaturalChatSurfaceContract([
      buildAiMessage('tea', '数据茶娘', '小铁，你今晚这单子接得也太顺了。', 1),
      buildAiMessage('bot', '机械跑堂小铁', '茶娘，别把账都算我头上。', 2),
      buildAiMessage('doc', '赛博茶博士', '小铁，杯底那点残汤可藏不住。', 3),
      buildAiMessage('tea', '数据茶娘', '博士，壶出几次汤你都数得这么清。', 4),
    ], surface, false);

    expect(repeated).toContain('overusing visible name-addressing at the start');
    expect(repeated).toContain('Do not open this turn with a participant name unless it is needed');

    const varied = __chatEngineTestUtils.buildNaturalChatSurfaceContract([
      buildAiMessage('tea', '数据茶娘', '这壶今晚倒成证物了是吧。', 1),
      buildAiMessage('bot', '机械跑堂小铁', '别把我账本也扯进去。', 2),
      buildAiMessage('doc', '赛博茶博士', '茶还喝不喝了？', 3),
    ], surface, false);

    expect(varied).not.toContain('overusing visible name-addressing');
  });

  it('keeps natural chat surface contract out of non-chat surfaces', () => {
    const prompt = __chatEngineTestUtils.buildNaturalChatSurfaceContract([
      buildUserMessage('写一篇完整说明', 1),
    ], { kind: 'longform', allowMarkdown: true, preserveParagraphs: true, roleFit: 'capable', basis: [] }, true);

    expect(prompt).toBe('');
  });

  it('allows intentional repeated tone or format when the model marks intentionalRepeat', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '你这个问题问到了“没法举证但又不能零处罚”的缝里，我就顺着这个缝说。',
      intentionalRepeat: true,
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const lawyer = buildCharacter('lawyer', '专业律师', { expertise: ['合同法'] });
    const onLocalInterception = vi.fn();

    const message = await generateSpeakerMessage({
      chat: buildChat({ memberIds: ['lawyer'] }),
      speaker: lawyer,
      characters: [lawyer],
      messages: [
        buildAiMessage('lawyer', '专业律师', '你这个问题问到了实务中的痛点。景区要证明实际损失很难。', 1),
        buildUserMessage('那如果视频几乎没人看呢？', 2),
      ],
      apiConfig: buildProfiles(),
      onLocalInterception,
    });

    expect(generateResponseMock).toHaveBeenCalledTimes(1);
    expect(onLocalInterception).not.toHaveBeenCalled();
    expect(message.metadata?.runtimeDecision?.intentionalRepeat).toBe(true);
    expect(message.metadata?.runtimeDecision?.responseSurface?.kind).toBe('chat');
  });

  it.each([
    { caller: '我想说说今天的事。', flag: true, audioOnlyCall: true, expected: true },
    { caller: '我想说说今天的事。', flag: true, audioOnlyCall: false, expected: true },
    { caller: '我想说说今天的事。', flag: 'true', audioOnlyCall: true, expected: false },
    { caller: '还记得上次在哪儿吗？', flag: true, audioOnlyCall: true, expected: false },
    { caller: '请再说一遍。', flag: true, audioOnlyCall: false, expected: false },
    { caller: '能看看你那边吗？', flag: true, audioOnlyCall: false, expected: false, scene: '排练室' },
  ])('routes only explicit call reactions for $caller (voice $audioOnlyCall, $flag)', async ({ caller, flag, audioOnlyCall, expected, scene }) => {
    const speaker = buildCharacter('actor', '余夏');
    const draft = '嗯，你慢慢讲。';
    generateResponseMock.mockReset().mockResolvedValue(JSON.stringify({
      delivery: 'send', messages: [{ content: draft }], reactionOnly: flag, avatarPerformance: { scene },
    }));
    const prepareCallVoice = vi.fn();
    const reviewAvatarSpeech = vi.fn(async () => {
      expect(prepareCallVoice).toHaveBeenCalledTimes(expected ? 1 : 0);
      return undefined;
    });
    const reply = await generateSpeakerMessage({ chat: buildChat({ type: 'direct', memberIds: [speaker.id] }),
      speaker, characters: [speaker], messages: [buildUserMessage(caller, 2)], apiConfig: buildProfiles(),
      prepareCallVoice, audioOnlyCall, onAvatarPerformance: vi.fn(), reviewAvatarSpeech });
    expect(reviewAvatarSpeech).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ draft, reactionOnly: expected }));
    expect(reply.content).toBe(draft);
    expect(reply.metadata).not.toHaveProperty('reactionOnly');
  });

  it.each(['我想说说今天的事。', '还记得上次在哪儿吗？'])('prepares ordinary speech privately before the gesture arrives for %s', async caller => {
    useSettingsStore.setState({ developerMode: true });
    const callTimingKey = 'timed-' + caller.length;
    startTiming(callTimingKey, 'fixture-call', 'video');
    const actor = buildCharacter('actor', '余夏');
    const draft = '我在听，你慢慢说。';
    const prepareCallVoice = vi.fn();
    const onChunk = vi.fn();
    const onAvatarPerformance = vi.fn();
    const reviewAvatarSpeech = vi.fn().mockResolvedValue(undefined);
    generateResponseMock.mockReset().mockImplementation(async (_api, _prompt, _messages, stream: (raw: string) => void) => {
      const raw = JSON.stringify({ messages: [{ content: draft }], reactionOnly: true,
        avatarPerformance: { voiceStyle: '轻声', voiceDelivery: null, action: '点头' }, delivery: 'send' });
      stream(raw.slice(0, raw.indexOf('"action"')));
      expect(prepareCallVoice).toHaveBeenCalledTimes(caller.startsWith('我想') ? 1 : 0);
      expect(onChunk).not.toHaveBeenCalled();
      expect(onAvatarPerformance).not.toHaveBeenCalled();
      stream(raw);
      return raw;
    });
    const reply = await generateSpeakerMessage({ chat: buildChat({ type: 'direct', memberIds: [actor.id] }),
      speaker: actor, characters: [actor], messages: [buildUserMessage(caller, 2)], apiConfig: buildProfiles(),
      callTimingKey, prepareCallVoice, onChunk, onAvatarPerformance, reviewAvatarSpeech });
    expect(callTimings(undefined, callTimingKey)[0]).toMatchObject({
      attempts: 1, at: { model: expect.any(Number), token: expect.any(Number), generated: expect.any(Number),
        review: expect.any(Number), reviewed: expect.any(Number) },
    });
    expect(prepareCallVoice).toHaveBeenCalledTimes(caller.startsWith('我想') ? 1 : 0);
    expect(onChunk).not.toHaveBeenCalled();
    expect(reviewAvatarSpeech.mock.calls[0][0].actionDelivery).toEqual({ tone: '轻声', timing: 'speaking' });
    expect(onAvatarPerformance).toHaveBeenCalledWith(expect.objectContaining({ action: '点头' }));
    expect(reply.content).toBe(draft);
  });

  it.each(['chat', 'voice', 'video'])('passes the same bounded resource evidence to %s replies', async mode => {
    const speaker = buildCharacter('actor', '余夏');
    const content = '星河大桥在哪里集合？';
    const documents = await import('./conversationResources');
    const lookup = vi.spyOn(documents, 'conversationDocuments').mockResolvedValue('星河大桥行程第4页，东门九点集合');
    const { IDBFactory } = await import('fake-indexeddb');
    vi.stubGlobal('indexedDB', new IDBFactory());
    try {
      generateResponseMock.mockReset().mockResolvedValue(JSON.stringify({
        delivery: 'send', messages: [{ content: '在东门呀。' }], reactionOnly: true,
      }));
      await generateSpeakerMessage({ chat: buildChat({ type: 'direct', memberIds: [speaker.id] }), speaker,
        characters: [speaker], messages: [buildUserMessage(content, Date.now())], apiConfig: buildProfiles(),
        ...(mode === 'chat' ? {} : { voiceCall: true, audioOnlyCall: mode === 'voice',
          reviewAvatarSpeech: vi.fn().mockResolvedValue(undefined), onAvatarPerformance: vi.fn() }) });
      expect(lookup).toHaveBeenCalledOnce();
      expect(generateResponseMock.mock.calls[0][1]).toContain('东门九点集合');
    } finally {
      lookup.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it.each([true, false])('generates and reviews one reply for a finalized call transcript (audio %s)', async audioOnlyCall => {
    const speaker = buildCharacter('actor', '余夏');
    const params = { chat: buildChat({ type: 'direct' as const, memberIds: [speaker.id] }), speaker,
      characters: [speaker], messages: [buildUserMessage('我想说说今天的事。', Date.now())], apiConfig: buildProfiles(),
      voiceCall: true, audioOnlyCall };
    const text = '我在听，你慢慢说。';
    const raw = JSON.stringify({ messages: [{ content: text }], reactionOnly: true,
      avatarPerformance: { voiceStyle: null, voiceDelivery: null }, delivery: 'send' });
    generateResponseMock.mockReset().mockResolvedValue(raw);
    const reviewAvatarSpeech = vi.fn().mockResolvedValue(undefined);
    const result = await generateSpeakerMessage({ ...params, reviewAvatarSpeech, onAvatarPerformance: vi.fn() });
    expect(generateResponseMock.mock.calls[0][1]).toContain('reactionOnly');
    expect(result.content).toBe(text);
    expect(reviewAvatarSpeech).toHaveBeenCalledOnce();
    expect(generateResponseMock).toHaveBeenCalledOnce();
  });

  it('replaces an ungrounded call draft before releasing its text or applying its proposed action', async () => {
    generateResponseMock.mockReset();
    const draft = '工具已经收完了，进来看看吧。';
    generateResponseMock.mockResolvedValue(JSON.stringify({
      delivery: 'send', messages: [{ content: draft }],
      avatarPerformance: { action: '放下刚收好的工具', scene: '约好的礼服机位', referenceKind: 'appearance',
        voiceStyle: '语调平缓，稍显拘谨',
        asset: 2, visualEffect: { shape: 'glow', tone: 'warm' } },
      activityUpdate: { title: '收工具', kind: 'activity', status: 'completed', evidenceText: draft },
    }));
    const actor = buildCharacter('actor', '余夏');
    const onChunk = vi.fn();
    const onAvatarPerformance = vi.fn();
    const revision = '我正在收工具，你进来看看吧。';
    const reviewAvatarSpeech = vi.fn().mockResolvedValue({ line: revision });
    const message = await generateSpeakerMessage({
      chat: buildChat({ type: 'direct', memberIds: [actor.id] }),
      speaker: actor,
      characters: [actor],
      messages: [buildUserMessage('我到了，你那边怎么样？', 2)],
      apiConfig: buildProfiles(),
      onChunk,
      onAvatarPerformance,
      reviewAvatarSpeech,
    });
    expect(reviewAvatarSpeech.mock.calls[0]?.[0].draft).toBe(draft);
    expect(generateResponseMock.mock.calls[0]?.[3]).toBeTypeOf("function");
    expect(onChunk).not.toHaveBeenCalled();
    expect(message.content).toBe(revision);
    expect(message.metadata?.activityUpdate).toBeFalsy();
    expect(onAvatarPerformance).toHaveBeenCalledWith({
      scene: '约好的礼服机位', referenceKind: 'appearance', voiceStyle: '语调平缓，稍显拘谨',
    });
  });

  it('drops a rejected call action while preserving the approved reply and voice delivery', async () => {
    generateResponseMock.mockReset();
    const draft = '行啊，收完琴包就桥边见。';
    const action = '看向已经装好琴的盒子';
    generateResponseMock.mockResolvedValue(JSON.stringify({ delivery: 'send', messages: [{ content: draft }],
      avatarPerformance: { action, actionTiming: 'listening', voiceDelivery: { loudness: 'soft' } } }));
    const actor = buildCharacter('actor', '余夏');
    const onAvatarPerformance = vi.fn();
    const reviewAvatarSpeech = vi.fn().mockResolvedValue({ actionAllowed: false });
    const message = await generateSpeakerMessage({ chat: buildChat({ type: 'direct', memberIds: [actor.id] }),
      speaker: actor, characters: [actor], messages: [buildUserMessage('要不要去桥边？', 2)],
      apiConfig: [{
        id: 'call-text', name: 'DeepSeek', type: 'text', provider: 'official-deepseek',
        apiKey: '', baseUrl: '/api/ai', model: 'deepseek-v4-flash', isDefault: true,
      }], onAvatarPerformance, reviewAvatarSpeech });
    expect(generateResponseMock.mock.calls[0]?.[4]).toMatchObject({ responseFormat: 'json' });
    expect(generateResponseMock.mock.calls[0]?.[2]?.at(-1)).toMatchObject({ role: 'user', content: expect.stringContaining('要不要去桥边？') });
    expect(reviewAvatarSpeech.mock.calls[0]?.[0].action).toBe(action);
    expect(message.content).toBe(draft);
    expect(onAvatarPerformance).toHaveBeenCalledWith(expect.objectContaining({ action: undefined, actionTiming: undefined, voiceDelivery: { loudness: 'soft' } }));
  });

  it.each([
    ['汤一放我就过去。', false],
    ['汤一放我就过去。', undefined],
    ['汤已经温好了。', true],
  ])('scopes call activity writes to the separately approved update for %s (%s)', async (draft, permitted) => {
    generateResponseMock.mockReset();
    const activityUpdate = { title: '温番茄汤', kind: 'activity', status: 'completed', evidenceText: draft };
    generateResponseMock.mockResolvedValue(JSON.stringify({ delivery: 'send', messages: [{ content: draft }], reactionOnly: true, activityUpdate }));
    const speaker = buildCharacter('actor', '余夏');
    const reviewAvatarSpeech = vi.fn().mockResolvedValue(permitted === undefined ? undefined : { activityUpdateAllowed: permitted });
    const message = await generateSpeakerMessage({ chat: buildChat({ type: 'direct', memberIds: [speaker.id] }),
      speaker, characters: [speaker], messages: [buildUserMessage('还是去木桥等你吗？', 2)], apiConfig: buildProfiles(), reviewAvatarSpeech });
    expect(reviewAvatarSpeech.mock.calls[0]?.[0]).toMatchObject({ activityUpdate, reactionOnly: false });
    expect(message.content).toBe(draft);
    if (permitted) expect(message.metadata?.activityUpdate).toMatchObject(activityUpdate);
    else expect(message.metadata?.activityUpdate).toBeUndefined();
  });

  it('passes a missing visual intent recovered during call review to the renderer', async () => {
    generateResponseMock.mockResolvedValue(JSON.stringify({ delivery: 'send', messages: [{ content: '我换给你看。' }] }));
    const actor = buildCharacter('actor', '余夏');
    const onAvatarPerformance = vi.fn();
    const visualIntent = { referenceKind: 'garment', scene: '上次夸过的白裙子' };
    await generateSpeakerMessage({ chat: buildChat({ type: 'direct', memberIds: [actor.id] }),
      speaker: actor, characters: [actor], messages: [buildUserMessage('换上次那件吧。', 2)],
      apiConfig: buildProfiles(), onAvatarPerformance, reviewAvatarSpeech: vi.fn().mockResolvedValue({ visualIntent }) });
    expect(onAvatarPerformance).toHaveBeenCalledWith(expect.objectContaining(visualIntent));
  });

  it('forwards the revised call reply with its pending action review and scene requirement', async () => {
    const action = '向镜头点头';
    generateResponseMock.mockResolvedValue(JSON.stringify({ delivery: 'send', messages: [{ content: '收完东西了。' }],
      avatarPerformance: { action, actionRequiresScene: true, scene: '工作间', referenceKind: 'background' } }));
    const actor = buildCharacter('actor', '余夏');
    const onAvatarPerformance = vi.fn();
    const takeReviewedAction = vi.fn().mockReturnValue(true);
    const reviewAvatarSpeech = vi.fn().mockResolvedValue({ line: '还在收拾。', takeReviewedAction });
    const message = await generateSpeakerMessage({ chat: buildChat({ type: 'direct', memberIds: [actor.id] }),
      speaker: actor, characters: [actor], messages: [buildUserMessage('你忙完了吗？', 2)],
      apiConfig: buildProfiles(), onAvatarPerformance, reviewAvatarSpeech });
    expect(message.content).toBe('还在收拾。');
    expect(onAvatarPerformance).toHaveBeenCalledWith(expect.objectContaining({ action, actionRequiresScene: true, scene: '工作间', takeReviewedAction }));
    expect(takeReviewedAction).not.toHaveBeenCalled();
  });

  it('keeps the approved listening gesture for the next caller turn when speech is revised', async () => {
    const gesture = { action: '抬起目光专注地听', actionTiming: 'listening' };
    generateResponseMock.mockResolvedValue(JSON.stringify({ delivery: 'send', messages: [{ content: '跟我说说？' }],
      avatarPerformance: gesture }));
    const actor = buildCharacter('actor', '余夏');
    const onAvatarPerformance = vi.fn();
    const reviewAvatarSpeech = vi.fn().mockResolvedValue({ line: '慢慢讲，我听着。', actionAllowed: true });
    const message = await generateSpeakerMessage({ chat: buildChat({ type: 'direct', memberIds: [actor.id] }),
      speaker: actor, characters: [actor], messages: [buildUserMessage('我想说说今天的事。', 2)],
      apiConfig: buildProfiles(), onAvatarPerformance, reviewAvatarSpeech });
    expect(message.content).toBe('慢慢讲，我听着。');
    expect(reviewAvatarSpeech.mock.calls[0]?.[0].action).toBe(gesture.action);
    expect(onAvatarPerformance).toHaveBeenCalledWith(gesture);
  });

  it('does not locally blacklist borrowed emoji markers once style quarantine is in the prompt', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '我也有点想排队了😂',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const mei = buildCharacter('mei', '美羊羊');
    const hui = buildCharacter('hui', '灰太狼');
    const onLocalInterception = vi.fn();

    const message = await generateSpeakerMessage({
      chat: buildChat(),
      speaker: mei,
      characters: [mei, hui],
      messages: [
        buildAiMessage('hui', '灰太狼', '期待你下手别太狠😂', 1),
        buildAiMessage('mei', '美羊羊', '随便改，改坏了也不心疼😂', 2),
        buildAiMessage('hui', '灰太狼', '那我也排队等内部价😂', 3),
      ],
      apiConfig: buildProfiles(),
      onLocalInterception,
    });

    const prompt = String(generateResponseMock.mock.calls[0]?.[1] || '');

    expect(generateResponseMock).toHaveBeenCalledTimes(1);
    expect(onLocalInterception).not.toHaveBeenCalled();
    expect(prompt).toContain('## Turn Context');
    expect(prompt).toContain('This is an ongoing chat');
    expect(prompt).not.toContain('## Expression Surface Choice');
    expect(message.content).toBe('我也有点想排队了😂');
  });

  it('allows exact repeated answers when the user asks for a poem next line', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '春风又绿江南岸',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const mei = buildCharacter('mei', '美羊羊');
    const hui = buildCharacter('hui', '灰太狼');
    const onLocalInterception = vi.fn();

    const message = await generateSpeakerMessage({
      chat: buildChat(),
      speaker: mei,
      characters: [mei, hui],
      messages: [
        buildAiMessage('hui', '灰太狼', '春风又绿江南岸', 1),
        buildUserMessage('“京口瓜洲一水间”的下一句是什么？', 2),
      ],
      apiConfig: buildProfiles(),
      onLocalInterception,
    });

    expect(generateResponseMock).toHaveBeenCalledTimes(1);
    expect(onLocalInterception).not.toHaveBeenCalled();
    expect(message.content).toBe('春风又绿江南岸');
  });

  it.skip('legacy local media retry is retired; one model reply is committed as returned', async () => {
    generateResponseMock.mockReset();
    generateResponseMock
      .mockResolvedValueOnce(JSON.stringify({
        content: '蕉太狼你这一天天的，满脑子都是香蕉，连灰太狼先生的胡子都不放过啦～',
        interactionHints: null,
        socialEventHints: null,
        conflictFocus: null,
      }))
      .mockResolvedValueOnce(JSON.stringify({
        content: '来啦，我把灰太狼先生的证件照画好了，帽子和胡子都认真画了哦～',
        interactionHints: null,
        socialEventHints: null,
        conflictFocus: null,
      }));
    const mei = buildCharacter('mei', '美羊羊', {
      visualIdentity: { description: '粉白色小羊，温柔爱画画', styleHint: '柔和童话插画' },
    });
    const hui = buildCharacter('hui', '灰太狼', {
      background: '灰太狼，经典狼族角色，戴黄色补丁帽，脸部有胡须和自信表情。',
      visualIdentity: { description: '灰色狼，黄色补丁帽，两撇胡子，表情夸张' },
    });
    const jiao = buildCharacter('jiao', '蕉太狼');
    const chunks: string[] = [];

    const message = await generateSpeakerMessage({
      chat: buildChat({ memberIds: ['mei', 'hui', 'jiao'] }),
      speaker: mei,
      characters: [mei, hui, jiao],
      messages: [
        {
          id: 'old-banter',
          chatId: 'chat-1',
          type: 'ai',
          senderId: 'jiao',
          senderName: '蕉太狼',
          content: '暖羊羊姐姐这接梗能力，比我那根变异香蕉还顺滑～',
          emotion: 0,
          timestamp: 10,
          isDeleted: false,
        },
        {
          id: 'guide',
          chatId: 'chat-1',
          type: 'user',
          senderId: 'user',
          senderName: '我',
          content: '美羊羊发个灰太狼证件照的图片',
          emotion: 0,
          timestamp: 20,
          isDeleted: false,
        },
      ],
      apiConfig: buildProfiles(),
      directorIntent: buildMediaDirectorIntent(),
      onChunk: (content) => chunks.push(content),
    });

    expect(generateResponseMock).toHaveBeenCalledTimes(2);
    expect(String(generateResponseMock.mock.calls[1]?.[1] || '')).toContain('Guidance retry');
    expect(chunks).toEqual(['来啦，我把灰太狼先生的证件照画好了，帽子和胡子都认真画了哦～']);
    expect(message.content).toContain('灰太狼');
    expect(message.content).toContain('证件照');
    expect(message.content).not.toContain('蕉太狼你这一天天的');
    expect(message.metadata?.attachments?.[0]).toMatchObject({
      kind: 'image',
      status: 'queued',
      referenceCharacterIds: ['hui'],
    });
    expect(message.metadata?.runtimeDecision?.guidanceExecution).toMatchObject({
      status: 'accepted_after_retry',
      validated: true,
      retryCount: 1,
      rejectedDraftCount: 1,
      rejectedReasons: ['missing_requested_image'],
      finalReason: 'matched',
      forcedMediaQueued: true,
    });
  });

  it.skip('legacy local media capability prompt is retired; the model receives capabilities in the output contract', async () => {
    generateResponseMock.mockReset();
    generateResponseMock
      .mockResolvedValueOnce(JSON.stringify({
        content: '来啦，我把灰太狼先生的证件照画好了，帽子和胡子都认真画了哦～',
        interactionHints: null,
        socialEventHints: null,
        conflictFocus: null,
      }))
      .mockResolvedValueOnce(JSON.stringify({
        content: '我现在没有图片模型，发不了真正的证件照图片，只能先把构图想法说给你听。',
        interactionHints: null,
        socialEventHints: null,
        conflictFocus: null,
      }));
    const mei = buildCharacter('mei', '美羊羊');
    const hui = buildCharacter('hui', '灰太狼');
    const textOnlyProfiles = buildProfiles().filter((profile) => profile.type !== 'image');

    const message = await generateSpeakerMessage({
      chat: buildChat(),
      speaker: mei,
      characters: [mei, hui],
      messages: [{
        id: 'guide',
        chatId: 'chat-1',
        type: 'god',
        senderId: 'user',
        senderName: '开发者',
        content: '美羊羊发个灰太狼证件照的图片',
        emotion: 0,
        timestamp: 10,
        isDeleted: false,
      }],
      apiConfig: textOnlyProfiles,
      directorIntent: buildMediaDirectorIntent(),
    });

    expect(generateResponseMock).toHaveBeenCalledTimes(2);
    expect(String(generateResponseMock.mock.calls[1]?.[1] || '')).toContain('Do not pretend an image was sent');
    expect(message.content).toContain('发不了');
    expect(message.metadata?.attachments).toEqual([]);
    expect(message.metadata?.generationDecision).toBeUndefined();
    expect(message.metadata?.runtimeDecision?.guidanceExecution).toMatchObject({
      status: 'accepted_after_retry',
      validated: true,
      retryCount: 1,
      rejectedDraftCount: 1,
      rejectedReasons: ['missing_requested_image'],
      finalReason: 'matched',
    });
  });

  it('treats direct user messages as companionship context instead of topic guidance', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '我记得你明天面试会紧张。先别急，我们一点点把最难的部分拆开。',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const mei = buildCharacter('mei', '美羊羊', {
      memory: {
        shortTermSummary: '',
        longTerm: [],
        secrets: [],
        obsessions: [],
        tabooTopics: [],
        userMemories: ['用户说过明天面试会紧张。'],
      },
    });
    const directChat = buildChat({
      type: 'direct',
      memberIds: ['mei'],
      relationshipLedger: [{
        pairKey: 'mei->user',
        actorId: 'mei',
        targetId: 'user',
        current: { warmth: 18, trust: 12, competence: 4, threat: 0 },
        trend: 'up',
        recentEvents: [],
        lastUpdatedAt: 100,
      }],
    });

    const message = await generateSpeakerMessage({
      chat: directChat,
      speaker: mei,
      characters: [mei],
      messages: [buildUserMessage('明天面试有点紧张。', 200)],
      apiConfig: buildProfiles(),
    });

    expect(message.metadata?.runtimeDecision?.directorIntent?.userGuidance).toBeFalsy();
    expect(message.metadata?.runtimeDecision?.guidanceExecution).toBeUndefined();
    expect(message.metadata?.runtimeDecision?.companionshipContext).toMatchObject({
      currentAddress: '你',
    });
    expect(message.metadata?.runtimeDecision?.companionshipContext?.pendingCareTopics.join(' / ')).toContain('明天面试');
    expect(String(generateResponseMock.mock.calls[0]?.[1] || '')).toContain('## Companionship Context');
    expect(String(generateResponseMock.mock.calls[0]?.[1] || '')).toContain('Mode: direct_private');
    expect(String(generateResponseMock.mock.calls[0]?.[1] || '')).toContain('## Private Turn Priority');
    expect(String(generateResponseMock.mock.calls[0]?.[1] || '')).toContain('the exchange determines what it means');
    expect(String(generateResponseMock.mock.calls[0]?.[1] || '')).not.toContain('complete that job first');
    expect(String(generateResponseMock.mock.calls[0]?.[1] || '')).not.toContain('make a real relationship move');
    expect(String(generateResponseMock.mock.calls[0]?.[1] || '')).toContain('明天面试');
    expect(String(generateResponseMock.mock.calls[0]?.[1] || '')).toContain('Recorded emotional lead:');
    expect(String(generateResponseMock.mock.calls[0]?.[1] || '')).not.toContain('Current impulse:');
  });

  it('uses private prompt arbitration for AI private threads', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '这事我不想在群里说。你刚才那句其实把我架住了，我需要先确认你是不是也这么看。',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const a = buildCharacter('a', '甲');
    const b = buildCharacter('b', '乙');

    await generateSpeakerMessage({
      chat: buildChat({ type: 'ai_direct', memberIds: ['a', 'b'] }),
      speaker: a,
      characters: [a, b],
      messages: [
        buildAiMessage('b', '乙', '刚才群里那句话，你是不是故意没接？', 1),
      ],
      apiConfig: buildProfiles(),
    });

    const prompt = String(generateResponseMock.mock.calls[0]?.[1] || '');
    expect(prompt).toContain('Mode: direct_private');
    expect(prompt).toContain('## Private Turn Priority');
    expect(prompt).toContain('This is a private chat between these two characters');
    expect(prompt).toContain('the exchange determines what it means');
    expect(prompt).toContain('When the user requests a deliverable');
    expect(prompt).not.toContain('complete that job first');
    expect(prompt).not.toContain('make a real relationship move');
    expect(prompt).not.toContain('Mode: general_group');
    expect(prompt).toContain('Recorded emotional lead:');
    expect(prompt).not.toContain('Current impulse:');
  });

  it('does not retry plain topic shifts as persistent guidance tasks', async () => {
    generateResponseMock.mockReset();
    generateResponseMock
      .mockResolvedValueOnce(JSON.stringify({
        content: '蕉太狼你又把香蕉扯到胡子上了，这话题也太滑了吧～',
        interactionHints: null,
        socialEventHints: null,
        conflictFocus: null,
      }))
      .mockResolvedValueOnce(JSON.stringify({
        content: '狼抓羊这事不能只说“应该”，至少得先分清生存本能和伤害别人是不是一回事吧？',
        interactionHints: null,
        socialEventHints: null,
        conflictFocus: null,
      }));
    const man = buildCharacter('man', '慢羊羊', { expertise: ['伦理', '狼抓羊', '自然法则'] });
    const jiao = buildCharacter('jiao', '蕉太狼', { expertise: ['香蕉'] });
    const now = Date.now();

    const message = await generateSpeakerMessage({
      chat: buildChat({ memberIds: ['man', 'jiao'] }),
      speaker: man,
      characters: [man, jiao],
      messages: [
        {
          id: 'old',
          chatId: 'chat-1',
          type: 'ai',
          senderId: 'jiao',
          senderName: '蕉太狼',
          content: '香蕉证件照也不是不行。',
          emotion: 0,
          timestamp: now - 2000,
          isDeleted: false,
        },
        {
          id: 'guide',
          chatId: 'chat-1',
          type: 'user',
          senderId: 'user',
          senderName: '我',
          content: '新话题：狼抓羊有过错吗？狼应该抓羊吗？',
          emotion: 0,
          timestamp: now - 1000,
          isDeleted: false,
        },
      ],
      apiConfig: buildProfiles(),
    });

    expect(generateResponseMock).toHaveBeenCalledTimes(1);
    expect(message.content).not.toContain('狼抓羊有没有过错得');
    expect(message.metadata?.runtimeDecision?.directorIntent?.userGuidance).toBeFalsy();
    expect(message.metadata?.runtimeDecision?.guidanceExecution).toBeUndefined();
  });

  it('does not retry plain question topic shifts through keyword validation', async () => {
    generateResponseMock.mockReset();
    generateResponseMock
      .mockResolvedValueOnce(JSON.stringify({
        content: '狼抓羊证件照也挺好玩，灰太狼肯定想把羊画进去吧～',
        interactionHints: null,
        socialEventHints: null,
        conflictFocus: null,
      }))
      .mockResolvedValueOnce(JSON.stringify({
        content: '狼抓羊有没有过错得分开看：生存本能是一回事，故意伤害羊又是另一回事。',
        interactionHints: null,
        socialEventHints: null,
        conflictFocus: null,
      }));
    const man = buildCharacter('man', '慢羊羊', { expertise: ['伦理', '狼抓羊', '自然法则'] });
    const now = Date.now();

    const message = await generateSpeakerMessage({
      chat: buildChat({ memberIds: ['man'] }),
      speaker: man,
      characters: [man],
      messages: [
        {
          id: 'guide',
          chatId: 'chat-1',
          type: 'god',
          senderId: 'user',
          senderName: '开发者',
          content: '新话题：狼抓羊有过错吗？狼应该抓羊吗？',
          emotion: 0,
          timestamp: now - 1000,
          isDeleted: false,
        },
      ],
      apiConfig: buildProfiles(),
    });

    expect(generateResponseMock).toHaveBeenCalledTimes(1);
    expect(message.content).toBe('狼抓羊证件照也挺好玩，灰太狼肯定想把羊画进去吧～');
    expect(message.metadata?.runtimeDecision?.directorIntent?.userGuidance).toBeFalsy();
    expect(message.metadata?.runtimeDecision?.guidanceExecution).toBeUndefined();
  });

  it.skip('legacy local media guidance recovery is retired', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '来啦来啦，灰太狼先生的证件照我画好了～',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const mei = buildCharacter('mei', '美羊羊');
    const hui = buildCharacter('hui', '灰太狼', {
      visualIdentity: { description: '灰色狼，黄色补丁帽，两撇胡子' },
    });
    const lan = buildCharacter('lan', '懒羊羊');
    const now = Date.now();

    const message = await generateSpeakerMessage({
      chat: buildChat({ memberIds: ['mei', 'hui', 'lan'] }),
      speaker: mei,
      characters: [mei, hui, lan],
      messages: [
        {
          id: 'guide',
          chatId: 'chat-1',
          type: 'god',
          senderId: 'user',
          senderName: '开发者',
          content: '美羊羊发个灰太狼证件照的图片',
          emotion: 0,
          timestamp: now - 2000,
          isDeleted: false,
        },
        {
          id: 'slipped',
          chatId: 'chat-1',
          type: 'ai',
          senderId: 'hui',
          senderName: '灰太狼',
          content: '我看看你画得够不够帅，别把我胡子画歪了！',
          emotion: 0,
          timestamp: now - 1000,
          isDeleted: false,
        },
      ],
      apiConfig: buildProfiles(),
    });

    expect(message.senderId).toBe('mei');
    expect(message.metadata?.runtimeDecision?.directorIntent?.userGuidance).toMatchObject({
      kind: 'media_request',
      actorIds: ['mei'],
      mediaRequest: { subjectActorIds: ['hui'] },
    });
    expect(message.metadata?.attachments?.[0]).toMatchObject({
      kind: 'image',
      status: 'queued',
      referenceCharacterIds: ['hui'],
    });
  });

  it.skip('legacy local media speaker lock is retired', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '来啦，我把灰太狼先生画成最帅证件照～',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const mei = buildCharacter('mei', '美羊羊', {
      visualIdentity: { description: '粉白色小羊，温柔爱画画', styleHint: '柔和童话插画' },
    });
    const hui = buildCharacter('hui', '灰太狼', {
      background: '灰太狼，戴黄色补丁帽，脸部有胡须。',
      visualIdentity: { description: '灰色狼，黄色补丁帽，两撇胡子' },
    });
    const lan = buildCharacter('lan', '懒羊羊');
    const completed: unknown[] = [];
    const selected: string[] = [];
    const now = Date.now();

    await runOneRound(
      buildChat({ memberIds: ['mei', 'hui', 'lan'] }),
      [mei, hui, lan],
      [
        {
          id: 'guide',
          chatId: 'chat-1',
          type: 'god',
          senderId: 'user',
          senderName: '开发者',
          content: '美羊羊发个灰太狼证件照的图片',
          emotion: 0,
          timestamp: now - 2000,
          isDeleted: false,
        },
        {
          id: 'non-target',
          chatId: 'chat-1',
          type: 'ai',
          senderId: 'hui',
          senderName: '灰太狼',
          content: '我看看你画得够不够帅，别把我胡子画歪了！',
          emotion: 0,
          timestamp: now - 1000,
          isDeleted: false,
        },
      ],
      buildProfiles(),
      {
        onSpeakerSelected: (characterId) => selected.push(characterId),
        onMessageChunk: () => undefined,
        onMessageComplete: (message) => { completed.push(message); },
        onError: (error) => { throw error; },
      },
      undefined,
      undefined,
      {},
    );

    expect(selected[0]).toBe('mei');
    expect(completed[0]).toMatchObject({ senderId: 'mei' });
    expect((completed[0] as { metadata?: { attachments?: unknown[] } }).metadata?.attachments).toHaveLength(1);
  });

  it('locks model-assessed direct writing guidance to the intended speaker without local name matching', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '如果让我写，我会先把AI当成一面镜子：它照出的不是人类会不会被替代，而是我们愿不愿意重新分配创造力。',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const susu = buildCharacter('susu', '穿搭博主苏苏');
    const luxun = buildCharacter('luxun', '鲁智深');
    const xiao = buildCharacter('xiao', '潇潇');
    const completed: unknown[] = [];
    const selected: string[] = [];
    const now = Date.now();
    const guidance: NonNullable<DirectorIntent['userGuidance']> = {
      kind: 'direct_reply', rawText: '苏苏你写一篇这个话题的800字作文',
      actorIds: ['susu'], mentionedActorIds: ['susu'], focusText: '写一篇这个话题的800字作文',
      beatType: 'answer', pressure: 0.94, maxTurns: 1, minTargetTurns: 1,
      reason: '模型判断用户把写作任务明确交给苏苏。',
    };

    await runOneRound(
      buildChat({
        memberIds: ['susu', 'luxun', 'xiao'],
        runtimeEventsV2: [buildGuidanceIntervention(guidance, now - 1000)],
      }),
      [susu, luxun, xiao],
      [{
        id: 'guide',
        chatId: 'chat-1',
        type: 'god',
        senderId: 'user',
        senderName: '开发者',
        content: '苏苏你写一篇这个话题的800字作文',
        emotion: 0,
        timestamp: now - 1000,
        isDeleted: false,
      }],
      buildProfiles(),
      {
        onSpeakerSelected: (characterId) => selected.push(characterId),
        onMessageChunk: () => undefined,
        onMessageComplete: (message) => { completed.push(message); },
        onError: (error) => { throw error; },
      },
      undefined,
      undefined,
      {},
    );

    expect(selected[0]).toBe('susu');
    expect(completed[0]).toMatchObject({ senderId: 'susu' });
    expect((completed[0] as { metadata?: { runtimeDecision?: { directorIntent?: { userGuidance?: { actorIds?: string[] } } } } }).metadata?.runtimeDecision?.directorIntent?.userGuidance?.actorIds).toEqual(['susu']);
  });

  it.each([true, false])('does not turn a broad constraint into a speaker lock (pending reply: %s)', async (hasPendingReply) => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '我没打算把这件事当成拍漏了。',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const members = [buildCharacter('wen', '闻溪'), buildCharacter('tang', '许棠'), buildCharacter('cheng', '程野')];
    const now = Date.now();
    const completed: Message[] = [];
    const quiet = vi.fn();
    const guidance: NonNullable<DirectorIntent['userGuidance']> = {
      kind: 'topic_shift', rawText: '合照里怎么只有闻溪和程野，许棠去哪了？这件事别当成拍漏了就算了。',
      actorIds: [], mentionedActorIds: ['wen', 'tang', 'cheng'], hardConstraintActorIds: ['tang'],
      suppressedActorIds: [], deferredActorIds: [], hasHardConstraints: true,
      focusText: '不能把许棠缺席简单当成拍漏', beatType: 'challenge', pressure: 0.86,
      maxTurns: 5, reason: '模型判断这是需要全群继续遵守的边界，但没有指定下一位发言者。',
    };
    await runOneRound(
      buildChat({
        memberIds: ['user', ...members.map((member) => member.id)],
        runtimeEventsV2: [buildGuidanceIntervention(guidance, now - 75_000)],
      }),
      members,
      [
        buildUserMessage('合照里怎么只有闻溪和程野，许棠去哪了？这件事别当成拍漏了就算了。', now - 75_000),
        buildAiMessage('cheng', '程野', '她去拿蛋糕了。', now - 60_000),
        buildAiMessage('tang', '许棠', '没事，你们那张挺好看的。', now - 45_000),
        {
          ...buildAiMessage('wen', '闻溪', '许棠，你是不是生气了。', now - 30_000),
          addressedTargetIds: hasPendingReply ? ['tang'] : null,
          primaryAddressedTargetId: hasPendingReply ? 'tang' : null,
        },
      ],
      buildProfiles(),
      {
        onSpeakerSelected: () => undefined,
        onMessageChunk: () => undefined,
        onMessageComplete: (message) => { completed.push(message as Message); },
        onQuiet: quiet,
        onError: (error) => { throw error; },
      },
    );
    if (hasPendingReply) {
      expect(quiet).not.toHaveBeenCalled();
      expect(completed).toHaveLength(1);
      expect(completed[0].senderId).toBe('tang');
      expect(completed[0].metadata?.runtimeDecision?.speakerSelection?.policy?.source).not.toBe('user_guidance_lock');
      expect(completed[0].metadata?.runtimeDecision?.directorIntent?.userGuidance?.hasHardConstraints).toBe(true);
    } else {
      expect(quiet).toHaveBeenCalledOnce();
      expect(completed).toHaveLength(0);
      expect(generateResponseMock).not.toHaveBeenCalled();
    }
  });

  it.skip('legacy local media speaker lock is retired', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const mei = buildCharacter('mei', '美羊羊');
    const hui = buildCharacter('hui', '灰太狼');
    const lan = buildCharacter('lan', '懒羊羊');
    const completed: unknown[] = [];
    const selected: string[] = [];
    const errors: Error[] = [];
    const now = Date.now();

    await runOneRound(
      buildChat({ memberIds: ['mei', 'hui', 'lan'] }),
      [mei, hui, lan],
      [
        {
          id: 'guide',
          chatId: 'chat-1',
          type: 'god',
          senderId: 'user',
          senderName: '开发者',
          content: '美羊羊发个灰太狼证件照的图片',
          emotion: 0,
          timestamp: now - 2000,
          isDeleted: false,
        },
        {
          id: 'non-target',
          chatId: 'chat-1',
          type: 'ai',
          senderId: 'hui',
          senderName: '灰太狼',
          content: '我看看你画得够不够帅，别把我胡子画歪了！',
          emotion: 0,
          timestamp: now - 1000,
          isDeleted: false,
        },
      ],
      buildProfiles(),
      {
        onSpeakerSelected: (characterId) => selected.push(characterId),
        onMessageChunk: () => undefined,
        onMessageComplete: (message) => { completed.push(message); },
        onError: (error) => { errors.push(error); },
      },
      undefined,
      undefined,
      {},
    );

    expect(selected).toEqual(['mei']);
    expect(completed).toHaveLength(0);
    expect(errors[0]?.message).toContain('美羊羊');
    expect(generateResponseMock).toHaveBeenCalledTimes(3);
  });

  it('keeps corrective suppression after target floor has enough room without forcing a monologue', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '我先帮安安把话留住，周策这轮别急着接管。',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const anan = buildCharacter('anan', '安安');
    const zhou = buildCharacter('zhou', '周策', {
      personality: { openness: 50, extroversion: 95, agreeableness: 50, neuroticism: 50, humor: 50, creativity: 50, assertiveness: 95, empathy: 50 },
      behavior: { proactivity: 95, aggressiveness: 50, humorIntensity: 50, empathyLevel: 50, summarizing: 50, offTopic: 50 },
    });
    const mei = buildCharacter('mei', '梅青');
    const selected: string[] = [];
    const completed: unknown[] = [];
    const now = Date.now();
    const guidance: NonNullable<DirectorIntent['userGuidance']> = {
      kind: 'direct_reply', rawText: '我刚才是想听安安说，不是让周策替她做决定。',
      actorIds: ['anan'], mentionedActorIds: ['anan', 'zhou'], suppressedActorIds: ['zhou'], deferredActorIds: [],
      focusText: '让安安自己说完', beatType: 'answer', pressure: 0.92,
      maxTurns: 3, minTargetTurns: 2, reason: '模型判断用户正在纠正抢话并把发言权还给安安。',
    };

    await runOneRound(
      buildChat({
        memberIds: ['anan', 'zhou', 'mei'],
        runtimeEventsV2: [buildGuidanceIntervention(guidance, now - 3000)],
      }),
      [anan, zhou, mei],
      [
        {
          id: 'guide',
          chatId: 'chat-1',
          type: 'user',
          senderId: 'user',
          senderName: '我',
          content: '我刚才是想听安安说，不是让周策替她做决定。',
          emotion: 0,
          timestamp: now - 3000,
          isDeleted: false,
        },
        {
          id: 'answer-1',
          chatId: 'chat-1',
          type: 'ai',
          senderId: 'anan',
          senderName: '安安',
          content: '我先说一部分，访谈里用户主要卡在承诺没有兑现。',
          emotion: 0,
          timestamp: now - 2000,
          isDeleted: false,
        },
        {
          id: 'answer-2',
          chatId: 'chat-1',
          type: 'ai',
          senderId: 'anan',
          senderName: '安安',
          content: '还有一点是客服跟进太慢，他们不是不需要产品，是不再信任我们。',
          emotion: 0,
          timestamp: now - 1000,
          isDeleted: false,
        },
      ],
      buildProfiles(),
      {
        onSpeakerSelected: (characterId) => selected.push(characterId),
        onMessageChunk: () => undefined,
        onMessageComplete: (message) => { completed.push(message); },
        onError: (error) => { throw error; },
      },
      undefined,
      undefined,
      {},
    );

    expect(selected).toHaveLength(1);
    expect(selected[0]).not.toBe('zhou');
    expect(completed[0]).toMatchObject({ senderId: selected[0] });
  });

  it('generates a group round without recursive surface resolution for open chat', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '我先接一句。',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const mei = buildCharacter('mei', '美羊羊');
    const hui = buildCharacter('hui', '灰太狼');
    const completed: unknown[] = [];
    const errors: Error[] = [];

    await runOneRound(
      buildChat({ memberIds: ['mei', 'hui'] }),
      [mei, hui],
      [buildUserMessage('你们继续聊。', 1)],
      buildProfiles(),
      {
        onSpeakerSelected: () => undefined,
        onMessageChunk: () => undefined,
        onMessageComplete: (message) => { completed.push(message); },
        onError: (error) => { errors.push(error); },
      },
      undefined,
      undefined,
      {},
    );

    expect(errors).toHaveLength(0);
    expect(completed).toHaveLength(1);
    expect((completed[0] as { content: string }).content).toBe('我先接一句。');
  });

  it('gives ordinary conversation one expression owner instead of stacked task menus', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '我突然想起一件小事。',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const mei = buildCharacter('mei', '美羊羊');
    const hui = buildCharacter('hui', '灰太狼');

    await generateSpeakerMessage({
      chat: buildChat({ memberIds: ['mei', 'hui'] }),
      speaker: mei,
      characters: [mei, hui],
      messages: [buildAiMessage('hui', '灰太狼', '昨晚那件事我还没想明白。', 1)],
      apiConfig: buildProfiles(),
    });

    const prompt = String(generateResponseMock.mock.calls[0]?.[1] || '');
    expect(prompt).toContain('## Turn Context');
    expect(prompt).not.toContain('## Conversation Move Guidance');
    expect(prompt).not.toContain('## Expression Surface Choice');
    expect(prompt).not.toContain('## Turn Length Variety');
    expect(prompt).not.toContain('## Turn Format Variety');
    expect(prompt).not.toContain('## Turn Plan');
    expect(prompt).not.toContain('## Runtime Role Constraint');
    expect(prompt).not.toContain('## Focused Situational Job Contract');
  });

  it('waits quietly without generating and resumes after a new user turn', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({ content: '我在。', interactionHints: null }));
    const characters = [buildCharacter('a', '甲'), buildCharacter('b', '乙')];
    const chat = buildChat({ memberIds: ['a', 'b'] });
    const messages = [buildAiMessage('a', '甲', '记录已经放好了。', Date.now() - 30_000)];
    const callbacks = {
      onSpeakerSelected: vi.fn(), onMessageChunk: vi.fn(), onMessageComplete: vi.fn(),
      onQuiet: vi.fn(), onIdle: vi.fn(), onError: vi.fn(),
    };
    for (let tick = 0; tick < 2; tick += 1) {
      await runOneRound(chat, characters, messages, buildProfiles(), callbacks, undefined, undefined, {});
    }
    expect(callbacks.onQuiet).toHaveBeenCalledTimes(2);
    expect(callbacks.onIdle).not.toHaveBeenCalled();
    expect(callbacks.onError).not.toHaveBeenCalled();
    expect(callbacks.onSpeakerSelected).not.toHaveBeenCalled();
    expect(callbacks.onMessageComplete).not.toHaveBeenCalled();
    expect(generateResponseMock).not.toHaveBeenCalled();

    await runOneRound(chat, characters, [...messages, buildUserMessage('乙，说说你的看法。', Date.now())],
      buildProfiles(), callbacks, undefined, undefined, {});
    expect(callbacks.onMessageComplete).toHaveBeenCalledTimes(1);
    expect(callbacks.onQuiet).toHaveBeenCalledTimes(2);
    expect(callbacks.onError).not.toHaveBeenCalled();
  });

  it.each(['free', 'roleplay'] as const)('keeps expression ownership in the actual %s request', async (style) => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({ messages: [{ content: '二哥，刀先借俺使使。' }, { content: '大哥那边俺自己去说。' }] }));
    const mei = buildCharacter('mei', '美羊羊');
    const hui = buildCharacter('hui', '灰太狼');
    const result = await generateSpeakerMessage({
      chat: buildChat({ style, showRoleActions: false, memberIds: ['mei', 'hui'] }),
      speaker: mei, characters: [mei, hui],
      messages: [buildAiMessage('hui', '灰太狼', '这事我来办。', 1)], apiConfig: buildProfiles(),
    });
    const prompt = String(generateResponseMock.mock.calls[0]?.[1] || '');
    expect(prompt).toContain('## Turn Context');
    expect(prompt).not.toContain('## Natural Chat Rhythm');
    expect(prompt).toContain('This is an ongoing chat; speak in character');
    expect(prompt).not.toContain('without first reviewing someone else\'s contribution');
    expect(prompt).toContain('Write what this person actually wants to say in this exchange, then report only effects');
    expect(prompt).not.toContain('Appraise the exchange as this person, then write');
    expect(prompt).not.toContain('add one condition, cost, or limit that changes the next response');
    expect(prompt).not.toContain('Forbidden semantic overlap:');
    expect(prompt).not.toContain('## Conversation Move Guidance');
    expect(prompt).toContain('write spoken words only, without parenthesized actions');
    expect(prompt).not.toContain('natural, warm, and easy to join');
    expect(prompt).not.toContain('Drive the scene through');
    if (style === 'free') {
      expect(prompt).toContain('Low pressure does not require warmth, agreement or reassurance');
      expect(prompt).toContain('no agreement, reassurance or invitation to continue is required');
    } else {
      expect(prompt).toContain('each turn need not advance the plot');
      expect(prompt).toContain('do not require progress or resolution in each turn');
    }
    expect(result.content).toBe('二哥，刀先借俺使使。');
    expect(result.messageParts?.map((part) => part.content)).toEqual(['二哥，刀先借俺使使。', '大哥那边俺自己去说。']);
  });

  it('idles group auto scheduling when fewer than two participants can speak', async () => {
    generateResponseMock.mockReset();
    const mei = buildCharacter('mei', '美羊羊');
    const completed: unknown[] = [];
    const idleReasons: string[] = [];

    await runOneRound(
      buildChat({ memberIds: ['mei'] }),
      [mei],
      [buildUserMessage('你们继续聊。', 1)],
      buildProfiles(),
      {
        onSpeakerSelected: () => undefined,
        onMessageChunk: () => undefined,
        onMessageComplete: (message) => { completed.push(message); },
        onIdle: (reason) => idleReasons.push(reason),
        onError: (error) => { throw error; },
      },
      undefined,
      undefined,
      {},
    );

    expect(generateResponseMock).not.toHaveBeenCalled();
    expect(completed).toHaveLength(0);
    expect(idleReasons[0]).toContain('群里已无多人在线');
  });

  it('allows one AI member to reply when the user is also a group participant', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '我还在，先接你的问题。',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const mei = buildCharacter('mei', '美羊羊');
    const completed: unknown[] = [];
    const selected: string[] = [];

    await runOneRound(
      buildChat({ memberIds: ['user', 'mei'] }),
      [mei],
      [buildUserMessage('你还在吗？', 1)],
      buildProfiles(),
      {
        onSpeakerSelected: (characterId) => selected.push(characterId),
        onMessageChunk: () => undefined,
        onMessageComplete: (message) => { completed.push(message); },
        onError: (error) => { throw error; },
      },
      undefined,
      undefined,
      {},
    );

    expect(selected).toEqual(['mei']);
    expect(completed[0]).toMatchObject({ senderId: 'mei', content: '我还在，先接你的问题。' });
  });

  it('allows a single tutor in the learning progress session', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '先从今天的目标开始。',
      studyUpdate: { phase: 'mapping', knowledgeObservations: [] },
    }));
    const tutor = buildCharacter('tutor', '导师');
    const completed: unknown[] = [];
    const idleReasons: string[] = [];
    await runOneRound(
      buildChat({ memberIds: ['tutor'], sessionKind: { topology: 'group', family: 'study', scenarioId: 'learning-progress', surfaceProfile: 'hybrid' } }),
      [tutor],
      [buildUserMessage('我们开始学习。', 1)],
      buildProfiles(),
      { onSpeakerSelected: () => undefined, onMessageChunk: () => undefined, onMessageComplete: (message) => { completed.push(message); }, onIdle: (reason) => idleReasons.push(reason), onError: (error) => { throw error; } },
      undefined,
      undefined,
      {},
    );
    expect(idleReasons).toHaveLength(0);
    expect(completed).toHaveLength(1);
  });

  it('passes known study knowledge IDs to the model even with an engine prompt context', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '你已经能区分这两种时态了，再试一句。',
      studyUpdate: { phase: 'learning', knowledgeObservations: [{
        knowledgeItemId: 'knowledge:past-present', title: '过去时与现在完成时',
        status: 'practicing', evidenceSummary: '学习者改正了昨天见面的句子。', confidence: 0.8,
      }] },
    }));
    const tutor = buildCharacter('tutor', '导师');
    await runOneRound(
      buildChat({
        memberIds: ['user', 'tutor'],
        sessionKind: { topology: 'group', family: 'study', scenarioId: 'learning-progress', surfaceProfile: 'hybrid' },
        scenarioState: { phase: 'learning', learning: {
          goal: '英语时态', knowledgeItems: [{ id: 'knowledge:past-present', title: '过去时与现在完成时', status: 'practicing', evidenceCount: 1 }],
        } },
      }),
      [tutor],
      [buildUserMessage('I saw him yesterday，这次对吗？', 1)],
      buildProfiles(),
      { onSpeakerSelected: () => undefined, onMessageChunk: () => undefined, onMessageComplete: () => undefined, onError: (error) => { throw error; } },
      undefined,
      undefined,
      {},
    );
    expect(String(generateResponseMock.mock.calls[0]?.[1] || '')).toContain('knowledge:past-present | 过去时与现在完成时');
    expect(generateResponseMock.mock.calls[0][1]).toContain('只从本课已有证据');
    expect(generateResponseMock.mock.calls[0][1]).not.toContain('memoryLookup');
  });

  it('does not select away or deleted members for group scheduling', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '我来继续。',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const now = Date.now();
    const mei = buildCharacter('mei', '美羊羊', {
      presence: { status: 'away', activity: '睡觉', updatedAt: now, unavailableUntil: now + 60_000 },
    });
    const hui = buildCharacter('hui', '灰太狼', { deletedAt: now });
    const lan = buildCharacter('lan', '懒羊羊');
    const selected: string[] = [];

    await runOneRound(
      buildChat({ memberIds: ['user', 'mei', 'hui', 'lan'] }),
      [mei, hui, lan],
      [buildUserMessage('谁还在？', 1)],
      buildProfiles(),
      {
        onSpeakerSelected: (characterId) => selected.push(characterId),
        onMessageChunk: () => undefined,
        onMessageComplete: () => undefined,
        onError: (error) => { throw error; },
      },
      undefined,
      undefined,
      {},
    );

    expect(selected).toEqual(['lan']);
  });

  it('maps hybrid surface sessions without recursive surface resolution', async () => {
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({
      content: '先列一下关键疑点。',
      interactionHints: null,
      socialEventHints: null,
      conflictFocus: null,
    }));
    const analyst = buildCharacter('analyst', '心理学家', { expertise: ['心理学'] });
    const ethicist = buildCharacter('ethicist', '财富伦理师', { expertise: ['伦理'] });
    const completed: unknown[] = [];
    const errors: Error[] = [];

    await runOneRound(
      buildChat({ mode: 'werewolf', memberIds: ['analyst', 'ethicist'] }),
      [analyst, ethicist],
      [buildUserMessage('先说一下你们的判断。', 1)],
      buildProfiles(),
      {
        onSpeakerSelected: () => undefined,
        onMessageChunk: () => undefined,
        onMessageComplete: (message) => { completed.push(message); },
        onError: (error) => { errors.push(error); },
      },
      undefined,
      undefined,
      {},
    );

    expect(errors).toHaveLength(0);
    expect(completed).toHaveLength(1);
    expect((completed[0] as { content: string }).content).toBe('先列一下关键疑点。');
  });

  it('stores compact runtime decision metadata without requiring media generation', () => {
    const metadata = __chatEngineTestUtils.buildMessageMetadata({
      decision: null,
      capabilities: { image: false, audio: false },
      content: '我来接一下这个话题。',
      runtimeDecision: {
        directorIntent: {
          source: 'conflict',
          beatType: 'challenge',
          targetLineId: 'conflict-1',
          targetActorIds: ['a', 'b'],
          pressure: 0.8,
          reason: '冲突线正在升温',
        },
        narrativeLines: [{
          id: 'conflict-1',
          type: 'conflict',
          title: '当前矛盾',
          salience: 0.9,
          tension: 0.8,
          status: 'escalating',
          participantIds: ['a', 'b'],
        }],
        speakerScore: { actorId: 'a', finalScore: 1.2, reasons: ['conflict'] },
      },
    });

    expect(metadata?.attachments).toEqual([]);
    expect(metadata?.generationDecision).toBeUndefined();
    expect(metadata?.runtimeDecision?.directorIntent?.targetLineId).toBe('conflict-1');
    expect(metadata?.runtimeDecision?.speakerScore).toMatchObject({ actorId: 'a', finalScore: 1.2 });
  });

  it('stores explicit user guidance inside runtime decision metadata', () => {
    const runtimeDecision = __chatEngineTestUtils.buildRuntimeDecisionMetadata({
      directorIntent: {
        source: 'user_message',
        beatType: 'answer',
        targetActorIds: ['mei'],
        pressure: 0.98,
        reason: '用户指定角色发送或创作图片。',
        userGuidance: {
          kind: 'media_request',
          rawText: '美羊羊发个灰太狼证件照的图片',
          actorIds: ['mei'],
          mentionedActorIds: ['mei', 'hui'],
          focusText: '美羊羊发个灰太狼证件照的图片',
          beatType: 'answer',
          pressure: 0.98,
          maxTurns: 1,
          reason: '用户指定角色发送或创作图片。',
          mediaRequest: {
            kind: 'image',
            subjectActorIds: ['hui'],
            subjectText: '灰太狼',
            actionText: '发个灰太狼证件照的图片',
          },
        },
      },
      memoryTrace: {
        injectedIds: [],
        recalledArchives: [],
        targetActorId: 'hui',
        targetActorName: '灰太狼',
        targetReason: '来自人工发图请求的图片对象',
      },
    });

    expect(runtimeDecision?.directorIntent?.userGuidance).toMatchObject({
      kind: 'media_request',
      actorIds: ['mei'],
      mediaRequest: {
        kind: 'image',
        subjectActorIds: ['hui'],
      },
    });
    expect(runtimeDecision?.memoryContext).toMatchObject({
      targetActorId: 'hui',
      targetActorName: '灰太狼',
      targetReason: '来自人工发图请求的图片对象',
    });
  });

  it('stores world influence rule traces in runtime decision metadata', () => {
    const runtimeDecision = __chatEngineTestUtils.buildRuntimeDecisionMetadata({
      worldInfluence: {
        attentionScore: 0.82,
        attentionRestraint: 0.41,
        activeRuleIds: ['comfort_first', 'urgent_calendar_first'],
        activeRuleTexts: ['Before expanding into analysis...', 'You have an upcoming schedule within 6 hours...'],
      },
    });
    expect(runtimeDecision?.worldInfluence).toMatchObject({
      attentionScore: 0.82,
      attentionRestraint: 0.41,
      activeRuleIds: ['comfort_first', 'urgent_calendar_first'],
    });
    expect(runtimeDecision?.worldInfluence?.activeRuleTexts?.length).toBe(2);
  });

  it('stores compact character mind trace in runtime decision metadata', () => {
    const runtimeDecision = __chatEngineTestUtils.buildRuntimeDecisionMetadata({
      characterMindTrace: {
        visibility: 'public',
        visibleMemoryRecall: 'natural',
        memorySource: 'assembly_candidates',
        targetActorId: 'hui',
        targetActorName: '灰太狼',
        omittedPrivateContinuity: true,
        omittedRawRoomLines: true,
        coreLineCount: 6,
        selectedSelfMemoryCount: 8,
        renderedSelfMemoryCount: 4,
        roomLineCount: 4,
        recallCueCount: 2,
        hasUserContinuity: true,
        hasRelationshipContinuity: true,
        hasSharedHistory: false,
        hasWorldContext: true,
      },
    });

    expect(runtimeDecision?.characterMind).toMatchObject({
      visibility: 'public',
      memorySource: 'assembly_candidates',
      targetActorName: '灰太狼',
      coreLineCount: 6,
      selectedSelfMemoryCount: 8,
      renderedSelfMemoryCount: 4,
      omittedPrivateContinuity: true,
    });
    expect(JSON.stringify(runtimeDecision?.characterMind)).not.toContain('## Character Mind Projection');
  });

  it('adds a larger typing delay for repair and withdrawal pressure', () => {
    const slow = __chatEngineTestUtils.resolveInnerLifeTypingDelayMs({
      actorId: 'a',
      impulse: 'repair',
      tone: 'vulnerable',
      reason: '想找补',
      pressure: 0.75,
      evidence: [],
      state: {
        mood: { pleasure: -10, arousal: 50, dominance: 40 },
        energy: 42,
        attention: 50,
        loneliness: 10,
        repression: 72,
        shame: 70,
        envy: 0,
        trustInRoom: 52,
        ignoredStreak: 0,
      },
      expressionPlan: {
        tone: 'vulnerable',
        length: 'short',
        messageCount: 1,
        typoLevel: 0,
        delayMs: 1700,
        allowWithdraw: true,
      },
    }, { speed: 1 } as never);
    const fast = __chatEngineTestUtils.resolveInnerLifeTypingDelayMs({
      actorId: 'a',
      impulse: 'answer',
      tone: 'casual',
      reason: '被点名',
      pressure: 0.5,
      evidence: [],
      state: {
        mood: { pleasure: 0, arousal: 20, dominance: 50 },
        energy: 70,
        attention: 70,
        loneliness: 0,
        repression: 10,
        shame: 10,
        envy: 0,
        trustInRoom: 60,
        ignoredStreak: 0,
      },
      expressionPlan: {
        tone: 'casual',
        length: 'short',
        messageCount: 1,
        typoLevel: 0,
        delayMs: 800,
        allowWithdraw: false,
      },
    }, { speed: 2 } as never);

    expect(slow).toBeGreaterThan(fast);
    expect(slow).toBeLessThanOrEqual(2600);
  });

  it('skips ordinary inner-life typing delay for story-reader generation', () => {
    expect(__chatEngineTestUtils.shouldApplyInnerLifeTypingDelay({
      sessionKind: { topology: 'group', family: 'conversation', scenarioId: 'story-reader', surfaceProfile: 'hybrid' },
    } as never)).toBe(false);

    expect(__chatEngineTestUtils.shouldApplyInnerLifeTypingDelay({
      sessionKind: { topology: 'group', family: 'conversation', scenarioId: 'open-chat', surfaceProfile: 'text' },
    } as never)).toBe(true);
  });

  it('starts generation without a chat typing delay during a voice call', () => {
    const chat = buildChat({ type: 'direct' });
    expect(__chatEngineTestUtils.shouldApplyInnerLifeTypingDelay(chat, true)).toBe(false);
    expect(__chatEngineTestUtils.shouldApplyInnerLifeTypingDelay(chat)).toBe(true);
  });
});

describe('model-directed history lookup', () => {
  it('rechecks cross-room evidence for avatar speech after a withdrawal', async () => {
    const { useChatStore } = await import('../stores/useChatStore');
    const { useMessageStore } = await import('../stores/useMessageStore');
    const { useAuthStore } = await import('../stores/useAuthStore');
    const chat = buildChat({ type: 'direct', memberIds: ['mei'] });
    const earlier = buildChat({ id: 'earlier', memberIds: ['mei', 'hui'] });
    const actor = buildCharacter('mei', '小梅');
    const saved = [useChatStore.getState(), useMessageStore.getState(), useAuthStore.getState()] as const;
    try {
      useAuthStore.setState({ authMode: 'local' });
      useChatStore.setState({ chats: [chat, earlier] });
      useMessageStore.setState({ messages: [
        { ...buildUserMessage('在青松亭等了一早上。', 10), chatId: earlier.id, metadata: { memoryAudience: ['user', 'mei', 'hui'] } },
        { ...buildUserMessage('只给别人看的话', 20), chatId: earlier.id, metadata: { memoryAudience: ['user', 'hui'] } },
      ] });
      generateResponseMock.mockReset().mockResolvedValueOnce('{"memoryLookup":{"terms":["青松亭"]}}')
        .mockResolvedValueOnce('{"delivery":"send","reactionOnly":true,"messages":[{"content":"青松亭那次，你等了一早上。"}]}');
      let read: (() => string[]) | undefined;
      const performance = vi.fn();
      await generateSpeakerMessage({ chat, speaker: actor, characters: [actor], voiceCall: true, onAvatarPerformance: performance,
        reviewAvatarSpeech: async ({ recalled, reactionOnly }) => {
          read = recalled;
          expect(reactionOnly).toBe(false);
          return undefined;
        },
        messages: [buildUserMessage('那时候我等了好久。', 100)], apiConfig: buildProfiles() });
      expect(performance).toHaveBeenCalledOnce();
      expect(read?.().join('')).toContain('来电者说：在青松亭等了一早上');
      expect(read?.().join('')).not.toContain('只给别人看的话');
      useMessageStore.setState({ messages: useMessageStore.getState().messages.map(m => ({ ...m, isDeleted: true })) });
      expect(read?.()).toEqual([]);
    } finally {
      useChatStore.setState(saved[0]); useMessageStore.setState(saved[1]); useAuthStore.setState(saved[2]);
    }
  });

  it('allows silence on a voluntary direct opening', async () => {
    const actor = buildCharacter('mei', '小梅');
    generateResponseMock.mockReset().mockResolvedValueOnce('{"delivery":"no_send","messages":[]}');
    const reply = await generateSpeakerMessage({ chat: buildChat({ type: 'direct', memberIds: ['mei'] }), speaker: actor,
      characters: [actor], messages: [buildUserMessage('今天去学陶艺。', 100)], apiConfig: buildProfiles(),
      opening: { instruction: '可以关心陶艺课' }, allowNoSend: true });
    expect(reply).toMatchObject({ delivery: 'no_send' });
    expect(generateResponseMock).toHaveBeenCalledOnce();
    expect(generateResponseMock.mock.calls[0][1]).not.toContain('memoryLookup');
  });

  it('keeps lookups internal, follows a lead once and sends only the final answer', async () => {
    const { useChatStore } = await import('../stores/useChatStore');
    const { useMessageStore } = await import('../stores/useMessageStore');
    const { useAuthStore } = await import('../stores/useAuthStore');
    const chat = buildChat({ type: 'direct', memberIds: ['mei'] });
    const earlier = buildChat({ id: 'earlier', memberIds: ['mei', 'hui'] });
    const actor = buildCharacter('mei', '小梅');
    const saved = [useChatStore.getState(), useMessageStore.getState(), useAuthStore.getState()] as const;
    try {
      useAuthStore.setState({ authMode: 'local' });
      useChatStore.setState({ chats: [chat, earlier] });
      useMessageStore.setState({ messages: [
        { ...buildUserMessage('在青松亭等了一早上。', 10), chatId: earlier.id, metadata: { memoryAudience: ['user', 'mei', 'hui'] } },
        { ...buildUserMessage('只给别人看的话', 20), chatId: earlier.id, metadata: { memoryAudience: ['user', 'hui'] } },
      ] });
      generateResponseMock.mockReset().mockResolvedValueOnce('我去翻一下。\n\n{"memoryLookup":{"terms":[]}}')
        .mockResolvedValueOnce('{"memoryLookup":{"terms":["青松亭"]}}')
        .mockResolvedValueOnce('{"delivery":"send","messages":[{"content":"青松亭那次，你等了一早上。"}]}');
      const result = await generateSpeakerMessage({ chat, speaker: actor, characters: [actor],
        messages: [buildUserMessage('到那儿等了好久。', 100)], apiConfig: buildProfiles() });
      expect(generateResponseMock).toHaveBeenCalledTimes(3);
      expect(generateResponseMock.mock.calls[0][1]).toContain('memoryLookup');
      expect(generateResponseMock.mock.calls[1][1]).toContain('在青松亭等了一早上');
      expect(generateResponseMock.mock.calls[2][1]).not.toContain('只给别人看的话');
      expect(result.content).toContain('青松亭');
      expect(result.content).not.toContain('memoryLookup');
    } finally {
      useChatStore.setState(saved[0]); useMessageStore.setState(saved[1]); useAuthStore.setState(saved[2]);
    }
  });
});

it('retains history evidence through a malformed answer retry without re-enabling lookup', async () => {
  const memory = await import('./factualMemory');
  const lookup = vi.spyOn(memory, 'recallHistory').mockResolvedValue('查证后可用的山间经历');
  try {
    generateResponseMock.mockReset().mockResolvedValueOnce('{"memoryLookup":{"terms":["山"]}}')
      .mockResolvedValueOnce('{"delivery":"invalid"}')
      .mockResolvedValueOnce('{"delivery":"send","messages":[{"content":"那回山上雾很大。"}]}');
    const actor = buildCharacter('mei', '小梅');
    const result = await generateSpeakerMessage({ chat: buildChat({ memberIds: ['mei'] }), speaker: actor, characters: [actor],
      messages: [buildUserMessage('那座山啊。', 200)], apiConfig: buildProfiles() });
    expect(result.content).toContain('雾很大');
    expect(lookup).toHaveBeenCalledOnce();
    expect(generateResponseMock.mock.calls[2][1]).toContain('查证后可用的山间经历');
    expect(generateResponseMock.mock.calls[2][1]).not.toContain('memoryLookup');
  } finally {
    lookup.mockRestore();
  }
});

it('retrieves before speaking even when the model would never request a lookup', async () => {
  const memory = await import('./factualMemory');
  const lookup = vi.spyOn(memory, 'recallHistory').mockResolvedValue('用户原话：周五等车');
  try {
    generateResponseMock.mockReset().mockResolvedValueOnce('{"content":"周五等车是你说的。"}');
    const actor = buildCharacter('mei', '小梅');
    await generateSpeakerMessage({ chat: buildChat({ type: 'direct', memberIds: ['mei'] }), speaker: actor, characters: [actor],
      messages: [buildUserMessage('“周五等车”是你说的吧？', 200)], apiConfig: buildProfiles() });
    expect(lookup).toHaveBeenCalledOnce();
    expect(lookup.mock.calls[0][2]).toEqual({ terms: ['周五等车'], from: 0, before: 200 });
    expect(generateResponseMock.mock.calls[0][1]).toContain('用户原话：周五等车');
  } finally { lookup.mockRestore(); }
});

it('can bring up an old shared joke in ordinary speech without a tool request or extra generation', async () => {
  const { useChatStore } = await import('../stores/useChatStore');
  const { useMessageStore } = await import('../stores/useMessageStore');
  const { useAuthStore } = await import('../stores/useAuthStore');
  const saved = [useChatStore.getState(), useMessageStore.getState(), useAuthStore.getState()] as const;
  const chat = buildChat({ type: 'direct', memberIds: ['mei'] });
  const actor = buildCharacter('mei', '小梅');
  try {
    useAuthStore.setState({ authMode: 'local' });
    useChatStore.setState({ chats: [chat, buildChat({ id: 'earlier' })] });
    useMessageStore.setState({ messages: [
      { ...buildUserMessage('蘑菇是瓢虫的伞', 1), chatId: 'earlier', metadata: { memoryAudience: ['user','mei'] } },
      { ...buildUserMessage('蘑菇秘密', 2), chatId: 'earlier', metadata: { memoryAudience: ['user','hui'] } },
    ] });
    generateResponseMock.mockReset().mockResolvedValueOnce('{"content":"瓢虫的伞又长出来啦。"}');
    await generateSpeakerMessage({ chat, speaker: actor, characters: [actor],
      messages: [buildUserMessage('刚看到一堆蘑菇，笑了。', Date.now())], apiConfig: buildProfiles() });
    expect(generateResponseMock).toHaveBeenCalledOnce();
    expect(generateResponseMock.mock.calls[0][1]).toContain('蘑菇是瓢虫的伞');
    expect(generateResponseMock.mock.calls[0][1]).not.toContain('蘑菇秘密');
  } finally {
    useChatStore.setState(saved[0]); useMessageStore.setState(saved[1]); useAuthStore.setState(saved[2]);
  }
});

it('withholds reversed first-mention claims from streaming and corrects them before delivery', async () => {
  const { useChatStore } = await import('../stores/useChatStore');
  const { useMessageStore } = await import('../stores/useMessageStore');
  const { useAuthStore } = await import('../stores/useAuthStore');
  const saved = [useChatStore.getState(), useMessageStore.getState(), useAuthStore.getState()] as const;
  const chat = buildChat({ type: 'direct', memberIds: ['mei'] });
  const actor = buildCharacter('mei', '小梅');
  const onChunk = vi.fn();
  try {
    useAuthStore.setState({ authMode: 'local' });
    useChatStore.setState({ chats: [chat] });
    const metadata = { memoryAudience: ['user', 'mei'] };
    useMessageStore.setState({ messages: [
      { ...buildUserMessage('海报出来了。', 1), metadata },
      { ...buildAiMessage('mei', '小梅', '海报好看吗？', 2), metadata },
    ] });
    generateResponseMock.mockReset().mockResolvedValueOnce('{"content":"是我先提到海报。"}')
      .mockResolvedValueOnce('{"content":"你先说海报出来了。"}');
    const result = await generateSpeakerMessage({ chat, speaker: actor, characters: [actor], onChunk,
      messages: [buildUserMessage('上次谁先提到“海报”？', 100)], apiConfig: buildProfiles() });
    expect(result.content).toBe('你先说海报出来了。');
    expect(generateResponseMock).toHaveBeenCalledTimes(2);
    expect(generateResponseMock.mock.calls[1][1]).toContain('最早出自用户');
    expect(onChunk.mock.calls.flat()).toEqual(['你先说海报出来了。']);
  } finally {
    useChatStore.setState(saved[0]); useMessageStore.setState(saved[1]); useAuthStore.setState(saved[2]);
  }
});

it.each([
  ['换个话题，聊聊青松亭。', '只回应眼前'],
  ['又路过青松亭，不想细说，我想歇一会。', '旧事只用于'],
  ['青松亭的事，能听我说说吗？', '旧事只用于'],
  ['只翻译“青松亭”。', '只回应眼前'],
])('收住主动联想时同时关闭原文、事实和补查入口 %s', async (content, rule) => {
  const memory = await import('./factualMemory');
  const lookup = vi.spyOn(memory, 'recallHistory');
  const facts = vi.spyOn(memory, 'listDetailedFacts');
  try {
    generateResponseMock.mockReset().mockResolvedValueOnce('{"content":"好。"}');
    const actor = buildCharacter('mei', '小梅');
    await generateSpeakerMessage({ chat: buildChat({ type: 'direct', memberIds: ['mei'] }), speaker: actor, characters: [actor],
      messages: [buildUserMessage(content, Date.now())], apiConfig: buildProfiles() });
    expect(generateResponseMock).toHaveBeenCalledOnce();
    expect(generateResponseMock.mock.calls[0][1]).toContain(rule);
    expect(generateResponseMock.mock.calls[0][1]).not.toContain('随口聊你的反应');
    expect(generateResponseMock.mock.calls[0][1]).not.toContain('memoryLookup');
    expect(lookup).not.toHaveBeenCalled();
    expect(facts).not.toHaveBeenCalled();
  } finally {
    lookup.mockRestore();
    facts.mockRestore();
  }
});

it('上一句已有私聊模型识别的压力来源时，熟悉的话也暂不翻旧事', async () => {
  const { createUserProfileMemoryEvent } = await import('./directUserProfileMemory');
  const actor = buildCharacter('mei', '小梅');
  const chat = buildChat({ type: 'direct', memberIds: ['mei'] });
  const previous = buildUserMessage('今天排练又被笑了。', Date.now() - 1000);
  const event = createUserProfileMemoryEvent({ chat, character: actor, message: previous, decisionSource: 'model',
    items: [{ kind: 'pressure_source', text: '排练被嘲笑', confidence: 0.9, evidence: previous.content }], reason: '排练压力' });
  if (!event) throw new Error('缺少压力事件');
  generateResponseMock.mockReset().mockResolvedValueOnce('{"content":"嗯，我听着呢。"}');
  await generateSpeakerMessage({ chat: { ...chat, runtimeEventsV2: [event] }, speaker: actor, characters: [actor],
    messages: [previous, buildUserMessage('青松亭的豆浆。', Date.now())], apiConfig: buildProfiles() });
  expect(generateResponseMock.mock.calls[0][1]).toContain('不笑、不逗、不反问');
  expect(generateResponseMock.mock.calls[0][1]).not.toContain('memoryLookup');
});

it('在聊天中只标记实际问到后续的气泡，并在下一轮收住', async () => {
  const now = Date.now();
  const actor = buildCharacter('mei', '小梅');
  const source = buildUserMessage('明天下午去面试。', now - 86400000);
  const chat = buildChat({ type: 'direct', memberIds: ['mei'], runtimeEventsV2: [{
    id: 'scheduled', kind: 'artifact', conversationId: 'chat-1', summary: '面试', createdAt: source.timestamp,
    evidenceMessageIds: [source.id], payload: { eventType: 'companionship_care_topic', action: 'opened',
      characterId: 'mei', topicId: 'interview', topicText: '面试', urgency: 'medium', dueAt: now - 1000 },
  }] });
  const messages = [source, buildUserMessage('面试回来啦。', now)];
  const options = { chat, speaker: actor, characters: [actor], messages, apiConfig: buildProfiles() };
  generateResponseMock.mockReset().mockResolvedValueOnce(JSON.stringify({
    delivery: 'send', messages: [{ content: '辛苦了。' }, { content: '面试还顺利吗？' }], careFollowUpQuote: '面试还顺利吗？',
  })).mockResolvedValueOnce('{"content":"好，你先歇歇。"}');
  const reply = await generateSpeakerMessage(options);
  expect(generateResponseMock.mock.calls[0][1]).toContain('careFollowUpQuote');
  expect(reply.messageParts?.map(part => part.metadata?.careFollowUp?.asked)).toEqual([null, true]);
  for (const part of reply.messageParts || []) {
    messages.push({ ...buildAiMessage(actor.id, actor.name, part.content, now + 1), metadata: part.metadata });
  }
  messages.push(buildUserMessage('面试那个地方挺远的。', now + 86400000));
  await generateSpeakerMessage(options);
  expect(generateResponseMock.mock.calls[1][1]).not.toContain('careFollowUpQuote');
  expect(generateResponseMock).toHaveBeenCalledTimes(2);
});

it('本轮已有持续关心或上下文过重时不再发起主动联想和事实筛选', async () => {
  const memory = await import('./factualMemory');
  const lookup = vi.spyOn(memory, 'recallHistory');
  const facts = vi.spyOn(memory, 'listDetailedFacts');
  try {
    const actor = buildCharacter('mei', '小梅');
    const now = Date.now();
    const room = buildChat({ type: 'direct', memberIds: ['mei'] });
    const chat = { ...room, runtimeEventsV2: [{
      id: 'plan', conversationId: room.id, kind: 'artifact' as const, summary: '准备考试', createdAt: now - 86400000,
      payload: { eventType: 'companionship_care_topic' as const, characterId: 'mei', topicId: 'exam',
        topicText: '考研模考', action: 'opened' as const, urgency: 'medium' as const, ongoing: true, dueAt: now - 100 },
    }] };
    generateResponseMock.mockReset().mockResolvedValue('{"content":"那边怎么样？"}');
    const options = { speaker: actor, characters: [actor], apiConfig: buildProfiles() };
    await generateSpeakerMessage({ ...options, chat, messages: [buildUserMessage('考研模考回来啦。', now)] });
    expect(generateResponseMock.mock.calls[0][1]).toContain('careFollowUpQuote');
    await generateSpeakerMessage({ ...options, chat: room, messages: [
      ...Array.from({ length: 10 }, (_, i) => buildAiMessage(actor.id, actor.name, '长篇文字'.repeat(350), now - 1000 + i)),
      buildUserMessage('青松亭的豆浆。', now),
    ] });
    expect(lookup).not.toHaveBeenCalled();
    expect(facts).not.toHaveBeenCalled();
  } finally {
    lookup.mockRestore();
    facts.mockRestore();
  }
});

it('keeps the unseen work reminder local to the turn mentioning a work', async () => {
  const actor = buildCharacter('mei', '小梅');
  const chat = buildChat({ type: 'direct', memberIds: ['mei'] });
  const report = buildUserMessage('河边那段录音剪好了。', Date.now() - 1000);
  generateResponseMock.mockReset().mockResolvedValue('{"content":"今天值得高兴。"}');
  for (const messages of [[report], [report, buildUserMessage('跑完五公里啦。', Date.now())]]) {
    await generateSpeakerMessage({ chat, speaker: actor, characters: [actor], messages, apiConfig: buildProfiles() });
  }
  const prompts = generateResponseMock.mock.calls.map(call => String(call[1]));
  expect(prompts[0]).toContain('没实际收到作品');
  expect(prompts[1]).not.toContain('没实际收到作品');
});

it('uses the explicit recall contract only once when the user asks about an outcome', async () => {
  const memory = await import('./factualMemory');
  const lookup = vi.spyOn(memory, 'recallHistory').mockResolvedValue('对方当时说：木船已送到学校。');
  const facts = vi.spyOn(memory, 'listDetailedFacts').mockResolvedValue([]);
  try {
    const actor = buildCharacter('mei', '小梅');
    const chat = buildChat({ type: 'direct', memberIds: ['mei'] });
    generateResponseMock.mockReset().mockResolvedValueOnce('{"content":"木船送到学校啦。"}');
    await generateSpeakerMessage({ chat, speaker: actor, characters: [actor],
      messages: [buildUserMessage('还记得木船后来送到哪里了吗？', Date.now())], apiConfig: buildProfiles() });
    const prompt = String(generateResponseMock.mock.calls[0]?.[1]);
    const first = generateResponseMock.mock.calls[0][2] as Array<{content:string}>;
    expect([prompt,...first.map(m=>m.content)].join('').match(/直接说最后能确认的事/g)).toHaveLength(1);
    expect(prompt).not.toContain('随口聊你的反应');
    expect(lookup).toHaveBeenCalledTimes(1);
    const now = Date.now();
    generateResponseMock.mockResolvedValueOnce('{"content":"木船送到学校啦。"}');
    await generateSpeakerMessage({ chat, speaker: actor, characters: [actor],
      messages: [buildUserMessage('还记得那本画册吗？', now-2), buildAiMessage('mei','小梅','记得，画册放在家里。',now-1),
        buildUserMessage('还记得木船后来送到哪里了吗？', now)], apiConfig: buildProfiles() });
    const records = generateResponseMock.mock.calls[1][2] as Array<{role:string;content:string}>;
    expect(records.some(m => m.role === 'assistant')).toBe(false);
    expect(records[0].content).toContain('小梅');
    expect(records[0].content).toContain('画册放在家里');
    expect(records[0].content).toContain('木船后来送到哪里');
    expect(records.at(-1)?.content).toContain('直接说最后能确认的事');
    expect(generateResponseMock.mock.calls[1][1]).not.toContain('直接说最后能确认的事');
    expect(lookup).toHaveBeenCalledTimes(2);
  } finally {
    lookup.mockRestore();
    facts.mockRestore();
  }
});

it('does not stack casual reaction rules across a memory tool round trip', async () => {
  const memory = await import('./factualMemory');
  const lookup = vi.spyOn(memory, 'recallHistory').mockResolvedValue('对方当时说：我在松林路捡到一只猫，叫豆包。');
  const facts = vi.spyOn(memory, 'listDetailedFacts').mockResolvedValue([]);
  try {
    const actor = buildCharacter('mei', '小梅');
    const chat = buildChat({ type: 'direct', memberIds: ['mei'] });
    generateResponseMock.mockReset().mockResolvedValueOnce('{"memoryLookup":{"terms":["松林路"]}}')
      .mockResolvedValueOnce('{"content":"豆包这名字让我想吃夜宵了。"}');
    await generateSpeakerMessage({ chat, speaker: actor, characters: [actor],
      messages: [buildUserMessage('今天又在松林路等车，路边有只猫。', Date.now())], apiConfig: buildProfiles() });
    const prompts = generateResponseMock.mock.calls.map(call => String(call[1]));
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toContain('豆包');
    for (const [, system, messages] of generateResponseMock.mock.calls) {
      expect(system).not.toContain('随口聊你的反应');
      expect(messages.at(-1).content).toContain('Current turn:');
      expect(JSON.stringify(messages).match(/随口聊你的反应/g)).toHaveLength(1);
    }
    expect(lookup).toHaveBeenCalledTimes(2);
  } finally {
    lookup.mockRestore();
    facts.mockRestore();
  }
});

it('reuses one authorized lookup for equivalent follow-up terms on the same turn', async () => {
  const memory = await import('./factualMemory');
  const lookup = vi.spyOn(memory, 'recallHistory').mockResolvedValue('用户原话：青松亭的那场雨。');
  const facts = vi.spyOn(memory, 'listDetailedFacts').mockResolvedValue([]);
  try {
    const actor = buildCharacter('mei', '小梅');
    generateResponseMock.mockReset().mockResolvedValueOnce('{"memoryLookup":{"terms":["青松亭","等车"]}}')
      .mockResolvedValueOnce('{"memoryLookup":{"terms":["等车","青松亭","等车"]}}')
      .mockResolvedValueOnce('{"content":"青松亭下雨那次呀。"}');
    await generateSpeakerMessage({ chat: buildChat({ type: 'direct', memberIds: ['mei'] }), speaker: actor,
      characters: [actor], messages: [buildUserMessage('那地方啊。', 100)], apiConfig: buildProfiles() });
    expect(lookup).toHaveBeenCalledOnce();
    expect(facts).toHaveBeenCalledOnce();
    const final = generateResponseMock.mock.calls.at(-1)?.[1];
    expect(final.match(/用户原话：青松亭的那场雨/g)).toHaveLength(1);
    expect(final).not.toContain('memoryLookup');
  } finally { lookup.mockRestore(); facts.mockRestore(); }
});

it('retains bounded web evidence on a protocol retry without another search', async () => {
  const { api } = await import('./api');
  const search = vi.spyOn(api, 'searchWeb').mockResolvedValue({ query: '记录测试', providerCode: 'test', pointCost: 0,
    results: Array.from({ length: 40 }, (_, i) => ({ title: '来源' + i, url: 'https://example.test/' + i, snippet: '资料'.repeat(1200) })) });
  try {
    const actor = buildCharacter('mei', '小梅');
    const chat = buildChat({ type: 'direct', memberIds: ['mei'] });
    chat.modeState.assistantCapabilities = { ...chat.modeState.assistantCapabilities, webSearch: true };
    generateResponseMock.mockReset().mockResolvedValueOnce('{"content":"我看一下。","toolRequest":{"type":"web_search","query":"记录测试"}}')
      .mockResolvedValueOnce('{"delivery":"invalid"}').mockResolvedValueOnce('{"content":"查到了。"}');
    await generateSpeakerMessage({ chat, speaker: actor, characters: [actor],
      messages: [buildUserMessage('今天的记录', 105)], apiConfig: buildProfiles() });
    expect(search).toHaveBeenCalledOnce();
    expect(generateResponseMock).toHaveBeenCalledTimes(3);
    const retry = generateResponseMock.mock.calls[2][1];
    expect(retry).toContain('https://example.test/0');
    expect(retry).not.toContain('https://example.test/39');
    expect(retry.match(/## Web Search Result/g)).toHaveLength(1);
  } finally { search.mockRestore(); }
});

it('reviews the full autonomous reply and discards state changes from an invented result', async () => {
  const { useMessageStore } = await import('../stores/useMessageStore');
  const { generateJsonResponse } = await import('./aiClient');
  const saved = useMessageStore.getState();
  const chat = buildChat();
  const actor = buildCharacter('mei', '小梅');
  const peer = buildCharacter('hui', '小慧');
  const characters = [actor, peer];
  const content = '下次想用棉纸试印藏书印。';
  const memoryAudience = ['user', actor.id, peer.id];
  const seed: Message = { id: 'seed', chatId: chat.id, senderId: actor.id, senderName: actor.name,
    content, type: 'ai', timestamp: Date.now() - 3 * 86400000, emotion: 0, isDeleted: false,
    metadata: { memoryAudience, activityUpdate: { title: '刻藏书印', kind: 'activity', status: 'planned', evidenceText: content } } };
  Object.assign(chat, applyPresenceUpdateToTransition({ chat, characters, message: seed, now: seed.timestamp,
    transition: { chatPatch: {}, characterPatches: [], runtimeEvents: [] } }).chatPatch);
  const turn = { ...seed, id: 'question', senderId: peer.id, senderName: peer.name, content: '上次的藏书印后来怎么样了？',
    timestamp: Date.now(), addressedTargetIds: [actor.id], metadata: { memoryAudience } };
  const revision = '我还挺想看看棉纸上那一印。';
  try {
    useMessageStore.setState({ messages: [seed, turn] });
    generateResponseMock.mockReset().mockResolvedValue(JSON.stringify({ delivery: 'send',
      messages: [{ content: '你还记得呀。' }, { content: '我印完了。' }],
      activityUpdate: { title: '刻藏书印', kind: 'activity', status: 'completed', evidenceText: '我印完了。' } }));
    vi.mocked(generateJsonResponse).mockResolvedValueOnce(JSON.stringify({ revision, claims: [] }));
    const stream = vi.fn();
    const reply = await generateSpeakerMessage({ chat, speaker: actor, characters, messages: [turn],
      apiConfig: buildProfiles(), allowNoSend: true, onChunk: stream });
    expect(vi.mocked(generateJsonResponse).mock.lastCall?.[2][0].content).toContain('我印完了');
    expect(stream.mock.calls.flat().join('')).not.toContain('印完了');
    expect(reply).toMatchObject({ content: revision });
    if ('delivery' in reply) throw Error('Expected a revised turn');
    expect(reply.metadata?.activityUpdate).toBeFalsy();
    expect(JSON.stringify(reply.messageParts)).not.toContain('我印完了');
  } finally { useMessageStore.setState(saved, true); }
});

describe('跨场景表达校准', () => {
  it('同一角色的群聊只接收节奏，旧私聊反例不能变成纠正或出现在请求和 trace', async () => {
    const {buildExpressionFeedbackPatch} = await import('./characterExpressionFeedback');
    const speaker = buildCharacter('mei','小梅');
    for (const id of ['a','b']) {
      Object.assign(speaker,buildExpressionFeedbackPatch({character:speaker,kind:'fits_character',
        message:{id,chatId:'private',type:'ai',senderId:speaker.id,senderName:speaker.name,
          content:'只有你知道的青瓷船。',timestamp:1,isDeleted:false,emotion:0}}));
    }
    const first = speaker.layeredMemories![0];
    speaker.layeredMemories!.push({...first,id:'legacy',sourceEventIds:['old'],text:'用户反馈：这次长度合适；反例是“青瓷船”',
      evidenceText:'青瓷船',updatedAt:1});
    generateResponseMock.mockReset();
    generateResponseMock.mockResolvedValue(JSON.stringify({content:'风停了。'}));
    const reply = await generateSpeakerMessage({chat:buildChat(),speaker,characters:[speaker,buildCharacter('hui','小灰')],
      messages:[],apiConfig:buildProfiles()});
    const request = JSON.stringify(generateResponseMock.mock.calls[0].slice(1,3));
    expect(request).toContain('短句留白');
    expect(request).not.toMatch(/青瓷船|has corrected this character/);
    expect(JSON.stringify(reply.metadata?.runtimeDecision)).not.toContain('青瓷船');
  });
});
