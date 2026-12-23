import type { CharacterVoiceConfig } from '../types/character';

export function characterVoiceStyle(voice?: CharacterVoiceConfig, override?: string) {
  const traits = voice?.voiceProfile?.traits?.map((trait) => trait.trim()).filter(Boolean).join('、');
  if (voice?.useVoiceTraitsAsInstructions) {
    return [override || voice.style, traits].filter(Boolean).join('；') || undefined;
  }
  return override || [voice?.style, voice?.instructions].filter(Boolean).join('；') || undefined;
}
