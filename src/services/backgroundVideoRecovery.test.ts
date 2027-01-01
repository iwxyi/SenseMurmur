import { pendingImageUpload } from './referenceImageCache';
import { describe, expect, it, vi } from 'vitest';
import type { Message } from '../types/message';
import { findPendingVideoMessages, recoverBackgroundVideoTasks } from './backgroundVideoRecovery';
import { useChatStore } from '../stores/useChatStore';
import { __messageRuntimePersistenceForTests, useMessageStore } from '../stores/useMessageStore';
import { useSettingsStore } from '../stores/useSettingsStore';
import { getRichMediaQueueSnapshot, processRichMessageMedia } from './richMessageMedia';
import { readAuthSnapshot } from './authSnapshot';
import { isCloudSyncEnabled } from './cloudSyncPreference';

vi.mock('./richMessageMedia', () => ({ processRichMessageMedia: vi.fn().mockResolvedValue(undefined), getRichMediaQueueSnapshot: vi.fn(() => []) }));
vi.mock('./authSnapshot', async (importOriginal) => ({
  ...await importOriginal<typeof import('./authSnapshot')>(),
  readAuthSnapshot: vi.fn(() => ({ mode: 'cloud' })),
}));
vi.mock('./cloudSyncPreference', async (importOriginal) => ({
  ...await importOriginal<typeof import('./cloudSyncPreference')>(),
  isCloudSyncEnabled: vi.fn(() => true),
}));

function message(id: string, status: 'generating' | 'queued', taskId?: string): Message {
  return { id, chatId: 'chat', type: 'ai', senderId: 'assistant', senderName: '助手', content: '', emotion: 0, timestamp: 1,
    serverId: `server-${id}`, metadata: { attachments: [{ id: `video-${id}`, kind: 'video', status,
      altText: '视频', mediaTaskId: taskId, createdAt: 1, updatedAt: 1 }] } };
}

function musicMessage(id: string, taskId: string): Message {
  return { ...message(id, 'generating', taskId), metadata: { attachments: [{ id: `audio-${id}`, kind: 'audio', audioPurpose: 'music_generation', status: 'generating',
    altText: '音乐', mediaTaskId: taskId, createdAt: 1, updatedAt: 1 }] } };
}

function imageMessage(id: string, taskId?: string): Message {
  return { ...message(id, 'generating', taskId), metadata: { attachments: [{ id: `image-${id}`, kind: 'image', status: 'generating',
    altText: '图片', executionQuoteId: 'approved-quote', mediaTaskId: taskId,
    generationJobId: `request-${id}`, createdAt: 1, updatedAt: 1 }] } };
}

