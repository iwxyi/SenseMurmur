import type { ReplyPreferences } from './replyCapabilities';

export interface UserPlugin {
  type: 'choice-list';
  name: string;
  language: string;
  multiple: boolean;
  prefix: string;
}

export interface ChatExtensions {
  legacyCommands?: unknown[];
  preferences?: ReplyPreferences;
  plugins: Array<UserPlugin & { enabled: boolean }>;
}

export const defaultExtensions: ChatExtensions = { plugins: [] };
export const extensionStorageKey = (owner: string) => 'chat-extensions:v1:' + owner;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function field(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error('Invalid plugin field');
  return value.trim();
}

export function parsePlugin(value: unknown): UserPlugin {
  if (!record(value) || value.type !== 'choice-list' || typeof value.multiple !== 'boolean') {
    throw new Error('Invalid plugin format');
  }
  const language = field(value.language, 32);
  const prefix = field(value.prefix, 80);
  if (!/^x-[a-z][a-z0-9-]*$/.test(language) || prefix.startsWith('/')) throw new Error('Invalid plugin fields');
  return { type: value.type, name: field(value.name, 60), language, multiple: value.multiple, prefix };
}

export function pluginChoices(source: string) {
  if (source.length > 4000) return null;
  const rows = source.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  return rows.length && rows.length <= 30 && new Set(rows).size === rows.length ? rows : null;
}

export function readExtensions(raw: string | null): ChatExtensions {
  if (raw === null) return defaultExtensions;
  const data: unknown = JSON.parse(raw);
  if (!record(data) || !Array.isArray(data.plugins)) throw new Error('Invalid settings');
  const preferences: ReplyPreferences = {};
  if (data.preferences !== undefined) {
    if (!record(data.preferences)) throw new Error('Invalid preferences');
    for (const [scope, options] of Object.entries(data.preferences)) {
      if (!/^(global|(?:chat|role|mode):.+)$/.test(scope) || !record(options)
        || Object.values(options).some(value => typeof value !== 'boolean')) throw new Error('Invalid preference');
      preferences[scope] = options;
    }
  } else if (data.pictureTools === false) preferences.global = { pictureTools: false };
  const legacyCommands = Array.isArray(data.legacyCommands) ? data.legacyCommands : [];
  const plugins = data.plugins.filter(item => {
    if (!record(item) || item.type !== 'draft-commands') return true;
    legacyCommands.push(item);
    return false;
  });
  return {
    preferences,
    ...(legacyCommands.length ? { legacyCommands } : {}),
    plugins: plugins.map(item => ({ ...parsePlugin(item), enabled: record(item) && item.enabled === true })),
  };
}

export function installPlugin(settings: ChatExtensions, plugin: UserPlugin): ChatExtensions {
  if (settings.plugins.some(item => item.name === plugin.name || item.language === plugin.language)) {
    throw new Error('Duplicate plugin or language');
  }
  return { ...settings, plugins: [...settings.plugins, { ...plugin, enabled: true }] };
}
