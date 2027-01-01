import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AICharacter } from '../types/character';
import type { GroupChat } from '../types/chat';
import { DEFAULT_CONVERSATION_DIRECTOR_CONTROLS, DEFAULT_CONVERSATION_DRAMA_RULES, DEFAULT_CONVERSATION_GOVERNANCE, DEFAULT_CONVERSATION_WORLD_STATE } from '../types/chat';
import type { Message } from '../types/message';
import type { APIConfig } from '../types/settings';

const chatEngineMocks = vi.hoisted(() => {
  class EmptyGeneratedResponseError extends Error {
    localInterceptionReported: boolean;
    reason: string;

    constructor(speakerName: string, options?: { localInterceptionReported?: boolean; reason?: string; message?: string }) {
      const reason = options?.reason || 'empty_content';
      super(options?.message || `${speakerName} 没有生成有效内容，本轮已跳过。`);
      this.name = 'EmptyGeneratedResponseError';
      this.localInterceptionReported = Boolean(options?.localInterceptionReported);
      this.reason = reason;
    }
  }

  return {
    EmptyGeneratedResponseError,
    generateSpeakerMessage: vi.fn(),
  };
});

const commitMocks = vi.hoisted(() => ({
  commitGeneratedMessageTurn: vi.fn(),
}));

vi.mock('./chatEngine', () => chatEngineMocks);
vi.mock('./generatedMessageTurnCommit', () => commitMocks);

import { generateAndCommitAiMessage } from './aiMessageOrchestrator';

function buildCharacter(id: string, name: string): AICharacter {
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
  };
}

function buildChat(): GroupChat {
  return {
    id: 'chat-1',
    type: 'group',
    mode: 'open_chat',
    modeConfig: { freeSpeaking: true, allowInterruptions: true, allowPrivateThreads: true, allowDirectorInterventions: true, showRoleActions: true },
    modeState: { phase: 'free' },
    name: '测试群',
    topic: '',
    style: 'free',
    runtimeEvolutionIntensity: 'balanced',
    memberIds: ['a'],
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
  };
}

function buildParams(patch: Partial<Parameters<typeof generateAndCommitAiMessage>[0]> = {}): Parameters<typeof generateAndCommitAiMessage>[0] {
  const speaker = buildCharacter('a', '甲');
  return {
    api: { provider: 'openai', apiKey: 'key', baseUrl: 'https://example.test', model: 'model' } as APIConfig,
    aiProfiles: [],
    chatId: 'chat-1',
    chat: buildChat(),
    speaker,
    characters: [speaker],
    currentMessages: [],
    timestamp: 1000,
    onCommit: vi.fn(),
    upsertMessage: vi.fn(),
    updateCharacter: vi.fn(),
    appendEventMessage: vi.fn(),
    updateChat: vi.fn(),
    recordSpeak: vi.fn(),
    ...patch,
  };
}

