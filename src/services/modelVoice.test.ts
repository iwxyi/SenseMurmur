import { expect, it } from 'vitest';
import { selectVoiceModel, usedCharacterVoiceIds, voiceKey } from './modelVoice';

it('restores independent choices across a saved model switch and preserves shared criteria', () => {
  const a = voiceKey({ provider: 'official', model: 'tts-volcengine:seed3' });
  const b = voiceKey({ provider: 'managed:minimax', model: 'tts-minimax:hd28' });
  const next = selectVoiceModel({ enabled: true, voiceModelKey: a, voiceName: 'first', voiceSource: 'manual', voiceProfile: { age: 'young' } }, b);
  expect(next.voiceName).toBeUndefined();
  const back = selectVoiceModel({ ...next, voiceName: 'second', voiceSource: 'auto' }, a);
  expect(back).toMatchObject({ voiceName: 'first', voiceSource: 'manual', voiceProfile: { age: 'young' } });
  expect(selectVoiceModel(back, b).voiceName).toBe('second');
  expect(selectVoiceModel(selectVoiceModel({ ...back, voiceName: '' }, b), a).voiceName).toBeUndefined();
});

it('keeps legacy providers separate', () => {
  const migrated = selectVoiceModel({ enabled: true, providerCode: 'volcengine', voiceName: 'old' }, 'managed/tts-minimax:hd28');
  expect(migrated.voiceName).toBeUndefined();
  expect(selectVoiceModel(migrated, voiceKey({ provider: 'official', model: 'tts-volcengine' })).voiceName).toBeUndefined();
});

it('retains an unlabelled old voice without sending it to Seed 3', () => {
  const migrated = selectVoiceModel({ enabled: true, voiceName: 'legacy', voiceProfile: { age: 'young' } },
    voiceKey({ provider: 'official', model: 'tts-volcengine' }));
  expect(migrated.voiceName).toBeUndefined();
  expect(migrated.modelVoices?.legacy.voiceName).toBe('legacy');
  expect(migrated.voiceProfile?.age).toBe('young');
});

it('restores a saved MiniMax choice after the upgrade suffix disappears', () => {
  const key = voiceKey({ provider: 'managed:minimax', model: 'custom' });
  const config = { enabled: true, voiceModelKey: 'managed/tts-volcengine:seed3', modelVoices: { 'managed/custom:hd28': { voiceName: 'picked' } } };
  expect(selectVoiceModel(config, key).voiceName).toBe('picked');
  expect(voiceKey({ provider: 'official', model: 'custom:hd28' })).toBe(key);
});

it('avoids saved voices for the target model even when a character switched models', () => {
  const target = { provider: 'official', model: 'tts-volcengine:seed3' };
  const characters = [{ voiceConfig: { enabled: true, voiceModelKey: 'managed/tts-minimax', voiceName: 'other',
    modelVoices: { [voiceKey(target)]: { voiceName: 'saved_v3_voice' } } } }, {}];
  expect(usedCharacterVoiceIds(characters, target)).toEqual(['saved_v3_voice']);
  expect(usedCharacterVoiceIds(characters)).toEqual(['other', 'saved_v3_voice']);
});
