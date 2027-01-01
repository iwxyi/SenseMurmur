import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../types/message';
import { scheduleFactTurn } from './factualMemory';
import { commitGeneratedMessageTurn } from './generatedMessageTurnCommit';
import { useSettingsStore } from '../stores/useSettingsStore';

const runSessionCommitPipelineMock = vi.fn();

vi.mock('./factualMemory', () => ({ scheduleFactTurn: vi.fn() }));
vi.mock('./sessionCommitPipeline', () => ({
  runSessionCommitPipeline: (...args: unknown[]) => runSessionCommitPipelineMock(...args),
}));

beforeEach(() => {
  vi.mocked(scheduleFactTurn).mockReset();
  runSessionCommitPipelineMock.mockReset();
  useSettingsStore.setState({ enableStreamingDisplayAnimation: false });
});

function buildPersistedMessage(content: string, index: number): Message {
  return {
    id: `local-${index}`,
    clientKey: `local-${index}`,
    chatId: 'chat-1',
    type: 'ai',
    senderId: 'char-1',
    senderName: '甲',
    content,
    emotion: 0,
    timestamp: 100 + index,
    isDeleted: false,
  };
}

function baseParams() {
  return {
    api: { provider: 'openai', apiKey: 'x', baseUrl: 'http://localhost', model: 'test' },
    chatId: 'chat-1',
    chat: { id: 'chat-1' },
    characters: [],
    streamingMessage: null,
    currentMessages: [],
    onCommit: vi.fn(),
    upsertMessage: vi.fn(),
    updateCharacter: vi.fn(),
    updateCharacters: vi.fn(),
    appendEventMessage: vi.fn(),
    appendEventMessages: vi.fn(),
    updateChat: vi.fn(),
    applyChatRuntimeDelta: vi.fn(),
    recordSpeak: vi.fn(),
  };
}