describe('generateAndCommitAiMessage', () => {
  beforeEach(() => {
    chatEngineMocks.generateSpeakerMessage.mockReset();
    commitMocks.commitGeneratedMessageTurn.mockReset();
    commitMocks.commitGeneratedMessageTurn.mockResolvedValue({ segments: [], results: [] });
  });

  it('does not write whitespace-only streaming chunks to the visible message', async () => {
    const upsertMessage = vi.fn();
    const onChunk = vi.fn();
    chatEngineMocks.generateSpeakerMessage.mockImplementationOnce(async (args: { onChunk?: (content: string) => void }) => {
      args.onChunk?.('                                                            ');
      args.onChunk?.('有效内容');
      return { id: 'msg-1', chatId: 'chat-1', type: 'ai', senderId: 'a', senderName: '甲', content: '有效内容', emotion: 0 } as Message;
    });

    await generateAndCommitAiMessage(buildParams({ upsertMessage, onChunk }));

    const writtenContents = upsertMessage.mock.calls.map((call) => (call[0] as Message).content);
    expect(writtenContents).toEqual(['', '有']);
    expect(commitMocks.commitGeneratedMessageTurn).toHaveBeenCalledWith(expect.objectContaining({
      streamingMessage: expect.objectContaining({ content: '有' }),
    }));
    expect(onChunk).toHaveBeenCalledTimes(1);
    expect(onChunk).toHaveBeenCalledWith('有效内容');
  });

  it('keeps call drafts out of the chat store but commits the original call metadata', async () => {
    const upsertMessage = vi.fn();
    const avatarCall = { id: 'call', startedAt: 100 };
    chatEngineMocks.generateSpeakerMessage.mockImplementationOnce(async ({ onChunk }) => {
      onChunk('未审核草稿');
      return { content: '审核后的回复' };
    });
    await generateAndCommitAiMessage(buildParams({ avatarCall, directReplyToUserMessageId: 'caller', upsertMessage }));
    expect(upsertMessage).not.toHaveBeenCalled();
    expect(commitMocks.commitGeneratedMessageTurn).toHaveBeenCalledWith(expect.objectContaining({
      message: { content: '审核后的回复' },
      streamingMessage: expect.objectContaining({
        content: '', metadata: expect.objectContaining({ avatarCall, directReplyToUserMessageId: 'caller' }),
      }),
    }));
  });

  it('starts synthesis only on the reviewed call line before persistence', async () => {
    const onReviewedCallLine = vi.fn();
    chatEngineMocks.generateSpeakerMessage.mockImplementationOnce(async ({ onChunk }) => {
      onChunk('未核对的内容');
      expect(onReviewedCallLine).not.toHaveBeenCalled();
      return { type: 'ai', content: '原文', messageParts: [{ content: '核对后的台词' }] };
    });
    await generateAndCommitAiMessage(buildParams({ avatarCall: { id: 'call', startedAt: 100 },
      directReplyToUserMessageId: 'caller', reviewAvatarSpeech: vi.fn(), onReviewedCallLine }));
    expect(onReviewedCallLine).toHaveBeenCalledExactlyOnceWith('核对后的台词');
    expect(onReviewedCallLine).toHaveBeenCalledBefore(commitMocks.commitGeneratedMessageTurn);
  });

  it.each(['cancelled', 'unreviewed', 'multi', 'withdrawn'])('does not prepare a %s call turn before commit', async kind => {
    const onReviewedCallLine = vi.fn();
    const abort = new AbortController();
    chatEngineMocks.generateSpeakerMessage.mockImplementationOnce(async () => {
      if (kind === 'cancelled') abort.abort();
      return { type: 'ai', content: '一句', extraMessages: kind === 'multi' ? ['两句'] : undefined,
        metadata: { withdrawal: { withdrawn: kind === 'withdrawn' } } };
    });
    const result = generateAndCommitAiMessage(buildParams({ avatarCall: { id: 'call', startedAt: 100 },
      signal: abort.signal, directReplyToUserMessageId: 'caller', onReviewedCallLine,
      reviewAvatarSpeech: kind === 'unreviewed' ? undefined : vi.fn() }));
    if (kind === 'cancelled') await expect(result).rejects.toThrow();
    else await result;
    expect(onReviewedCallLine).not.toHaveBeenCalled();
  });

  it('deletes the streaming placeholder when generation ends with empty content', async () => {
    const upsertMessage = vi.fn();
    chatEngineMocks.generateSpeakerMessage.mockRejectedValueOnce(new chatEngineMocks.EmptyGeneratedResponseError('甲', { reason: 'empty_content' }));

    await expect(generateAndCommitAiMessage(buildParams({ upsertMessage }))).rejects.toThrow('没有生成有效内容');

    expect(upsertMessage).toHaveBeenLastCalledWith(expect.objectContaining({
      content: '',
      isDeleted: true,
      isStreaming: true,
    }));
  });
});
