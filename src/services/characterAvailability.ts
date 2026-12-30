import type { AICharacter, CharacterPresenceState, CharacterGenerationOverride } from '../types/character';

export function getEffectiveCharacterPresence(character: Pick<AICharacter, 'presence'>, now = Date.now()): CharacterPresenceState {
  const presence = character.presence;
  if (!presence || presence.status !== 'away') return { status: 'online', updatedAt: presence?.updatedAt || 0 };
  if (presence.unavailableUntil && presence.unavailableUntil <= now) {
    return {
      ...presence,
      status: 'online',
    };
  }
  return presence;
}

export function isCharacterAvailableForScheduling(character: Pick<AICharacter, 'presence'>, now = Date.now()) {
  return getEffectiveCharacterPresence(character, now).status !== 'away';
}

export function resolveOverrideEnabled(override: CharacterGenerationOverride | undefined, globalEnabled: boolean) {
  if (override === 'on') return true;
  if (override === 'off') return false;
  return globalEnabled;
}
