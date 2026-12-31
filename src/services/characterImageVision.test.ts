import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_AI_PROFILE, DEFAULT_IMAGE_AI_PROFILE } from '../types/settings';
import { normalizeCharacterVisualIdentity } from '../types/character';
import { describePortrait, portraitVisionProfile } from './characterImageVision';
import { generateResponse } from './aiClient';
import { activeCallCamera, avatarCallCamera } from './avatarCall';

vi.mock('./aiClient', () => ({ generateResponse: vi.fn() }));
vi.mock('../utils/avatarUpload', () => ({ readDataUrl: vi.fn(async () => 'data:image/png;base64,AQID'), prepareAvatarUploadDataUrl: vi.fn(async () => 'data:image/webp;base64,AQID') }));

const vision = { ...DEFAULT_AI_PROFILE, provider: 'official-1', model: 'deepseek-v4-flash',
  type: 'text' as const, id: 'vision', isDefault: false, inputCapabilities: { imageInput: true } };
const signal = new AbortController().signal;
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); });

it('prefers an enabled image reader and skips disabled and text-only models', async () => {
  const text = { ...vision, id: 'text', model: 'deepseek-v4-pro' };
  const other = { ...vision, id: 'other', isDefault: true };
  const unavailable = [DEFAULT_IMAGE_AI_PROFILE, text, { ...vision, inputCapabilities: { imageInput: false } }];
  expect(portraitVisionProfile(unavailable)).toBeUndefined();
  expect(portraitVisionProfile([...unavailable, vision, other], vision)).toBe(vision);
  expect(portraitVisionProfile([vision, other], text)).toBe(other);
  expect(await describePortrait(undefined, { url: 'data:image/png;base64,AQID', generationPrompt: '全身' }, signal)).toBeUndefined();
  expect(generateResponse).not.toHaveBeenCalled();
});

it('inspects a single image once and reuses its stored observation across calls', async () => {
  vi.mocked(generateResponse).mockResolvedValueOnce(' 半身，双肘入镜。 ');
  const visionDescription = await describePortrait(vision, { url: 'data:image/png;base64,AQID', generationPrompt: '全身' }, signal);
  const identity = normalizeCharacterVisualIdentity({ referenceImages: [{
    id: 'a', assetId: 'a', url: '/image', label: '窗边', generationPrompt: '全身', visionDescription, createdAt: 1,
  }] });
  for (let i = 0; i < 3; i++) expect(avatarCallCamera(identity.referenceImages?.[0])).toBe('半身，双肘入镜。');
  expect(generateResponse).toHaveBeenCalledTimes(1);
  expect(vi.mocked(generateResponse).mock.calls[0][1]).toContain('实际画风');
  expect(vi.mocked(generateResponse).mock.calls[0][2]).toEqual([expect.objectContaining({
    content: expect.stringContaining('全身'), attachments: [{ url: 'data:image/webp;base64,AQID' }],
  })]);
});

it('allows saving on a failed inspection but propagates user cancellation', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.mocked(generateResponse).mockRejectedValueOnce(new Error('sensitive content'));
  expect(await describePortrait(vision, { url: 'data:image/png;base64,AQID', generationPrompt: '全身' }, signal)).toBeUndefined();
  expect(warn).toHaveBeenCalledWith('[portrait-vision]', 'Error');
  const stopped = AbortSignal.abort();
  await expect(describePortrait(vision, { url: 'data:image/png;base64,AQID', generationPrompt: '全身' }, stopped)).rejects.toMatchObject({ name: 'AbortError' });
  expect(generateResponse).toHaveBeenCalledTimes(1);
});

it('downloads a stored portrait without forwarding its URL and reuses observations until the scene changes', async () => {
  const fetchImage = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(new Blob(['test'], { type: 'image/png' })));
  const text = '半身双手入镜｜左侧圆筒，外形似镜头，用途不明';
  vi.mocked(generateResponse).mockResolvedValueOnce(text);
  const image = { id: 'test', url: '/uploads/example.png', createdAt: 1 };
  const saved = { ...image, visionDescription: await describePortrait(vision, image, signal) };
  expect(await describePortrait(vision, saved, signal)).toBe(text);
  expect(generateResponse).toHaveBeenCalledTimes(1);
  expect(fetchImage).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(vi.mocked(generateResponse).mock.calls[0][2])).not.toContain(image.url);
  expect(activeCallCamera(saved)).toContain(text);
  expect(activeCallCamera(saved, true)).toBe('半身双手入镜');
  expect(activeCallCamera({ ...image, visionDescription: '旧描述含物件' }, true)).toBeUndefined();
});
