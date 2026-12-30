import { describe, it, expect } from 'vitest';
import { createTestChat } from '../test/fixtures';
import type { Message } from '../types/message';
import { useFactArchiveStore } from '../stores/useFactArchiveStore';
import { useMessageStore } from '../stores/useMessageStore';
import { captureFactEvidence, currentGroupTexts } from './factualMemory';
import { bindContribution, groupTextPrompt, projectGroupTexts } from './groupText';
import { splitGeneratedRoundMessage } from './generatedMessageSegmenter';
import { parseInlineInteractionEnvelope } from './inlineInteractionHint';

const chat = createTestChat({ memberIds: ['a','b'], id: 'draft-room' });
const title = '窗边';
const first = '窗台上落下一粒雨。';
const second = '路灯也晃了一下。';
function send(id: string, author: string, line: string, rows: Message[] = []): Message {
  const works = projectGroupTexts(chat, rows);
  const content = '我写这一句，' + line;
  const envelope = parseInlineInteractionEnvelope(JSON.stringify({ delivery: 'send', messages: [{ content }],
    groupText: { title, baseVersion: rows.length, evidenceText: line } }));
  const groupText = bindContribution(envelope?.groupText, works);
  return { id, chatId: chat.id, type: 'ai', senderId: author, senderName: author === 'a' ? '甲' : '乙',
    content, emotion: 0, isDeleted: false, timestamp: 1 + rows.length, metadata: { groupText, memoryAudience: ['user','a','b'] } };
}
const a = send('one', 'a', first);
const b = send('two', 'b', second, [a]);

describe('group text', () => {
  it('projects exact contributions once and rejects stale appends', () => {
    const stale = send('other','a','同时续写。',[a]);
    const works = projectGroupTexts(chat, [a,a,b,b,stale]);
    expect(works[0].versions.map(v => v.content)).toEqual([first,first+'\n'+second]);
    expect(works[0].versions.map(v => v.author)).toEqual(['a','b']);
    expect(groupTextPrompt(works)).toContain(second);
    expect(groupTextPrompt(works)).not.toContain('draft-room');
    expect(projectGroupTexts(chat, [send('different','a',first), b])[0].versions).toHaveLength(1);
  });

  it('does not attach a contribution to a rewritten or reattributed parent with the same message key', () => {
    const third = send('three', 'a', '窗外的风也停了。', [a, b]);
    for (const replacement of [send('one', 'a', '窗台上有一粒灰。'), send('one', 'b', first)]) {
      expect(projectGroupTexts(chat, [replacement, b, third])[0].versions).toHaveLength(1);
    }
    const works = projectGroupTexts(chat, [a, b, third]);
    expect(works[0].versions).toHaveLength(3);
    expect(groupTextPrompt(works)).not.toContain(b.metadata!.groupText!.parentDigest!);
    const legacy = { ...b, metadata: { ...b.metadata, groupText: { ...b.metadata!.groupText!, parentDigest: undefined } } };
    expect(projectGroupTexts(chat, [a, legacy])[0].versions).toHaveLength(2);
  });

  it('only binds new continuations to the versions actually offered in the prompt', () => {
    const rows = ['春', '夏', '秋', '冬'].map((name, index) => ({
      ...a, id: 'work-' + index, timestamp: index + 1,
      metadata: { ...a.metadata, groupText: { ...a.metadata!.groupText!, title: name } },
    }));
    const works = projectGroupTexts(chat, rows);
    const proposal = { title: '春', baseVersion: 1, evidenceText: second };
    expect(groupTextPrompt(works)).not.toContain('春');
    expect(bindContribution(proposal, works)).toBeUndefined();
    expect(bindContribution({ ...proposal, baseVersion: 0 }, works)).toBeUndefined();
    expect(bindContribution({ ...proposal, title: '秋' }, works)).toMatchObject({ parent: 'work-2' });
    const old = { ...b, timestamp: 6, metadata: { ...b.metadata,
      groupText: { ...proposal, parent: 'work-0' } } };
    expect(projectGroupTexts(chat, [...rows, old])[0].versions).toHaveLength(2);
  });

  it('drops dependent revisions when originals become unreadable', () => {
    for (const lost of [{ ...a, isDeleted: true }, { ...a, content: '明天再写。' },
      { ...a, metadata: { ...a.metadata, memoryAudience: ['a'] } },
      { ...a, metadata: { ...a.metadata, withdrawal: { withdrawn: true } } } as Message]) {
      expect(projectGroupTexts(chat, [lost,b])).toEqual([]);
    }
    expect(projectGroupTexts({ ...chat, memberIds: ['b'] },[a,b])).toEqual([]);
    expect(projectGroupTexts({ ...chat, memberIds: ['a','b','c'] },[a,b])).toEqual([]);
    expect(projectGroupTexts({ ...chat, type: 'direct' },[a,b])).toEqual([]);
  });

  it('binds to the right bubble and ignores a missing quote', () => {
    const parts = splitGeneratedRoundMessage({ ...a, messageParts: [{ content: '想到了。' },{ content: first }] });
    expect(parts.map(p => p.metadata?.groupText)).toEqual([undefined,a.metadata?.groupText]);
    expect(projectGroupTexts(chat,[{ ...a, content: '改天再说。' }])).toEqual([]);
  });

  it('reads earlier versions beyond the local message window and honors later deletion', () => {
    const archive = useFactArchiveStore.getState();
    const state = useMessageStore.getState();
    try {
      captureFactEvidence(chat, [], a);
      captureFactEvidence(chat, [a], b);
      useMessageStore.setState({ messages: [], messageWindowsByChatId: {} });
      expect(currentGroupTexts(chat,'a')[0]?.versions.at(-1)?.content).toBe(first+'\n'+second);
      useMessageStore.setState({ messages: [{ ...a, isDeleted: true }] });
      expect(currentGroupTexts(chat,'b')).toEqual([]);
    } finally {
      useFactArchiveStore.setState(archive, true);
      useMessageStore.setState(state, true);
    }
  });
});
