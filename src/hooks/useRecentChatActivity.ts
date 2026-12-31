import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useMessageStore } from '../stores/useMessageStore';
import type { GroupChat } from '../types/chat';

export function useRecentChatActivity(chats: readonly GroupChat[] | undefined) {
  const sortedChats = useMemo(() => (chats ?? [])
    .filter((chat) => chat.deletedAt == null)
    .sort((left, right) => (
      Number(right.lastMessageAt || right.updatedAt || right.createdAt || 0)
      - Number(left.lastMessageAt || left.updatedAt || left.createdAt || 0)
    )), [chats]);
  const recentChats = useMemo(() => sortedChats.slice(0, 10), [sortedChats]);
  const recentChatIds = useMemo(() => new Set(recentChats.map((chat) => chat.id)), [recentChats]);
  const recentActiveMessages = useMessageStore(useShallow((state) => (
    recentChatIds.size ? state.messages.filter((message) => recentChatIds.has(message.chatId)).slice(-30) : []
  )));
  const recentWindowMessages = useMessageStore(useShallow((state) => (
    recentChats.flatMap((chat) => (state.messageWindowsByChatId[chat.id]?.messages || []).slice(-3))
  )));
  const knownMessages = useMemo(() => [
    ...recentActiveMessages,
    ...recentWindowMessages,
  ], [recentActiveMessages, recentWindowMessages]);
  return { sortedChats, recentChats, knownMessages };
}
