import { describe, expect, it } from 'vitest';
import { resolveCharacterAvatar } from './avatar';

const main = '/uploads/portrait.webp';
const custom = '/uploads/avatar.webp';
const character = {
  name: '测试角色',
  avatar: custom,
  visualIdentity: {
    defaults: { usePrimaryAsAvatar: true },
    primaryReferenceImageId: 'primary',
    referenceImages: [
      { id: 'first', url: '/uploads/other.webp', createdAt: 1 },
      { id: 'primary', url: main, createdAt: 2 },
    ],
  },
};

describe('resolveCharacterAvatar', () => {
  it('prefers the selected portrait without replacing the saved avatar', () => {
    expect(resolveCharacterAvatar(character).src).toBe(main);
    expect(resolveCharacterAvatar(character, [main]).src).toBe(custom);
    expect(resolveCharacterAvatar(character, [main, custom])).toEqual({ src: undefined, text: '测' });
    expect(character.avatar).toBe(custom);
  });

  it('uses the original avatar when disabled or missing the primary image', () => {
    const disabled = { ...character.visualIdentity, defaults: { usePrimaryAsAvatar: false } };
    expect(resolveCharacterAvatar({ ...character, visualIdentity: disabled }).src).toBe(custom);
    expect(resolveCharacterAvatar({ ...character, visualIdentity: { defaults: character.visualIdentity.defaults } }).src).toBe(custom);
  });

  it.each(['🔮', '🧑‍🎨'])('preserves the whole emoji %s when the portrait fails', avatar => {
    expect(resolveCharacterAvatar({ ...character, avatar }, [main])).toEqual({ src: undefined, text: avatar });
  });

  it('uses initials only when there is no picture or icon', () => {
    expect(resolveCharacterAvatar({ name: '测试角色', avatar: '' }).text).toBe('测');
    expect(resolveCharacterAvatar(undefined, [], '旁白').text).toBe('旁');
  });
});
