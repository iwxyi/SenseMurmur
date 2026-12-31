import { afterEach, describe, expect, it, vi } from 'vitest';
import { avatarGenerationQueue } from './avatarGenerationQueue';
import { generateImageWithAdapter } from './aiGenerationAdapter';
import { api } from './api';
import { generateResponse } from './aiClient';
vi.mock('./aiClient', () => ({ generateResponse: vi.fn() }));
import { initializeWorkspaceLifecycle, stopWorkspace } from './workspaceLifecycle';
import { DEFAULT_AI_PROFILE, DEFAULT_IMAGE_AI_PROFILE } from '../types/settings';

vi.mock('./aiGenerationAdapter', () => ({ generateImageWithAdapter: vi.fn() }));
const store = vi.hoisted(() => ({
  characters: [{ id: 'character-a' }, { id: 'linked', visualIdentity: {
    defaults: { usePrimaryAsAvatar: true, useReferenceImages: true }, primaryReferenceImageId: 'saved',
  } }], pendingOperations: [], applyCharacterSheets: vi.fn(), updateCharacter: vi.fn(), applyLocalCharacterVisualAssets: vi.fn(),
}));
vi.mock('../stores/useCharacterStore', () => ({ useCharacterStore: { getState: () => store } }));
vi.mock('../stores/storeSyncHelpers', () => ({ shouldSkipCloudSync: () => true }));
vi.mock('../stores/useAuthStore', () => ({ useAuthStore: { getState: vi.fn() } }));
vi.mock('./api', () => ({ api: { updateCharacter: vi.fn() } }));
vi.mock('../utils/avatarUpload', async importOriginal => ({ ...await importOriginal<typeof import('../utils/avatarUpload')>(), prepareAvatarUploadDataUrl: vi.fn(async (url: string) => url) }));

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

