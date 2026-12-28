import type { AICharacter, CharacterGenerationOverride } from '../types/character';
import { getAIGenerationRuntimeConfig } from './aiGenerationRuntimeConfig';
import { getCompanionshipRuntimeConfig } from './companionshipRuntimeConfig';

export type CharacterGenerationFeature = 'moments' | 'diaries' | 'companionship';

function resolveOverrideEnabled(override: CharacterGenerationOverride | undefined, globalEnabled: boolean) {
  if (override === 'on') return true;
  if (override === 'off') return false;
  return globalEnabled;
}

export function isCharacterFeatureEnabled(character: Pick<AICharacter, 'generationPreferences'> | null | undefined, feature: CharacterGenerationFeature) {
  const globalEnabled = feature === 'companionship'
    ? getCompanionshipRuntimeConfig().enableProactiveCare
    : getAIGenerationRuntimeConfig()[feature === 'moments' ? 'enableMoments' : 'enableDiaries'];
  return resolveOverrideEnabled(character?.generationPreferences?.[feature], globalEnabled);
}
