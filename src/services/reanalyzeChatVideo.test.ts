import { afterEach, expect, it, vi } from 'vitest';
import type { Message, MessageAttachment } from '../types/message';
import type { AIModelProfile } from '../types/settings';
import { reanalyzeChatVideo } from './reanalyzeChatVideo';
import { videoWork } from './videoWork';

const state = vi.hoisted(() => ({
  messages: [] as Message[], messageWindowsByChatId: {}, upsertMessage: vi.fn(),
}));
vi.mock('../stores/useMessageStore', () => ({ useMessageStore: { getState: () => state } }));
vi.mock('./richMessageMedia', () => ({ isLocalOnlyMediaMode: () => true }));

const clip: MessageAttachment = { id: 'clip', kind: 'video', status: 'ready', mimeType: 'video/mp4',
  url: 'data:video/mp4;base64,AQID', videoDescription: '旧描述', altText: '视频', createdAt: 1, updatedAt: 1 };
const message: Message = { id: 'message', chatId: 'chat', type: 'user', senderId: 'user', senderName: '我',
  content: '配文', timestamp: 1, emotion: 0, isDeleted: false, metadata: { attachments: [clip] } };
const profile: AIModelProfile = { id: 'profile', name: '视频', type: 'videoUnderstanding', provider: 'custom',
  model: 'video', apiKey: 'fixture', baseUrl: 'https://example.test/v1', videoInputVerified: true };

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

it.each([false, true])('refreshes only the matching live attachment (deleted during request: %s)', async deleted => {
  state.messages = [message];
  const send = vi.fn(async () => {
    state.messages = [{ ...message, isDeleted: deleted }];
    return Response.json({ choices: [{ message: { content: '新描述' } }] });
  });
  vi.stubGlobal('fetch', send);
  const pending = reanalyzeChatVideo(message, clip, profile);
  expect(videoWork.getState().busy).toBe(true);
  await expect(reanalyzeChatVideo(message, clip, profile)).rejects.toThrow('正在理解');
  if (deleted) {
    await expect(pending).rejects.toThrow('已变更');
    expect(state.upsertMessage).not.toHaveBeenCalled();
  } else {
    await pending;
    expect(state.upsertMessage).toHaveBeenCalledWith(expect.objectContaining({
      id: message.id, content: '配文', metadata: { attachments: [expect.objectContaining({
        id: clip.id, url: clip.url, videoDescription: '新描述',
      })] },
    }), { replaceAttachments: true });
  }
  expect(videoWork.getState().busy).toBe(false);
  expect(send).toHaveBeenCalledTimes(1);
});
