import { afterEach, describe, expect, it, vi } from 'vitest';
import { conversationExecutionLockName, runWithConversationExecutionLock } from './conversationExecutionLock';

afterEach(() => vi.unstubAllGlobals());

describe('conversation execution lock', () => {
  it('uses the same scoped lock for direct replies and group turns', async () => {
    const names: string[] = [];
    vi.stubGlobal('navigator', { locks: { request: async (name: string, _options: unknown, callback: (lock: object) => Promise<string>) => {
      names.push(name);
      return callback({});
    } } });
    expect(await runWithConversationExecutionLock('account-a', 'chat-a', async () => 'done')).toBe('done');
    expect(names).toEqual([conversationExecutionLockName('account-a', 'chat-a')]);
    expect(conversationExecutionLockName('account-a', 'chat-a')).not.toBe(conversationExecutionLockName('account-b', 'chat-a'));
  });

  it('blocks the same person in another room even without a server', async () => {
    const held = new Set<string>();
    vi.stubGlobal('navigator', { locks: { request: async (name: string, _options: unknown, callback: (lock: object | null) => Promise<unknown>) => {
      if (held.has(name)) return callback(null);
      held.add(name);
      try { return await callback({}); } finally { held.delete(name); }
    } } });
    const run = (room: string, actor: string) => runWithConversationExecutionLock('one', room, async () => 'done', undefined, actor);
    await runWithConversationExecutionLock('one', 'a', async () => {
      await expect(run('b', 'person')).rejects.toThrow('该角色');
      expect(await run('b', 'peer')).toBe('done');
    }, undefined, 'person');
    expect(await run('b', 'person')).toBe('done');
  });

  it('blocks a second tab before it generates a duplicate reply', async () => {
    const work = vi.fn(async () => 'unexpected');
    vi.stubGlobal('navigator', { locks: { request: async (_name: string, _options: unknown, callback: (lock: null) => Promise<string>) => callback(null) } });
    await expect(runWithConversationExecutionLock('account-a', 'chat-a', work)).rejects.toThrow('另一个标签页');
    expect(work).not.toHaveBeenCalled();
  });
});
