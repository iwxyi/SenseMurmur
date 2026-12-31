import { afterEach, describe, expect, it, vi } from 'vitest';
import { avatarGenerationQueue } from './avatarGenerationQueue';
import { generateImageWithAdapter } from './aiGenerationAdapter';
import { api } from './api';
import { initializeWorkspaceLifecycle, stopWorkspace } from './workspaceLifecycle';
import { DEFAULT_AI_PROFILE, DEFAULT_IMAGE_AI_PROFILE } from '../types/settings';

vi.mock('./aiGenerationAdapter', () => ({ generateImageWithAdapter: vi.fn() }));
const store = vi.hoisted(() => ({
  characters: [{ id: 'character-a' }, { id: 'linked', visualIdentity: {
    defaults: { usePrimaryAsAvatar: true, useReferenceImages: true }, primaryReferenceImageId: 'saved',
  } }], pendingOperations: [], updateCharacter: vi.fn(), applyLocalCharacterVisualAssets: vi.fn(),
}));
vi.mock('../stores/useCharacterStore', () => ({ useCharacterStore: { getState: () => store } }));
vi.mock('../stores/storeSyncHelpers', () => ({ shouldSkipCloudSync: () => true }));
vi.mock('../stores/useAuthStore', () => ({ useAuthStore: { getState: vi.fn() } }));
vi.mock('./api', () => ({ api: { updateCharacter: vi.fn() } }));
vi.mock('../utils/avatarUpload', () => ({ prepareAvatarUploadDataUrl: vi.fn(async (url: string) => url) }));

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

it('binds running and queued images to the created character without an editor subscriber', async () => {
  const avatar = { dataUrl: 'data:image/png;base64,AQID', mimeType: 'image/png' };
  const portrait = { ...avatar, dataUrl: 'data:image/png;base64,BAUG' };
  vi.mocked(generateImageWithAdapter).mockResolvedValueOnce([avatar]).mockResolvedValueOnce([portrait]);
  const first = avatarGenerationQueue.enqueue(DEFAULT_IMAGE_AI_PROFILE, 'avatar', { targetKey: 'draft-a' });
  const second = avatarGenerationQueue.enqueue(DEFAULT_IMAGE_AI_PROFILE, 'portrait', { targetKey: 'draft-p' });
  avatarGenerationQueue.bindDraft('draft-a', 'draft-p', 'character-a');
  await Promise.all([first, second].map((id) => avatarGenerationQueue.waitForTask(id)));
  expect(store.updateCharacter).toHaveBeenCalledWith('character-a', { avatar: avatar.dataUrl });
  expect(store.applyLocalCharacterVisualAssets).toHaveBeenCalledWith('character-a',
    [expect.objectContaining({ url: portrait.dataUrl, isPrimary: true, generationPrompt: 'portrait' })], expect.any(String));
  expect(avatarGenerationQueue.getLatestTaskForTarget('draft-a')).toBeNull();
});

it('switches to the separate avatar only when manual generation succeeds', async () => {
  const profile = DEFAULT_IMAGE_AI_PROFILE;
  const options = { targetKey: 'character:linked', characterId: 'linked', errorReporting: 'caller' } as const;
  vi.mocked(generateImageWithAdapter).mockRejectedValueOnce(new Error('declined'));
  await expect(avatarGenerationQueue.waitForTask(avatarGenerationQueue.enqueue(profile, 'avatar', options))).rejects.toThrow();
  expect(store.updateCharacter).not.toHaveBeenCalled();
  const result = { dataUrl: 'data:image/png;base64,AQID', mimeType: 'image/png' };
  vi.mocked(generateImageWithAdapter).mockResolvedValueOnce([result]);
  await avatarGenerationQueue.waitForTask(avatarGenerationQueue.enqueue(profile, 'avatar', options));
  expect(store.updateCharacter).toHaveBeenCalledWith('linked', {
    avatar: result.dataUrl,
    visualIdentity: { defaults: { usePrimaryAsAvatar: false, useReferenceImages: true }, primaryReferenceImageId: 'saved' },
  });
});

