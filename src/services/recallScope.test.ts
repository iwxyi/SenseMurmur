import { expect, it } from 'vitest';
import { canUseChatFacts, recallScope } from './recallScope';
import { roomRecallInstruction } from './recallOpportunity';

it('keeps role history separate from room evidence and account-level tools', () => {
  expect(recallScope({ mode: 'open_chat', type: 'direct' })).toBe('history');
  expect(recallScope({ mode: 'open_chat', type: 'group' })).toBe('history');
  expect(recallScope({ mode: 'open_chat', type: 'ai_direct' })).toBe('facts');
  expect(recallScope({ mode: 'open_chat', type: 'assistant' })).toBe('off');
  expect(recallScope({ mode: 'group_discussion', type: 'group' })).toBe('off');
  expect(recallScope({ mode: 'agent_workflow', type: 'group' })).toBe('off');
});

it.each([
  ['classroom', 'study', '本课已有证据'],
  ['scripted_play', 'story', '当前分支'],
  ['interview', 'interview', '本场候选人'],
  ['werewolf', 'game', '本局自己可见'],
  ['murder_mystery', 'game', '本局自己可见'],
  ['board_game', 'game', '本局自己可见'],
] as const)('uses room-specific evidence in %s without granting history', (mode, expected, wording) => {
  const room = { mode, type: 'group' as const };
  const scope = recallScope(room);
  expect(scope).toBe(expected);
  expect(canUseChatFacts(room)).toBe(false);
  expect(roomRecallInstruction(scope)).toContain(wording);
  const quiet = roomRecallInstruction(scope, { mode: 'quiet', instruction: '私聊指令' });
  if (scope !== 'story') expect(roomRecallInstruction(scope)).toContain('不用私聊昵称');
  expect(quiet).not.toContain('私聊指令');
  expect(quiet).toMatch(/暂不|不主动/);
});
