import { describe, expect, it } from 'vitest';
import type { Message } from '../types/message';
import { localProfileTime, profileEditedAt, recentHomeCharacters } from './characterRecency';

const character = (id: string, updatedAt = 1) => ({ id, createdAt: 1, updatedAt });
const direct = { id: 'd', type: 'direct' as const, memberIds: ['a'], createdAt: 1, lastMessageAt: 20 };
const group = { ...direct, id: 'g', type: 'group' as const, memberIds: ['a', 'b', 'c'] };
const reply: Message = {
  id: 'm', chatId: 'g', type: 'ai', senderId: 'b', senderName: 'B', content: '你好',
  timestamp: 20, emotion: 0, isDeleted: false,
};

describe('home character recency', () => {
  it('counts direct messages beyond the ten displayed conversations', () => {
    const chats = Array.from({ length: 10 }, (_, i) => ({ ...direct, id: String(i), memberIds: ['c'], lastMessageAt: 40 + i }));
    const results = recentHomeCharacters([character('b', 10), character('a'), character('c')], [...chats, direct], [], null);
    expect(results.map(item => item.id)).toEqual(['c', 'a', 'b']);
  });

  it('ranks edits against chats without promoting background updates', () => {
    const edited = { ...character('b', 50), fieldVersions: { name: 25, presence: 50 } };
    const idle = { ...character('c', 60), fieldVersions: { soulState: 60 } };
    expect(recentHomeCharacters([idle, character('a'), edited], [direct], [], null).map(item => item.id))
      .toEqual(['b', 'a', 'c']);
    const saved = { ...idle, localProfileEditedAt: localProfileTime(idle, { background: '新资料' }, 70) };
    expect(profileEditedAt(saved)).toBe(70);
    expect(localProfileTime(saved, { runtimeTimeline: [] }, 80)).toBe(70);
  });

  it('counts group speakers and user targets without promoting silent members', () => {
    const request: Message = { ...reply, id: 'u', type: 'user', senderId: 'user', addressedTargetIds: ['c'], timestamp: 15 };
    const results = recentHomeCharacters([character('a', 10), character('b'), character('c')],
      [{ ...group, latestMessage: reply }], [request], null);
    expect(results.map(item => item.id)).toEqual(['b', 'c', 'a']);
  });

  it('ignores deleted and empty chats and respects search and character deletion', () => {
    const results = recentHomeCharacters([character('a'), character('b', 10), character('c', 50), { ...character('d', 60), deletedAt: 70 }],
      [{ ...direct, createdAt: 20 }, { ...direct, id: 'old', deletedAt: 21 }], [], new Set(['a', 'b', 'd']));
    expect(results.map(item => item.id)).toEqual(['b', 'a']);
  });
});
