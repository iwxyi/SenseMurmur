import { beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeConversation } from '../types/chat';
import { DEFAULT_CHARACTER_BEHAVIOR, DEFAULT_CHARACTER_INTERVENTION, DEFAULT_EMOTIONAL_STATE, type AICharacter } from '../types/character';
import type { Message } from '../types/message';
import { DEFAULT_API_CONFIG } from '../types/settings';
import { useCharacterStore } from '../stores/useCharacterStore';
import { useChatStore } from '../stores/useChatStore';
import { useMessageStore } from '../stores/useMessageStore';
import { generateJsonResponse } from './aiClient';
import type { generateAndCommitAiMessage } from './aiMessageOrchestrator';
import { buildCompanionshipPhaseEventFromDirectUserMessage, resolveCompanionshipPhaseEventFromDirectUserMessage } from './directCompanionshipPhase';
import { buildCompanionshipCareTopicEventsFromDecision } from './directCompanionshipCare';
import { runDirectUserReplyFlow } from './directUserReplyFlow';

vi.mock('./aiClient', () => ({
  generateJsonResponse: vi.fn(),
}));

const directFlowMocks = vi.hoisted(() => ({
  generateAndCommitAiMessage: vi.fn(),
  resolveSessionEngine: vi.fn(),
}));

vi.hoisted(() => {
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
      clear: () => storage.clear(),
    },
    configurable: true,
  });
});

vi.mock('./aiMessageOrchestrator', () => ({
  generateAndCommitAiMessage: directFlowMocks.generateAndCommitAiMessage,
}));

vi.mock('./sessionEngineRegistry', () => ({
  resolveSessionEngine: directFlowMocks.resolveSessionEngine,
}));

const generateJsonResponseMock = vi.mocked(generateJsonResponse);

beforeEach(() => {
  generateJsonResponseMock.mockReset();
  directFlowMocks.generateAndCommitAiMessage.mockReset();
  directFlowMocks.resolveSessionEngine.mockReset();
  generateJsonResponseMock.mockResolvedValue(JSON.stringify({
    phase: { shouldCreate: false },
    careTopics: [],
    userProfile: { shouldCreate: false, items: [] },
  }));
  directFlowMocks.resolveSessionEngine.mockReturnValue({
    buildGenerationPromptContext: vi.fn(() => null),
    onMessageCommitted: vi.fn(() => ({ chatPatch: {}, characterPatches: [], runtimeEvents: [] })),
  });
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
    memory: {
      shortTermSummary: '',
      longTerm: [],
      secrets: [],
      obsessions: [],
      tabooTopics: [],
      userMemories: [],
    },
    intervention: DEFAULT_CHARACTER_INTERVENTION,
    isPreset: false,
    createdAt: 1,
    updatedAt: 1,
  };
}

function chat(type: 'direct' | 'group' = 'direct') {
  return normalizeConversation({
    id: 'chat-1',
    type,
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
    governance: { ownerCharacterId: null, adminCharacterIds: [], autoModeration: false, allowMute: true, allowPrivateThreads: true },
    dramaRules: { allowCliques: false, allowMockery: false, allowAlliances: true, allowContempt: false },
    worldState: { phase: 'idle', mood: '', focus: '', recentEvent: '', conflictAxes: [] },
    directorControls: { allowSpeakAs: true, allowDirectorMode: true, allowEventInjection: true, allowForcedReply: true },
    createdAt: 1,
    updatedAt: 1,
    lastMessageAt: 1,
  });
}

function message(content: string): Message {
  return {
    id: 'msg-1',
    chatId: 'chat-1',
    type: 'user',
    senderId: 'user',
    senderName: '用户',
    content,
    emotion: 0,
    timestamp: 1000,
    isDeleted: false,
  };
}

