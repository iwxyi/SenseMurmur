import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_AI_PROFILE, DEFAULT_IMAGE_AI_PROFILE } from '../types/settings';
import { generateResponse } from './aiClient';
import { avatarGenerationQueue } from './avatarGenerationQueue';
import { buildAvatarPrompt, enqueueAvatarGenerationForCharacter } from './avatarGeneration';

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
