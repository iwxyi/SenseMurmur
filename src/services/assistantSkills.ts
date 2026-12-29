import { parse } from 'yaml';
import { unzipSync } from 'fflate';
import type { GroupChat } from '../types/chat';
import { normalizeSkillConfigField, validateSkillConfigValue, type SkillConfigField, type SkillConfigValue } from './assistantSkillConfig';

export const assistantSkillPermissions = {
  network: { label: '访问网页和下载', labelEn: 'Browse and download', defaultValue: true },
  mcp: { label: '调用已授权的 MCP 工具', labelEn: 'Call authorized MCP tools', defaultValue: true },
  mcpRead: { label: '查询 MCP 连接', labelEn: 'View MCP connections', defaultValue: true },
  mcpCreate: { label: '添加 MCP 连接', labelEn: 'Add MCP connections', defaultValue: false },
  mcpUpdate: { label: '修改 MCP 连接', labelEn: 'Edit MCP connections', defaultValue: false },
  mcpDelete: { label: '移除 MCP 连接', labelEn: 'Remove MCP connections', defaultValue: false },
  read: { label: '列出和读取技能', labelEn: 'List and read skills', defaultValue: true },
  write: { label: '创建和修改技能', labelEn: 'Create and edit skills', defaultValue: true },
  skillImport: { label: '导入外部技能', labelEn: 'Import external skills', defaultValue: false },
  crossChatSearch: { label: '搜索其他会话', labelEn: 'Search other conversations', defaultValue: false },
  externalData: { label: '向外部工具发送参数', labelEn: 'Send arguments to external tools', defaultValue: false },
  externalWrite: { label: '调用有外部副作用的工具', labelEn: 'Call tools with external side effects', defaultValue: false },
  subAgents: { label: '启动团队任务', labelEn: 'Start team tasks', defaultValue: true },
  backgroundExecution: { label: '自动恢复后台团队任务', labelEn: 'Automatically resume background team tasks', defaultValue: false },
  delete: { label: '删除技能', labelEn: 'Delete skills', defaultValue: false },
  attachments: { label: '读取本轮附件', labelEn: 'Read message attachments', defaultValue: true },
  artifacts: { label: '生成会话产物', labelEn: 'Create chat artifacts', defaultValue: true },
  scripts: { label: '运行技能脚本（JS / TS）', labelEn: 'Run skill scripts (JS / TS)', defaultValue: true },
  workspaceRead: { label: '读取已授权目录', labelEn: 'Read authorized folders', defaultValue: true },
  workspaceWrite: { label: '写入已授权目录', labelEn: 'Write to authorized folders', defaultValue: false },
  workspaceOverwrite: { label: '覆盖已有文件', labelEn: 'Overwrite existing files', defaultValue: false },
  workspaceDelete: { label: '删除或移动工作区文件', labelEn: 'Delete or move workspace files', defaultValue: false },
  environmentVariables: { label: '读取系统环境变量', labelEn: 'Read system environment variables', defaultValue: false },
  commandExecution: { label: '运行系统命令', labelEn: 'Run system commands', defaultValue: false },
} as const;

export type AssistantSkillPermission = keyof typeof assistantSkillPermissions;
export type AssistantSkillPermissions = Partial<Record<AssistantSkillPermission, boolean>>;

export function requiredWorkspaceMutationPermissions(mutations: readonly {
  kind: string;
  conflictPolicy?: string;
}[]): AssistantSkillPermission[] {
  const permissions: AssistantSkillPermission[] = ['workspaceWrite'];
  if (mutations.some((mutation) => mutation.conflictPolicy === 'overwrite')) permissions.push('workspaceOverwrite');
  if (mutations.some((mutation) => mutation.kind === 'delete' || mutation.kind === 'move')) permissions.push('workspaceDelete');
  return permissions;
}

export function isAssistantSkillPermissionAvailable(permission: AssistantSkillPermission) {
  return permission !== 'environmentVariables' && permission !== 'commandExecution';
}

