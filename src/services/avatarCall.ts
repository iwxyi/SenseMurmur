import { getCharacterModelProfileId, type AICharacter } from '../types/character';
import { getUsablePreferredAIProfile, isAIProfileUsable, type AIModelProfile, type AIModelType } from '../types/settings';

export function avatarCallProfile(character: AICharacter | undefined, profiles: AIModelProfile[], type: AIModelType = 'call') {
  const assignedId = character && getCharacterModelProfileId(character, type);
  const assigned = assignedId && profiles.find((profile) => profile.id === assignedId && profile.type === type);
  return assigned && isAIProfileUsable(assigned) ? assigned : getUsablePreferredAIProfile(profiles, type);
}

export function avatarCallPreview(character: AICharacter) {
  const references = character.visualIdentity?.referenceImages || [];
  return references.find((image) => image.isPrimary)?.url || references[0]?.url || character.avatar;
}
