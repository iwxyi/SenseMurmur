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

// Only live work in this client occupies a character. A seat, a pending
// appointment or a room waiting for the user must never reserve them.
const characterWork = new Map<string, Promise<void>>();

export function waitForCharacterWork(id: string, signal?: AbortSignal) {
  const work = characterWork.get(id);
  if (!work || signal?.aborted) return;
  if (!signal) return work;
  return new Promise<void>(resolve => {
    const done = () => {
      signal.removeEventListener('abort', done);
      resolve();
    };
    signal.addEventListener('abort', done);
    void work.then(done);
  });
}

export function tryBeginCharacterWork(id: string) {
  if (characterWork.has(id)) return;
  let finish!: () => void;
  const work = new Promise<void>(resolve => { finish = resolve; });
  characterWork.set(id, work);
  return () => {
    if (characterWork.get(id) === work) characterWork.delete(id);
    finish();
  };
}