export function resolveAssistantSkillPermissions(permissions?: AssistantSkillPermissions) {
  const resolved: AssistantSkillPermissions = {};
  for (const permission of Object.keys(assistantSkillPermissions) as AssistantSkillPermission[]) {
    const value = permissions?.[permission];
    resolved[permission] = typeof value === 'boolean' ? value : assistantSkillPermissions[permission].defaultValue;
  }
  return resolved;
}

export function isAssistantAgentEnabled(chat: GroupChat) {
  return chat.type === 'assistant' && Boolean(chat.modeState.agentCapabilities?.enabled || chat.modeState.assistantCapabilities?.agent);
}

export function allowsAssistantSkill(chat: GroupChat, permission: AssistantSkillPermission) {
  return isAssistantSkillPermissionAvailable(permission) && (permission === 'read' || isAssistantAgentEnabled(chat))
    && (chat.modeState.assistantSkillPermissions?.[permission] ?? assistantSkillPermissions[permission].defaultValue);
}

export interface AssistantSkill {
  name: string;
  description: string;
  files: Record<string, string>;
  enabled?: boolean;
  configFields?: Record<string, string | SkillConfigField>;
  config?: Record<string, SkillConfigValue>;
}

export function getAssistantSkillConfig(skill: AssistantSkill, values = skill.config || {}) {
  return Object.fromEntries(Object.entries(skill.configFields || {}).flatMap(([key, definition]) => {
    const field = normalizeSkillConfigField(definition);
    if (!field) return [];
    const value = validateSkillConfigValue(field, values[key]) ?? field.default;
    return value === undefined ? [] : [[key, value]];
  })) as Record<string, SkillConfigValue>;
}
export function isAssistantSkillActive(skill: AssistantSkill) {
  return skill.enabled !== false;
}

export const skillCommandPattern = /^\/([a-z][a-z0-9-]{0,63})(?:\s|$)/i;
export const assistantBuiltinCommands = [
  { name: 'help', description: '查看可用命令' },
  { name: 'new', description: '新建助手会话' },
  { name: 'resume', description: '返回会话列表' },
  { name: 'search', description: '搜索所有会话的聊天记录' },
  { name: 'rename', description: '重命名当前会话' },
  { name: 'model', description: '打开模型配置' },
  { name: 'status', description: '查看当前模型与技能状态' },
  { name: 'fork', description: '从当前消息创建并切换分支' },
  { name: 'permissions', description: '打开当前聊天的权限设置' },
  { name: 'config', description: '打开技能设置' },
  { name: 'mcp', description: '打开 MCP 设置' },
  { name: 'files', description: '打开文件管理' },
  { name: 'workspace', description: '管理已授权的工作区' },
  { name: 'artifacts', description: '打开当前会话的产物面板' },
  { name: 'tasks', description: '打开团队任务工作台' },
  { name: 'export', description: '导出已加载的当前分支消息' },
  { name: 'diff', description: '对比选中产物与上一版本' },
  { name: 'review', description: '审阅附件或当前产物' },
  { name: 'handoff', description: '整理任务交接摘要' },
  { name: 'summary', description: '总结当前对话' },
] as const;
export const skillLibraryCommands = ['skills', 'skill-import', ...assistantBuiltinCommands.map(({ name }) => name)] as const;
export const skillLibraryEvent = 'assistant-skill-library';
const storagePrefix = 'assistant-skills:v1:';
const maxSkillSize = 512_000;

function safeSkillPath(path: string) {
  return path.length <= 220 && path.split('/').every((segment) => /^[\p{L}\p{N}_. -]+$/u.test(segment) && !['.', '..', '__proto__', 'constructor', 'prototype'].includes(segment));
}

