import { describe, expect, it } from 'vitest';
import type { Message } from '../types/message';
import { decideRecallOpportunity, directReplyReminder, groupReplyReminder } from './recallOpportunity';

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
  it('不替角色决定语气，回顾与写信保留篇幅自由', () => {
    expect(directReplyReminder(reply,true,undefined,false)).toBe('');
    expect(directReplyReminder(user('请回顾今年，给我写一封信。'),true,undefined,false)).toBe('');
    expect(directReplyReminder(first,true,undefined,false)).toContain('最后能确认');
    expect(directReplyReminder(user('只问你原话提到的地方。'),true,undefined,false)).toContain('不评价是否亲历');
  });
  it('跨措辞线索只在开放闲聊中提示，明确查证和倾听不叠加联想', () => {
    const turn = user('今天买到牛角酥了，还是楼底那家。');
    const reply = directReplyReminder(turn,false,'open',true,undefined,'习惯短句。','paraphrase');
    expect(reply).toContain('习惯短句。');
    expect(reply).toMatch(/有点像.*旧人旧物.*敏感/);
    expect(directReplyReminder(turn,false,'quiet',true,undefined,'','paraphrase')).toBe('');
    expect(directReplyReminder(turn,false,'open',false,undefined,'','paraphrase')).toBe('');
    const check = directReplyReminder(first,true,'open',true,undefined,'','paraphrase');
    expect(check).not.toContain('上次独有');
    expect(check).toMatch(/答到所问就停.*不反问或催/);
  });
  it('日常分享只作简短提醒，倾听和其他任务不重复发指令', () => {
    const turn = user('楼下又来了只小猫。');
    expect(directReplyReminder(turn,false,'open',true)).toMatch(/不反问.*不重复安慰/);
    expect(directReplyReminder(turn,false,'quiet',true)).toBe('');
    expect(directReplyReminder(turn,false,'skip',true)).toBe('');
    expect(directReplyReminder(user('帮我分析一下。'),false,'open',false)).toBe('');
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
    for (const text of ['你可以问我一个问题','想听你问我一个问题']) {
      expect(directReplyReminder(user(text),false,'open',false)).toContain('不预设后续');
    }
    expect(directReplyReminder(user('他说“来问我吧”'),false,'open',true)).not.toContain('对方邀请');
    const turn = user('之前那件事现在不想细说，我想歇一会。');
    expect(decideRecallOpportunity({ turn, messages: [], explicit: false })?.mode).toBe('quiet');
    expect(decideRecallOpportunity({ turn: now, messages: [first], explicit: true })).toBeUndefined();
  });
});

it('第三方的打扰不唤起自己的往事，也不覆盖求助和明确回忆', () => {
  const pick = (content: string, explicit = false) =>
    decideRecallOpportunity({turn:user(content),messages:[],explicit})?.mode;
  expect(pick('隔壁在练琴，太吵了。')).toBe('quiet');
  expect(pick('隔壁在练琴，太吵了，怎么办？')).toBe('open');
  expect(pick('隔壁太吵了，你记得我练的那首曲子吗？',true)).toBeUndefined();
});

it('respects the delivery options and separates strong from paraphrased callbacks', () => {
  const turn = user('今天又路过街角那家店。');
  const strong = directReplyReminder(turn,false,'open',true,undefined,'','revisit');
  expect(strong).toContain('上次独有');
  expect(strong).not.toContain('只用一句');
  expect(groupReplyReminder(false,false,false)).not.toMatch(/no_send|分开发/);
  expect(groupReplyReminder(true,true,true)).toMatch(/亲历.*分开发.*no_send/);
});

it('distinguishes optional peer speech, a quiet reopening and an owed reply', () => {
  expect(groupReplyReminder(true, false, true)).toContain('不一定要接');
  expect(groupReplyReminder(true, false, true)).toContain('不用硬找联系');
  expect(groupReplyReminder(false, false, true)).not.toContain('不用硬找联系');
  expect(groupReplyReminder(true, false, true)).toContain('兴趣不等于亲历');
  expect(groupReplyReminder(true, false, true)).toContain('{"delivery":"no_send","messages":[]}');
  expect(groupReplyReminder(false, false, true)).not.toContain('怕冷场');
  expect(groupReplyReminder(true, false, true, true)).toContain('上次的话留作背景');
  expect(groupReplyReminder(false, false, true, true)).not.toMatch(/背景|no_send|不一定要接/);
  expect(groupReplyReminder(true, false, false, true)).not.toContain('上次的话');
});

it('mentions the two distinct quiet choices only for an eligible turn', () => {
  for (const idle of [true, false]) {
    expect(groupReplyReminder(true, false, true, idle, true)).toMatch(/no_send.*private_time/);
    expect(groupReplyReminder(true, false, true, idle)).not.toContain('private_time');
    expect(groupReplyReminder(false, false, true, idle, true)).not.toContain('private_time');
  }
});
