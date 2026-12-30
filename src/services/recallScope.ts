import type { GroupChat } from '../types/chat';
import { resolveSessionEngineKey, resolveSessionFamilyKey } from './sessionEngineKeys';

export type RecallScope = ReturnType<typeof recallScope>;

type Room = Pick<GroupChat, 'mode' | 'sessionKind' | 'type'>;

// A room may use its own evidence without gaining permission to read other rooms.
export function recallScope(chat: Room) {
  const family = resolveSessionFamilyKey(chat);
  if (chat.mode === 'scripted_play' || resolveSessionEngineKey(chat) === 'scripted_play') return 'story';
  if (family === 'conversation' && chat.mode === 'open_chat' && chat.type !== 'assistant') return chat.type === 'ai_direct' ? 'facts' : 'history';
  if (family === 'study') return 'study';
  if (family === 'interview') return 'interview';
  if (family === 'deduction' || family === 'mystery' || family === 'board_game') return 'game';
  return 'off';
}

export function canUseChatFacts(chat: Room) {
  const scope = recallScope(chat);
  return scope === 'history' || scope === 'facts';
}

// Other scenarios own their turns and disclosure rules. Being a group alone
// does not authorize background posts or routing its material into private chats.
export function isOrdinarySocialGroup(chat: Room) {
  return chat.type === 'group' && chat.mode === 'open_chat' && (!chat.sessionKind
    || (chat.sessionKind.family === 'conversation' && chat.sessionKind.scenarioId === 'open-chat'));
}
