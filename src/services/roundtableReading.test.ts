import 'fake-indexeddb/auto';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { createTestChat, createTestCharacter } from '../test/fixtures';
import type { Message } from '../types/message';
import { DEFAULT_AI_PROFILE } from '../types/settings';
import { useAuthStore } from '../stores/useAuthStore';
import { useChatStore } from '../stores/useChatStore';
import { useMessageStore } from '../stores/useMessageStore';
import { generateSpeakerMessage } from './chatEngine';
import { currentGroupTexts } from './factualMemory';
import { getRoomTemplate } from './roomTemplates';
import { authorizeReading, currentReading, revokeReading, useReadings } from './roundtableReading';

const generate = vi.hoisted(() => vi.fn());
vi.mock('./aiClient', async original => ({ ...await original<typeof import('./aiClient')>(),
  generateResponse: (...args: unknown[]) => generate(...args) }));

const source = createTestChat({ id: 'source-only', memberIds: ['a','b','c'] });
const target = createTestChat({ id: 'target-only', memberIds: ['a','b'], mode: 'roundtable',
  sessionKind: getRoomTemplate('roundtable_review').sessionKind });
const versionOne = '门前种一棵银杏。';
const versionTwo = '保留原有的长椅。';
const rows: Message[] = [versionOne, versionTwo].map((content, i) => ({ content, id: 'draft-' + i, type: 'ai',
  senderId: i ? 'b' : 'a', chatId: source.id, timestamp: i + 1, isDeleted: false, senderName: i ? '乙' : '甲', emotion: 0,
  metadata: { memoryAudience: ['user', ...source.memberIds],
    groupText: { title: '庭院', evidenceText: content, baseVersion: i, parent: i ? 'draft-0' : undefined } } }));
const saved = [useAuthStore.getState(), useChatStore.getState(), useMessageStore.getState()] as const;
const workspace = new AbortController();
function grant() {
  const work = currentGroupTexts(source, 'a')[0];
  return authorizeReading(source, target, work.title, work.versions[0], workspace.signal);
}
beforeEach(() => {
  useAuthStore.setState({ authMode: 'local' });
  useChatStore.setState({ chats: [source, target] });
  useMessageStore.setState({ messages: rows });
  generate.mockReset();
});
afterEach(() => {
  for (const entry of useReadings.getState().values()) revokeReading(entry);
  useAuthStore.setState(saved[0], true);
  useChatStore.setState(saved[1], true);
  useMessageStore.setState(saved[2], true);
});

it.each(['deleted','expanded','branch','cloud','revoke','other-game'])('checks the exact grant and its revocation (%s)', mode => {
  expect(currentReading(target)).toBeUndefined();
  expect(grant()).toBe(true);
  const lease = currentReading(target)!;
  expect(lease.prompt(target, 'a')).toContain(versionOne);
  expect(lease.prompt(target, 'b')).not.toContain(versionTwo);
  expect(() => lease.prompt(target, 'c')).toThrow();
  if (mode === 'deleted') useMessageStore.setState({ messages: [{ ...rows[0], isDeleted: true }, rows[1]] });
  if (mode === 'expanded') useChatStore.setState({ chats: [source, { ...target, memberIds: source.memberIds }] });
  if (mode === 'branch') useChatStore.setState({ chats: [source, { ...target, messageBranchState: { activeBranchName: 'alternate' } }] });
  if (mode === 'cloud') useAuthStore.setState({ authMode: 'cloud' });
  if (mode === 'revoke') revokeReading(useReadings.getState().get(target.id)!);
  if (mode === 'other-game') useChatStore.setState({ chats: [source, { ...target, sessionKind: getRoomTemplate('werewolf').sessionKind }] });
  expect(lease.signal.aborted).toBe(true);
  expect(lease.current()).toBe(false);
  expect(() => lease.prompt(target, 'a')).toThrow();
  expect(currentReading(target)).toBeUndefined();
});

it('passes only the selected version to generation and rejects a response after withdrawal', async () => {
  expect(grant()).toBe(true);
  const characters = ['a','b'].map((id,i) => createTestCharacter({ id, name: i ? '乙' : '甲' }));
  const reading = currentReading(target)!;
  generate.mockImplementation(async () => {
    revokeReading(useReadings.getState().get(target.id)!);
    return JSON.stringify({ delivery: 'send', messages: [{ content: '我想先讨论树的位置。' }] });
  });
  await expect(generateSpeakerMessage({ chat: target, characters, speaker: characters[0], messages: [], reading,
    apiConfig: [{ ...DEFAULT_AI_PROFILE, model: 'test-model', apiKey: 'test-key' }] })).rejects.toThrow('生成已停止');
  expect(generate).toHaveBeenCalledTimes(1);
  const prompt = generate.mock.calls[0][1];
  expect(prompt).toContain(versionOne);
  expect(prompt).not.toContain(versionTwo);
  expect(prompt).not.toContain(source.id);
});

it('uses the authorized version in a discussion and omits the grant from the returned message', async () => {
  expect(grant()).toBe(true);
  const characters = ['a','b'].map((id,i) => createTestCharacter({ id, name: i ? '乙' : '甲' }));
  generate.mockResolvedValue(JSON.stringify({ content: '我建议先测量门前的空间，再决定银杏种在哪里。',
    deliberationArtifacts: { claims: [{ text: '种银杏前先测量空间', stance: 'review', reason: '避免阻挡大门', confidence: 0.8 }] } }));
  const message = await generateSpeakerMessage({ chat: target, characters, speaker: characters[0], messages: [],
    reading: currentReading(target), apiConfig: [{ ...DEFAULT_AI_PROFILE, model: 'test-model', apiKey: 'test-key' }] });
  expect(message.metadata?.deliberationArtifacts?.claims?.[0]?.text).toContain('银杏');
  expect(JSON.stringify(message)).not.toContain(source.id);
  expect(generate.mock.calls[0][1]).not.toContain(versionTwo);
});
