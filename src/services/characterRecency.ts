import type { AICharacter } from '../types/character';
import type { GroupChat } from '../types/chat';
import type { Message } from '../types/message';
import { isChatPreviewMessage } from './chatLatestMessage';

const profileFields = [
  'name', 'avatar', 'personality', 'coreProfile', 'visualIdentity', 'speechProfile', 'voiceConfig',
  'behavior', 'expertise', 'speakingStyle', 'background', 'group', 'relationships', 'intervention',
  'modelProfileId', 'modelProfileIds', 'generationPreferences', 'bubbleStyle', 'bubbleStyleId',
] as const satisfies readonly (keyof AICharacter)[];

type Profile = Pick<AICharacter, 'createdAt' | 'updatedAt' | 'fieldVersions' | 'localProfileEditedAt'>;

export function profileEditedAt(character: Profile) {
  const versions = character.fieldVersions;
  // Legacy snapshots only have the row timestamp. Preserve it until the first local change.
  if (character.localProfileEditedAt == null && (!versions || !Object.keys(versions).length)) {
    return character.updatedAt || character.createdAt;
  }
  return Math.max(character.createdAt, character.localProfileEditedAt ?? 0,
    ...profileFields.map(field => versions?.[field] ?? 0));
}

export function localProfileTime(character: Profile, patch: Partial<AICharacter>, now: number) {
  return profileFields.some(field => Object.hasOwn(patch, field)) ? now : profileEditedAt(character);
}

export function recentHomeCharacters<T extends Profile & Pick<AICharacter, 'id' | 'deletedAt'>>(
  characters: readonly T[],
  chats: readonly Pick<GroupChat, 'id' | 'type' | 'memberIds' | 'lastMessageAt' | 'latestMessage' | 'createdAt' | 'deletedAt'>[],
  messages: readonly Message[],
  matches: ReadonlySet<string> | null,
) {
  const activity = new Map<string, number>();
  const record = (id: string, time: number) => activity.set(id, Math.max(activity.get(id) ?? 0, time));
  const byId = new Map(chats.filter(chat => chat.deletedAt == null).map(chat => [chat.id, chat]));
  function recordMessage(message: Message) {
    const chat = byId.get(message.chatId);
    if (!chat || !isChatPreviewMessage(message)) return;
    if (chat.type === 'direct') {
      for (const id of chat.memberIds) record(id, message.timestamp);
    } else if (message.type === 'user') {
      for (const id of [...(message.addressedTargetIds ?? []), message.primaryAddressedTargetId]) {
        if (id && chat.memberIds.includes(id)) record(id, message.timestamp);
      }
    } else if (chat.memberIds.includes(message.senderId)) {
      record(message.senderId, message.timestamp);
    }
  }
  for (const chat of byId.values()) {
    if (chat.latestMessage) recordMessage(chat.latestMessage);
    // Empty conversations initialize lastMessageAt to createdAt.
    if (chat.type === 'direct' && chat.lastMessageAt > chat.createdAt) {
      for (const id of chat.memberIds) record(id, chat.lastMessageAt);
    }
  }
  messages.forEach(recordMessage);
  const visible = characters.filter(character => character.deletedAt == null && (!matches || matches.has(character.id)));
  for (const character of visible) record(character.id, profileEditedAt(character));
  return visible.sort((a, b) => (activity.get(b.id) ?? 0) - (activity.get(a.id) ?? 0)).slice(0, 12);
}
