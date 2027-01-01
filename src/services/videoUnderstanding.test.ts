import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Message, MessageAttachment } from '../types/message';
import type { AIModelProfile } from '../types/settings';
import { api } from './api';
import { formatVideoUsage, readVideoUsage } from './videoUsage';
import { generateResponse, testConnection } from './aiClient';
import { projectConversationForModel } from './conversationProjection';
import { describeChatVideo, prepareChatVideo } from './videoUnderstanding';

const config: AIModelProfile = {
  id: 'video', name: 'Video', type: 'videoUnderstanding', provider: 'custom',
  apiKey: 'fixture', baseUrl: 'https://example.test/v1', model: 'vision', videoInputVerified: true,
};
const video: MessageAttachment = { id: 'clip', kind: 'video', status: 'ready', mimeType: 'video/mp4',
  url: 'data:video/mp4;base64,AQID', altText: '视频', createdAt: 1, updatedAt: 1 };
const response = (content: string) => Response.json({ choices: [{ message: { content } }] });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('video understanding', () => {
  it.each(['official-acedata', 'official-volcengine', 'official-2'])('uses authenticated %s without a personal key', async provider => {
    const official = { ...config, provider, baseUrl: '/api/ai', apiKey: '' };
    const reply = (content: string) => Response.json({ choices: [{ message: { content } }], usage: {
      total_tokens: 86, prompt_tokens: 80, completion_tokens: 6, platformCharge: { chargedAmount: 0.125, billingUnit: 'point' },
    } });
    const send = vi.spyOn(api, 'fetchWithAuth').mockResolvedValueOnce(reply('red')).mockResolvedValueOnce(reply('海边'));
    expect(await testConnection(official)).toMatchObject({ success: true, videoUsage: { chargedAmount: 0.125 } });
    const result = await describeChatVideo(official, video, '', new AbortController().signal);
    expect(formatVideoUsage(result.videoUsage)).toBe('实扣 0.125P · 输入 80 · 输出 6 · 共 86 Token');
    const body = JSON.parse(String(send.mock.calls[1][1]?.body));
    expect(body.provider).toBe(provider);
    expect(body.metadata.aiUsage.type).toBe('video_understanding');
    expect(body.messages[1].content[1]).toEqual({ type: 'video_url', video_url: { url: video.url } });
  });

  it.each([[401, '认证失败'], [400, '拒绝了视频请求'], [429, '过于频繁']] as const)('explains upstream %s without showing raw diagnostics', async (status, hint) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(api, 'fetchWithAuth').mockResolvedValueOnce(Response.json({
      detail: JSON.stringify({ upstreamStatus: status, upstreamMessage: 'private detail' }),
    }, { status: 502 }));
    const result = await testConnection({ ...config, provider: 'official-volcengine', baseUrl: '/api/ai', apiKey: '' });
    expect(result.success).toBe(false);
    expect(String(result.error)).toContain(hint);
    expect(String(result.error)).not.toContain('private detail');
  });

  it('does not present third-party costs as platform deductions', () => {
    const usage = readVideoUsage({ totalTokenCount: 11, platformCharge: { chargedAmount: 22, billingUnit: 'point' } }, false);
    expect(formatVideoUsage(usage)).toBe('共 11 Token');
    expect(formatVideoUsage(undefined)).toBe('暂无用量数据');
  });

  it('tests with a real clip and rejects an incorrect observation', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(response('red')).mockResolvedValueOnce(response('green'));
    vi.stubGlobal('fetch', fetch);
    expect(await testConnection(config)).toMatchObject({ success: true });
    const url = JSON.parse(fetch.mock.calls[0][1].body).messages[1].content[1].video_url.url;
    expect(url).toMatch(/^data:video\/mp4;base64,/);
    expect(atob(url.split(',')[1]).slice(4, 8)).toBe('ftyp');
    expect(await testConnection(config)).toMatchObject({ success: false });
  });

  it.each(['', '它在做什么？'])('sends only the description to text chat and reuses it in history (%s)', async content => {
    const fetch = vi.fn().mockResolvedValueOnce(response('小猫跳上桌子')).mockResolvedValueOnce(response('好可爱'));
    vi.stubGlobal('fetch', fetch);
    const attachment = await describeChatVideo(config, video, content, new AbortController().signal);
    expect(JSON.parse(fetch.mock.calls[0][1].body).messages[1].content).toEqual([
      { type: 'text', text: content ? '用户配文：' + content : '请描述这段视频。' }, { type: 'video_url', video_url: { url: video.url } },
    ]);
    const message: Message = { id: 'm', chatId: 'c', senderId: 'user', senderName: '我', type: 'user',
      emotion: 0, timestamp: 1, isDeleted: false, content, metadata: { attachments: [attachment] } };
    const input = { messages: [message], characters: new Map() };
    const projected = projectConversationForModel(input);
    await generateResponse({ ...config, model: 'text' }, 'chat', projected);
    expect(fetch.mock.calls[1][1].body).toContain('小猫跳上桌子');
    expect(fetch.mock.calls[1][1].body).not.toContain('base64');
    expect(message.content).toBe(content);
    expect(projectConversationForModel(input)).toEqual(projected);
    const room = projectConversationForModel({ ...input, options: { chatType: 'group', historyFormat: 'room-record' } });
    expect(room[0].content).toContain('小猫跳上桌子');
    expect(room[0].content).not.toContain('base64');
    expect(projectConversationForModel({ ...input, messages: [{ ...message, isDeleted: true }] })).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('sends Gemini inline video, never an image', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ candidates: [{ content: { parts: [{ text: '海边' }] } }] }));
    vi.stubGlobal('fetch', fetch);
    await describeChatVideo({ ...config, provider: 'google' }, video, '', new AbortController().signal);
    expect(JSON.parse(fetch.mock.calls[0][1].body).contents[0].parts[1]).toEqual({
      inlineData: { mimeType: 'video/mp4', data: 'AQID' },
    });
  });

  it.each([false, undefined])('blocks sending after a failed or missing test (%s)', async videoInputVerified => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(describeChatVideo({ ...config, videoInputVerified }, video, '', new AbortController().signal))
      .rejects.toThrow('测试视频理解模型');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps files at the upload limit unchanged and honors cancellation', async () => {
    const file = new File([new Uint8Array(12 * 1024 * 1024)], 'video.webm', { type: 'video/webm' });
    const controller = new AbortController();
    const progress = vi.fn();
    expect(await prepareChatVideo(file, controller.signal, progress)).toBe(file);
    expect(progress).not.toHaveBeenCalled();
    controller.abort();
    await expect(prepareChatVideo(file, controller.signal, progress)).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('rejects empty and unsupported files and incomplete profiles', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    for (const file of [new File([], 'empty', { type: 'video/mp4' }), new File(['x'], 'x')]) {
      await expect(prepareChatVideo(file, new AbortController().signal, vi.fn())).rejects.toThrow();
    }
    await expect(describeChatVideo(null, video, '', new AbortController().signal)).rejects.toThrow();
    await expect(describeChatVideo({ ...config, apiKey: '' }, video, '', new AbortController().signal)).rejects.toThrow('测试视频理解模型');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not cache empty responses and allows retry', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(response('  ')).mockResolvedValueOnce(response('小狗'));
    vi.stubGlobal('fetch', fetch);
    const send = () => describeChatVideo(config, video, '', new AbortController().signal);
    await expect(send()).rejects.toThrow();
    expect(video.videoDescription).toBeUndefined();
    expect((await send()).videoDescription).toBe('小狗');
  });
});

