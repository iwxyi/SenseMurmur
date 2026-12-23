import { describe, expect, it } from 'vitest';
import { characterVoiceStyle } from './characterVoiceStyle';

describe('character voice instructions', () => {
  const voice = {
    enabled: true,
    voiceProfile: { gender: 'female' as const, age: 'young', energy: 'high', traits: ['微哑', '带气声'] },
    style: '亲切', instructions: '句末放慢',
  };

  it('keeps the custom instructions and existing message overrides for old characters', () => {
    expect(characterVoiceStyle(voice)).toBe('亲切；句末放慢');
    expect(characterVoiceStyle(voice, '小声')).toBe('小声');
    expect(characterVoiceStyle(undefined)).toBeUndefined();
  });

  it('uses the current traits without leaking matching fields or stale instructions', () => {
    const automatic = { ...voice, useVoiceTraitsAsInstructions: true };
    expect(characterVoiceStyle(automatic)).toBe('亲切；微哑、带气声');
    expect(characterVoiceStyle({ ...automatic, voiceProfile: { traits: ['清亮'] } }, '低声')).toBe('低声；清亮');
    expect(characterVoiceStyle({ ...automatic, useVoiceTraitsAsInstructions: false })).toBe('亲切；句末放慢');
  });
});
