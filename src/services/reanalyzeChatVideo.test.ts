import { afterEach, expect, it, vi } from 'vitest';
import type { Message, MessageAttachment } from '../types/message';
import type { AIModelProfile } from '../types/settings';
import { reanalyzeChatVideo } from './reanalyzeChatVideo';
import { api } from './api';
import { videoWork } from './videoWork';

const state = vi.hoisted(() => ({
  messages: [] as Message[], messageWindowsByChatId: {}, upsertMessage: vi.fn(),
}));
vi.mock('../stores/useMessageStore', () => ({ useMessageStore: { getState: () => state } }));
vi.mock('./richMessageMedia', () => ({ isLocalOnlyMediaMode: vi.fn(() => true) }));

const clip: MessageAttachment = { id: 'clip', kind: 'video', status: 'ready', mimeType: 'video/mp4',
  url: 'data:video/mp4;base64,AQID', videoDescription: '旧描述', altText: '视频', createdAt: 1, updatedAt: 1 };
const message: Message = { id: 'message', chatId: 'chat', type: 'user', senderId: 'user', senderName: '我',
  content: '配文', timestamp: 1, emotion: 0, isDeleted: false, metadata: { attachments: [clip] } };
const profile: AIModelProfile = { id: 'profile', name: '视频', type: 'videoUnderstanding', provider: 'custom',
  model: 'video', apiKey: 'fixture', baseUrl: 'https://example.test/v1', videoInputVerified: true };

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); vi.restoreAllMocks(); });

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

it('recovers the same official analysis after metadata sync fails without re-uploading', async () => {
  const { isLocalOnlyMediaMode } = await import('./richMessageMedia');
  vi.mocked(isLocalOnlyMediaMode).mockReturnValue(false);
  const official = { ...profile, provider: 'official-2', baseUrl: '/api/ai' };
  const result = { choices: [{ message: { content: '已完成的观察' } }] };
  const send = vi.spyOn(api, 'fetchWithAuth')
    .mockResolvedValueOnce(Response.json({ state: 'missing' }))
    .mockResolvedValueOnce(Response.json(result))
    .mockResolvedValueOnce(Response.json({ state: 'completed', result }));
  const save = vi.spyOn(api, 'updateMessageMetadata').mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ success: true });
  state.messages = [message];
  await expect(reanalyzeChatVideo(message, clip, official)).rejects.toThrow('offline');
  expect(state.upsertMessage).not.toHaveBeenCalled();
  await reanalyzeChatVideo(message, clip, official);
  expect(send.mock.calls.map(call => call[1]?.method)).toEqual(['GET', 'POST', 'GET']);
  const id = JSON.parse(String(send.mock.calls[1][1]?.body)).videoRequestId;
  expect(send.mock.calls[0][0]).toContain('/video-understanding/' + id);
  expect(send.mock.calls[2][0]).toBe(send.mock.calls[0][0]);
  expect(save).toHaveBeenCalledTimes(2);
  expect(state.upsertMessage).toHaveBeenCalledTimes(1);
});