it('keeps the generation plan without analyzing unused portraits', async () => {
  const image = { dataUrl: 'data:image/png;base64,AQID', mimeType: 'image/png' };
  vi.mocked(generateImageWithAdapter).mockResolvedValueOnce([image]);
  const task = avatarGenerationQueue.enqueue(DEFAULT_IMAGE_AI_PROFILE, '全身照', {
    galleryCharacterId: 'character-a', targetKey: 'character-visual:character-a', description: '街边',
  });
  const result = await avatarGenerationQueue.waitForTask(task);
  expect(result).not.toHaveProperty('visionProfile');
  expect(result).not.toHaveProperty('visionDescription');
  expect(generateResponse).not.toHaveBeenCalled();
  expect(store.applyLocalCharacterVisualAssets).toHaveBeenCalledWith('character-a',
    [expect.objectContaining({ label: '街边', generationPrompt: '全身照' })], expect.any(String));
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

it('keeps the newly selected primary and does not restore deleted portraits when a library task finishes', async () => {
  const selected = { id: 'chosen', url: '/chosen.png', isPrimary: true, createdAt: 1 };
  const character = { id: 'changing', visualIdentity: {
    defaults: { usePrimaryAsAvatar: true, useReferenceImages: true }, primaryReferenceImageId: 'old',
    referenceImages: [{ ...selected, id: 'old' }, selected],
  } };
  store.characters.push(character);
  try {
    vi.mocked(generateImageWithAdapter).mockImplementationOnce(async () => {
      character.visualIdentity.primaryReferenceImageId = 'chosen';
      character.visualIdentity.referenceImages = [selected];
      return [{ dataUrl: 'data:image/png;base64,AQID', mimeType: 'image/png' }];
    });
    const task = avatarGenerationQueue.enqueue(DEFAULT_IMAGE_AI_PROFILE, 'portrait', {
      targetKey: 'character-visual:changing', galleryCharacterId: 'changing', primaryPortrait: { previousId: 'old' },
    });
    await avatarGenerationQueue.waitForTask(task);
    expect(store.applyLocalCharacterVisualAssets).toHaveBeenCalledWith('changing',
      [selected, expect.objectContaining({ isPrimary: false })], 'chosen');
  } finally {
    store.characters.pop();
  }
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

  it('converts a remote sheet before saving it and referencing it in the portrait', async () => {
    const url = 'https://images.example.test/sheet';
    const download = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'image/webp' } }));
    vi.stubGlobal('fetch', download);
    vi.stubGlobal('FileReader', class {
      result = '';
      onload!: () => void;
      async readAsDataURL(blob: Blob) {
        this.result = 'data:' + blob.type + ';base64,' + btoa(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer())));
        this.onload();
      }
    });
    vi.mocked(generateImageWithAdapter).mockResolvedValueOnce([{ ...sheet, dataUrl: url }]).mockResolvedValueOnce([portrait]);
    const id = avatarGenerationQueue.enqueue(DEFAULT_IMAGE_AI_PROFILE, 'portrait', { ...options, galleryCharacterId: 'character-a' });
    await avatarGenerationQueue.waitForTask(id);
    expect(download).toHaveBeenCalledWith(url, expect.objectContaining({ credentials: 'omit' }));
    const saved = { url: 'data:image/webp;base64,AQID', mimeType: 'image/webp' };
    expect(store.applyCharacterSheets).toHaveBeenCalledWith('character-a', [expect.objectContaining(saved)]);
    expect(generateImageWithAdapter).toHaveBeenNthCalledWith(2, expect.objectContaining({ referenceImages: [{ ...saved, sheet: true }] }));
  });

  it('distinguishes a storage failure from model rejection and does not start a portrait', async () => {
    store.applyCharacterSheets.mockImplementationOnce(() => { throw Object.assign(new Error('quota'), { code: 'CLOUD_STORAGE_QUOTA_EXCEEDED' }); });
    vi.mocked(generateImageWithAdapter).mockResolvedValueOnce([sheet]);
    const id = avatarGenerationQueue.enqueue(DEFAULT_IMAGE_AI_PROFILE, 'portrait', { ...options, galleryCharacterId: 'character-a' });
    await expect(avatarGenerationQueue.waitForTask(id)).rejects.toThrow('云空间已满');
    expect(avatarGenerationQueue.getLatestTaskForTarget(options.targetKey)?.sheetFailure).toEqual({ step: 'save', code: 'CLOUD_STORAGE_QUOTA_EXCEEDED' });
    expect(generateImageWithAdapter).toHaveBeenCalledTimes(1);
  });

  it('aborts abandoned drafts and never starts their portrait or queued sheet', async () => {
    vi.mocked(generateImageWithAdapter).mockResolvedValueOnce([sheet]);
    const id = avatarGenerationQueue.enqueue(DEFAULT_IMAGE_AI_PROFILE, 'portrait', options);
    const other = avatarGenerationQueue.enqueue(DEFAULT_IMAGE_AI_PROFILE, 'other', { targetKey: 'other-draft', sheet: { ...options.sheet, only: true } });
    const waiting = [id, other].map(task => expect(avatarGenerationQueue.waitForTask(task)).rejects.toThrow());
    avatarGenerationQueue.discardDraft(options.targetKey, 'other-draft');
    expect(vi.mocked(generateImageWithAdapter).mock.calls[0][0].signal?.aborted).toBe(true);
    await Promise.all(waiting);
    expect(generateImageWithAdapter).toHaveBeenCalledTimes(1);
    expect(avatarGenerationQueue.getLatestTaskForTarget(options.targetKey)).toBeNull();
    expect(store.applyCharacterSheets).not.toHaveBeenCalled();
  });

  it('delivers a sheet completed during save and the following portrait to the saved role', async () => {
    vi.mocked(generateImageWithAdapter).mockResolvedValueOnce([sheet]).mockResolvedValueOnce([portrait]);
    const id = avatarGenerationQueue.enqueue(DEFAULT_IMAGE_AI_PROFILE, 'portrait', options);
    const resume = avatarGenerationQueue.beginDraftSave(options.targetKey);
    await Promise.resolve();
    expect(generateImageWithAdapter).toHaveBeenCalledTimes(1);
    avatarGenerationQueue.bindDraft('avatar', options.targetKey, 'character-a');
    resume();
    avatarGenerationQueue.discardDraft(options.targetKey);
    await avatarGenerationQueue.waitForTask(id);
    expect(store.applyCharacterSheets).toHaveBeenCalledWith('character-a', [expect.objectContaining({ url: sheet.dataUrl })]);
    expect(store.applyLocalCharacterVisualAssets).toHaveBeenCalledWith('character-a', [expect.objectContaining({ url: portrait.dataUrl })], expect.any(String));
  });

  it('returns a standalone sheet to the open draft when saving fails', async () => {
    vi.mocked(generateImageWithAdapter).mockResolvedValueOnce([sheet]);
    const id = avatarGenerationQueue.enqueue(DEFAULT_IMAGE_AI_PROFILE, 'sheet', { ...options, sheet: { ...options.sheet, only: true } });
    const resume = avatarGenerationQueue.beginDraftSave(options.targetKey);
    await Promise.resolve();
    resume();
    expect((await avatarGenerationQueue.waitForTask(id)).generatedSheet?.url).toBe(sheet.dataUrl);
    expect(store.applyCharacterSheets).not.toHaveBeenCalled();
  });

  it('passes creation photos only to the sheet and only the sheet to the portrait', async () => {
    const references = [{ number: 1, url: '/face' }, { number: 2, url: '/prop' }];
    vi.mocked(generateImageWithAdapter).mockResolvedValueOnce([sheet]).mockResolvedValueOnce([portrait]);
    const id = avatarGenerationQueue.enqueue(DEFAULT_IMAGE_AI_PROFILE, 'portrait', { ...options, sheet: { ...options.sheet, references } });
    const result = await avatarGenerationQueue.waitForTask(id);
    const calls = vi.mocked(generateImageWithAdapter).mock.calls;
    expect(calls[0][0].referenceImages).toEqual(references);
    expect(calls[1][0].referenceImages).toEqual([{ url: sheet.dataUrl, mimeType: sheet.mimeType, sheet: true }]);
    expect(JSON.stringify(result)).not.toContain('/face');
  });

  it('generates the card first and uses it for a primary portrait', async () => {
    vi.mocked(generateImageWithAdapter).mockResolvedValueOnce([sheet]).mockResolvedValueOnce([portrait]);
    const id = avatarGenerationQueue.enqueue(DEFAULT_IMAGE_AI_PROFILE, 'portrait', options);
    const result = await avatarGenerationQueue.waitForTask(id);
    expect(generateImageWithAdapter).toHaveBeenNthCalledWith(1, expect.objectContaining({ prompt: 'design sheet', count: 1 }));
    expect(generateImageWithAdapter).toHaveBeenNthCalledWith(2, expect.objectContaining({
      prompt: 'portrait', referenceImages: [expect.objectContaining({ url: sheet.dataUrl, sheet: true })],
    }));
    expect(result).toMatchObject({ generatedSheet: { url: sheet.dataUrl, generationPrompt: 'design sheet' }, imageDataUrl: portrait.dataUrl, isVariation: false });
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
