import type { Message } from '../types/message';

// Collection is not authorization. Callers still apply their own source,
// audience, branch, deletion and tool permission checks.
export function mergeHistoryWindows(state: {
  messages: Message[];
  messageWindowsByChatId: Record<string, { messages: Message[] }>;
}) {
  const rooms = new Map<string, Map<string, Message>>();
  const add = (message: Message) => {
    let room = rooms.get(message.chatId);
    if (!room) {
      room = new Map();
      rooms.set(message.chatId, room);
    }
    room.set(message.id, message);
  };
  for (const [id, window] of Object.entries(state.messageWindowsByChatId)) {
    for (const message of window.messages) if (message.chatId === id) add(message);
  }
  state.messages.forEach(add);
  return Object.fromEntries(Array.from(rooms, ([id, room]) => [id, Array.from(room.values())]));
}

function normalize(vector: number[]) {
  if (!vector.length || !vector.every(Number.isFinite)) throw new Error('Invalid embedding');
  const length = Math.hypot(...vector);
  if (!length || !Number.isFinite(length)) throw new Error('Invalid embedding norm');
  return vector.map(x => x / length);
}

// Operates solely on indices into an already authorized candidate set.
export function rankHistoryVectors(query: number[], candidates: number[][]) {
  const unit = normalize(query);
  return candidates.map((candidate, id) => {
    if (candidate.length !== unit.length) throw new Error('Inconsistent embedding dimensions');
    return { id, score: normalize(candidate).reduce((sum, x, i) => sum + x * unit[i], 0) };
  }).sort((a, b) => b.score - a.score);
}

export function selectHistoryVector(ranks: ReturnType<typeof rankHistoryVectors>, lexical: number, threshold = 0.5) {
  const [top, second] = ranks;
  if (!top || top.score < threshold) return -1;
  return top.id === lexical || !second || top.score - second.score >= 0.05 ? top.id : -1;
}