it('publishes the new primary portrait through the gallery when regenerating in the library', async () => {
  const image = { dataUrl: 'data:image/png;base64,AQID', mimeType: 'image/png' };
  vi.mocked(generateImageWithAdapter).mockResolvedValueOnce([image]);
  const task = avatarGenerationQueue.enqueue(DEFAULT_IMAGE_AI_PROFILE, 'portrait', {
    targetKey: 'character-visual:linked', galleryCharacterId: 'linked', primaryPortrait: { label: '新形象' },
    referenceImage: { url: '/uploads/sheet.webp', mimeType: 'image/webp', sheet: true },
  });
  await avatarGenerationQueue.waitForTask(task);
  expect(store.applyLocalCharacterVisualAssets).toHaveBeenCalledWith('linked',
    [expect.objectContaining({ label: '新形象', isPrimary: true, url: image.dataUrl })], 'local-visual-' + task);
  expect(store.updateCharacter).not.toHaveBeenCalled();
});

describe('gallery variations', () => {
  it.each([
    [false, 'nano-banana-pro', { size: '1024x1024' }],
    [true, 'nano-banana-pro', { aspectRatio: '3:4' }],
    [true, 'gpt-image-2', { size: '1024x1536' }],
  ] as const)('uses the requested framing for portrait=%s on %s', async (portrait, model, expected) => {
    vi.mocked(generateImageWithAdapter).mockResolvedValueOnce([{ dataUrl: 'data:image/png;base64,AQID', mimeType: 'image/png' }]);
    const id = avatarGenerationQueue.enqueue({ ...DEFAULT_IMAGE_AI_PROFILE, model }, 'portrait', {
      targetKey: 'character-visual:framing', portrait,
    });
    await avatarGenerationQueue.waitForTask(id);
    expect(generateImageWithAdapter).toHaveBeenCalledTimes(1);
    expect(generateImageWithAdapter).toHaveBeenCalledWith(expect.objectContaining({ count: 1, ...expected }));
  });

  it('requests one image from the actual primary reference and never changes the avatar', async () => {
    const referenceImage = { url: 'data:image/png;base64,AQID', mimeType: 'image/png' };
    const result = { dataUrl: 'data:image/png;base64,BAUG', mimeType: 'image/png' };
    vi.mocked(generateImageWithAdapter).mockResolvedValueOnce([result]);
    const targetKey = 'character-visual:variation';
    const id = avatarGenerationQueue.enqueue(DEFAULT_IMAGE_AI_PROFILE, 'turn left', {
      targetKey, referenceImage, description: '45° 侧脸',
    });
    const state = await avatarGenerationQueue.waitForTask(id);
    expect(generateImageWithAdapter).toHaveBeenCalledWith(expect.objectContaining({
      referenceImages: [referenceImage], count: 1, prompt: 'turn left',
    }));
    expect(state).toMatchObject({ imageDataUrl: result.dataUrl, isVariation: true, generationPrompt: 'turn left', description: '45° 侧脸' });
    expect(state).not.toHaveProperty('referenceImage');
    expect(api.updateCharacter).not.toHaveBeenCalled();
    avatarGenerationQueue.acknowledgeGalleryImage(targetKey, id);
    expect(avatarGenerationQueue.getLatestTaskForTarget(targetKey)).toBeNull();
  });

  it('rejects an unsupported reference without charging for a plain text image', () => {
    expect(() => avatarGenerationQueue.enqueue({ ...DEFAULT_IMAGE_AI_PROFILE, imageCapabilities: undefined },
      'turn left', { targetKey: 'unsupported', referenceImage: { url: '/portrait.png' } })).toThrow(/reference-image/);
    expect(generateImageWithAdapter).not.toHaveBeenCalled();
  });
});

