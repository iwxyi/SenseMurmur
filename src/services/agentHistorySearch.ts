import type { GroupChat } from '../types/chat';
import type { Message } from '../types/message';
import { inferChatRecordDateRange } from './chatRecordSearch';
import { selectHistoryVector } from './historySearch';
import type { HistoryRanker } from './historyVectorIndex';
import { semanticText, spread } from './memoryHistory';
import { collectActiveBranchEvidence } from './messageBranching';

// Agent permission covers account search. Only already loaded and visible
// user messages may additionally leave the device for semantic matching.
export async function agentSemanticMatch(query: string, chats: GroupChat[], rooms: Record<string, Message[]>,
  current: Message, rank: HistoryRanker) {
  const text = semanticText(query);
  if (!text) return;
  const dates = inferChatRecordDateRange(query);
  const rows = chats.flatMap(chat => {
    if (chat.deletedAt || !Object.hasOwn(rooms, chat.id)) return [];
    const messages = rooms[chat.id];
    const branch = chat.messageBranchState;
    const head = branch?.refs?.[branch.activeBranchName || 'main']?.headNodeId || branch?.activeLeafNodeId;
    const active = collectActiveBranchEvidence(chat, messages, () => true);
    return messages.flatMap(m => {
      if (m.chatId !== chat.id || m.isDeleted || m.isStreaming || m.isOptimistic || m.metadata?.withdrawal?.withdrawn
        || m.type !== 'user' || m.senderId !== 'user' || m.timestamp >= current.timestamp
        || (m.metadata?.visibility && m.metadata.visibility !== 'public')
        || (head ? !active.has(m.id) : Boolean(m.metadata?.branching))
        || (dates && (m.timestamp < (dates.from ?? 0) || m.timestamp > (dates.to ?? Infinity)))) return [];
      const snippet = semanticText(m.content);
      return snippet && snippet !== text ? [{ snippet, chatName: chat.name, timestamp: m.timestamp }] : [];
    });
  }).sort((a,b) => a.timestamp - b.timestamp);
  const unique = [...new Map(rows.map(row => [row.snippet, row])).values()];
  if (!unique.length) return;
  const pool = spread(unique, 128);
  const ordered = [...new Set([...spread(pool, 16), ...pool])];
  const ranks = await rank(text, ordered.map(row => row.snippet));
  const hit = ordered[selectHistoryVector(ranks, -1)];
  if (hit) return { chatName: hit.chatName, snippet: hit.snippet };
}