describe('directUserReplyFlow companionship phase events', () => {
  it('does not create confirmed romantic phase event from local relationship text', () => {
    const event = buildCompanionshipPhaseEventFromDirectUserMessage({
      chat: chat('direct'),
      character: character(),
      message: message('那我们就按恋人关系相处吧。'),
    });

    expect(event).toBeNull();
  });

  it('does not create reconciling and crisis events from local repair or conflict text', () => {
    const repair = buildCompanionshipPhaseEventFromDirectUserMessage({
      chat: chat('direct'),
      character: character(),
      message: message('我们别冷战了，慢慢说开吧。'),
    });
    const crisis = buildCompanionshipPhaseEventFromDirectUserMessage({
      chat: chat('direct'),
      character: character(),
      message: message('你刚刚那句话让我很不舒服，我们先冷静一下。'),
    });

    expect(repair).toBeNull();
    expect(crisis).toBeNull();
  });

  it('does not create phase events for ordinary direct or group messages', () => {
    expect(buildCompanionshipPhaseEventFromDirectUserMessage({
      chat: chat('direct'),
      character: character(),
      message: message('今天晚上吃什么？'),
    })).toBeNull();
    expect(buildCompanionshipPhaseEventFromDirectUserMessage({
      chat: chat('group'),
      character: character(),
      message: message('那我们就按恋人关系相处吧。'),
    })).toBeNull();
  });

  it('does not create local crisis phase events from non-relationship discomfort text', () => {
    expect(buildCompanionshipPhaseEventFromDirectUserMessage({
      chat: chat('direct'),
      character: character(),
      message: message('今天工作让我很不舒服，我得先冷静一下。'),
    })).toBeNull();
    expect(buildCompanionshipPhaseEventFromDirectUserMessage({
      chat: chat('direct'),
      character: character(),
      message: message('这个游戏剧情让我很受伤。'),
    })).toBeNull();
  });

  it('uses model judgment when text api config exists', async () => {
    generateJsonResponseMock.mockResolvedValueOnce(JSON.stringify({
      shouldCreate: true,
      phase: 'confirmed',
      style: 'romantic',
      confidence: 0.86,
      reason: '用户明确确认恋人关系。',
      evidence: ['按恋人关系相处'],
    }));

    const event = await resolveCompanionshipPhaseEventFromDirectUserMessage({
      chat: chat('direct'),
      character: character(),
      message: message('那我们就按恋人关系相处吧。'),
      textApiConfig: { provider: 'openai', apiKey: 'key', baseUrl: 'https://example.test', model: 'model' },
    });

    expect(generateJsonResponseMock).toHaveBeenCalledTimes(1);
    expect(event?.payload).toMatchObject({
      phase: 'confirmed',
      style: 'romantic',
      confidence: 0.86,
      decisionSource: 'model',
    });
  });

  it('accepts model-led mature and cooling phase transitions', async () => {
    generateJsonResponseMock.mockResolvedValueOnce(JSON.stringify({
      shouldCreate: true,
      phase: 'deep',
      style: 'romantic',
      confidence: 0.84,
      reason: '用户明确表达长期稳定的亲密承诺。',
      evidence: ['我们慢慢走很久也可以'],
    }));
    const deepEvent = await resolveCompanionshipPhaseEventFromDirectUserMessage({
      chat: chat('direct'),
      character: character(),
      message: message('我不需要每天轰轰烈烈，但想和你慢慢走很久。'),
      textApiConfig: { provider: 'openai', apiKey: 'key', baseUrl: 'https://example.test', model: 'model' },
    });

    generateJsonResponseMock.mockResolvedValueOnce(JSON.stringify({
      shouldCreate: true,
      phase: 'cooling',
      style: 'friend',
      confidence: 0.82,
      reason: '用户明确表达希望降温并减少亲密互动。',
      evidence: ['最近先少联系一点'],
    }));
    const coolingEvent = await resolveCompanionshipPhaseEventFromDirectUserMessage({
      chat: chat('direct'),
      character: character(),
      message: message('最近我们先少联系一点吧，我想把距离拉回来。'),
      textApiConfig: { provider: 'openai', apiKey: 'key', baseUrl: 'https://example.test', model: 'model' },
    });

    expect(deepEvent?.payload).toMatchObject({
      phase: 'deep',
      style: 'romantic',
      decisionSource: 'model',
    });
    expect(coolingEvent?.payload).toMatchObject({
      phase: 'cooling',
      style: 'friend',
      decisionSource: 'model',
    });
  });

  it('trusts conservative model rejection to avoid local keyword false positives', async () => {
    generateJsonResponseMock.mockResolvedValueOnce(JSON.stringify({
      shouldCreate: false,
      phase: 'none',
      style: null,
      confidence: 0.2,
      reason: '用户只是在讨论一个假设，不是确认当前关系。',
      evidence: [],
    }));

    const event = await resolveCompanionshipPhaseEventFromDirectUserMessage({
      chat: chat('direct'),
      character: character(),
      message: message('如果我们按恋人关系相处，会不会很奇怪？'),
      textApiConfig: { provider: 'openai', apiKey: 'key', baseUrl: 'https://example.test', model: 'model' },
    });

    expect(event).toBeNull();
  });

  it('skips phase write when model judgment fails', async () => {
    generateJsonResponseMock.mockRejectedValueOnce(new Error('model unavailable'));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const event = await resolveCompanionshipPhaseEventFromDirectUserMessage({
      chat: chat('direct'),
      character: character(),
      message: message('我们别冷战了，慢慢说开吧。'),
      textApiConfig: { provider: 'openai', apiKey: 'key', baseUrl: 'https://example.test', model: 'model' },
    });

    expect(event).toBeNull();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('[recoverable-warning] companionship:phase-model'), expect.objectContaining({
      messagePreview: '我们别冷战了，慢慢说开吧。',
    }));
    warnSpy.mockRestore();
  });
});

