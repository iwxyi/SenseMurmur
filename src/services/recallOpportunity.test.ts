import { describe, expect, it } from 'vitest';
import type { Message } from '../types/message';
import { decideRecallOpportunity, directReplyReminder } from './recallOpportunity';

function user(content: string, timestamp = 100): Message {
  return { id: String(timestamp), chatId: 'room', senderId: 'user', senderName: '用户',
    type: 'user', content, timestamp, emotion: 0, isDeleted: false };
}

describe('主动联想的分寸', () => {
  const input = { turn: user('今天又去了那家店。'), messages: [], explicit: false };
  it('简短应声不触发查找或跟进，带实质进展时正常接话', () => {
    for (const text of ['嗯嗯。', '哈哈哈～', '好的']) {
      expect(decideRecallOpportunity({ ...input, turn: user(text), relationship: { phase: 'deep' } })?.mode).toBe('quiet');
    }
    expect(decideRecallOpportunity({ ...input, turn: user('嗯嗯，面试结束了。') })?.mode).toBe('open');
    expect(decideRecallOpportunity({ ...input, turn: user('哈哈哈～'), publicRoom: true })?.mode).toBe('open');
  });
  it('同一句话在不同关系中分寸不同，发生冲突时收住', () => {
    const early = decideRecallOpportunity({ ...input, relationship: { phase: 'curious' } });
    const close = decideRecallOpportunity({ ...input, relationship: { phase: 'deep' } });
    expect(early?.mode).toBe('open');
    expect(close?.instruction).not.toEqual(early?.instruction);
    expect(decideRecallOpportunity({ ...input, relationship: { phase: 'crisis' } })?.mode).toBe('quiet');
    expect(decideRecallOpportunity({ ...input, relationship: { phase: 'reconciling' } })?.mode).toBe('quiet');
    expect(decideRecallOpportunity({ ...input, publicRoom: true })?.instruction).toContain('在场者');
  });
  it('跨日提醒角色允许换题，明确拒绝说教时留白', () => {
    const turn = user('午饭有点撑。', 86400000);
    expect(decideRecallOpportunity({ ...input, turn, messages: [user('昨天的票根'), turn] })?.instruction).toContain('已隔了很久');
    expect(decideRecallOpportunity({ ...input, turn: user('没什么精神，不想听什么道理。') })?.mode).toBe('quiet');
  });
  it('单纯道晚安时收住旧话题，保留明确的追问和普通叙述', () => {
    for (const text of ['晚安啦。', '我先睡了，晚安～']) {
      expect(decideRecallOpportunity({ ...input, turn: user(text) })?.mode).toBe('quiet');
    }
    expect(decideRecallOpportunity({ ...input, turn: user('他说了晚安就走了。') })?.mode).toBe('open');
    expect(decideRecallOpportunity({ ...input, turn: user('晚安，之前那幅画完成了吗？'), explicit: true })).toBeUndefined();
  });
  it('仅对双方的互动余波收敛', () => {
    const affect = { counterpartId: 'user', kind: 'boundary', role: 'received', tone: 'cold', pressure: 0.7, age: 1 } as const;
    expect(decideRecallOpportunity({ ...input, affect })?.mode).toBe('quiet');
    expect(decideRecallOpportunity({ ...input, affect: { ...affect, counterpartId: 'other' } })?.mode).toBe('open');
  });
  it('只延续当前聊天紧邻的有效指示，用户主动追问时恢复查证', () => {
    const last = user('先听我说完，别给建议。', 50);
    expect(decideRecallOpportunity({ ...input, messages: [last] })?.mode).toBe('quiet');
    expect(decideRecallOpportunity({ ...input, messages: [last], explicit: true })).toBeUndefined();
    for (const other of [{ ...last, chatId: 'other' }, { ...last, isDeleted: true }, { ...last, timestamp: -3600000 },
      user('你说过“换个话题”', 50)]) {
      expect(decideRecallOpportunity({ ...input, messages: [other] })?.mode).toBe('open');
    }
    expect(decideRecallOpportunity({ ...input, messages: [last, user('好啦，继续玩吧', 80)] })?.mode).toBe('open');
  });
  it('当轮拒绝优先且不从情绪词推断禁令', () => {
    expect(decideRecallOpportunity({ ...input, turn: user('今天别再提以前了，还记得吗？'), explicit: true })?.mode).toBe('skip');
    expect(decideRecallOpportunity({ ...input, turn: user('我很难过。') })?.mode).toBe('open');
  });
});

