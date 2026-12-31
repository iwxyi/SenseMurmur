import { DEFAULT_CHARACTER_INTERVENTION, DEFAULT_CHARACTER_MEMORY } from '../types/character';
import { createCharacterBubbleStyleId } from '../utils/bubbleStyle';
import type { normalizeGeneratedProfile } from './characterGenerator';

export function buildGeneratedCharacterDraft(name: string, profile: ReturnType<typeof normalizeGeneratedProfile>) {
  const { avatar, personality, behavior, expertise, speakingStyle, background, speechProfile, coreProfile, visualIdentity } = profile;
  return {
    name, avatar, personality, behavior, expertise, speakingStyle, background, speechProfile, coreProfile,
    visualIdentity: { ...visualIdentity, defaults: { usePrimaryAsAvatar: true, useReferenceImages: true } },
    voiceConfig: { ...profile.voiceConfig, enabled: Boolean(profile.voiceConfig?.enabled), voiceProfile: profile.voiceProfile },
    bubbleStyle: { ...profile.bubbleStyle, id: createCharacterBubbleStyleId() },
    relationships: [],
    memory: DEFAULT_CHARACTER_MEMORY,
    intervention: DEFAULT_CHARACTER_INTERVENTION,
  };
}