it('accepts formatted color words and distinguishes empty replies from wrong observations', async () => {
  const send = vi.spyOn(api, 'fetchWithAuth').mockResolvedValueOnce(response('**Red**.')).mockResolvedValueOnce(response(''));
  const official = { ...config, provider: 'official-moacode', baseUrl: '/api/ai', model: 'gemini-3.8-flash' };
  expect((await testConnection(official)).success).toBe(true);
  expect(JSON.parse(String(send.mock.calls[0][1]?.body))).toMatchObject({ provider: 'official-2', max_tokens: 1600 });
  expect(String((await testConnection(official)).error)).toContain('没有返回视频识别文字');
});

it('keeps recent observations intact while bounding older video history', () => {
  const messages: Message[] = Array.from({ length: 5 }, (_, index) => ({
    id: String(index), chatId: 'room', type: 'user', senderId: 'user', senderName: '我',
    emotion: 0, timestamp: index, isDeleted: false, content: '配文' + index,
    metadata: { attachments: [{ ...video, videoDescription: '猫'.repeat(300) + '结尾' + index }] },
  }));
  const text = JSON.stringify(projectConversationForModel({ messages, characters: new Map() }));
  expect(text).not.toContain('结尾0');
  expect(text).toContain('配文0');
  expect(text).toContain('结尾4');
  expect(messages[0].metadata?.attachments?.[0].videoDescription).toContain('结尾0');
});

it('retains structured video details while keeping model context readable', async () => {
  const data = { summary: '白船靠岸', story: '船只回港', tags: ['码头'], interpretation: '可能表现归途',
    timeline: [{ start: 1, end: 3, event: '船员抛出缆绳' }] };
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(JSON.stringify(data))));
  const result = await describeChatVideo(config, video, '', new AbortController().signal);
  expect(result.videoInsight).toMatchObject(data);
  expect(result.videoDescription).toContain('1–3 秒 · 船员抛出缆绳');
  expect(result.videoDescription).not.toContain('timeline');
});