describe('commitGeneratedMessageTurn', () => {
  it('does not submit later reply debt when cancelled after the first send', async () => {
    let active = true;
    runSessionCommitPipelineMock.mockImplementation(async (args: { message: Message; factTurn: Message[] }) => {
      args.factTurn.push(buildPersistedMessage(args.message.content, 1));
      active = false;
      return { persistedMessage: buildPersistedMessage(args.message.content, 1),
        transition: { chatPatch: {}, characterPatches: [], runtimeEvents: [] }, nextChat: { id: 'chat-1' }, nextCharacters: [] };
    });
    await expect(commitGeneratedMessageTurn({ ...baseParams(), shouldContinue: () => active,
      message: { chatId: 'chat-1', type: 'ai', senderId: 'char-1', senderName: '甲', content: '嗯。', emotion: 0,
        messageParts: [{ content: '嗯。', replyDebtTargetIds: null },
          { content: '乙，你几点来？', replyDebtTargetIds: ['b'], primaryReplyDebtTargetId: 'b' }] },
    } as never)).rejects.toMatchObject({ name: 'GenerationCancelledError' });
    expect(runSessionCommitPipelineMock).toHaveBeenCalledTimes(1);
    expect(runSessionCommitPipelineMock.mock.calls[0][0].message.replyDebtTargetIds).toBeNull();
    expect(scheduleFactTurn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      turn: [expect.objectContaining({ content: '嗯。' })],
    }));
  });

  it('preserves earlier committed bubbles and stops later sends after a segment fails', async () => {
    const committed: Message[] = [];
    const failure = new Error('second segment persistence failed');
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    runSessionCommitPipelineMock.mockImplementation(async (args: { message: Message }) => {
      if (committed.length === 1) throw failure;
      const persistedMessage = buildPersistedMessage(args.message.content, 1);
      committed.push(persistedMessage);
      return { persistedMessage, transition: { chatPatch: {}, characterPatches: [], runtimeEvents: [] },
        nextChat: { id: 'chat-1', messageBranchState: { enabled: true, activeLeafNodeId: persistedMessage.id } },
        nextCharacters: [] };
    });
    const params = baseParams();
    try {
      await expect(commitGeneratedMessageTurn({ ...params,
        message: { chatId: 'chat-1', type: 'ai', senderId: 'char-1', senderName: '甲',
          content: '先听你说。', extraMessages: ['这句未能保存。', '这句不应发送。'], emotion: 0 },
      } as never)).rejects.toBe(failure);
      expect(errorLog).toHaveBeenCalledWith('[chat-run:stream-preview-discarded]', expect.objectContaining({
        reason: 'segment_commit_failed', segmentIndex: 1, committedSegmentCount: 1,
        errorMessage: 'second segment persistence failed',
      }));
    } finally {
      errorLog.mockRestore();
    }
    expect(committed.map((message) => message.content)).toEqual(['先听你说。']);
    expect(runSessionCommitPipelineMock).toHaveBeenCalledTimes(2);
    expect(runSessionCommitPipelineMock.mock.calls[1][0]).toMatchObject({
      chat: { messageBranchState: { activeLeafNodeId: 'local-1' } }, currentMessages: committed,
    });
    expect(params.upsertMessage).not.toHaveBeenCalledWith(expect.objectContaining({ id: 'local-1', isDeleted: true }));
    expect(params.upsertMessage).toHaveBeenCalledWith(expect.objectContaining({ isStreaming: true, isDeleted: true }));
  });

  it('keeps a locally saved bubble when subsequent runtime work fails', async () => {
    const params = baseParams();
    const streamingMessage = buildPersistedMessage('输入中', 1);
    runSessionCommitPipelineMock.mockImplementation(async (args: { upsertMessage: (message: Message) => void }) => {
      args.upsertMessage({ ...streamingMessage, content: '已保存', isStreaming: false });
      throw new Error('runtime failed');
    });
    await expect(commitGeneratedMessageTurn({ ...params, streamingMessage,
      message: { ...streamingMessage, content: '已保存' },
    } as never)).rejects.toThrow('runtime failed');
    expect(params.upsertMessage).not.toHaveBeenCalledWith(expect.objectContaining({ isDeleted: true }));
  });

  it('commits each explicit message part through the normal session pipeline', async () => {
    runSessionCommitPipelineMock.mockImplementation(async (args: { message: Message }) => ({
      persistedMessage: buildPersistedMessage(args.message.content, runSessionCommitPipelineMock.mock.calls.length),
      transition: { chatPatch: {}, characterPatches: [], runtimeEvents: [] },
      nextChat: { id: 'chat-1' },
      nextCharacters: [],
    }));

    await commitGeneratedMessageTurn({
      ...baseParams(),
      message: {
        chatId: 'chat-1',
        type: 'ai',
        senderId: 'char-1',
        senderName: '甲',
        content: '等下',
        extraMessages: ['你刚说谁来着？'],
        emotion: 0,
      },
    } as never);

    expect(runSessionCommitPipelineMock).toHaveBeenCalledTimes(2);
    expect(runSessionCommitPipelineMock.mock.calls.map((call) => call[0].message.content)).toEqual(['等下', '你刚说谁来着？']);
    expect(runSessionCommitPipelineMock.mock.calls[1]?.[0]).toMatchObject({
      streamingMessage: expect.objectContaining({ content: '', senderId: 'char-1' }),
      localRevealStartDelayMs: undefined,
    });
  });

  it('uses the branch head returned by one segment when committing the next segment', async () => {
    runSessionCommitPipelineMock.mockImplementation(async (args: { message: Message; chat: { messageBranchState?: { activeLeafNodeId?: string } } }) => {
      const index = runSessionCommitPipelineMock.mock.calls.length;
      const persistedMessage = buildPersistedMessage(args.message.content, index);
      return {
        persistedMessage,
        transition: { chatPatch: {}, characterPatches: [], runtimeEvents: [] },
        nextChat: {
          id: 'chat-1',
          messageBranchState: { enabled: true, activeLeafNodeId: persistedMessage.id },
        },
        nextCharacters: [],
      };
    });

    await commitGeneratedMessageTurn({
      ...baseParams(),
      chat: { id: 'chat-1', messageBranchState: { enabled: true, activeLeafNodeId: 'before-turn' } },
      message: {
        chatId: 'chat-1',
        type: 'ai',
        senderId: 'char-1',
        senderName: '甲',
        content: '第一条',
        extraMessages: ['第二条', '第三条'],
        emotion: 0,
      },
    } as never);

    expect(runSessionCommitPipelineMock.mock.calls[1]?.[0].chat.messageBranchState.activeLeafNodeId).toBe('local-1');
    expect(runSessionCommitPipelineMock.mock.calls[2]?.[0].chat.messageBranchState.activeLeafNodeId).toBe('local-2');
  });

  it('passes each segment metadata independently to the normal commit pipeline', async () => {
    runSessionCommitPipelineMock.mockImplementation(async (args: { message: Message }) => ({
      persistedMessage: buildPersistedMessage(args.message.content, runSessionCommitPipelineMock.mock.calls.length),
      transition: { chatPatch: {}, characterPatches: [], runtimeEvents: [] },
      nextChat: { id: 'chat-1' },
      nextCharacters: [],
    }));

    await commitGeneratedMessageTurn({
      ...baseParams(),
      message: {
        chatId: 'chat-1',
        type: 'ai',
        senderId: 'char-1',
        senderName: '甲',
        content: '第一条',
        metadata: { generatedAt: 777000 },
        messageParts: [
          { content: '第一条', metadata: { generatedAt: 777000 } },
          {
            content: '第二条图片',
            metadata: {
              attachments: [{ id: 'image-1', kind: 'image', status: 'queued', altText: '小花', promptText: '一朵小花', createdAt: 1, updatedAt: 1 }],
            },
          },
          {
            content: '第三条语音',
            metadata: {
              attachments: [{ id: 'audio-1', kind: 'audio', status: 'queued', altText: '语音：你好', promptText: '你好', createdAt: 1, updatedAt: 1 }],
            },
          },
        ],
        emotion: 0,
      },
    } as never);

    expect(runSessionCommitPipelineMock).toHaveBeenCalledTimes(3);
    expect(runSessionCommitPipelineMock.mock.calls[1]?.[0]?.message).toMatchObject({
      content: '第二条图片',
      metadata: { attachments: [{ id: 'image-1', kind: 'image', status: 'queued' }] },
    });
    expect(runSessionCommitPipelineMock.mock.calls[2]?.[0]?.message).toMatchObject({
      content: '第三条语音',
      metadata: { attachments: [{ id: 'audio-1', kind: 'audio', status: 'queued' }] },
    });
  });

  it('keeps direct-reply correlation on every segment when the final reply is split into bubbles', async () => {
    runSessionCommitPipelineMock.mockImplementation(async (args: { message: Message }) => ({
      persistedMessage: buildPersistedMessage(args.message.content, runSessionCommitPipelineMock.mock.calls.length),
      transition: { chatPatch: {}, characterPatches: [], runtimeEvents: [] },
      nextChat: { id: 'chat-1' },
      nextCharacters: [],
    }));
    const streamingMessage = { ...buildPersistedMessage('', 0), metadata: { directReplyToUserMessageId: 'user-7' } };
    await commitGeneratedMessageTurn({
      ...baseParams(),
      streamingMessage,
      message: {
        chatId: 'chat-1', type: 'ai', senderId: 'char-1', senderName: '甲', content: '第一段', emotion: 0,
        messageParts: [{ content: '第一段' }, { content: '最后一段' }],
      },
    } as never);
    expect(runSessionCommitPipelineMock.mock.calls.map((call) => call[0].message.metadata?.directReplyToUserMessageId))
      .toEqual(['user-7', 'user-7']);
  });

  it('queues a voice bubble without animating its transcript first', async () => {
    useSettingsStore.setState({ enableStreamingDisplayAnimation: true });
    const params = baseParams();
    const message = buildPersistedMessage('我在。', 1);
    message.metadata = { attachments: [{ id: 'voice', kind: 'audio', status: 'queued',
      altText: '语音', createdAt: 1, updatedAt: 1 }] };
    runSessionCommitPipelineMock.mockResolvedValue({ persistedMessage: message,
      transition: { chatPatch: {}, characterPatches: [], runtimeEvents: [] }, nextChat: params.chat, nextCharacters: [] });
    await commitGeneratedMessageTurn({ ...params, message } as never);
    expect(params.upsertMessage).not.toHaveBeenCalled();
    expect(runSessionCommitPipelineMock).toHaveBeenCalledOnce();
  });

  it('commits every call segment without waiting for chat bubble animation', async () => {
    useSettingsStore.setState({ enableStreamingDisplayAnimation: true });
    const params = baseParams();
    const avatarCall = { id: 'call-1', startedAt: 100 };
    const streamingMessage = {
      ...buildPersistedMessage('', 0), isStreaming: true,
      metadata: { avatarCall, directReplyToUserMessageId: 'user-7' },
    };
    runSessionCommitPipelineMock.mockImplementation(async (args: { message: Message }) => ({
      persistedMessage: buildPersistedMessage(args.message.content, runSessionCommitPipelineMock.mock.calls.length),
      transition: { chatPatch: {}, characterPatches: [], runtimeEvents: [] },
      nextChat: { id: 'chat-1' }, nextCharacters: [],
    }));

    await commitGeneratedMessageTurn({
      ...params,
      streamingMessage,
      message: {
        chatId: 'chat-1', type: 'ai', senderId: 'char-1', senderName: '甲', content: '我还在观测舱。', emotion: 0,
        messageParts: [{ content: '我还在观测舱。' }, { content: '门口见。' }],
      },
    } as never);

    expect(params.upsertMessage).not.toHaveBeenCalled();
    expect(runSessionCommitPipelineMock.mock.calls.map(([args]) => ({
      content: args.message.content,
      avatarCall: args.message.metadata.avatarCall,
      directReplyToUserMessageId: args.message.metadata.directReplyToUserMessageId,
    }))).toEqual(['我还在观测舱。', '门口见。'].map(content => ({ content, avatarCall, directReplyToUserMessageId: 'user-7' })));
  });

  it('keeps the existing single-message commit path when no explicit parts are provided', async () => {
    runSessionCommitPipelineMock.mockResolvedValue({
      persistedMessage: buildPersistedMessage('完整回复', 0),
      transition: { chatPatch: {}, characterPatches: [], runtimeEvents: [] },
      nextChat: { id: 'chat-1' },
      nextCharacters: [],
    });

    await commitGeneratedMessageTurn({
      ...baseParams(),
      message: {
        chatId: 'chat-1',
        type: 'ai',
        senderId: 'char-1',
        senderName: '甲',
        content: '完整回复',
        emotion: 0,
      },
    } as never);

    expect(runSessionCommitPipelineMock).toHaveBeenCalledTimes(1);
  });

  it('creates independent streaming identities without entry-point callbacks', async () => {
    runSessionCommitPipelineMock.mockImplementation(async (args: { message: Message; streamingMessage?: Message | null }) => ({
      persistedMessage: buildPersistedMessage(args.message.content, runSessionCommitPipelineMock.mock.calls.length),
      transition: { chatPatch: {}, characterPatches: [], runtimeEvents: [] },
      nextChat: { id: 'chat-1' },
      nextCharacters: [],
    }));
    await commitGeneratedMessageTurn({
      ...baseParams(),
      message: {
        chatId: 'chat-1', type: 'ai', senderId: 'char-1', senderName: '甲', content: '第一条',
        messageParts: [{ content: '第一条' }, { content: '第二条' }], emotion: 0,
      },
    } as never);
    const first = runSessionCommitPipelineMock.mock.calls[0]?.[0]?.streamingMessage as Message;
    const followup = runSessionCommitPipelineMock.mock.calls[1]?.[0]?.streamingMessage as Message;
    expect(followup.content).toBe('');
    expect(followup.id).not.toBe(first.id);
    expect(followup.clientKey).not.toBe(first.clientKey);
  });
});