it('只采用当前发言的模型判断', () => {
  const turn = user('今天的事先到这吧。');
  const current: import('./userGuidanceIntent').UserGuidanceIntent = { rawText: turn.content, kind: 'direct_reply', beatType: 'cool_down',
    reason: '', focusText: '', maxTurns: 1, actorIds: [], mentionedActorIds: [], pressure: 0 };
  const input = { turn, messages: [], explicit: false };
  expect(decideRecallOpportunity({ ...input, guidance: current })?.mode).toBe('quiet');
  expect(decideRecallOpportunity({ ...input, guidance: { ...current, rawText: '上一个问题' } })?.mode).toBe('open');
  expect(decideRecallOpportunity({ ...input, guidance: { ...current, kind: 'media_request' } })?.mode).toBe('skip');
});

describe('本轮记忆的表达选择', () => {
  const first = user('那本书后来还了没？', 1);
  const reply: Message = { ...user('不敢替你打包票。', 2), type: 'ai', senderId: 'a' };
  const now = user('那张卡还记得吗？', 4);
  it('沿用角色表达习惯，长回顾不套用短答要求', () => {
    const direct = { assertiveness:85,empathy:45 };
    expect(directReplyReminder([first], 'a', true, undefined, direct)).toContain('直率');
    expect(directReplyReminder([first], 'a', true, undefined, {assertiveness:40,empathy:70})).toContain('措辞');
    const letter = directReplyReminder([first,reply,user('请回顾今年，给我写一封信。',5)], 'a', true, undefined, direct);
    expect(letter).toContain('按对方要的篇幅');
    expect(letter).not.toContain('省去上一答');
  });
  it('只在同一个角色连续回答时改变句式，不带入原文', () => {
    const hint = directReplyReminder([first, reply, { ...reply, timestamp: 3 }, now], 'a', true);
    expect(hint).toContain('省去上一答');
    expect(hint).toContain('记到哪一步');
    expect(hint).toContain('不断言对方没说过');
    expect(hint).not.toContain('打包票');
    const repeated = { ...reply,content:'记得呀，旧书留在家里。' };
    expect(directReplyReminder([first,repeated,now],'a',true)).toContain('省略表态');
    expect(directReplyReminder([first,repeated,now],'a',true)).not.toContain('旧书');
    expect(hint).not.toContain('省略表态');
    const second = user('那我后来还车了吗？', 3);
    expect(directReplyReminder([first, reply, second, { ...reply, timestamp: 4 }, user('第三件呢？', 5)], 'a', true)).toContain('先直接回答结果');
    for (const other of [{ ...reply, senderId: 'b' }, { ...reply, chatId: 'elsewhere' }, { ...reply, isDeleted: true }]) {
      expect(directReplyReminder([first, other, now], 'a', true)).not.toContain('省去上一答');
    }
    expect(directReplyReminder([first, reply, { ...now, timestamp: 3600000 }], 'a', true)).not.toContain('省去上一答');
  });
  it('已交代的交接只接结果，假设与问句不判定为结果', () => {
    const pick = (content: string) => decideRecallOpportunity({ turn: user(content), messages: [], explicit: false });
    expect(pick('书被同事取走了。')?.instruction).toContain('实际做事的人');
    expect(pick('假如书被同事取走了。')?.mode).toBe('open');
    expect(pick('书被同事取走了吗？')?.mode).toBe('open');
    const reopen = decideRecallOpportunity({ turn: user('现在你可以问我关于画展的事。'), messages: [user('我想歇一会。', 1)], explicit: false });
    expect(reopen?.mode).toBe('skip');
    expect(reopen?.instruction).toContain('只围绕指定的话题');
  });
  it('区分邀问、转述和想静一会，尊重再次主动查问', () => {
    expect(directReplyReminder([user('你可以问我一个问题')], 'a', false)).toContain('不预设发生过');
    expect(directReplyReminder([user('他说“来问我吧”')], 'a', false)).not.toContain('对方邀请');
    const turn = user('之前那件事现在不想细说，我想歇一会。');
    expect(decideRecallOpportunity({ turn, messages: [], explicit: false })?.mode).toBe('quiet');
    expect(decideRecallOpportunity({ turn: now, messages: [first], explicit: true })).toBeUndefined();
  });
});
