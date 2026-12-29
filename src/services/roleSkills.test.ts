import { afterEach, expect, it, vi } from 'vitest';
import type { GroupChat } from '../types/chat';
import type { Message } from '../types/message';
import type { APIConfig } from '../types/settings';
import { generateResponse } from './aiClient';
import { needsAssistantToolTurn, runAssistantToolTurn } from './assistantSkillTurn';
import { allowsAssistantSkill } from './assistantSkills';

vi.mock('./aiClient', () => ({ generateResponse: vi.fn() }));
vi.mock('../stores/useAuthStore', () => ({ useAuthStore: { getState: () => ({ authMode: 'local' }) } }));
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

const chat = { id: 'test', type: 'group', modeState: {} } as GroupChat;
const skill = { name: 'summary', description: '总结', files: { 'SKILL.md': '先提取重点' } };
function library(items: unknown[]) {
  const setItem = vi.fn();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => key === 'assistant-skills:v1:local:local' ? JSON.stringify(items) : null,
    setItem,
  });
  return setItem;
}
function turn(content: string) {
  return runAssistantToolTurn({ chat: () => chat, message: { content } as Message, api: {} as APIConfig, assertCurrent: vi.fn() });
}

it('uses explicit role skills without a planning request or Agent permissions', async () => {
  library([skill]);
  expect(needsAssistantToolTurn(chat, '/summary 文档')).toBe(true);
  expect(needsAssistantToolTurn(chat, '/skill-import')).toBe(false);
  expect(allowsAssistantSkill(chat, 'network')).toBe(false);
  expect(allowsAssistantSkill(chat, 'write')).toBe(false);
  expect(allowsAssistantSkill(chat, 'scripts')).toBe(false);
  expect(await turn('/summary 文档')).toEqual({ context: '先提取重点' });
  expect(generateResponse).not.toHaveBeenCalled();
});

it('keeps disabled skills and denied reads out of role turns', async () => {
  library([{ ...skill, enabled: false }]);
  expect(await turn('总结')).toEqual({});
  expect(await turn('/summary')).toEqual({});
  library([skill]);
  expect(needsAssistantToolTurn({ ...chat, modeState: { ...chat.modeState, assistantSkillPermissions: { read: false } } }, '总结')).toBe(false);
  expect(generateResponse).not.toHaveBeenCalled();
});

it('offers descriptions on demand and reads only the selected skill', async () => {
  library([{ ...skill, files: { ...skill.files, 'note.md': '示例摘要' } }]);
  vi.mocked(generateResponse).mockResolvedValueOnce('{"action":"use","name":"summary"}')
    .mockResolvedValueOnce('{"action":"read","name":"summary","path":"note.md"}')
    .mockResolvedValueOnce('{"action":"done"}');
  expect((await turn('请总结')).context).toContain('示例摘要');
  const first = JSON.stringify(vi.mocked(generateResponse).mock.calls[0]);
  expect(first).toContain('summary');
  expect(first).not.toContain('先提取重点');
  expect(first).not.toContain('mcpServers');
});

it('blocks management actions even if requested by the role model', async () => {
  const write = library([skill]);
  vi.mocked(generateResponse).mockResolvedValueOnce('{"action":"disable","name":"summary"}');
  expect(await turn('请总结')).toEqual({});
  expect(write).not.toHaveBeenCalled();
});
