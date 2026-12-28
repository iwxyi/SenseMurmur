import type { Message } from '../types/message';
import type { GroupChat } from '../types/chat';
import type { HistoryWitness } from './memoryHistory';
import { useSettingsStore } from '../stores/useSettingsStore';
import { getWorkspaceSignal } from './workspaceLifecycle';
import { buildMessageIdentityKeys } from './messageIdentity';
import { messageUnits, textUnits } from './chatContextBudget';

type Stage = '查询向量' | '生成回复' | '陪伴评估' | '事实记录' | '事实筛选';
type Call = { stage: Stage; ms?: number; first?: number; input?: number; output?: number; estimatedIn: number; estimatedOut?: number; failed?: boolean };
export type Evidence = {
  kind: 'user' | 'ai' | 'fact' | 'memory' | 'care' | 'post';
  room: string; time: number; id?: string; plain?: boolean; hidden?: boolean; updated?: number; text: string; sent: number[];
};
export interface ReplyTrace {
  room: string; actor: string; audience: string[]; keys: Set<string>;
  started: number; preparation?: number; total: number; recall: number; pool: number; calls: Call[]; evidence: Evidence[];
  generation: number; recentQuotes?: Set<string>;
}

// Never serialize diagnostics into a message, a prompt, or a cloud sync payload.
let drafts = new WeakMap<object, ReplyTrace>();
const recent = new Set<ReplyTrace>();
const listeners = new Set<() => void>();
let version = 0, generation = 0;
export const diagnosticVersion = () => version;
export function subscribeDiagnostics(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
function notify() {
  version++;
  listeners.forEach(fn => fn());
}
function enabled() {
  const settings = useSettingsStore.getState();
  return settings.developerMode && settings.developerUI?.showMemoryDebug;
}
let unsubscribe: (() => void) | undefined;
function clear() {
  generation++;
  drafts = new WeakMap();
  recent.clear();
  unsubscribe?.();
  unsubscribe = undefined;
  getWorkspaceSignal().removeEventListener('abort', clear);
  notify();
}
export function beginReplyTrace(chat: GroupChat, actor: string): ReplyTrace | undefined {
  if (!enabled() || getWorkspaceSignal().aborted) return;
  if (!unsubscribe) {
    unsubscribe = useSettingsStore.subscribe(() => { if (!enabled()) clear(); });
    getWorkspaceSignal().addEventListener('abort', clear, { once: true });
  }
  return { room: chat.id, actor, audience: [...chat.memberIds], generation, keys: new Set(),
    started: performance.now(), total: 0, recall: 0, pool: 0, calls: [], evidence: [] };
}
export function finishReplyTrace(trace: ReplyTrace | undefined, draft: Pick<Message,'metadata'>) {
  if (!trace || trace.generation !== generation) return;
  trace.total = Math.round(performance.now() - trace.started);
  drafts.set(draft.metadata?.runtimeDecision ?? draft, trace);
}
function eligible(m: Message) {
  return m.type === 'ai' && !m.isDeleted && !m.metadata?.withdrawal?.withdrawn;
}
export function releaseReplyDraft(draft: Pick<Message,'metadata'>) {
  drafts.delete(draft.metadata?.runtimeDecision ?? draft);
}
export function bindReplyTrace(draft: Pick<Message,'metadata'>, message: Message) {
  const trace = drafts.get(draft.metadata?.runtimeDecision ?? draft);
  if (!trace || !eligible(message) || trace.room !== message.chatId || trace.actor !== message.senderId) return;
  buildMessageIdentityKeys(message).forEach(key => trace.keys.add(key));
  recent.add(trace);
  if (recent.size > 80) recent.delete(recent.values().next().value!);
  notify();
}
export function replyTrace(m?: Message) {
  if (!recent.size || !m || !eligible(m) || !enabled()) return;
  const keys = buildMessageIdentityKeys(m);
  return [...recent].reverse().find(t => t.room === m.chatId && t.actor === m.senderId && keys.some(key => t.keys.has(key)));
}
export function recentReplyTraces(messages: Message[]) {
  const turns = new Set<ReplyTrace>();
  for (let i = messages.length - 1; i >= Math.max(0, messages.length - 200) && turns.size < 20; i--) {
    const t = replyTrace(messages[i]);
    if (t) turns.add(t);
  }
  return [...turns];
}

export function recordEvidence(t: ReplyTrace, e: Omit<Evidence, 'sent'>) {
  if (!e.text || t.evidence.some(x => x.room === e.room && x.kind === e.kind && x.time === e.time && x.id === e.id && x.text === e.text)) return;
  t.evidence.push({ ...e, sent: [] });
}
export function traceWitness(t?: ReplyTrace, previous?: HistoryWitness): HistoryWitness | undefined {
  if (!t) return previous;
  return Object.assign(((row, text, mode) => {
    previous?.(row, text, mode);
    recordEvidence(t, { kind: row.speaker, time: row.timestamp, room: row.chatId, text });
  }) satisfies HistoryWitness, {
    vector: (query: string) => measureModel(t, '查询向量', query, []),
    candidates: (count: number) => { t.pool += count; },
    post: (time: number, id: string, text: string) => recordEvidence(t, { kind: 'post', room: t.room, time, id, text }),
    fact: (room: string, time: number, id: string, text: string) => recordEvidence(t, { kind: 'fact', room, time, id, text }),
  });
}

function field(value: unknown, key: string): unknown {
  return value && typeof value === 'object' ? Reflect.get(value, key) : undefined;
}
export function measureModel(trace: ReplyTrace | undefined, stage: Stage, prompt: string, messages: { content: string }[]) {
  if (!trace) return;
  const start = performance.now();
  const call: Call = { stage, estimatedIn: messages.reduce((n,m) => n + messageUnits(m), textUnits(prompt)) };
  trace.calls.push(call);
  if (stage === '生成回复') {
    const attempt = trace.calls.filter(c => c.stage === stage).length;
    for (const e of trace.evidence) {
      const needle = e.kind === 'memory' || e.plain ? e.text : JSON.stringify(e.text);
      if (prompt.includes(needle)) e.sent.push(attempt);
    }
  }
  if (recent.has(trace)) notify();
  return {
    onUsage(u: unknown) {
      const input = field(u,'prompt_tokens') ?? field(u,'input_tokens') ?? field(u,'promptTokenCount') ?? (stage === '查询向量' ? field(u,'total_tokens') : undefined);
      const output = field(u,'completion_tokens') ?? field(u,'output_tokens') ?? field(u,'candidatesTokenCount');
      if (typeof input === 'number' && Number.isFinite(input)) call.input = input;
      if (typeof output === 'number' && Number.isFinite(output)) call.output = output;
    },
    finish(text?: string, first?: number) {
      call.ms = Math.round(performance.now() - start);
      call.first = first;
      if (stage === '生成回复' && trace.evidence.length && typeof text === 'string') {
        // Retain only overlaps, never a second copy of the transcript.
        const repeated = new Set<string>();
        for (const part of quoteParts(text)) {
          if (trace.evidence.some(e => e.text.includes(part)) && messages.some(m => m.content.includes(part))) repeated.add(part);
        }
        trace.recentQuotes = repeated;
      }
      if (stage === '查询向量') call.output = 0;
      if (typeof text === 'string') call.estimatedOut = textUnits(text);
      else call.failed = true;
      if (recent.has(trace)) notify();
    },
  };
}

export function tokenTotal(calls: Call[], side: 'input' | 'output') {
  let estimated = false, total = 0;
  for (const c of calls) {
    const value = c[side] ?? (side === 'input' ? c.estimatedIn : c.estimatedOut);
    if (value === undefined) return '—';
    estimated ||= c[side] === undefined;
    total += value;
  }
  return calls.length ? (estimated ? '约 ' : '') + total : '—';
}

// Literal evidence only. Never infer causality from thematic similarity.
function* quoteParts(text: string) {
  for (const word of text.match(/[\p{L}\p{N}]{4,}/gu) || []) {
    for (let i = 0; i <= word.length - 4; i++) yield word.slice(i,i+4);
  }
}

export function sharedQuote(source: string, answer: string, recent?: Set<string>) {
  for (const part of quoteParts(answer)) {
    if (!recent?.has(part) && source.includes(part)) return part;
  }
}

export function observed(request: Promise<string>, meter?: ReturnType<typeof measureModel>, first?: () => number | undefined) {
  if (!meter) return request;
  return request.then(text => {
    meter.finish(text, first?.());
    return text;
  }, error => {
    meter.finish();
    throw error;
  });
}
