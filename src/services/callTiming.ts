import { useSettingsStore } from '../stores/useSettingsStore';
import { redactAiDiagnosticText } from './aiDiagnosticText';
import { readSpeechTrace } from './callSpeechDebug';

type Point = 'end' | 'stop' | 'final' | 'start' | 'model' | 'token' | 'generated' | 'review' | 'reviewed' |
  'committed' | 'tts' | 'pcm' | 'ready' | 'submit' | 'ack' | 'play' | 'finished';
export type SpeechEnd = { end: number; stop?: number; final: number };
type Status = '进行中' | '已完成' | '已中断' | '未播放' | '失败';
type ResourceStep = '文档检索' | '素材索引' | '历史翻页' | '资源库翻页' | '候选排序' | 'AI 选材' | '提取素材' | '画面准备' | '画面请求至确认' | '确认至观察到换景';
type Turn = {
  resources?: Partial<Record<ResourceStep, number>>;
  call: string; key: string; number: number; mode: 'voice' | 'video'; source: '语音输入' | '文字输入' | '主动发言';
  at: Partial<Record<Point, number>>; status: Status; serverMs?: number; upstreamMs?: number; sendMs?: number;
  attempts: number; syntheses: number; userLine?: string; roleLine?: string;
};

// The synced message already carries the speech trace handle. Keep all measurements
// in this tab, separate from dialogue and provider payloads.
const turns = new Map<string, Turn>();
const listeners = new Set<() => void>();
let version = 0;
function notify() {
  version++;
  listeners.forEach(listener => listener());
}
export const timingVersion = () => version;
export function subscribeTiming(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function callTimings(call?: string, key?: string) {
  if (!useSettingsStore.getState().developerMode) return [];
  return [...turns.values()].filter(turn => key ? turn.key === key : turn.call === call).reverse();
}
export function startTiming(key: string | undefined, call: string, mode: Turn['mode'], input?: SpeechEnd | number) {
  if (!key || !useSettingsStore.getState().developerMode) return;
  const number = (callTimings(call)[0]?.number ?? 0) + 1;
  turns.set(key, { key, call, number, mode, status: '进行中', attempts: 0, syntheses: 0,
    source: typeof input === 'number' ? '主动发言' : input ? '语音输入' : '文字输入',
    at: { ...(typeof input === 'object' ? input : {}), start: typeof input === 'number' ? input : performance.now(), review: typeof input === 'number' ? input : undefined } });
  if (turns.size > 100) turns.delete(turns.keys().next().value!);
  notify();
}
function active(key?: string) {
  if (!key || !useSettingsStore.getState().developerMode) return;
  const turn = turns.get(key);
  return turn?.status === '进行中' ? turn : undefined;
}
export function markTiming(key: string | undefined, point: Point) {
  const turn = active(key);
  if (!turn) return;
  if (point === 'model') turn.attempts++;
  if (turn.at[point] !== undefined && point !== 'model') return;
  turn.at[point] ??= performance.now();
  notify();
}
export function beginSynthesis(key?: string) {
  const turn = active(key);
  if (!turn) return;
  turn.syntheses++;
  turn.at.tts = performance.now();
  delete turn.at.pcm;
  delete turn.at.ready;
  delete turn.serverMs;
  delete turn.upstreamMs;
  notify();
}
export function serverTiming(key: string | undefined, field: 'serverMs' | 'upstreamMs' | 'sendMs', value: unknown) {
  const turn = active(key);
  if (!turn || typeof value !== 'number' || !Number.isFinite(value) || value < 0) return;
  turn[field] = Math.round(value);
  notify();
}
export function finishTiming(key: string | undefined, status: Exclude<Status, '进行中'>) {
  const turn = active(key);
  if (!turn) return;
  turn.status = status;
  turn.at.finished = performance.now();
  notify();
}

// A visual update can finish after speech playback. Keep it attached to the original turn.
export function resourceTiming(key: string | undefined, step: ResourceStep, elapsed: number) {
  if (!key || !useSettingsStore.getState().developerMode || !Number.isFinite(elapsed) || elapsed < 0) return;
  const turn = turns.get(key);
  if (!turn || turn.status === '已中断' || turn.status === '失败') return;
  const values = turn.resources ??= {};
  values[step] = (values[step] ?? 0) + Math.round(elapsed);
  notify();
}

export function timingSummary(turn: Turn) {
  const { at, mode } = turn;
  const start = at.end === undefined ? 'start' : 'end';
  const span = (a: Point, b: Point) => {
    const from = at[a], to = at[b];
    return from !== undefined && to !== undefined && to >= from ? Math.round(to - from) : undefined;
  };
  const rows: [string, number | undefined][] = [
    ['停声 → 结束收音', span('end', 'stop')],
    ['结束收音 → 转写定稿', span('stop', 'final')],
    ['停声 → 转写定稿', span('end', 'final')],
    ['转写定稿 → 提交', span('final', 'start')],
    ['提交 → 请求模型', span('start', 'model')],
    ['模型首包', span('model', 'token')],
    ['生成与重试（含首包）', span('model', 'generated')],
    ['回复核对', span('review', 'reviewed')],
    ['核对后处理与保存', span('reviewed', 'committed')],
    ['开始合成时刻（距起点）', span(start, 'tts')],
    ['合成与生成重叠', span('tts', 'generated')],
    ['合成 → 浏览器首包', span('tts', 'pcm')],
    ['其中服务端收到首包', turn.serverMs],
    ['其中上游合成请求至首包', turn.upstreamMs],
    ['合成 → 首块可播放', span('tts', 'ready')],
    ['首块就绪 → 提交视频', span('ready', 'submit')],
    ['视频首块请求往返', span('submit', 'ack')],
    ['其中服务端发送音频', turn.sendMs],
    ['提交视频 → 检测到人声', span('submit', 'play')],
    ['首块就绪 → 排入播放', mode === 'voice' ? span('ready', 'play') : undefined],
    ...Object.entries(turn.resources ?? {}),
    ['本轮用时（含播放）', span(start, 'finished')],
  ];
  return { total: span(start, 'play'), rows: rows.filter((row): row is [string, number] => row[1] !== undefined) };
}

function diagnosticLine(text: string) {
  return redactAiDiagnosticText(text)
    .replace(/https?:\/\/[^\s]+/gi, '[链接]')
    .replace(/\b(?:api[_-]?key|token|password|secret)\s*[:=]\s*[^\s,，]+/gi, '[已隐藏]')
    .replace(/\s+/g, ' ').trim();
}

export function recordCallLine(key: string | undefined, field: 'userLine' | 'roleLine', text: string) {
  const turn = active(key);
  if (turn) turn[field] = diagnosticLine(text);
}

export function callDebugReport(call?: string) {
  if (!call) return;
  const turns = callTimings(call).reverse();
  if (!turns.length) return;
  const lines = [
    `通话调试 · 第 ${turns[0].number}–${turns[turns.length - 1].number} 轮 · 单位 ms，各阶段可重叠`,
    '起点为停声、文字提交或主动发言核对。开口取语音排入播放或视频回传音轨首次检测到声音。合成耗时取最后一次准备。',
  ];
  for (const mode of ['voice', 'video'] as const) {
    const totals = turns.filter(t => t.mode === mode && t.source === '语音输入' && t.status === '已完成')
      .map(t => timingSummary(t).total).filter((n): n is number => n !== undefined).sort((a, b) => a - b);
    const n = totals.length;
    if (!n) continue;
    const median = Math.round((totals[Math.floor((n - 1) / 2)] + totals[Math.floor(n / 2)]) / 2);
    lines.push(`${mode === 'voice' ? '语音' : '视频'}停声至开口（已完成）共 ${n} 轮，中位 ${median}，最长 ${totals[n - 1]}，2 秒内 ${totals.filter(t => t <= 2000).length} 轮`);
  }
  for (const turn of turns) {
    const { total, rows } = timingSummary(turn);
    lines.push('', `第 ${turn.number} 轮 · ${turn.mode === 'voice' ? '语音' : '视频'} · ${turn.source} · ${turn.status} · 开口 ${total ?? '未测得'} · 模型请求 ${turn.attempts} 次 · 合成准备 ${turn.syntheses} 次`);
    if (turn.userLine) lines.push(`我：${turn.userLine}`);
    if (turn.roleLine) lines.push(`角色台词：${turn.roleLine}`);
    const synthesis = diagnosticLine(readSpeechTrace(turn.key) ?? '');
    if (synthesis && synthesis !== turn.roleLine) lines.push(`合成文本：${synthesis}`);
    if (rows.length) lines.push(rows.map(([label, ms]) => `${label} ${ms}`).join(' ｜ '));
  }
  return { text: lines.join('\n'), count: turns.length };
}