describe('background video recovery', () => {
  it('keeps an older generating video visible after cached chat eviction', () => {
    const pending = message('old-video', 'generating', 'task-old');
    const messageWindowsByChatId = Object.fromEntries([
      ['chat', { messages: [pending], lastSyncedAt: 1, updatedAt: 1 }],
      ...Array.from({ length: 13 }, (_, index) => [`recent-${index}`, {
        messages: [], lastSyncedAt: index + 2, updatedAt: index + 2,
      }] as const),
    ]);
    const persisted = __messageRuntimePersistenceForTests.buildPersistedMessageState({ messageWindowsByChatId, pendingOperations: [] });
    expect(Object.keys(persisted.messageWindowsByChatId)).toHaveLength(12);
    expect(findPendingVideoMessages(Object.values(persisted.messageWindowsByChatId).flatMap((window) => window.messages), new Set(['chat']), true))
      .toEqual([expect.objectContaining({ id: pending.id, serverId: pending.serverId })]);
  });
  it('retains every recoverable video even when active jobs exceed the chat cache limit', () => {
    const pending = Array.from({ length: 13 }, (_, index) => ({ ...message(`pending-${index}`, 'generating', `task-${index}`), chatId: `chat-${index}` }));
    const messageWindowsByChatId = Object.fromEntries(pending.map((item, index) => [item.chatId, {
      messages: [item], lastSyncedAt: index + 1, updatedAt: index + 1,
    }]));
    const persisted = __messageRuntimePersistenceForTests.buildPersistedMessageState({ messageWindowsByChatId, pendingOperations: [] });
    expect(Object.keys(persisted.messageWindowsByChatId)).toHaveLength(13);
    expect(findPendingVideoMessages(Object.values(persisted.messageWindowsByChatId).flatMap((window) => window.messages),
      new Set(pending.map((item) => item.chatId)), true)).toHaveLength(13);
  });
  it('retains accepted music even when its chat cache exceeds the window limit', () => {
    const music = musicMessage('old-music', 'music-task');
    const messageWindowsByChatId = Object.fromEntries([
      ['chat', { messages: [music], lastSyncedAt: 1, updatedAt: 1 }],
      ...Array.from({ length: 13 }, (_, index) => [`recent-${index}`, { messages: [], lastSyncedAt: index + 2, updatedAt: index + 2 }] as const),
    ]);
    const persisted = __messageRuntimePersistenceForTests.buildPersistedMessageState({ messageWindowsByChatId, pendingOperations: [] });
    expect(findPendingVideoMessages(Object.values(persisted.messageWindowsByChatId).flatMap((window) => window.messages), new Set(['chat']), true))
      .toEqual([expect.objectContaining({ id: music.id })]);
  });
  it('retains an approved async image in an older chat window', () => {
    const image = imageMessage('old-image', 'image-task');
    const messageWindowsByChatId = Object.fromEntries([
      ['chat', { messages: [image], lastSyncedAt: 1, updatedAt: 1 }],
      ...Array.from({ length: 13 }, (_, index) => [`recent-${index}`, { messages: [], lastSyncedAt: index + 2, updatedAt: index + 2 }] as const),
    ]);
    const persisted = __messageRuntimePersistenceForTests.buildPersistedMessageState({ messageWindowsByChatId, pendingOperations: [] });
    expect(findPendingVideoMessages(Object.values(persisted.messageWindowsByChatId).flatMap((window) => window.messages), new Set(['chat']), true))
      .toEqual([expect.objectContaining({ id: image.id })]);
  });
  it('selects each accepted task once without restarting queued generation', () => {
    const accepted = message('accepted', 'generating', 'task-1');
    const submitting: Message = { ...message('submitting', 'generating'), metadata: { attachments: [{
      ...message('submitting', 'generating').metadata!.attachments![0], generationJobId: 'media-gen-saved',
    }] } };
    expect(findPendingVideoMessages([
      { ...message('accepted', 'queued'), metadata: { attachments: [{ ...message('accepted', 'queued').metadata!.attachments![0], updatedAt: 0 }] } },
      accepted, accepted, submitting, message('queued', 'queued'), message('missing-task', 'generating'),
      { ...message('deleted', 'generating', 'task-2'), isDeleted: true },
      { ...message('other-chat', 'generating', 'task-3'), chatId: 'other' },
    ], new Set(['chat']), true)).toEqual([expect.objectContaining(accepted), submitting]);
  });

  it('includes accepted music tasks in the same reload recovery queue', () => {
    const music = musicMessage('music', 'music-task');
    expect(findPendingVideoMessages([music], new Set(['chat']), true)).toEqual([music]);
  });
  it('includes accepted and request-key-only async images without reviving ordinary queued images', () => {
    const accepted = imageMessage('accepted-image', 'image-task');
    const submitting = imageMessage('submitting-image');
    const ordinary = { ...imageMessage('ordinary-image'), metadata: { attachments: [{
      ...imageMessage('ordinary-image').metadata!.attachments![0], executionQuoteId: undefined, mediaTaskId: undefined,
    }] } };
    expect(findPendingVideoMessages([accepted, submitting, ordinary], new Set(['chat']), true)).toEqual([accepted, submitting]);
  });

  it('resumes a queued check for an already accepted video without submitting a new request', () => {
    const checking = message('checking', 'queued', 'accepted-task');
    expect(findPendingVideoMessages([checking], new Set(['chat']), true)).toEqual([checking]);
    expect(findPendingVideoMessages([message('never-submitted', 'queued')], new Set(['chat']), true)).toEqual([]);
  });

  it('does not revive a task after a newer message copy marks it complete', () => {
    const generating = message('same', 'generating', 'task-1');
    const ready: Message = { ...generating, metadata: { attachments: [{
      ...generating.metadata!.attachments![0], status: 'ready', mediaTaskId: undefined, updatedAt: 2,
    }] } };
    expect(findPendingVideoMessages([generating, ready], new Set(['chat']), true)).toEqual([]);
  });

  it('recovers a second pending attachment when message copies have different latest updates', () => {
    const first = message('multi', 'generating', 'task-video');
    const firstAttachment = first.metadata!.attachments![0];
    const musicAttachment = { ...musicMessage('multi', 'task-music').metadata!.attachments![0], updatedAt: 5 };
    const firstCopy = { ...first, metadata: { attachments: [
      { ...firstAttachment, status: 'ready' as const, url: '/video.mp4', updatedAt: 4 },
      musicAttachment,
    ] } };
    const secondCopy = { ...first, metadata: { attachments: [
      { ...firstAttachment, status: 'ready' as const, url: '/video.mp4', updatedAt: 6 },
      { ...musicAttachment, updatedAt: 2 },
    ] } };

    expect(findPendingVideoMessages([firstCopy, secondCopy], new Set(['chat']), true)[0]?.metadata?.attachments)
      .toEqual(expect.arrayContaining([expect.objectContaining({ id: musicAttachment.id, status: 'generating', updatedAt: 5 })]));
  });

  it('does not revive a completed attachment from an older copy of the same message', () => {
    const pending = message('completed-copy', 'generating', 'task-video');
    const newer = { ...pending, metadata: { attachments: [
      { ...pending.metadata!.attachments![0], status: 'ready' as const, url: '/video.mp4', updatedAt: 7 },
    ] } };
    expect(findPendingVideoMessages([newer, pending], new Set(['chat']), true)).toEqual([]);
  });

  it('prefers the synced copy when attachment versions match', () => {
    const synced = message('same-version', 'generating', 'task-1');
    const local = { ...synced, serverId: undefined };
    expect(findPendingVideoMessages([local, synced], new Set(['chat']), true)).toEqual([expect.objectContaining(synced)]);
  });

  it('does not resume a deleted copy with the same attachment version', () => {
    const generating = message('deleted-copy', 'generating', 'task-1');
    expect(findPendingVideoMessages([generating, { ...generating, isDeleted: true }], new Set(['chat']), true)).toEqual([]);
    expect(findPendingVideoMessages([{ ...generating, isDeleted: true }, generating], new Set(['chat']), true)).toEqual([]);
  });

  it('resumes a task from the message window after store rehydration', async () => {
    vi.mocked(processRichMessageMedia).mockClear();
    vi.mocked(readAuthSnapshot).mockReturnValue({ mode: 'cloud' } as ReturnType<typeof readAuthSnapshot>);
    vi.mocked(isCloudSyncEnabled).mockReturnValue(true);
    vi.spyOn(useChatStore.persist, 'hasHydrated').mockReturnValue(true);
    vi.spyOn(useSettingsStore.persist, 'hasHydrated').mockReturnValue(true);
    useChatStore.setState({ chats: [{ id: 'chat', deletedAt: null } as ReturnType<typeof useChatStore.getState>['chats'][number]] });
    const pending = message('rehydrated', 'generating', 'task-rehydrated');
    const persisted = __messageRuntimePersistenceForTests.buildPersistedMessageState({
      messageWindowsByChatId: { chat: { messages: [pending], lastSyncedAt: 1, updatedAt: 1 } },
      pendingOperations: [],
    });
    const originalStorage = useMessageStore.persist.getOptions().storage;
    useMessageStore.persist.setOptions({ storage: {
      getItem: async () => ({ state: persisted, version: useMessageStore.persist.getOptions().version }),
      setItem: () => undefined,
      removeItem: () => undefined,
    } as typeof originalStorage });
    try {
      useMessageStore.setState({ messages: [], messageWindowsByChatId: {} });
      await useMessageStore.persist.rehydrate();
      expect(useMessageStore.getState().messageWindowsByChatId.chat?.messages).toContainEqual(expect.objectContaining({
        id: pending.id,
        serverId: pending.serverId,
        metadata: pending.metadata,
      }));
      expect(await recoverBackgroundVideoTasks()).toBe(1);
      expect(processRichMessageMedia).toHaveBeenCalledWith(expect.objectContaining({
        message: expect.objectContaining({ id: pending.id, serverId: pending.serverId }),
        attachmentIds: ['video-rehydrated'],
      }));
    } finally {
      useMessageStore.persist.setOptions({ storage: originalStorage });
    }
  });

  it('resumes after cloud sync supplies the server message ID and schedules the task once', async () => {
    vi.mocked(processRichMessageMedia).mockClear();
    vi.mocked(readAuthSnapshot).mockReturnValue({ mode: 'cloud' } as ReturnType<typeof readAuthSnapshot>);
    vi.mocked(isCloudSyncEnabled).mockReturnValue(true);
    vi.spyOn(useChatStore.persist, 'hasHydrated').mockReturnValue(true);
    vi.spyOn(useMessageStore.persist, 'hasHydrated').mockReturnValue(true);
    vi.spyOn(useSettingsStore.persist, 'hasHydrated').mockReturnValue(true);
    useChatStore.setState({ chats: [{ id: 'chat', deletedAt: null } as ReturnType<typeof useChatStore.getState>['chats'][number]] });
    const pending = { ...message('late-sync', 'generating', 'task-1'), serverId: undefined };
    useMessageStore.setState({ messages: [pending], messageWindowsByChatId: {} });
    expect(await recoverBackgroundVideoTasks()).toBe(0);
    expect(processRichMessageMedia).not.toHaveBeenCalled();
    useMessageStore.setState({ messages: [{ ...pending, serverId: 'server-late-sync' }] });
    await vi.waitFor(() => expect(processRichMessageMedia).toHaveBeenCalledTimes(1));
    useMessageStore.setState({ messages: [{ ...pending, serverId: 'server-late-sync' }] });
    await Promise.resolve();
    expect(processRichMessageMedia).toHaveBeenCalledTimes(1);
  });

  it('only resumes uploads for pending images stored on this device', async () => {
    vi.mocked(processRichMessageMedia).mockClear();
    vi.mocked(isCloudSyncEnabled).mockReturnValue(true);
    vi.mocked(readAuthSnapshot).mockReturnValue({ mode: 'cloud' } as ReturnType<typeof readAuthSnapshot>);
    vi.spyOn(useChatStore.persist, 'hasHydrated').mockReturnValue(true);
    vi.spyOn(useMessageStore.persist, 'hasHydrated').mockReturnValue(true);
    vi.spyOn(useSettingsStore.persist, 'hasHydrated').mockReturnValue(true);
    useChatStore.setState({ chats: [{ id: 'chat', deletedAt: null } as ReturnType<typeof useChatStore.getState>['chats'][number]] });
    const saved = imageMessage('pending-original');
    saved.metadata!.attachments = ['local-photo', 'other-photo'].map(id => ({
      id, kind: 'image', status: 'failed', altText: '原图', createdAt: 1, updatedAt: 2,
      pendingImageUpload: true, generationJobId: 'upload-only',
    }));
    await pendingImageUpload('chat', 'local-photo', 'upload-only', 'data:image/jpeg;base64,AQID');
    useMessageStore.setState({ messages: [saved], messageWindowsByChatId: {} });
    await recoverBackgroundVideoTasks();
    await vi.waitFor(() => expect(processRichMessageMedia).toHaveBeenCalledWith(expect.objectContaining({
      attachmentIds: ['local-photo'], message: saved,
    })));
    await pendingImageUpload('chat', 'local-photo', 'upload-only', null);
  });

  it('schedules a persisted submitting request key for server reconciliation', async () => {
    vi.mocked(processRichMessageMedia).mockClear();
    vi.mocked(readAuthSnapshot).mockReturnValue({ mode: 'cloud' } as ReturnType<typeof readAuthSnapshot>);
    vi.mocked(isCloudSyncEnabled).mockReturnValue(true);
    vi.spyOn(useChatStore.persist, 'hasHydrated').mockReturnValue(true);
    vi.spyOn(useMessageStore.persist, 'hasHydrated').mockReturnValue(true);
    vi.spyOn(useSettingsStore.persist, 'hasHydrated').mockReturnValue(true);
    useChatStore.setState({ chats: [{ id: 'chat', deletedAt: null } as ReturnType<typeof useChatStore.getState>['chats'][number]] });
    const submitting = message('request-key', 'generating');
    submitting.metadata!.attachments![0].generationJobId = 'media-gen-original';
    useMessageStore.setState({ messages: [submitting], messageWindowsByChatId: {} });
    await recoverBackgroundVideoTasks();
    await vi.waitFor(() => expect(processRichMessageMedia).toHaveBeenCalledWith(expect.objectContaining({
      message: submitting, attachmentIds: ['video-request-key'],
    })));
  });

  it('rechecks the same accepted task after polling stops without dispatching an active poll twice', async () => {
    vi.mocked(processRichMessageMedia).mockClear();
    vi.mocked(getRichMediaQueueSnapshot).mockReturnValue([]);
    vi.mocked(readAuthSnapshot).mockReturnValue({ mode: 'cloud' } as ReturnType<typeof readAuthSnapshot>);
    vi.mocked(isCloudSyncEnabled).mockReturnValue(true);
    vi.spyOn(useChatStore.persist, 'hasHydrated').mockReturnValue(true);
    vi.spyOn(useMessageStore.persist, 'hasHydrated').mockReturnValue(true);
    vi.spyOn(useSettingsStore.persist, 'hasHydrated').mockReturnValue(true);
    useChatStore.setState({ chats: [{ id: 'chat', deletedAt: null } as ReturnType<typeof useChatStore.getState>['chats'][number]] });
    const pending = message('retry-original', 'generating', 'task-original');
    useMessageStore.setState({ messages: [pending], messageWindowsByChatId: {} });
    await recoverBackgroundVideoTasks();
    await vi.waitFor(() => expect(processRichMessageMedia).toHaveBeenCalledTimes(1));
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 61_000);
    try {
      vi.mocked(getRichMediaQueueSnapshot).mockReturnValue([{ messageId: pending.id, attachmentId: `video-${pending.id}`,
        kind: 'video', lane: 'video', status: 'generating', position: 1, total: 1 }]);
      useMessageStore.setState({ messages: [{ ...pending }] });
      await Promise.resolve();
      expect(processRichMessageMedia).toHaveBeenCalledTimes(1);
      vi.mocked(getRichMediaQueueSnapshot).mockReturnValue([]);
      useMessageStore.setState({ messages: [{ ...pending }] });
      await vi.waitFor(() => expect(processRichMessageMedia).toHaveBeenCalledTimes(2));
      expect(vi.mocked(processRichMessageMedia).mock.calls[1][0].message.metadata?.attachments?.[0].mediaTaskId).toBe('task-original');
    } finally {
      clock.mockRestore();
      vi.mocked(getRichMediaQueueSnapshot).mockReturnValue([]);
    }
  });

  it('does not scan cached media when only the active text changes', async () => {
    const plain = { ...message('text-only', 'queued'), metadata: undefined };
    useMessageStore.setState({ messages: [plain], messageWindowsByChatId: {} });
    await recoverBackgroundVideoTasks();
    vi.mocked(getRichMediaQueueSnapshot).mockClear();

    for (const content of ['新', '新消息']) {
      useMessageStore.setState({ messages: [{ ...plain, content, isStreaming: true }] });
      await Promise.resolve();
    }
    expect(getRichMediaQueueSnapshot).not.toHaveBeenCalled();
  });

});
