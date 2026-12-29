import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { pluginChoices, extensionStorageKey, installPlugin, parsePlugin, readExtensions } from './chatExtensions';

const example = JSON.parse(readFileSync(new URL('../../public/examples/chat-plugin.json', import.meta.url), 'utf8'));
const plugin = parsePlugin(example);
const installed = installPlugin(readExtensions(null), plugin);

describe('local chat plugins', () => {
  it('preserves existing image tools and separates accounts', () => {
    expect(readExtensions(null)).toEqual({ plugins: [] });
    expect(extensionStorageKey('local:local')).not.toBe(extensionStorageKey('cloud:local'));
    expect(extensionStorageKey('cloud:a')).not.toBe(extensionStorageKey('cloud:b'));
  });
  it('round trips the example and preserves legacy data without activating it', () => {
    const legacy = { type: 'draft-commands', commands: [] };
    const settings = readExtensions(JSON.stringify({ plugins: [...installed.plugins, legacy], pictureTools: false }));
    expect(settings.preferences?.global?.pictureTools).toBe(false);
    expect(settings.plugins).toEqual([{ ...plugin, enabled: true }]);
    expect(readExtensions(JSON.stringify(settings)).legacyCommands).toEqual([legacy]);
  });
  it('keeps built-in formats reserved and ignores executable fields', () => {
    expect(() => installPlugin(installed, { ...plugin, name: 'second' })).toThrow();
    expect(parsePlugin({ ...example, script: 'test' })).toEqual(plugin);
    expect(() => parsePlugin({ ...example, prefix: ' /skill-import' })).toThrow();
    expect(() => parsePlugin({ ...example, language: 'mermaid' })).toThrow();
    expect(() => parsePlugin({ ...example, type: 'draft-commands' })).toThrow();
  });
  it('accepts distinct choices and falls back for invalid blocks', () => {
    expect(pluginChoices(' A\r\n B ')).toEqual(['A', 'B']);
    expect(pluginChoices('A\nA')).toBeNull();
    expect(pluginChoices(' ')).toBeNull();
    expect(pluginChoices('x'.repeat(4001))).toBeNull();
  });
  it('rejects unreadable settings without resetting installed data', () => {
    expect(() => readExtensions('{')).toThrow();
    expect(() => readExtensions('{"plugins":[],"preferences":false}')).toThrow();
  });
});
