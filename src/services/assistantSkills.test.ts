import { describe, expect, it, vi } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import type { GroupChat } from '../types/chat';
import { allowsAssistantSkill, importAssistantSkill, isAssistantSkillActive, parseAssistantSkill, readAssistantSkillZip } from './assistantSkills';
import { runAssistantSkillScript } from './assistantSkillScript';
import { needsAssistantToolTurn } from './assistantSkillTurn';
import { createAssistantWebTools } from './assistantWebTools';

const download = vi.hoisted(() => vi.fn());
vi.mock('./networkResourceService', () => ({ fetchNetworkResource: download }));

describe('assistant skills', () => {
  it('exposes web tools independently of installed skills and respects the network switch', () => {
    const chat = { type: 'assistant', modeState: { agentCapabilities: { enabled: true } } } as GroupChat;
    const message = '比较 https://example.com/products 里的方案';
    expect(needsAssistantToolTurn(chat, message)).toBe(true);
    expect(needsAssistantToolTurn({ ...chat, modeState: { ...chat.modeState, assistantSkillPermissions: { network: false } } }, message)).toBe(true);
  });

  it('returns readable page data and follows a discovered link for a general task', async () => {
    const first = 'https://example.com/products';
    const second = 'https://example.com/prices';
    download.mockResolvedValueOnce({
      finalUrl: first, contentType: 'text/html', text: 'Product overview',
      links: [{ text: 'Compare prices', url: second }],
    }).mockResolvedValueOnce({ finalUrl: second, contentType: 'text/html', text: 'Plan B costs less' });
    const web = createAssistantWebTools([first], () => {});
    await expect(web.inspect(second)).rejects.toThrow('请选择');
    expect(JSON.parse(await web.inspect(first))).toMatchObject({ links: [{ text: 'Compare prices', url: second }] });
    expect(JSON.parse(await web.inspect(second))).toMatchObject({ text: 'Plan B costs less' });
  });
  it('offers natural language turns to the model and resolves slash skills explicitly', () => {
    const chat = { type: 'assistant', modeState: { agentCapabilities: { enabled: true } } } as GroupChat;
    const getItem = vi.fn(() => JSON.stringify([{ name: 'example', enabled: false }]));
    vi.stubGlobal('localStorage', { getItem });
    try {
      expect(needsAssistantToolTurn(chat, '帮我整理一下今天的工作')).toBe(true);
      expect(needsAssistantToolTurn(chat, '提高写作技能有什么方法？')).toBe(true);
      expect(needsAssistantToolTurn(chat, '/example 整理文档')).toBe(false);
      expect(needsAssistantToolTurn(chat, '/skill-import https://example.com/SKILL.md')).toBe(true);
      getItem.mockReturnValue(JSON.stringify([{ name: 'example', enabled: true }]));
      expect(needsAssistantToolTurn(chat, '/example 整理文档')).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('supports declared settings while preserving enabled defaults for existing skills', () => {
    const skill = parseAssistantSkill({ 'SKILL.md': '---\nname: example\ndescription: Example\nmetadata:\n  sensemurmur-config: \'{"locale":"Output language"}\'\n---\nExample' });
    expect(skill.configFields).toEqual({ locale: 'Output language' });
    expect(isAssistantSkillActive(skill)).toBe(true);
    expect(isAssistantSkillActive({ ...skill, enabled: false })).toBe(false);
  });
  it('preserves package references and rejects path traversal', () => {
    const files = {
      'example/SKILL.md': strToU8('---\nname: example\ndescription: Example skill\n---\nUse the reference.'),
      'example/references/input.txt': strToU8('example input'),
    };
    expect(readAssistantSkillZip(zipSync(files)).files['references/input.txt']).toBe('example input');
    expect(() => readAssistantSkillZip(zipSync({ ...files, 'example/../outside.txt': strToU8('invalid') }))).toThrow();
  });

  it('converts GitHub links and imports the downloaded instructions', async () => {
    const source = '---\nname: doc-coauthoring\ndescription: Co-author documentation\n---\nDraft the document.';
    download.mockResolvedValueOnce({ sizeBytes: source.length, content: btoa(source), encoding: 'base64' });
    const skill = await importAssistantSkill('https://github.com/anthropics/skills/blob/main/skills/doc-coauthoring/SKILL.md');
    expect(skill.name).toBe('doc-coauthoring');
    expect(download).toHaveBeenCalledWith('https://raw.githubusercontent.com/anthropics/skills/main/skills/doc-coauthoring/SKILL.md', 'download', expect.any(Object));
  });

  it('scopes permissions to an enabled assistant conversation', () => {
    const chat = { type: 'assistant', modeState: { agentCapabilities: { enabled: true } } } as GroupChat;
    expect(allowsAssistantSkill(chat, 'network')).toBe(true);
    expect(allowsAssistantSkill(chat, 'delete')).toBe(false);
    expect(allowsAssistantSkill({ ...chat, type: 'group' }, 'scripts')).toBe(false);
    expect(allowsAssistantSkill({ ...chat, modeState: { ...chat.modeState, assistantSkillPermissions: { scripts: false } } }, 'scripts')).toBe(false);
  });

  it('runs TypeScript and accesses the network through the supplied host callback', async () => {
    const fetchText = vi.fn(async () => 'public text');
    const result = await runAssistantSkillScript({
      path: 'example.ts',
      source: 'const args: { x: number } = skillInput; skillOutput = [args.x, typeof document, fetchText("https://example.com")];',
      input: { x: 7 },
      fetchText,
    });
    expect(JSON.parse(result)).toEqual([7, 'undefined', 'public text']);
    expect(fetchText).toHaveBeenCalledWith('https://example.com');
  });
});
