import { getPrimaryVisualReferenceImage, getVisualReferenceImages, type AICharacter } from '../types/character';
import { scopedStorageKey } from '../constants/brand';
import { isWorkspaceActive } from '../services/workspaceLifecycle';
import { reportRecoverableWarning } from '../services/diagnostics';

type DisplayChange = Partial<Pick<AICharacter, 'avatar' | 'name' | 'bubbleStyle' | 'bubbleStyleId'>> & {
  id: string;
  linked?: boolean;
  portraits?: ReturnType<typeof getVisualReferenceImages>;
  primaryId?: string | null;
};

export function displayChange(before: AICharacter, after: AICharacter): DisplayChange | undefined {
  const change: DisplayChange = { id: after.id };
  if (before.avatar !== after.avatar) change.avatar = after.avatar;
  if (before.name !== after.name) change.name = after.name;
  if (before.bubbleStyleId !== after.bubbleStyleId) change.bubbleStyleId = after.bubbleStyleId;
  if (before.bubbleStyle !== after.bubbleStyle && JSON.stringify(before.bubbleStyle) !== JSON.stringify(after.bubbleStyle)) {
    change.bubbleStyle = after.bubbleStyle;
  }
  const linked = !!after.visualIdentity?.defaults?.usePrimaryAsAvatar;
  if (!!before.visualIdentity?.defaults?.usePrimaryAsAvatar !== linked) change.linked = linked;
  const previous = getVisualReferenceImages(before);
  const portraits = getVisualReferenceImages(after);
  const primary = getPrimaryVisualReferenceImage(after);
  if (primary?.id !== getPrimaryVisualReferenceImage(before)?.id || previous.length !== portraits.length
    || portraits.some((image, i) => image.id !== previous[i].id || image.url !== previous[i].url || image.label !== previous[i].label)) {
    change.portraits = portraits;
    change.primaryId = primary?.id ?? null;
  }
  return Object.keys(change).length > 1 ? change : undefined;
}

export function applyDisplayChange(character: AICharacter, change: DisplayChange) {
  const next = { ...character };
  if (typeof change.name === 'string') next.name = change.name;
  if (typeof change.avatar === 'string') next.avatar = change.avatar;
  if ('bubbleStyleId' in change) next.bubbleStyleId = change.bubbleStyleId;
  if ('bubbleStyle' in change) next.bubbleStyle = change.bubbleStyle;
  if (typeof change.linked === 'boolean') {
    next.visualIdentity = { ...next.visualIdentity, defaults: { ...next.visualIdentity?.defaults, usePrimaryAsAvatar: change.linked } };
  }
  if (Array.isArray(change.portraits)) {
    next.visualReferenceImages = change.portraits;
    next.visualIdentity = { ...next.visualIdentity, referenceImages: change.portraits, primaryReferenceImageId: change.primaryId };
  }
  return next;
}

// Background jobs read the latest characters when they run. Only a display
// broadcast shares the previous revision. Never retain an old gallery for it.
const activityRevisions = new WeakMap<AICharacter[], symbol>();

export function selectCharacterActivity({ characters }: { characters: AICharacter[] }) {
  let revision = activityRevisions.get(characters);
  if (!revision) {
    revision = Symbol();
    activityRevisions.set(characters, revision);
  }
  return revision;
}

export function mergeDisplayChanges(characters: AICharacter[], changes: DisplayChange[]) {
  const byId = new Map(changes.map(change => [change.id, change]));
  let next: AICharacter[] | undefined;
  let renamed = false;
  characters.forEach((character, index) => {
    const change = byId.get(character.id);
    if (!change) return;
    const updated = applyDisplayChange(character, change);
    if (!displayChange(character, updated)) return;
    next ??= characters.slice();
    next[index] = updated;
    renamed ||= updated.name !== character.name;
  });
  if (!next) return characters;
  if (renamed) return next.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
  activityRevisions.set(next, selectCharacterActivity({ characters }));
  return next;
}

export function connectCharacterDisplay(getScope: () => string, receive: (changes: DisplayChange[]) => void, onCreated?: () => void) {
  if (typeof window === 'undefined' || !window.BroadcastChannel) return;
  // Login can replace the workspace without remounting the store.
  const channel = new window.BroadcastChannel(scopedStorageKey('character-display'));
  channel.onmessage = ({ data }) => {
    if (!isWorkspaceActive() || data?.scope !== getScope()) return;
    if (data.created === true) onCreated?.();
    else if (Array.isArray(data.changes)) receive(data.changes);
  };
  import.meta.hot?.dispose(() => channel.close());
  const post = (event: { changes: DisplayChange[] } | { created: true }) => {
    if (!isWorkspaceActive()) return;
    try {
      channel.postMessage({ scope: getScope(), ...event });
    } catch (error) {
      reportRecoverableWarning({ location: 'character:display-sync', error, message: '暂时无法同步其他标签页的角色显示' });
    }
  };
  const publish = (before: AICharacter[], after: AICharacter[]) => {
    if (!isWorkspaceActive() || before === after) return;
    const previous = new Map(before.map(item => [item.id, item]));
    const changes: DisplayChange[] = [];
    for (const item of after) {
      const old = previous.get(item.id);
      if (!old || old === item) continue;
      const change = displayChange(old, item);
      if (change) changes.push(change);
    }
    if (changes.length) post({ changes });
  };
  return { publish, notifyCreated: () => post({ created: true }) };
}