export function parseAssistantSkill(files: Record<string, string>): AssistantSkill {
  const entries = Object.entries(files);
  if (entries.length > 128 || entries.some(([path, content]) => !safeSkillPath(path) || typeof content !== 'string')
    || entries.reduce((size, [, content]) => size + content.length, 0) > maxSkillSize) {
    throw new Error('技能包文件数量、路径或大小无效');
  }
  const match = files['SKILL.md']?.replace(/^\uFEFF/, '').match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) throw new Error('SKILL.md 缺少 YAML 元数据');
  const metadata: unknown = parse(match[1]!, { maxAliasCount: 0 });
  if (!metadata || typeof metadata !== 'object' || !('name' in metadata) || !('description' in metadata)
    || typeof metadata.name !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(metadata.name)
    || skillLibraryCommands.some((command) => command === metadata.name)
    || typeof metadata.description !== 'string' || !metadata.description.trim() || metadata.description.length > 2_000) {
    throw new Error('技能名称或描述无效');
  }
  const config = 'metadata' in metadata && metadata.metadata && typeof metadata.metadata === 'object'
    && 'sensemurmur-config' in metadata.metadata ? metadata.metadata['sensemurmur-config'] : undefined;
  const fields = typeof config === 'string' ? JSON.parse(config) as unknown : config;
  const configFields = fields && typeof fields === 'object' && !Array.isArray(fields)
    ? Object.entries(fields).flatMap(([key, value]) => {
      const field = normalizeSkillConfigField(value);
      return /^[a-z][a-z0-9_-]{0,39}$/i.test(key) && safeSkillPath(key) && field
        ? [[key, typeof value === 'string' ? value : field]] : [];
    }).slice(0, 16)
    : [];
  return { name: metadata.name, description: metadata.description.trim(), files: Object.fromEntries(entries),
    ...(configFields.length ? { configFields: Object.fromEntries(configFields) } : {}) };
}

export function listAssistantSkills(owner: string) {
  if (typeof localStorage === 'undefined') return [];
  const stored = localStorage.getItem(storagePrefix + owner);
  return stored ? JSON.parse(stored) as AssistantSkill[] : [];
}

export function saveAssistantSkills(owner: string, skills: AssistantSkill[]) {
  localStorage.setItem(storagePrefix + owner, JSON.stringify(skills));
  window.dispatchEvent(new Event(skillLibraryEvent));
}

export function readAssistantSkillZip(bytes: Uint8Array) {
  let size = 0;
  let count = 0;
  const files = unzipSync(bytes, { filter: (file) => {
    if (file.name.endsWith('/') || !/\.(?:md|mdx|txt|json|ya?ml|[cm]?js|ts|py|csv|html|css|sh|xml)$/i.test(file.name)) return false;
    size += file.originalSize;
    count += 1;
    if (size > maxSkillSize || count > 128) throw new Error('ZIP 技能包过大');
    return true;
  } });
  const roots = Object.keys(files).filter((path) => /(?:^|\/)SKILL\.md$/.test(path));
  if (roots.length !== 1) throw new Error('ZIP 必须包含一个 SKILL.md');
  const prefix = roots[0]!.slice(0, -'SKILL.md'.length);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  return parseAssistantSkill(Object.fromEntries(Object.entries(files).filter(([path]) => path.startsWith(prefix))
    .map(([path, bytes]) => [path.slice(prefix.length), decoder.decode(bytes)])));
}

export async function importAssistantSkill(urlValue: string) {
  const url = new URL(urlValue);
  if (!['https:', 'http:'].includes(url.protocol)) throw new Error('请输入 HTTP 或 HTTPS 技能地址');
  const githubFile = url.hostname === 'github.com' && url.pathname.match(/^\/([^/]+\/[^/]+)\/blob\/(.+)$/);
  const source = githubFile ? `https://raw.githubusercontent.com/${githubFile[1]}/${githubFile[2]}` : url.href;
  const { fetchNetworkResource } = await import('./networkResourceService');
  const resource = await fetchNetworkResource(source, 'download', { timeoutMs: 15_000 });
  if (resource.sizeBytes > 2_000_000 || !resource.content) throw new Error('技能下载内容为空或超过 2 MB');
  const bytes = resource.encoding === 'base64'
    ? Uint8Array.from(atob(resource.content), (char) => char.charCodeAt(0))
    : new TextEncoder().encode(resource.content);
  return bytes[0] === 80 && bytes[1] === 75
    ? readAssistantSkillZip(bytes)
    : parseAssistantSkill({ 'SKILL.md': new TextDecoder('utf-8', { fatal: true }).decode(bytes) });
}
