import type { GroupChat } from '../types/chat';
import { createDefaultSessionKind } from '../types/chat';

export const replyCapabilities = {
  flow: ['流程图编辑', 'Flowchart editing'],
  tasks: ['任务清单与进度', 'Checklists and progress'],
  outline: ['列表思维导图', 'List mind maps'],
  choices: ['列表投票与评分', 'List voting and ratings'],
  tables: ['表格、图表、看板与日历', 'Tables, charts, boards and calendars'],
  htmlSubmit: ['表单结果预览', 'Preview form answers'],
  office: ['办公文件', 'Office files'],
  board: ['白板与图片标注', 'Whiteboard and annotation'],
  snapshots: ['绘图快照加入草稿', 'Drawing snapshots to draft'],
  pictureTools: ['图片点选与追问', 'Ask about objects in images'],
} as const;

export type Capability = keyof typeof replyCapabilities;
export type ReplyPreferences = Record<string, Partial<Record<Capability, boolean>>>;
export type ReplyScope = { mode: string; chatId: string; actor?: string };

export function replyMode(chat: GroupChat) {
  if (chat.type === 'assistant' && (chat.modeState.agentCapabilities?.enabled || chat.modeState.assistantCapabilities?.agent)) return 'agent';
  return chat.sessionKind?.scenarioId || createDefaultSessionKind(chat.type, chat.mode).scenarioId;
}

export function resolveReplyCapability(prefs: ReplyPreferences, key: Capability, scope: ReplyScope) {
  const levels = [scope.actor && 'role:' + scope.actor, 'chat:' + scope.chatId, 'mode:' + scope.mode, 'global'];
  for (const level of levels) {
    const setting = level && prefs[level]?.[key];
    if (typeof setting === 'boolean') return { enabled: setting, source: level };
  }
  if (key === 'office') return { enabled: false, source: 'preset' };
  const enabled = key === 'pictureTools' || key === 'htmlSubmit' || key === 'snapshots'
    || ['agent', 'learning-progress', 'ielts-coach', 'story-reader'].includes(scope.mode);
  return { enabled, source: 'preset' };
}

export function setPreference(prefs: ReplyPreferences, scope: string, key: Capability, value?: boolean) {
  const next = { ...prefs, [scope]: { ...prefs[scope] } };
  if (value === undefined) delete next[scope][key];
  else next[scope][key] = value;
  if (!Object.keys(next[scope]).length) delete next[scope];
  return next;
}