describe('runDirectUserReplyFlow', () => {
  it('uses the committed turn and only its own call history in both companionship requests', async () => {
    const initialChat = chat();
    const originalCall = {
      ...message('我们在青石桥碰头。'), id: 'original-call', timestamp: 900,
      metadata: { branching: { nodeId: 'original-call', parentNodeId: null } },
    };
    const otherCall = {
      ...originalCall, id: 'other-call', content: '我们在白鹭亭碰头。',
      metadata: { branching: { nodeId: 'other-call', parentNodeId: null } },
    };
    const userMessage = {
      ...message('还记得刚才电话里约在哪儿碰头吗？'),
      metadata: { branching: { nodeId: 'msg-1', parentNodeId: originalCall.id } },
    };
    const reply: Message = {
      ...userMessage, id: 'reply', type: 'ai', senderId: 'char-a', senderName: '苏苏', timestamp: 1001,
      content: '记得，我会在桥边等你。',
      metadata: { branching: { nodeId: 'reply', parentNodeId: userMessage.id } },
    };
    const actor = character();
    const careEvents = [originalCall, otherCall].flatMap((source) => buildCompanionshipCareTopicEventsFromDecision({
      chat: initialChat, character: actor, message: source, activeTopics: [],
      decision: { action: 'opened', topicText: source.content, urgency: 'medium',
        reason: '约好碰头', evidence: source.content, confidence: 0.9, decisionSource: 'model' },
    }));
    const branch = (name: string, headNodeId: string) => ({
      ...initialChat,
      runtimeEventsV2: careEvents,
      messageBranchState: {
        enabled: true, activeBranchName: name, activeLeafNodeId: headNodeId,
        refs: { [name]: { name, headNodeId, createdAt: 1, updatedAt: 1, version: 1 } },
      },
    });
    const selected = branch('main', userMessage.id);
    const previousChats = useChatStore.getState().chats;
    const previousMessages = useMessageStore.getState().messages;
    useChatStore.setState({ chats: [selected] });
    useMessageStore.setState({ messages: [originalCall, userMessage, otherCall] });
    directFlowMocks.generateAndCommitAiMessage.mockImplementationOnce(async () => {
      useChatStore.setState({ chats: [branch('main', reply.id)] });
      useMessageStore.setState({ messages: [originalCall, userMessage, reply, otherCall] });
      return { results: [{ persistedMessage: reply }] };
    });
    try {
      await expect(runDirectUserReplyFlow({
        api: DEFAULT_API_CONFIG, aiProfiles: [], chatId: selected.id, chat: selected,
        userMessage, content: userMessage.content, characters: [actor],
        historyCutoffTimestamp: userMessage.timestamp,
        updateCharacter: vi.fn().mockResolvedValue(undefined), updateCharacters: vi.fn().mockResolvedValue(undefined),
        upsertMessage: vi.fn(), appendEventMessage: vi.fn().mockResolvedValue(undefined),
        updateChat: vi.fn().mockResolvedValue(undefined), recordSpeak: vi.fn(),
      })).resolves.toBe(reply.id);
      expect(directFlowMocks.generateAndCommitAiMessage.mock.calls[0]?.[0].generationInputs.chat.runtimeEventsV2)
        .toEqual([careEvents[0]]);
      await vi.waitFor(() => {
        expect(generateJsonResponseMock.mock.calls.map(([, , messages, options]) => ({
          label: options?.aiUsage?.label,
          transcript: JSON.parse(messages[0].content).recentTranscript,
        }))).toEqual([
          { label: '陪伴关系评估', transcript: expect.stringContaining(reply.content) },
        ]);
      });
      for (const [, , messages] of generateJsonResponseMock.mock.calls) {
        const transcript = JSON.parse(messages[0].content).recentTranscript;
        expect(transcript).toContain(originalCall.content);
        expect(transcript).not.toContain(otherCall.content);
      }
      const assessment = JSON.parse(generateJsonResponseMock.mock.calls[0][2][0].content);
      expect(assessment.activeCareTopics).toEqual([expect.objectContaining({ text: originalCall.content })]);
    } finally {
      useChatStore.setState({ chats: previousChats });
      useMessageStore.setState({ messages: previousMessages });
    }
  });

  it.each(['commit', 'assessment', 'withdrawal', 'unchanged'] as const)(
    'only writes companionship results while their turn remains visible (%s)',
    async (changeAt) => {
      const direct = chat();
      const caller = {
        ...message('晚安，约好明天见。'),
        metadata: { branching: { nodeId: 'msg-1', parentNodeId: null } },
      };
      const reply: Message = {
        ...caller, id: 'reply', type: 'ai', senderId: 'char-a', content: '晚安，明天见。',
        metadata: { branching: { nodeId: 'reply', parentNodeId: caller.id } },
      };
      const sibling: Message = {
        ...reply, id: 'sibling', content: '另一条分支的留言。',
        metadata: { branching: { nodeId: 'sibling', parentNodeId: null } },
      };
      const select = (name: string, headNodeId: string) => useChatStore.setState({
        chats: [{
          ...direct,
          messageBranchState: {
            enabled: true, activeBranchName: name, activeLeafNodeId: headNodeId,
            refs: { [name]: { name, headNodeId, createdAt: 1, updatedAt: 1, version: 1 } },
          },
        }],
      });
      const previousChats = useChatStore.getState().chats;
      const previousMessages = useMessageStore.getState().messages;
      const updateChat = vi.fn().mockResolvedValue(undefined);
      const switchBranch = () => select('alternate', sibling.id);
      select('main', caller.id);
      useMessageStore.setState({ messages: [caller, sibling] });
      directFlowMocks.generateAndCommitAiMessage.mockImplementationOnce(async () => {
        select('main', reply.id);
        useMessageStore.setState({ messages: [caller, reply, sibling] });
        if (changeAt === 'commit') switchBranch();
        return { results: [{ persistedMessage: reply }] };
      });
      generateJsonResponseMock.mockImplementationOnce(async () => {
        if (changeAt === 'assessment') switchBranch();
        if (changeAt === 'withdrawal') useMessageStore.setState({ messages: [caller, { ...reply, isDeleted: true }, sibling] });
        return JSON.stringify({ relationship: { shouldCreate:true, confidence:.95, delta:{trust:4} },
          greeting:{shouldCreate:true, kind:'daily_greeting',confidence:.95,evidence:'晚安'} });
      });
      try {
        await expect(runDirectUserReplyFlow({
          api: DEFAULT_API_CONFIG, aiProfiles: [], chatId: direct.id, chat: direct,
          userMessage: caller, content: caller.content, characters: [character()],
          updateCharacter: vi.fn().mockResolvedValue(undefined), updateCharacters: vi.fn().mockResolvedValue(undefined),
          upsertMessage: vi.fn(), appendEventMessage: vi.fn().mockResolvedValue(undefined),
          updateChat, recordSpeak: vi.fn(),
        })).resolves.toBe(reply.id);
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        const requests = generateJsonResponseMock.mock.calls.map(([, , , options]) => options?.aiUsage?.type);
        const expected = changeAt === 'commit' ? [] : ['companionship_assessment'];
        expect(requests).toEqual(expected);
        if (changeAt === 'unchanged') {
          expect(updateChat).toHaveBeenCalledExactlyOnceWith(direct.id, expect.objectContaining({
            runtimeEventsV2: expect.arrayContaining([
              expect.objectContaining({ kind: 'relationship_delta', evidenceMessageIds: [caller.id] }),
              expect.objectContaining({ payload: expect.objectContaining({ eventType: 'companionship_ritual' }) }),
            ]),
            relationshipLedger: expect.any(Array),
          }));
        } else {
          expect(updateChat).not.toHaveBeenCalled();
        }
      } finally {
        useChatStore.setState({ chats: previousChats });
        useMessageStore.setState({ messages: previousMessages });
      }
    },
  );

  it('gives ordinary call replies the same current affect cues as the opening planner', async () => {
    const directChat = chat('direct');
    const actor = { ...character(), emotionalState: { ...DEFAULT_EMOTIONAL_STATE, embarrassment: 76, insecurity: 45 } };
    const userMessage = message('我到门口了，你现在方便说话吗？');
    const { characters: previousCharacters } = useCharacterStore.getState();
    const { chats: previousChats } = useChatStore.getState();
    const { messages: previousMessages } = useMessageStore.getState();
    useCharacterStore.setState({ characters: [actor] });
    useChatStore.setState({ chats: [directChat] });
    useMessageStore.setState({ messages: [userMessage] });
    const constraints: string[] = [];
    directFlowMocks.generateAndCommitAiMessage.mockImplementationOnce(async (generation: Parameters<typeof generateAndCommitAiMessage>[0]) => {
      constraints.push(...generation.generationContext?.buildPromptContext?.(generation.speaker)?.additionalConstraints || []);
    });
    try {
      await runDirectUserReplyFlow({
        api: DEFAULT_API_CONFIG, aiProfiles: [], chatId: directChat.id, chat: directChat,
        userMessage, content: userMessage.content, characters: [actor], voiceCall: true,
        previousTone: '轻声，slow，soft',
        updateCharacter: vi.fn().mockResolvedValue(undefined), updateCharacters: vi.fn().mockResolvedValue(undefined),
        upsertMessage: vi.fn(), appendEventMessage: vi.fn().mockResolvedValue(undefined),
        updateChat: vi.fn().mockResolvedValue(undefined), recordSpeak: vi.fn(),
      });
      expect(constraints.join('\n')).toContain('"currentAffect":["有点防备","明显尴尬"]');
      expect(constraints.filter(line => line.includes('轻声，slow，soft'))).toHaveLength(1);
      expect(constraints.join('\n')).toContain('这轮是语音通话');
    } finally {
      useCharacterStore.setState({ characters: previousCharacters });
      useChatStore.setState({ chats: previousChats });
      useMessageStore.setState({ messages: previousMessages });
    }
  });

  it.each([false, true])('checks an in-flight call draft against the current relationship (further change: %s)', async (changesAgain) => {
    const directChat = chat('direct');
    const actor = { ...character(), emotionalState: { ...DEFAULT_EMOTIONAL_STATE, excitement: 55 },
      relationships: [{ characterId: 'user', warmth: 68, trust: 80, threat: 0, competence: 55, note: '愿意和对方说排练的细节' }] };
    const userMessage = message('刚才忙完了吗？');
    const previousCharacters = useCharacterStore.getState().characters;
    const previousChats = useChatStore.getState().chats;
    const previousMessages = useMessageStore.getState().messages;
    useCharacterStore.setState({ characters: [actor] });
    useChatStore.setState({ chats: [directChat] });
    useMessageStore.setState({ messages: [userMessage] });
    const changeNote = (note: string) => useCharacterStore.setState({
      characters: [{ ...actor, relationships: [{ ...actor.relationships[0], note }] }],
    });
    const onPerformance = vi.fn();
    generateJsonResponseMock.mockImplementationOnce(async () => {
      changeNote('今天不想和对方细说排练');
      return '{"verdict":"keep","history":false,"activityClaims":[]}';
    }).mockResolvedValueOnce('{"actionGrounded":true,"actionActivityClaims":[]}').mockImplementationOnce(async () => {
      if (changesAgain) changeNote('等两人见面再聊排练');
      return '{"verdict":"revise","history":false,"line":"晚点再聊吧。","activityClaims":[]}';
    });
    directFlowMocks.generateAndCommitAiMessage.mockImplementationOnce(async (generation: Parameters<typeof generateAndCommitAiMessage>[0]) => {
      generation.onAvatarPerformance?.({ action: '笑起来' });
      const isCurrent = onPerformance.mock.calls[0]?.[1];
      expect(isCurrent?.()).toBe(true);
      const review = generation.reviewAvatarSpeech?.({ draft: '有段没拉好。', api: DEFAULT_API_CONFIG, action: '笑起来', reactionOnly: true });
      if (changesAgain) await review;
      else expect(await review).toEqual({ line: '晚点再聊吧。', actionAllowed: false });
      expect(isCurrent?.()).toBe(false);
    });
    try {
      const reply = runDirectUserReplyFlow({
        api: DEFAULT_API_CONFIG, aiProfiles: [], chatId: directChat.id, chat: directChat,
        userMessage, content: userMessage.content, characters: [actor],
        voiceCall: true, deferRuntimePersistenceUntilCommit: true, onAvatarPerformance: onPerformance,
        updateCharacter: vi.fn().mockResolvedValue(undefined), updateCharacters: vi.fn().mockResolvedValue(undefined),
        upsertMessage: vi.fn(), appendEventMessage: vi.fn().mockResolvedValue(undefined),
        updateChat: vi.fn().mockResolvedValue(undefined), recordSpeak: vi.fn(),
      });
      if (changesAgain) await expect(reply).rejects.toThrow('角色处境在回复前再次发生变化');
      else await expect(reply).resolves.toBeUndefined();
      const [first, gesture, second] = generateJsonResponseMock.mock.calls;
      expect(JSON.parse(first[2][0].content)).toMatchObject({ callerRelationshipNote: '愿意和对方说排练的细节', actionCandidate: '笑起来' });
      expect(gesture[3]?.aiUsage?.label).toBe('通话回复动作校验');
      expect(gesture[3]?.signal?.aborted).toBe(true);
      expect(JSON.parse(second[2][0].content).callerRelationshipNote).toBe('今天不想和对方细说排练');
      expect(JSON.parse(second[2][0].content)).not.toHaveProperty('actionCandidate');
    } finally {
      useCharacterStore.setState({ characters: previousCharacters });
      useChatStore.setState({ chats: previousChats });
      useMessageStore.setState({ messages: previousMessages });
    }
  });

  it('reviews again when prior dialogue is withdrawn and ignores the newly committed reply as evidence of itself', async () => {
    const directChat = chat('direct');
    const actor = character();
    const userMessage = message('你刚说的碰头地点在哪？');
    const earlier: Message = {
      ...userMessage, id: 'previous-call-turn', timestamp: userMessage.timestamp - 100,
      type: 'ai', senderId: actor.id, content: '我们在松树下碰面。',
    };
    const ownReply: Message = {
      ...earlier, id: 'new-call-reply', timestamp: userMessage.timestamp + 1, content: '地点还没定。',
    };
    const { characters: previousCharacters } = useCharacterStore.getState();
    const { chats: previousChats } = useChatStore.getState();
    const { messages: previousMessages } = useMessageStore.getState();
    useCharacterStore.setState({ characters: [actor] });
    useChatStore.setState({ chats: [directChat] });
    useMessageStore.setState({ messages: [earlier, userMessage] });
    const onPerformance = vi.fn();
    generateJsonResponseMock.mockImplementationOnce(async () => {
      useMessageStore.setState({
        messages: [{ ...earlier, metadata: { withdrawal: { withdrawn: true } } }, userMessage],
      });
      return '{"verdict":"keep","history":false,"activityClaims":[]}';
    }).mockResolvedValueOnce('{"verdict":"revise","history":false,"line":"地点还没定。","activityClaims":[]}');
    directFlowMocks.generateAndCommitAiMessage.mockImplementationOnce(async (generation: Parameters<typeof generateAndCommitAiMessage>[0]) => {
      generation.onAvatarPerformance?.({ action: '点头' });
      const isCurrent = onPerformance.mock.calls[0]?.[1];
      useMessageStore.setState({ messages: [earlier, userMessage, ownReply] });
      expect(isCurrent?.()).toBe(true);
      await expect(generation.reviewAvatarSpeech?.({ draft: '我们在松树下碰面。', api: DEFAULT_API_CONFIG }))
        .resolves.toEqual({ line: ownReply.content });
      expect(isCurrent?.()).toBe(false);
    });
    try {
      await runDirectUserReplyFlow({
        api: DEFAULT_API_CONFIG, aiProfiles: [], chatId: directChat.id, chat: directChat,
        userMessage, content: userMessage.content, characters: [actor],
        voiceCall: true, deferRuntimePersistenceUntilCommit: true, onAvatarPerformance: onPerformance,
        updateCharacter: vi.fn().mockResolvedValue(undefined), updateCharacters: vi.fn().mockResolvedValue(undefined),
        upsertMessage: vi.fn(), appendEventMessage: vi.fn().mockResolvedValue(undefined),
        updateChat: vi.fn().mockResolvedValue(undefined), recordSpeak: vi.fn(),
      });
      expect(generateJsonResponseMock.mock.calls.slice(0, 2).map(([, , messages]) =>
        JSON.parse(messages[0].content).recentDialogue.map(({ text }: { text: string }) => text)))
        .toEqual([[earlier.content, userMessage.content], [userMessage.content]]);
    } finally {
      useCharacterStore.setState({ characters: previousCharacters });
      useChatStore.setState({ chats: previousChats });
      useMessageStore.setState({ messages: previousMessages });
    }
  });

  it.each([
    { activityClaim: false, locationOnly: false, moveBeforeCommit: false, reactionOnly: undefined },
    { activityClaim: true, locationOnly: false, moveBeforeCommit: false, reactionOnly: false },
    { activityClaim: false, locationOnly: true, moveBeforeCommit: false, reactionOnly: false },
    { activityClaim: true, locationOnly: false, moveBeforeCommit: false, reactionOnly: true },
    { activityClaim: false, locationOnly: true, moveBeforeCommit: false, reactionOnly: true },
    { activityClaim: false, locationOnly: false, moveBeforeCommit: false, reactionOnly: true },
    { activityClaim: false, locationOnly: false, moveBeforeCommit: true, reactionOnly: true },
  ])('rechecks speech and expression before playback ($activityClaim, $locationOnly, $moveBeforeCommit, $reactionOnly)', async ({ activityClaim, locationOnly, moveBeforeCommit, reactionOnly }) => {
    const directChat = chat('direct');
    const userMessage = message('方便说话吗？');
    const shorthand = activityClaim && reactionOnly;
    const actor = { ...character(),
      emotionalState: { irritation: 0, affection: 0, insecurity: 0, excitement: 32, embarrassment: 0 },
      presence: { status: 'online' as const, activity: locationOnly ? undefined : '正在收拾琴包', locationHint: '排练室', updatedAt: 10 },
    };
    const line = shorthand ? '听得见，我正收琴包呢，你说。'
      : activityClaim ? '我还在排练室收琴包。' : locationOnly ? '我现在在排练室。' : '你说，我听着。';
    const previous = {
      characters: useCharacterStore.getState().characters,
      chats: useChatStore.getState().chats,
      messages: useMessageStore.getState().messages,
    };
    useCharacterStore.setState({ characters: [actor] });
    useChatStore.setState({ chats: [directChat] });
    useMessageStore.setState({ messages: [userMessage] });
    const onVoiceReply = vi.fn();
    generateJsonResponseMock.mockResolvedValueOnce(JSON.stringify({
      verdict: 'keep', history: false,
      activityClaims: activityClaim ? [{ text: '收琴包', status: 'ongoing', source: 'ongoing', quote: '收拾琴包' }] : [],
    }));
    directFlowMocks.generateAndCommitAiMessage.mockImplementationOnce(async (generation: Parameters<typeof generateAndCommitAiMessage>[0]) => {
      await generation.reviewAvatarSpeech?.({ draft: line, api: DEFAULT_API_CONFIG, reactionOnly });
      if (moveBeforeCommit) {
        useCharacterStore.setState({ characters: [{ ...actor, presence: {
          ...actor.presence, locationHint: '门厅', updatedAt: 15,
        } }] });
      }
      return { results: [{ persistedMessage: { id: 'reply-1', content: line } }] };
    });
    try {
      await runDirectUserReplyFlow({
        api: DEFAULT_API_CONFIG, aiProfiles: [], chatId: directChat.id, chat: directChat,
        userMessage, content: userMessage.content, characters: [actor], voiceCall: true, onVoiceReply,
        deferRuntimePersistenceUntilCommit: true,
        updateCharacter: vi.fn().mockResolvedValue(undefined), updateCharacters: vi.fn().mockResolvedValue(undefined),
        upsertMessage: vi.fn(), appendEventMessage: vi.fn().mockResolvedValue(undefined),
        updateChat: vi.fn().mockResolvedValue(undefined), recordSpeak: vi.fn(),
      });
      const [text, delivery] = onVoiceReply.mock.calls[0];
      expect(text).toBe(line);
      expect(delivery.stillCurrent()).toBe(true);
      expect(delivery.voiceStillCurrent()).toBe(!moveBeforeCommit);
      useCharacterStore.setState({ characters: [{ ...actor, group: '工作' }] });
      expect(delivery.stillCurrent()).toBe(true);
      expect(delivery.voiceStillCurrent()).toBe(true);
      useCharacterStore.setState({ characters: [{ ...actor, emotionalState: { ...actor.emotionalState, excitement: 21 } }] });
      expect(delivery.voiceStillCurrent()).toBe(true);
      useCharacterStore.setState({ characters: [actor] });
      const now = Date.now();
      useChatStore.setState({ chats: [{ ...directChat, runtimeEventsV2: [{
        id: 'next-event', conversationId: directChat.id, kind: 'calendar_item_patch', createdAt: now,
        actorIds: [actor.id], visibility: 'public', summary: '隔壁录音结束，可以正常说话。',
        payload: { calendarItemId: 'next-task', kind: 'activity', title: '检查器材', status: 'confirmed',
          locationHint: '排练室', startAt: now + 60_000, participantIds: [actor.id] },
      }] }] });
      expect(delivery.stillCurrent()).toBe(true);
      expect(delivery.voiceStillCurrent()).toBe(false);
      useChatStore.setState({ chats: [directChat] });
      useCharacterStore.setState({ characters: [{ ...actor, emotionalState: {
        irritation: 15, affection: 20, insecurity: 83, excitement: 5, embarrassment: 80,
      } }] });
      expect(delivery.stillCurrent()).toBe(true);
      expect(delivery.voiceStillCurrent()).toBe(false);
      useCharacterStore.setState({ characters: [{ ...actor, presence: { ...actor.presence, locationHint: '门厅', updatedAt: 20 } }] });
      expect(delivery.stillCurrent()).toBe(!line.includes('排练室'));
      expect(delivery.voiceStillCurrent()).toBe(false);
      useCharacterStore.setState({ characters: [{ ...actor, presence: {
        ...actor.presence, activity: '核对展品', updatedAt: 25,
      } }] });
      expect(delivery.stillCurrent()).toBe(!activityClaim);
      expect(delivery.voiceStillCurrent()).toBe(false);
      useCharacterStore.setState({ characters: [{ ...actor, relationships: [{
        characterId: 'user', warmth: 50, trust: 50, competence: 50, threat: 0, note: '先不和对方聊排练的事。',
      }] }] });
      expect(delivery.stillCurrent()).toBe(false);
      expect(generateJsonResponseMock).toHaveBeenCalledTimes(reactionOnly && !activityClaim && !locationOnly ? 0 : 1);
    } finally {
      useCharacterStore.setState({ characters: previous.characters });
      useChatStore.setState({ chats: previous.chats });
      useMessageStore.setState({ messages: previous.messages });
    }
  });

  it('does not start generation or persist direct runtime when the branch reply is stale', async () => {
    const directChat = chat('direct');
    const directCharacter = character();
    const updateCharacter = vi.fn(async () => undefined);

    await expect(runDirectUserReplyFlow({
      api: DEFAULT_API_CONFIG,
      aiProfiles: [],
      chatId: directChat.id,
      chat: directChat,
      userMessage: message('改到新分支。'),
      content: '改到新分支。',
      characters: [directCharacter],
      updateCharacter,
      updateCharacters: vi.fn(async () => undefined),
      upsertMessage: vi.fn(),
      appendEventMessage: vi.fn(async () => undefined),
      appendEventMessages: vi.fn(async () => undefined),
      updateChat: vi.fn(async () => undefined),
      recordSpeak: vi.fn(),
      shouldContinue: () => false,
      deferRuntimePersistenceUntilCommit: true,
    })).rejects.toThrow('单聊回复所属分支已切换');

    expect(updateCharacter).not.toHaveBeenCalled();
    expect(directFlowMocks.generateAndCommitAiMessage).not.toHaveBeenCalled();
  });

  it('reviews and commits a call reaction against the live mood and memories', async () => {
    const directChat = chat('direct');
    const actor = character();
    const userMessage = message('刚才那个约定还算数吗？');
    const liveActor = {
      ...actor,
      emotionalState: { ...DEFAULT_EMOTIONAL_STATE, embarrassment: 81 },
      memory: { ...actor.memory, longTerm: ['约好在东侧木桥碰头。'] },
    };
    const previous = {
      characters: useCharacterStore.getState().characters,
      chats: useChatStore.getState().chats,
      messages: useMessageStore.getState().messages,
    };
    const onMessageCommitted = vi.fn(() => ({ chatPatch: {}, characterPatches: [], runtimeEvents: [] }));
    directFlowMocks.resolveSessionEngine.mockReturnValueOnce({ buildGenerationPromptContext: () => null, onMessageCommitted });
    useCharacterStore.setState({ characters: [actor] });
    useChatStore.setState({ chats: [directChat] });
    useMessageStore.setState({ messages: [userMessage] });
    directFlowMocks.generateAndCommitAiMessage.mockImplementationOnce(async (generation: Parameters<typeof generateAndCommitAiMessage>[0]) => {
      useCharacterStore.setState({ characters: [liveActor] });
      generateJsonResponseMock.mockResolvedValueOnce('{"verdict":"keep","history":false,"activityClaims":[]}');
      await generation.reviewAvatarSpeech?.({ draft: '当然。', api: DEFAULT_API_CONFIG, reactionOnly: true });
      expect(generateJsonResponseMock.mock.lastCall?.[3]?.aiUsage?.label).toBe('通话回复事实校验');
      await generation.onCommit({
        conversation: directChat, characters: generation.characters,
        message: { content: '当然。', type: 'ai', senderId: actor.id }, previousAiMessage: null,
      });
      expect(generation.getCurrentCharacters?.()).toEqual([liveActor]);
      return { results: [] };
    });
    try {
      await runDirectUserReplyFlow({
        api: DEFAULT_API_CONFIG, aiProfiles: [], chatId: directChat.id, chat: directChat,
        userMessage, content: userMessage.content, characters: [actor], voiceCall: true,
        updateCharacter: vi.fn(async () => undefined), updateCharacters: vi.fn(async () => undefined),
        upsertMessage: vi.fn(), appendEventMessage: vi.fn(async () => undefined),
        updateChat: vi.fn(async () => undefined), recordSpeak: vi.fn(),
      });
      expect(onMessageCommitted).toHaveBeenCalledWith(expect.objectContaining({ characters: [liveActor] }));
    } finally {
      useCharacterStore.setState({ characters: previous.characters });
      useChatStore.setState({ chats: previous.chats });
      useMessageStore.setState({ messages: previous.messages });
    }
  });

  it('uses current-turn runtime state for generation without waiting for persistence', async () => {
    const directChat = chat('direct');
    const directCharacter = character();
    let releaseUpdateCharacter!: () => void;
    const updateCharacter = vi.fn(() => new Promise<void>((resolve) => {
      releaseUpdateCharacter = resolve;
    }));
    directFlowMocks.generateAndCommitAiMessage.mockResolvedValueOnce({ results: [{ persistedMessage: { id: 'reply-1' } }] });

    const replyId = await runDirectUserReplyFlow({
      api: DEFAULT_API_CONFIG,
      aiProfiles: [],
      chatId: directChat.id,
      chat: directChat,
      userMessage: message('今天真的有点累，想安静待一会儿。'),
      content: '今天真的有点累，想安静待一会儿。',
      characters: [directCharacter],
      updateCharacter,
      updateCharacters: vi.fn(async () => undefined),
      upsertMessage: vi.fn(),
      appendEventMessage: vi.fn(async () => undefined),
      appendEventMessages: vi.fn(async () => undefined),
      updateChat: vi.fn(async () => undefined),
      recordSpeak: vi.fn(),
    });

    expect(updateCharacter).toHaveBeenCalledTimes(1);
    expect(replyId).toBe('reply-1');
    expect(directFlowMocks.generateAndCommitAiMessage).toHaveBeenCalledTimes(1);
    expect(directFlowMocks.generateAndCommitAiMessage).toHaveBeenCalledWith(expect.objectContaining({
      speaker: expect.objectContaining({
        id: directCharacter.id,
        runtimeTimeline: expect.arrayContaining([expect.objectContaining({
          type: 'memory',
          text: expect.stringContaining('今天真的有点累'),
        })]),
      }),
      characters: [expect.objectContaining({
        id: directCharacter.id,
        runtimeTimeline: expect.arrayContaining([expect.objectContaining({
          type: 'memory',
          text: expect.stringContaining('今天真的有点累'),
        })]),
      })],
    }));

    releaseUpdateCharacter();
  });
});
