import { resolveOverrideEnabled } from './characterAvailability';
import type { AICharacter } from '../types/character';
import { getAIGenerationRuntimeConfig } from './aiGenerationRuntimeConfig';
import { getCompanionshipRuntimeConfig } from './companionshipRuntimeConfig';

export type CharacterGenerationFeature = 'moments' | 'diaries' | 'companionship';

export function isCharacterFeatureEnabled(character: Pick<AICharacter, 'generationPreferences'> | null | undefined, feature: CharacterGenerationFeature) {
  const globalEnabled = feature === 'companionship'
    ? getCompanionshipRuntimeConfig().enableProactiveCare
    : getAIGenerationRuntimeConfig()[feature === 'moments' ? 'enableMoments' : 'enableDiaries'];
  return resolveOverrideEnabled(character?.generationPreferences?.[feature], globalEnabled);
}
