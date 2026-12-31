import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_AI_PROFILE, DEFAULT_IMAGE_AI_PROFILE } from '../types/settings';
import { buildGeneratedCharacterDraft } from './generatedCharacterDraft';
import { normalizeGeneratedProfile } from './characterGenerator';
import { generateResponse } from './aiClient';
import { avatarGenerationQueue } from './avatarGenerationQueue';
import { buildAvatarPrompt, enqueueAvatarGenerationForCharacter, enqueuePortraitsForNewCharacters } from './avatarGeneration';

vi.mock('./aiClient', () => ({ generateResponse: vi.fn() }));
vi.mock('./avatarGenerationQueue', () => ({ avatarGenerationQueue: { enqueue: vi.fn() } }));

const character = { id: 'draft', name: '林晚', background: '唱片店店主', visualIdentity: { description: '卷发' } };
const settings = { autoGenerateCharacterAvatar: true, preferNonPhotorealAvatar: true };

describe('social avatars', () => {
  it('allows a personally meaningful nonportrait subject in the fallback prompt', () => {
    const prompt = buildAvatarPrompt(character, 'zh', settings);
    expect(prompt).toContain('唱片店店主');
    expect(prompt).toContain('物件');
    expect(prompt).toContain('40px');
  });

  it('queues a separate draft avatar without writing to an existing character', async () => {
    const prompt = 'A single vinyl record with a bright orange center, a worn edge and one arc of reflected light, cropped into a square on a plain blue field.';
    vi.mocked(generateResponse).mockResolvedValueOnce(JSON.stringify({ prompt, negativePrompt: '' }));
    await enqueueAvatarGenerationForCharacter(character, [DEFAULT_AI_PROFILE, DEFAULT_IMAGE_AI_PROFILE], 'zh', settings,
      { targetKey: 'draft-avatar', characterId: null });
    expect(vi.mocked(generateResponse).mock.calls[0][1]).toContain('仅在选择本人时');
    expect(avatarGenerationQueue.enqueue).toHaveBeenCalledTimes(1);
    expect(avatarGenerationQueue.enqueue).toHaveBeenCalledWith(expect.objectContaining({ type: 'image' }), prompt,
      expect.objectContaining({ targetKey: 'draft-avatar', characterId: null }));
  });
});


describe('new character portraits', () => {
  it('queues a sheet followed by a primary visual for a new character and keeps its emoji as a fallback', async () => {
    vi.clearAllMocks();
    const draft = buildGeneratedCharacterDraft('林晚', normalizeGeneratedProfile({ avatar: '🤖', background: '唱片店店主' }));
    expect(draft.visualIdentity.defaults.usePrimaryAsAvatar).toBe(true);
    await enqueuePortraitsForNewCharacters([{ ...draft, id: 'new' }], [DEFAULT_IMAGE_AI_PROFILE], 'zh');
    expect(avatarGenerationQueue.enqueue).toHaveBeenCalledTimes(1);
    expect(avatarGenerationQueue.enqueue).toHaveBeenCalledWith(DEFAULT_IMAGE_AI_PROFILE, expect.stringContaining('半身肖像'),
      expect.objectContaining({ targetKey: 'character-visual:new', galleryCharacterId: 'new', sheet: expect.objectContaining({ label: '初始设定' }), portrait: true, description: '林晚的肖像' }));
    expect(vi.mocked(avatarGenerationQueue.enqueue).mock.calls[0][2].characterId).toBeUndefined();
  });

  it('skips image generation without a suitable model or when the character has a portrait already', async () => {
    vi.clearAllMocks();
    await enqueuePortraitsForNewCharacters([character], [], 'zh');
    await enqueuePortraitsForNewCharacters([{ ...character, visualIdentity: {
      referenceImages: [{ id: 'saved', url: '/uploads/one.webp', createdAt: 1 }],
    } }], [DEFAULT_IMAGE_AI_PROFILE], 'zh');
    expect(avatarGenerationQueue.enqueue).not.toHaveBeenCalled();
  });
});
