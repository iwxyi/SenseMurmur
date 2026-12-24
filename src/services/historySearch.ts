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

type Vector = readonly number[] | Float32Array;

function norm(vector: Vector) {
  // Float32 squares fit in a JS double even at the extremes. Keep hypot
  // for general number arrays (including very large or very small inputs).
  let length: number;
  if (vector instanceof Float32Array) {
    let squares = 0;
    for (let i = 0; i < vector.length; i++) squares += vector[i] * vector[i];
    length = Math.sqrt(squares);
  } else length = Math.hypot(...vector);
  if (!length || !Number.isFinite(length)) throw new Error('Invalid embedding norm');
  return length;
}

// Operates solely on indices into an already authorized candidate set.
export function rankHistoryVectors(query: Vector, candidates: Vector[]) {
  const length = norm(query);
  const unit = new Float64Array(query.length);
  for (let i = 0; i < unit.length; i++) unit[i] = query[i] / length;
  return candidates.map((candidate, id) => {
    if (candidate.length !== unit.length) throw new Error('Inconsistent embedding dimensions');
    const scale = norm(candidate);
    let score = 0;
    for (let i = 0; i < unit.length; i++) score += candidate[i] / scale * unit[i];
    return { id, score };
  }).sort((a, b) => b.score - a.score);
}

export function selectHistoryVector(ranks: ReturnType<typeof rankHistoryVectors>, lexical: number, threshold = 0.5) {
  const [top, second] = ranks;
  if (!top || top.score < threshold) return -1;
  return top.id === lexical || !second || top.score - second.score >= 0.05 ? top.id : -1;
}
