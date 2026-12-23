import 'fake-indexeddb/auto';
import { beforeEach, expect, it, vi } from 'vitest';
import type { GroupChat } from '../types/chat';
import type { Message } from '../types/message';
import type { APIConfig } from '../types/settings';
import { setChatMemoryRuntimeConfig } from './chatMemoryRuntimeConfig';
import { runAssistantToolTurn } from './assistantSkillTurn';
import { semanticAssociation } from './memoryHistory';
import { historyRanker, HISTORY_MODEL } from './historyVectorIndex';
import { agentSemanticMatch } from './agentHistorySearch';

const mocks = vi.hoisted(() => ({
  chats: [] as GroupChat[], messages: [] as Message[], windows: {}, cloud: vi.fn(),
  embed: vi.fn(), generate: vi.fn(), permission: vi.fn(),
}));
vi.mock('../stores/useAuthStore', () => ({ useAuthStore: { getState: () => ({ authMode: 'cloud', user: { id: 'owner' } }) } }));
vi.mock('../stores/useChatStore', () => ({ useChatStore: { getState: () => ({ chats: mocks.chats }) } }));
vi.mock('../stores/useMessageStore', () => ({ useMessageStore: { getState: () => ({ messages: mocks.messages, messageWindowsByChatId: mocks.windows }) } }));
vi.mock('./api', () => ({ api: { searchChatRecords: mocks.cloud } }));
vi.mock('./cloudSyncPreference', () => ({ isCloudSyncEnabled: () => true }));
vi.mock('./aiClient', () => ({ generateResponse: mocks.generate, generateEmbeddings: mocks.embed }));
vi.mock('./assistantPermissionRequest', () => ({ requestAssistantPermission: mocks.permission }));

const current = { timestamp: 20, content: '帮我找之前聊过的事' } as Message;
const old = { id: 'one', chatId: 'room', type: 'user', senderId: 'user', timestamp: 2, content: '阳台番茄结了三个果子' } as Message;
const permissions = { network: true, crossChatSearch: true };
const chat = { id: 'agent', type: 'assistant', modeState: { agentCapabilities: { enabled: true }, assistantSkillPermissions: permissions } } as GroupChat;
const run = () => runAssistantToolTurn({ chat: () => chat, message: current, api: {} as APIConfig, assertCurrent: vi.fn() });
beforeEach(() => {
  vi.resetAllMocks();
  permissions.network = permissions.crossChatSearch = true;
  mocks.chats = [{ id: 'room', type: 'direct', name: '花园' } as GroupChat];
  mocks.messages = [old];
  mocks.cloud.mockResolvedValue({ matches: [] });
  mocks.generate.mockResolvedValueOnce(JSON.stringify({ action: 'search_history', content: '种的西红柿' }))
    .mockResolvedValueOnce('{"action":"done"}');
  setChatMemoryRuntimeConfig({ aceAgentSearch: true });
  return () => setChatMemoryRuntimeConfig(null);
});

it('rejects a denied tool before any lookup', async () => {
  permissions.crossChatSearch = false;
  mocks.permission.mockResolvedValue('deny');
  expect((await run()).context).toContain('拒绝');
  expect(mocks.cloud).not.toHaveBeenCalled();
  expect(mocks.embed).not.toHaveBeenCalled();
});

it.each(['network', 'setting'])('does not upload when %s is off', async mode => {
  if (mode === 'network') permissions.network = false;
  else setChatMemoryRuntimeConfig({ aceSemanticRecall: true });
  await run();
  expect(mocks.cloud).toHaveBeenCalledOnce();
  expect(mocks.embed).not.toHaveBeenCalled();
});

it('drops results when cross-chat permission is revoked in flight', async () => {
  mocks.embed.mockImplementationOnce(async () => {
    permissions.crossChatSearch = false;
    return { embeddings: [[1],[1]] };
  });
  const result = await run();
  expect(result.context).toContain('权限已变更');
  expect(result.context).not.toContain(old.content);
});

it('supports one-time authorization and adds a paraphrase match', async () => {
  permissions.crossChatSearch = false;
  mocks.permission.mockResolvedValue('once');
  mocks.embed.mockResolvedValue({ embeddings: [[1],[1]] });
  expect((await run()).context).toContain(old.content);
  expect(mocks.embed.mock.calls[0][1]).toEqual(['种的西红柿', old.content]);
});

it('only ranks eligible, public, user-authored historical snippets', async () => {
  const rank = vi.fn().mockResolvedValue([]);
  await agentSemanticMatch('种的西红柿', mocks.chats, { room: [
    old, { ...old, isDeleted: true, content: 'deleted' }, { ...old, content: '密码 123456' },
    { ...old, timestamp: 20, content: 'current' }, { ...old, type: 'ai', content: 'reply' },
    { ...old, content: 'withdrawn', metadata: { withdrawal: { withdrawn: true } } },
  ] }, current, rank);
  expect(rank).toHaveBeenCalledWith('种的西红柿', [old.content]);
});

it('shares computed vectors across paths without transferring Agent-only evidence', async () => {
  const embed = vi.fn(async (texts: string[]) => texts.map(text => text === '旧事甲' ? [0,1] : [1,0]));
  const options = { owner: 'shared-test', model: HISTORY_MODEL, check: vi.fn(), embed };
  const query = '种的西红柿';
  const privateRow = { ...old, id: 'two', timestamp: 1, content: '旧事甲' };
  const agent = await agentSemanticMatch(query, mocks.chats, { room: [old, privateRow] }, current, historyRanker(options));
  expect(agent?.snippet).toBe(old.content);
  const request = { terms: ['西红柿'], association: true, from: 0, before: 20 };
  const row = { chatId: 'room', timestamp: 2, speaker: 'user' as const, text: old.content };
  expect(await semanticAssociation(request, [row], query, historyRanker(options))).toContain(old.content);
  expect(await semanticAssociation(request, [{ ...row, text: privateRow.content }], query, historyRanker(options))).toBe('');
  expect(embed).toHaveBeenCalledOnce();
});
