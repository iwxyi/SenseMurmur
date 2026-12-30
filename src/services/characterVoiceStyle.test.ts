import { describe, expect, it } from 'vitest';
import { characterVoiceStyle, characterVoiceTraits } from './characterVoiceStyle';

describe('character voice instructions', () => {
  const voice = {
    enabled: true,
    voiceProfile: { traits: ['微哑', '带气声'] },
    style: '亲切',
  };

  it('uses the latest traits independently of the retired switch', () => {
    for (const useVoiceTraitsAsInstructions of [undefined, false, true]) {
      expect(characterVoiceStyle({ ...voice, useVoiceTraitsAsInstructions })).toEqual({
        style: '亲切', voiceTraits: '微哑、带气声',
      });
    }
    expect(characterVoiceStyle(undefined).voiceTraits).toBeUndefined();
    expect(characterVoiceStyle({ enabled: true, voiceProfile: { traits: [' '] } }).voiceTraits).toBeUndefined();
  });

  it('combines legacy style for editing without duplicating it during synthesis', () => {
    const traits = characterVoiceTraits(voice);
    expect(traits).toEqual(['微哑', '带气声', '亲切']);
    const matched = { ...voice, voiceProfile: { traits } };
    expect(characterVoiceTraits(matched)).toEqual(traits);
    expect(characterVoiceStyle(matched)).toEqual(characterVoiceStyle(voice));
    expect(characterVoiceStyle(voice, '小声')).toEqual({ style: '小声', voiceTraits: '微哑、带气声' });
  });
});
