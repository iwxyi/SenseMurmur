import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../types/message';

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

function message(overrides: Partial<Message> = {}): Message {
  return {
    id: 'msg-1',
    chatId: 'chat-1',
    type: 'ai',
    senderId: 'char-1',
    senderName: '苏苏',
    content: '发来一张图',
    emotion: 0,
    timestamp: 1,
    metadata: {},
    isDeleted: false,
    ...overrides,
  };
}

describe('message runtime persistence', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('localStorage', createStorageMock());
  });

  afterEach(() => { vi.unstubAllGlobals(); });

  it('keeps streaming chunks in memory and only writes the final message', async () => {
    const { useMessageStore } = await import('./useMessageStore');
    const { commitBufferedPersistenceWrites } = await import('./storePersistenceScope');
    const { scopedStorageKey } = await import('../constants/brand');
    const storage = vi.spyOn(localStorage, 'setItem');
    const key = scopedStorageKey('messages-guest');
    const writes = () => storage.mock.calls.filter(([name]) => name === key);

    useMessageStore.setState({ activeChatId: 'chat-1' });
    await commitBufferedPersistenceWrites([key]);
    storage.mockClear();

    for (let index = 1; index <= 20; index++) {
      useMessageStore.getState().upsertMessage(message({ content: '字'.repeat(index), isStreaming: true }));
      await commitBufferedPersistenceWrites([key]);
    }
    expect(useMessageStore.getState().messages[0]?.content).toBe('字'.repeat(20));
    expect(writes()).toHaveLength(0);

    useMessageStore.getState().upsertMessage(message({ content: '已完成' }));
    await commitBufferedPersistenceWrites([key]);
    expect(writes()).toHaveLength(1);
    expect(localStorage.getItem(key)).toContain('已完成');
  });

  it('strips inline data url media from pending message payloads', async () => {
    const { __messageRuntimePersistenceForTests } = await import('./useMessageStore');
    const { buildPersistedMessageState } = __messageRuntimePersistenceForTests;
    const dataUrl = `data:image/png;base64,${'a'.repeat(6000)}`;
    const persisted = buildPersistedMessageState({
      messageWindowsByChatId: {},
      pendingOperations: [{
        id: 'op-1',
        kind: 'create',
        chatId: 'chat-1',
        localMessageId: 'msg-1',
        payload: message({
          metadata: {
            attachments: [{
              id: 'att-1',
              kind: 'image',
              status: 'ready',
              url: dataUrl,
              altText: '测试图片',
              createdAt: 1,
              updatedAt: 1,
            }],
          },
        }),
        createdAt: 1,
        attemptCount: 0,
        status: 'pending',
      }],
    });

    expect(JSON.stringify(persisted)).not.toContain('data:image/png;base64');
    expect(persisted.pendingOperations[0]?.payload?.metadata).toMatchObject({
      attachments: [{ altText: '测试图片', kind: 'image', status: 'ready' }],
    });
  });

  it('keeps other chat windows stable when a message is committed', async () => {
    const { useMessageStore } = await import('./useMessageStore');
    const upsert = useMessageStore.getState().upsertMessage;
    upsert(message({ id: 'nearby', chatId: 'chat-2' }));
    const before = useMessageStore.getState();

    upsert(message({ content: '另一会话的新消息' }));
    const after = useMessageStore.getState();
    expect(after.messageWindowsByChatId['chat-2']).toBe(before.messageWindowsByChatId['chat-2']);
    expect(after.messageWindowsByChatId['chat-1']?.messages[0]?.content).toBe('另一会话的新消息');
  });

  it.each(['image', 'video'] as const)('keeps ready inline %s urls in the local message window cache', async (kind) => {
    const { __messageRuntimePersistenceForTests } = await import('./useMessageStore');
    const { buildPersistedMessageState } = __messageRuntimePersistenceForTests;
    const dataUrl = `data:${kind === 'video' ? 'video/mp4' : 'image/png'};base64,${'b'.repeat(6000)}`;
    const persisted = buildPersistedMessageState({
      messageWindowsByChatId: {
        'chat-1': {
          messages: [message({
            metadata: {
              attachments: [{
                id: 'att-1',
                kind,
                videoDescription: kind === 'video' ? '观察' : undefined,
                status: 'ready',
                url: dataUrl,
                altText: '测试图片',
                createdAt: 1,
                updatedAt: 1,
              }],
            },
          })],
          lastSyncedAt: 1,
          updatedAt: 1,
        },
      },
      pendingOperations: [],
    });

    expect(persisted.messageWindowsByChatId['chat-1']?.messages[0]?.metadata?.attachments?.[0]?.url).toBe(dataUrl);
  });
});