describe('avatar queue account cancellation', () => {
  it('settles waiters immediately, drops pending work and ignores a late supplier result', async () => {
    vi.stubGlobal('localStorage', { getItem: () => null });
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('document', new EventTarget());
    const dispose = initializeWorkspaceLifecycle(vi.fn());
    let finish!: (value: Awaited<ReturnType<typeof generateImageWithAdapter>>) => void;
    const image = new Promise<Awaited<ReturnType<typeof generateImageWithAdapter>>>((resolve) => { finish = resolve; });
    vi.mocked(generateImageWithAdapter).mockReturnValue(image);
    try {
      const id = avatarGenerationQueue.enqueue(DEFAULT_AI_PROFILE, 'portrait', { targetKey: 'a', characterId: 'character-a' });
      const queued = avatarGenerationQueue.enqueue(DEFAULT_AI_PROFILE, 'next', { targetKey: 'next' });
      const pending = expect(avatarGenerationQueue.waitForTask(id)).rejects.toThrow();
      const waiting = expect(avatarGenerationQueue.waitForTask(queued)).rejects.toThrow();
      stopWorkspace();
      await Promise.all([pending, waiting]);
      expect(vi.mocked(generateImageWithAdapter).mock.calls[0][0].signal?.aborted).toBe(true);
      expect(avatarGenerationQueue.getSummary().active).toBe(0);
      finish([{ dataUrl: 'data:image/png;base64,AQID', mimeType: 'image/png' }]);
      await image;
      await Promise.resolve();
      expect(generateImageWithAdapter).toHaveBeenCalledTimes(1);
      expect(api.updateCharacter).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });
});

describe('character sheet pipeline', () => {
  const sheet = { dataUrl: 'data:image/png;base64,AQID', mimeType: 'image/png' };
  const portrait = { ...sheet, dataUrl: 'data:image/png;base64,BAUG' };
  const options = { targetKey: 'character-form:visual-draft:sheet', sheet: { prompt: 'design sheet', label: '初始设定' } };

  it('generates the card first and uses it for a primary portrait', async () => {
    vi.mocked(generateImageWithAdapter).mockResolvedValueOnce([sheet]).mockResolvedValueOnce([portrait]);
    const id = avatarGenerationQueue.enqueue(DEFAULT_IMAGE_AI_PROFILE, 'portrait', options);
    const result = await avatarGenerationQueue.waitForTask(id);
    expect(generateImageWithAdapter).toHaveBeenNthCalledWith(1, expect.objectContaining({ prompt: 'design sheet', count: 1 }));
    expect(generateImageWithAdapter).toHaveBeenNthCalledWith(2, expect.objectContaining({
      prompt: 'portrait', referenceImages: [expect.objectContaining({ url: sheet.dataUrl, sheet: true })],
    }));
    expect(result).toMatchObject({ generatedSheet: { url: sheet.dataUrl }, imageDataUrl: portrait.dataUrl, isVariation: false });
  });

  it('keeps the draft sheet after a failed portrait and stops after a failed sheet', async () => {
    vi.mocked(generateImageWithAdapter).mockResolvedValueOnce([sheet]).mockRejectedValueOnce(new Error('portrait failed'));
    await expect(avatarGenerationQueue.waitForTask(avatarGenerationQueue.enqueue(DEFAULT_IMAGE_AI_PROFILE, 'portrait', options))).rejects.toThrow();
    expect(avatarGenerationQueue.getLatestTaskForTarget(options.targetKey)?.generatedSheet?.url).toBe(sheet.dataUrl);
    vi.mocked(generateImageWithAdapter).mockRejectedValueOnce(new Error('sheet failed'));
    await expect(avatarGenerationQueue.waitForTask(avatarGenerationQueue.enqueue(DEFAULT_IMAGE_AI_PROFILE, 'portrait', options))).rejects.toThrow();
    expect(generateImageWithAdapter).toHaveBeenCalledTimes(3);
  });
});
