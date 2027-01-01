import { expect, it } from 'vitest';
import { messageUnits, recallAllowance } from './chatContextBudget';
import { warmHistoryTexts, eventTranscript, pendingMeetingQuestion, historyQuestionGuidance, associationRequest, semanticAssociation, conflictingMentionOrder, explicitHistoryRequest, type MentionOrder, historyPrompt, parseHistoryRequest, type HistoryExcerpt } from './memoryHistory';

it('accepts only bounded independent requests and scopes the requested calendar year', () => {
  expect(parseHistoryRequest('{"memoryLookup":{"terms":["亭子"],"year":2025}}', Date.now())).toEqual({
    terms: ['亭子'], from: new Date(2025,0,1).getTime(), before: new Date(2026,0,1).getTime(),
  });
  expect(parseHistoryRequest('{"memoryLookup":{"terms":[]},"messages":[]}', 100)).toBeNull();
  expect(parseHistoryRequest('我查查。\n{"memoryLookup":{"terms":[]}}', 100)?.terms).toEqual([]);
  expect(parseHistoryRequest('{"messages":[]}\n{"memoryLookup":{"terms":[]}}', 100)).toBeNull();
  expect(parseHistoryRequest('{"memoryLookup":{"terms":[null]}}', 100)).toBeNull();
});

it('keeps quiet early turns and multiple rooms without leaking identifiers or secrets', () => {
  const rows: HistoryExcerpt[] = Array.from({ length: 500 }, (_, i) => ({
    chatId: 'private-room-id', timestamp: 100 + i, speaker: 'user', text: '日常' + i,
  }));
  rows.unshift(...['还在吗？','没事。','密码是abc','/home/user/secret'].map((text,i) =>
    ({ chatId: 'other-room-id', timestamp: i, speaker: 'user' as const, text })));
  const prompt = historyPrompt({ terms: [], from: 0, before: 600 }, rows, [], false);
  expect(prompt).toContain('还在吗？');
  expect(prompt).toContain('没事。');
  expect(prompt).toContain('日常499');
  expect(prompt).not.toMatch(/room-id|abc|secret/);
  expect(prompt.length).toBeLessThan(6200);
});

it('distinguishes timeline evidence from literal matches when the question paraphrases an event', () => {
  const prompt = historyPrompt({ terms: ['山顶', '山里'], from: 0, before: 90 },
    [{ speaker: 'user', timestamp: 12, chatId: 'source', text: '青松亭等了三小时。' }], [], false);
  expect(prompt).toContain('没有直接匹配');
  expect(prompt).toContain('青松亭等了三小时');
});

it('does not infer facts from removed records and preserves attribution of a long matched passage', () => {
  const prompt = historyPrompt({ terms: ['石阶'], from: 0, before: 99 }, [
    { chatId: 'hidden', timestamp: 21, speaker: 'ai', text: '很远'.repeat(300) + '石阶上有青苔' },
  ], [{ id: 'removed', chatId: 'hidden', timestamp: 21, text: '旧石阶暗号', status: 'agreed', userDeleted: true }], false);
  expect(prompt).toContain('角色本人（节选）');
  expect(prompt).toContain('石阶上有青苔');
  expect(prompt).not.toContain('暗号');
});

it('checks quotation speakers from raw turns only and preserves ambiguity', () => {
  const request = { terms: ['我们明天见'], from: 0, before: 10 };
  const row: HistoryExcerpt = { chatId: 'source', timestamp: 1, speaker: 'ai', text: '我们明天见' };
  expect(historyPrompt(request, [row], [], false)).toContain('你自己的发言里');
  expect(historyPrompt(request, [row], [], false)).toContain(' · 角色本人：');
  expect(historyPrompt(request, [row, { ...row, speaker: 'user', timestamp: 2 }], [], false)).toContain('双方的发言');
  expect(historyPrompt(request, [{ ...row, timestamp: 10 }], [], false)).not.toContain('你自己的发言里');
});

it('distinguishes asking for a post from asking about a past post', () => {
  expect(explicitHistoryRequest(user('你能不能帮我发朋友圈？'))).toBeNull();
  expect(explicitHistoryRequest(user('你之前那条朋友圈写的是什么茶来着？'))).toBeTruthy();
});

function user(content: string, timestamp = Date.now()) {
  return { content, timestamp, type: 'user', senderId: 'user' } as import('../types/message').Message;
}

it('surfaces one old user-led episode and leaves generic, repeated and unrelated conversation alone', () => {
  const turn = user('刚刚看到蘑菇，突然笑了。');
  const request = associationRequest(turn, [turn])!;
  expect(request.terms).toContain('蘑菇');
  expect(associationRequest(turn, [user('上回买了蘑菇', turn.timestamp - 50), turn])).toBeNull();
  expect(associationRequest(user('不聊蘑菇了'), [])).toBeNull();
  expect(associationRequest(user('你好'), [])).toBeNull();
  const row: HistoryExcerpt = { chatId: 'source', timestamp: 10, speaker: 'user', text: '蘑菇像雨伞' };
  const answer: HistoryExcerpt = { ...row, speaker: 'ai', timestamp: 11, text: '给瓢虫遮雨' };
  const cue = historyPrompt(request, [row,answer,{ ...answer,chatId: 'elsewhere',text: '其他人的事情' }], [], false);
  expect(cue).toContain('给瓢虫遮雨');
  expect(cue).not.toMatch(/其他人的事情|source|查阅/);
  for (const other of [{ ...row, speaker: 'ai' as const }, { ...row, timestamp: turn.timestamp },
    { ...row, text: '今天有阵雨' }, { ...row, text: '蘑菇密码' }]) {
    expect(historyPrompt(request, [other], [], false)).toBe('');
  }
});

it('separates a retrospective or explicit question from everyday conversation', () => {
  expect(explicitHistoryRequest(user('上回那场采访，是谁先问的？'))?.terms).toContain('采访');
  expect(explicitHistoryRequest(user('回顾我们认识以来的事，写封信'))?.terms).toEqual([]);
  expect(explicitHistoryRequest(user('刚下班，买了袋花生'))).toBeNull();
});

it('tracks the earliest visible mention per term and does not break timestamp ties', () => {
  const request = { terms: ['音乐会', '门票'], from: 0, before: 20 };
  const first: HistoryExcerpt = { chatId: 'private', timestamp: 1, speaker: 'user', text: '音乐会门票买到了' };
  const reply: HistoryExcerpt = { ...first, timestamp: 2, speaker: 'ai', text: '哪场音乐会？' };
  expect(historyPrompt(request, [reply,first], [], false)).toContain('双方的发言都有，所示片段中最早出现在用户的发言里');
  expect(historyPrompt(request, [{ ...reply, timestamp: 1 },first], [], false)).toContain('无法区分先后');
});

it('checks only definite reversed ordering from a single source with two speakers', () => {
  const order: MentionOrder[] = [];
  const request = { terms: ['海报'], from: 0, before: 90 };
  const first: HistoryExcerpt = { chatId: 'a', timestamp: 10, speaker: 'user', text: '海报出来了。' };
  const second: HistoryExcerpt = { ...first, speaker: 'ai', timestamp: 20, text: '海报好看吗？' };
  for (const other of [{ ...second, chatId: 'b' }, { ...second, timestamp: 10 }, { ...second, speaker: 'user' as const }]) {
    historyPrompt(request, [first, other], [], false, item => order.push(item));
  }
  expect(order).toEqual([]);
  historyPrompt(request, [second, first], [], false, item => order.push(item));
  expect(order).toEqual([{ term: '海报', first: 'user' }]);
  for (const claim of ['是我先提到海报。', '最先提“海报”的是我。', '我先撂下一句“海报好看吗？”', '先说我记得的：是我先撂下一句“海报？那张我见过。”']) {
    expect(conflictingMentionOrder(claim, order)).toBe(order[0]);
  }
  for (const other of ['不是我先提海报。', '我先提海报吗？', '可能我先提海报。', '我先提的是电影。', '你先提海报。']) {
    expect(conflictingMentionOrder(other, order)).toBeNull();
  }
});

it('uses the same previous-week calendar bounds as account search when explicitly asked', () => {
  const time = new Date(2026, 11, 22, 14).getTime();
  const request = explicitHistoryRequest(user('还记得上周五我们说过什么吗？', time));
  expect(request?.from).toBe(new Date(2026, 11, 18).getTime());
  expect(request?.before).toBe(new Date(2026, 11, 19).getTime());
});

it('builds the eligible pool and omits contacts, identifiers, clipped text, recent and non-user rows', async () => {
  const request = { association: true, terms: ['榕树'], from: 1, before: 500 };
  const eligible = Array.from({ length: 60 }, (_, index): HistoryExcerpt => ({
    chatId: 'source', speaker: 'user', timestamp: index + 1, text: '一起去公园' + index,
  }));
  const excluded: HistoryExcerpt[] = [
    { ...eligible[0], text: '账号 contact@example.test' },
    { ...eligible[0], text: '电话 12345678901' },
    { ...eligible[0], text: '片段', partial: true },
    { ...eligible[0], text: '后来', timestamp: 510 },
    { ...eligible[0], text: '我的话', speaker: 'ai' },
  ];
  let count = 0;
  const cue = await semanticAssociation(request, [...eligible,...excluded], '榕树又长叶子了', async (_query, texts) => {
    count = texts.length;
    expect(texts.every(text => text.startsWith('一起去公园'))).toBe(true);
    return [{ id: 0, score: 1 }];
  });
  expect(count).toBe(60);
  expect(cue).toContain('一起去公园0');
  expect(cue).not.toContain('source');
});

it('keeps multiple concrete anchors in a long anecdote and avoids resurfacing it on a changed keyword', async () => {
  const row: HistoryExcerpt = { chatId: 'a', speaker: 'user', timestamp: 1, text: '旅行清单：小提琴、纸船、绿色的灯塔。' };
  const request = { terms: ['小提琴', '纸船'], association: true, from: 0, before: 10 };
  const low = async () => [{ id: 0, score: 0.2 }];
  expect(await semanticAssociation(request, [row], '纸船和小提琴挺配', low)).toContain('旅行清单');
  const recent = [user('纸船和小提琴挺配')];
  const next = { ...request, terms: ['灯塔'] };
  expect(historyPrompt(next, [row], [], false, undefined, recent)).toBe('');
  expect(await semanticAssociation(next, [row], '远处有灯塔', async () => [{ id: 0, score: 0.9 }], recent)).toBe('');
  expect(historyPrompt({ ...next, association: false }, [row], [], false, undefined, recent)).toContain('旅行清单');
});

it('routes leading attribution and personal experience questions to explicit lookup', () => {
  expect(explicitHistoryRequest(user('“窗台上的纸船”是你先说的吧？'))?.terms).toEqual(['窗台上的纸船']);
  expect(explicitHistoryRequest(user('你记得是我遇到这件事吗？'))).not.toBeNull();
});

it('reserves overview space for isolated months between two busy ones', () => {
  const rows = Array.from({ length: 90 }, (_, i): HistoryExcerpt => ({
    chatId: 'a', speaker: 'user', text: i === 42 ? '稀疏月份' : '日常记录' + i,
    timestamp: new Date(2026, i < 42 ? 1 : i === 42 ? 2 : 3, 1, 0, i).getTime(),
  }));
  expect(historyPrompt({ terms: [], from: 0, before: new Date(2026, 5).getTime() }, rows, [], false)).toContain('稀疏月份');
});

it('preserves a cold literal hit and does not repeat the old answer to a question', async () => {
  const old: HistoryExcerpt = { chatId: 'a', text: '想坐缆车吗？', timestamp: 1, speaker: 'user' };
  const reply: HistoryExcerpt = { ...old, text: '不要，我怕高', speaker: 'ai', timestamp: 2 };
  const other: HistoryExcerpt = { ...old, text: '坐火车回家', timestamp: 3 };
  const cue = await semanticAssociation({ association: true, terms: ['缆车'], from: 0, before: 9 },
    [old, reply, other], '今天缆车开了', async () => [{ id: 1, score: 0.3 }]);
  expect(cue).toContain(old.text);
  expect(cue).not.toContain(reply.text);
});

it('allows a different self-contained joke in a long list during cooldown', () => {
  const row: HistoryExcerpt = { chatId: 'a', text: '山顶白云像棉花糖，' + '另有一件事。'.repeat(15) + '小提琴里藏着纸船。', timestamp: 1, speaker: 'user' };
  const cue = historyPrompt({ association: true, terms: ['小提琴', '纸船'], from: 0, before: 9 },
    [row], [], false, undefined, [user('山顶的白云像棉花糖')]);
  expect(cue).toContain('小提琴里藏着纸船');
  expect(cue).not.toContain('棉花糖');
});

it('does not use a second weak keyword to repeat the same anecdote', () => {
  const row: HistoryExcerpt = { chatId: 'a', speaker: 'user', timestamp: 1, text: '去码头给海鸥拍照' };
  const cue = historyPrompt({ association: true, terms: ['海鸥'], from: 0, before: 10 }, [row], [], false,
    undefined, [user('码头到了')]);
  expect(cue).toBe('');
});

it('区分用户要求的数量和角色实际执行的数量，仅强调可见的用户原话', () => {
  const rows: HistoryExcerpt[] = [
    { chatId: 'room', timestamp: 10, speaker: 'user', text: '请再作第三首。' },
    { chatId: 'room', timestamp: 11, speaker: 'ai', text: '只写了两首。' },
    { chatId: 'room', timestamp: 21, speaker: 'user', text: '后来写了四首。' },
  ];
  const prompt = historyPrompt({ terms: [], from: 0, before: 20 }, rows, [], false, undefined, [], '我让你作到第几首？');
  const focus = prompt.split('\n').filter(line => line.startsWith('核对要求数量'));
  expect(focus).toHaveLength(1);
  expect(focus[0]).toContain('请再作第三首');
  expect(prompt).not.toContain('后来写了四首');
});

it('reduces the evidence window under bilingual transcript and image pressure', () => {
  expect(recallAllowance('abc '.repeat(5000), messageUnits({ content: '早上好' }))).toBeGreaterThan(4000);
  expect(recallAllowance('长'.repeat(9000), messageUnits({ content: '看图', attachments: [{}] }))).toBe(0);
  expect(recallAllowance('', messageUnits({ content: '长文本'.repeat(100000) }))).toBe(0);
  const rows = Array.from({ length: 600 }, (_, i): HistoryExcerpt =>
    ({ chatId: 'room', speaker: 'user', timestamp: i, text: '原文'.repeat(55) + i }));
  const compact = historyPrompt({ terms: [], from: 0, before: 700 }, rows, [], false, undefined, [], '', 900);
  expect(compact.length).toBeLessThan(1500);
  expect(compact).toContain('原文');
});

it('keeps factual attribution narrow without constraining reflective letters', () => {
  expect(historyQuestionGuidance('最先画了什么？谁画的？')).toContain('打算做都不能当作做过');
  expect(historyQuestionGuidance('还记得谁在车站吗？')).toContain('不把相邻事实串成因果');
  expect(historyQuestionGuidance('回顾这一年，写一封信，聊聊谁影响了我。')).toBe('');
});

it('fits a year of attributed user anchors in the minimum overview budget', () => {
  const rows = Array.from({ length: 12 }, (_, i): HistoryExcerpt => ({
    chatId: 'a', timestamp: new Date(2025, i, 2).getTime(), speaker: 'user', text: '记下这个月的事情'.repeat(24),
  }));
  rows.unshift({ ...rows[0], text: '密码不能传递', timestamp: rows[0].timestamp - 1 });
  const prompt = historyPrompt({ terms: [], from: 0, before: new Date(2026,0).getTime() }, rows, [], false, undefined, [], '', 900);
  const lines = prompt.split('\n').filter(line => line.startsWith('片段来源'));
  expect(lines).toHaveLength(12);
  expect(lines.join('\n').length).toBeLessThanOrEqual(900);
  expect(prompt).not.toContain('密码不能传递');
});

it('reserves the concrete callback for multiple matches in a complete user statement', async () => {
  const row: HistoryExcerpt = { chatId: 'room', speaker: 'user', timestamp: 1, text: '我在松林路等车时认识了只猫，叫豆包。' };
  const request = { terms: ['松林路', '等车'], association: true, from: 0, before: 10 };
  const rank = async () => { throw Error('literal anchors should not require another lookup'); };
  const strong = await semanticAssociation(request, [row], '又在松林路等车', rank);
  expect(strong).toContain('别断定');
  expect(strong).toContain('豆包');
  expect(strong).toContain('当时取的名字');
  const scene = await semanticAssociation({ ...request, repeatedScene: true }, [row], '又在松林路等车', rank);
  expect(scene).toContain('整轮只用陈述句');
  expect(scene).toContain('不向对方求证');
  expect(strong).not.toContain('整轮只用陈述句');
  expect(historyPrompt({ ...request, repeatedScene: true }, [{ ...row, partial: true }], [], false))
    .not.toContain('整轮只用陈述句');
  const prior = { ...row, speaker: 'ai' as const, text: '它跟你回家了吗？我很好奇。', timestamp: 2 };
  const withQuestion = await semanticAssociation(request, [row, prior], '又在松林路等车', rank);
  expect(withQuestion).not.toContain(prior.text);
  expect(withQuestion).toContain('豆包');
  const statement = { ...prior, text: '我也喜欢这个名字。' };
  const repeated = await semanticAssociation({ ...request, repeatedScene: true }, [row, statement], '又在松林路等车', rank);
  expect(repeated).toContain('豆包');
  expect(repeated).not.toContain(statement.text);
  expect(await semanticAssociation(request, [row, statement], '又在松林路等车', rank)).toContain(statement.text);
  expect(historyPrompt({ ...request, terms: ['松林路'] }, [row], [], false)).toContain('笼统相似');
  expect(historyPrompt(request, [{ ...row, partial: true }], [], false)).not.toContain('当时取的名字');
});

it('uses a split noun beside a location rather than treating a classifier as a match', () => {
  const turn = user('今天又在青松亭等车，旁边蹲着一只橘猫。');
  const request = associationRequest(turn, [turn])!;
  expect(request.repeatedScene).toBe(true);
  expect(associationRequest(user('今天又在青松亭等车，怎么去公园？'), [])?.repeatedScene).toBe(false);
  expect(request.terms).not.toContain('一只');
  expect(request.terms.join('')).toContain('橘猫');
  const first: HistoryExcerpt = { chatId: 'source', timestamp: 10, speaker: 'user', text: '我在青松亭等车，捡到了一只橘猫。' };
  expect(historyPrompt(request, [first], [], false)).toContain('别断定');
  expect(historyPrompt(request, [{ ...first, text: '我捡到了一只小狗。' }], [], false)).toBe('');
});

it('prefers the newer account when both user statements have the same anchors', async () => {
  const row: HistoryExcerpt = { chatId: 'theatre', timestamp: 1, speaker: 'user', text: '南山剧场的春潮是我演的。' };
  const corrected = { ...row, timestamp: 2, text: '更正一下，南山剧场的春潮是姐姐演的，我只负责灯光。' };
  const request = { terms: ['南山剧场','春潮'], association: true, from: 0, before: 5 };
  const rows = [row, corrected, { ...row, text: '我猜南山剧场的春潮有你出演。', timestamp: 3, speaker: 'ai' as const },
    { ...row, timestamp: 5 }];
  const rank = async () => { throw Error('strong anchors should not need a vector'); };
  for (const cue of [historyPrompt(request, rows, [], false), await semanticAssociation(request, rows, '又看到春潮了', rank)]) {
    expect(cue).toContain('姐姐演的');
    expect(cue).not.toContain('是我演的');
    expect(cue).not.toContain('我猜');
  }
});

it.each([
  ['听说河岸公园最近来了海鸥。', '转述或猜测'],
  ['我猜河岸公园还有海鸥。', '转述或猜测'],
  ['打算去河岸公园看海鸥。', '不能说已做，也不能说没做'],
  ['要是在河岸公园遇见海鸥就好了。', '假设中的事'],
  ['河岸公园有海鸥吗？', '疑问里的前提'],
  ['我在河岸公园帮同事拍了海鸥的照片。', '不能评价没见过的内容'],
])('keeps the limits of the original evidence for %s', (text, marker) => {
  const row: HistoryExcerpt = { chatId: 'room', timestamp: 1, speaker: 'user', text };
  const request = { terms: ['河岸公园','海鸥'], association: true, repeatedScene: true, from: 0, before: 5 };
  const cue = historyPrompt(request, [row, { ...row, timestamp: 2, speaker: 'ai', text: '你拍到的照片真好看。' }], [], false);
  expect(cue).toContain(marker);
  expect(cue).toContain('不能把旧对象放进眼前的场景');
  expect(cue).not.toContain('拍到的照片');
  expect(cue).not.toContain('整轮只用陈述句');
});

it('routes a named subject followed by an attribution question to explicit recall', () => {
  expect(explicitHistoryRequest(user('你记得南山剧场《春潮》是谁演的吗？'))).not.toBeNull();
  expect(explicitHistoryRequest(user('你记得带伞。'))).toBeNull();
  expect(historyQuestionGuidance('我后来做成了吗？')).toContain('问题本身也不是证据');
  expect(historyQuestionGuidance('那家店真是我后来开的店吗？')).toContain('没证实是也不等于不是');
});

it('does not turn a later recall question into corroboration of an outcome', async () => {
  const row: HistoryExcerpt = { chatId: 'room', timestamp: 1, speaker: 'user', text: '打算去河岸公园看海鸥。' };
  const rows = [row, { ...row, timestamp: 2, text: '还记得河岸公园的海鸥吗？我拍照了吗？' }];
  const request = { terms: ['河岸公园','海鸥','拍照'], association: true, from: 0, before: 5 };
  for (const cue of [historyPrompt(request, rows, [], false), await semanticAssociation(request, rows, '河岸公园', async () => [])]) {
    expect(cue).toContain('打算去');
    expect(cue).not.toContain('拍照');
  }
});

it('retains the most recent source of duplicate vector candidates', async () => {
  const row: HistoryExcerpt = { chatId: 'first', timestamp: 1, speaker: 'user', text: '晚风吹动了榕树。' };
  const latest = { ...row, chatId: 'second', timestamp: 2 };
  const witnesses: HistoryExcerpt[] = [];
  await semanticAssociation({ association: true, terms: ['榕树'], from: 0, before: 3 },
    [row, latest], '又看到榕树', async (_, texts) => {
      expect(texts).toEqual([row.text]);
      return [{ id: 0, score: 1 }];
    }, [], item => witnesses.push(item));
  expect(witnesses).toEqual([latest]);
});

it('separates a personal outcome from the role’s imagined details without hiding dialogue history', () => {
  const row: HistoryExcerpt = { chatId: 'room', timestamp: 1, speaker: 'user', text: '如果开花店就叫春天。' };
  const rows = [row, { ...row, timestamp: 2, speaker: 'ai' as const, text: '我想象花店门口会有白色雏菊。' }];
  const render = (q: string) => historyPrompt({ terms: ['花店'], from: 0, before: 5 }, rows, [], false, undefined, [], q);
  const outcome = render('你还记得那家花店吗，我真的开店了吗？');
  expect(outcome).toContain(row.text);
  expect(outcome).not.toContain('雏菊');
  expect(render('我后来问过你花店的布置，你说了什么？')).toContain('雏菊');
  expect(render('回顾一下我后来和花店相关的聊天。')).toContain('雏菊');
});

it('uses an update after a recall probe but keeps role history when it is the only account', () => {
  const row: HistoryExcerpt = { chatId: 'room', timestamp: 1, speaker: 'user', text: '还记得豆包吗？我后来一直养着它吗？' };
  const reply = { ...row, timestamp: 2, speaker: 'ai' as const, text: '豆包的事我还不知道。' };
  const update = { ...row, timestamp: 3, text: '豆包当天就被原主人接回去了。' };
  const render = (q: string, before = 4) => historyPrompt({ terms: ['豆包'], from: 0, before }, [row, reply, update], [], false, undefined, [], q);
  const result = render('后来豆包去了哪里，你还记得吗？');
  expect(result).toContain(update.text);
  expect(result).not.toContain(reply.text);
  expect(result).not.toContain(row.text);
  expect(render('后来豆包去了哪里，你还记得吗？', 3)).toContain(reply.text);
  expect(render('你当时说过豆包后来去了哪里吗？')).toContain(reply.text);
  const roleStory = historyPrompt({ terms: ['豆包'], from: 0, before: 5 }, [
    { ...row, text: '豆包好可爱。' }, { ...reply, text: '我带豆包回了家。' },
  ], [], false, undefined, [], '后来豆包去了哪里？');
  expect(roleStory).toContain('我带豆包回了家。');
});

it('keeps the direction of a transfer and does not reuse an inverted role paraphrase', () => {
  const row: HistoryExcerpt = { chatId: 'room', timestamp: 1, speaker: 'user', text: '在柳岸书店，画册被出版社取走了。我只负责签字。' };
  const reply = { ...row, speaker: 'ai' as const, timestamp: 2, text: '你把画册送去了出版社。' };
  const request = { terms: ['柳岸书店', '画册'], from: 0, before: 4 };
  for (const prompt of [
    historyPrompt(request, [row, reply], [], false, undefined, [], '那本画册后来去了哪里？'),
    historyPrompt({ ...request, association: true }, [row, reply], [], false),
  ]) {
    expect(prompt).toContain(row.text);
    expect(prompt).not.toContain(reply.text);
    expect(prompt).toContain('不能互换');
  }
  expect(historyPrompt(request, [row, reply], [], false, undefined, [], '你当时说了什么？')).toContain(reply.text);
});

it('admits a distinctive paraphrased continuation only against real alternatives and omits the old reply', async () => {
  const rows: HistoryExcerpt[] = [
    { chatId:'a', speaker:'user', text:'楼下面包店周三烤可颂。', timestamp:3 },
    { chatId:'a', speaker:'ai', text:'下雨了呢。', timestamp:4 },
    { chatId:'a', speaker:'user', text:'今晚看星星。', timestamp:2 },
    { chatId:'a', speaker:'user', text:'今天练琴。', timestamp:1 },
  ];
  const content = '买到牛角酥了，还是楼底那家。';
  const request = associationRequest(user(content), [])!;
  const kinds: (string | undefined)[] = [];
  const read = (query: string, scores: number[]) => semanticAssociation(request,rows,query,async (_, texts) =>
    scores.map((score,i) => ({ id:texts.indexOf(rows[[0,2,3][i]].text), score })), [],
    (_row, _text, kind) => kinds.push(kind));
  const cue = await read(content,[0.46,0.33,0.24]);
  expect(cue).toContain('周三烤可颂');
  expect(cue).not.toContain('你那时说');
  expect(cue).toContain('不证明');
  for (const scores of [[0.46],[0.46,0.43,0.24],[0.4,0.2,0.1]]) expect(await read(content,scores)).toBe('');
  for (const other of ['牛角酥挺好吃。','要是又买到牛角酥就好了。','又买到牛角酥了？']) {
    expect(await read(other,[0.46,0.33,0.24])).toBe('');
  }
  expect(kinds).toEqual(['paraphrase']);
  // These are valid retrievals, but neither warrants encouraging a callback.
  expect(await read('牛角酥挺好吃。',[0.71,0.3,0.2])).toContain('周三烤可颂');
  expect(await read(content,[0.63,0.56,0.2])).toContain('周三烤可颂');
  expect(kinds).toEqual(['paraphrase', undefined, undefined]);
  expect(associationRequest(user('终于，总算！'), [])).toBeNull();
});

it('区分角色过去的自述、独立经历依据和只问原话', () => {
  const question = '你当年真的去过吗？';
  const old = { chatId:'source', timestamp:1, speaker:'ai' as const, text:'我去过青藤岭。' };
  const prompt = historyPrompt({ terms:['青藤岭'],from:0,before:10 },[old],[],false,undefined,[],question);
  expect(prompt).toContain('角色本人：' + JSON.stringify(old.text));
  expect(prompt).toContain('旧自述只证明说过');
  expect(prompt).toContain('能确认你自己提过这个词');
  expect(historyPrompt({terms:['青藤岭'],from:0,before:10},[{...old,speaker:'user'}],[],false,undefined,[],question)).not.toContain('能确认你自己提过');
  expect(explicitHistoryRequest(user('你当年真的去过青藤岭吗？'))?.terms).toContain('青藤岭');
  expect(explicitHistoryRequest(user('你还记得你说过的青藤岭吗？你当年真的去过吗？'))?.terms[0]).toBe('青藤岭');
  expect(explicitHistoryRequest(user('还记得你提过的密码吗？'))?.terms).toEqual([]);
  expect(historyQuestionGuidance(question)).toContain('独立的角色设定或行动');
  expect(historyQuestionGuidance('你真的觉得我去过吗？')).not.toContain('你自己的旧自述');
  expect(historyQuestionGuidance('你记得我真的去过吗？')).not.toContain('你自己的旧自述');
});

it('核对自己的经历时保留原句和改口，省去邻近无关往事的免责声明', () => {
  const rows: HistoryExcerpt[] = ['山路我说过，细节拿不准。','我以前常到石桥湾。','其实我说错了，记不真切。']
    .map((text,i)=>({text,speaker:'ai',chatId:'room',timestamp:i+1}));
  const request = {from:0,before:10,terms:['石桥湾']};
  const prompt = historyPrompt(request,rows,[],false,undefined,[],'你提到的石桥湾，你真的去过吗？');
  expect(prompt).toContain('我以前常到石桥湾');
  expect(prompt).toContain('其实我说错了');
  expect(prompt).not.toContain('山路我说过');
  expect(historyPrompt(request,rows,[],false,undefined,[],'回顾一下那次聊天')).toContain('山路我说过');
  expect(historyQuestionGuidance('我后来练完了吗？')).toContain('不能先答整体完成');
  expect(historyQuestionGuidance('你之前说在石桥湾见过谁？')).toContain('不能推断');
});

it('正在挑选时保留用户进度，避免把上次的建议当新答案示范', () => {
  const rows: HistoryExcerpt[] = [
    {chatId:'a',speaker:'user',timestamp:1,text:'我在挑耳机，还没选好。'},
    {chatId:'a',speaker:'ai',timestamp:2,text:'我喜欢能换线的，心里踏实。'},
  ];
  const prompt = historyPrompt({from:0,before:10,terms:['耳机'],association:true},rows,[],false);
  expect(prompt).toContain('还没选好');
  expect(prompt).not.toContain('心里踏实');
});

it('only follows a fresh group question once per speaker', () => {
  const user = {id:'u',chatId:'room',senderName:'用户',senderId:'user',timestamp:100,type:'user' as const,
    isDeleted:false,emotion:0,content:'那次湖畔写生，你最在意什么？'};
  const peer = {...user,id:'p',timestamp:110,senderId:'a',type:'ai' as const,content:'留白。'};
  expect(pendingMeetingQuestion([user,peer],'b')?.turn).toBe(user);
  expect(pendingMeetingQuestion([user,peer],'a')).toBeUndefined();
  expect(pendingMeetingQuestion([user,{...peer,timestamp:130000}],'b')).toBeUndefined();
  expect(pendingMeetingQuestion([{...user,content:'现在想吃点什么？'},peer],'b')).toBeUndefined();
  expect(pendingMeetingQuestion([user,{...peer,chatId:'other'}],'b')).toBeUndefined();
});

it('does not recycle hypothetical attendance as an action, retaining speech for quote requests', () => {
  const rows: HistoryExcerpt[] = [{speaker:'ai',chatId:'one',timestamp:12,text:'湖畔写生，要是我路过就画个太阳。'}];
  const read = (text:string) => historyPrompt({terms:['湖畔'],from:1,before:30},rows,[],false,undefined,[],text);
  expect(read('那次湖畔写生，你自己做了什么？')).not.toContain('画个太阳');
  expect(read('那次湖畔写生，你自己的原话呢？')).toContain('画个太阳');
});

it('does not carry a later group answer into private recall as a fresh observation', () => {
  const question = '那次湖畔写生，你最在意什么？';
  const rows: HistoryExcerpt[] = [
    {chatId:'room',speaker:'ai',timestamp:1,text:'湖畔写生，我画了石桥。'},
    {chatId:'room',speaker:'user',timestamp:86400000,text:question},
    {chatId:'room',speaker:'ai',timestamp:86400020,text:'湖畔写生，我还画了彩虹。'},
    {chatId:'other',speaker:'ai',timestamp:86400021,text:'湖畔写生，我刚收起画板。'},
  ];
  const read = historyPrompt({terms:['湖畔'],from:0,before:90000000},rows,[],false,undefined,[],question);
  expect(read).toContain('石桥');
  expect(read).toContain('画板');
  expect(read).not.toContain('彩虹');
});

it('keeps old wording searchable but out of fresh event evidence and the immediate transcript', () => {
  const retold: HistoryExcerpt = {speaker:'ai',chatId:'room',timestamp:12,text:'湖边挂了彩灯',eventRetelling:true};
  const read = (q:string) => historyPrompt({terms:['湖边'],from:0,before:100},[retold],[],false,undefined,[],q);
  expect(read('那次湖边是谁挂的彩灯？')).not.toContain('挂了彩灯');
  expect(read('那次湖边你说过的原话？')).toContain('挂了彩灯');
  const user = {type:'user' as const,senderName:'用户',id:'q',chatId:'room',senderId:'user',isDeleted:false,
    emotion:0,timestamp:900000,content:'那次湖边是谁挂的彩灯？'};
  const reply = {...user,id:'a',type:'ai' as const,senderId:'a',timestamp:5,content:'那次湖边我挂了彩灯。'};
  const previous = {...user,id:'old',timestamp:4};
  expect(eventTranscript([previous,reply,user],user)).toEqual([user]);
  expect(eventTranscript([reply,user],user)).toEqual([user]);
  expect(eventTranscript([{...reply,content:'当时挂了彩灯。',metadata:{eventRetelling:true}},user],user)).toEqual([user]);
});

it('preserves nearby clarifications and later corrections without unrelated neighbours on other days', () => {
  const day = 86400000;
  const row = (timestamp: number, text: string): HistoryExcerpt => ({ chatId:'a', speaker:'user', timestamp, text });
  const rows = [row(1,'沿江公园的画展是我组织的。'),row(2000,'还有两位同学帮忙。'),row(day,'夜市里有家点心铺。'),
    row(3*day,'更正，沿江公园的画展是同学组织的。'),row(5*day,'今天做了苹果派。')];
  const request = {terms:['画展'],from:0,before:6*day};
  const details = historyPrompt(request,rows,[],false);
  expect(details).toContain('两位同学');
  expect(details).toContain('更正');
  expect(details).not.toMatch(/夜市|苹果派/);
  expect(historyPrompt({...request,terms:[]},rows,[],false)).toContain('苹果派');
  const query = explicitHistoryRequest(user('还记得画展后来去了哪里吗？'))!;
  expect(query.terms).toContain('画展');
  expect(query.terms).not.toContain('后来');
});

it('marks only intact, specific repeat scenes for a natural callback', () => {
  const row: HistoryExcerpt = {chatId:'a',speaker:'user',timestamp:1,text:'河边书店有个角落，叫星空。'};
  const query = {terms:['河边','书店'],from:0,before:5,association:true,repeatedScene:true};
  const seen: Array<string | undefined> = [];
  for (const source of [row,{...row,partial:true},{...row,text:'路过书店。'}]) {
    historyPrompt(query,[source],[],false,undefined,[],'',900,(_row,_text,mode)=>seen.push(mode));
  }
  expect(seen).toEqual(['revisit',undefined,undefined]);
});

it('respects a later request for space on the same topic without blocking a direct lookup', () => {
  const row: HistoryExcerpt = {chatId:'a',speaker:'user',timestamp:10,text:'我在河边书店领养了一只橘猫。'};
  const pause = {...row,timestamp:20,text:'书店那件事让我很烦，不想细说。'};
  const request = {terms:['书店','橘猫'],from:0,before:30,association:true,repeatedScene:true};
  const held = historyPrompt(request,[row,pause],[],false);
  expect(held).not.toMatch(/领养|很烦/);
  expect(historyPrompt({...request,association:false},[row,pause],[],false)).toContain('领养');
  expect(historyPrompt(request,[row,{...pause,chatId:'elsewhere'}],[],false)).toContain('领养');
  expect(historyPrompt(request,[row,{...pause,timestamp:40}],[],false)).toContain('领养');
});

it('keeps split place names and avoids linking different objects by colour alone', () => {
  const request = associationRequest(user('今天又路过松风巷的修车铺，门口一排蓝色单车。'), [])!;
  const row: HistoryExcerpt = {chatId:'a',speaker:'user',timestamp:10,text:'我在松风巷的修车铺等朋友，蓝色单车是借来的。'};
  const pause = {...row,timestamp:20,text:'松风巷修车铺的事让我有点烦，现在不想细说。'};
  expect(historyPrompt(request,[row,pause],[],false)).toContain('不提旧事');
  expect(historyPrompt(request,[{...row,text:'想做海蓝色杯子。'}],[],false)).toBe('');
  expect(explicitHistoryRequest(user('还记得那辆蓝色单车吗？'))?.terms).toContain('单车');
});

it('keeps a missed lookup small without turning related characters into a verified hit', () => {
  const request = explicitHistoryRequest(user('还记得我第一次跑半马的时候鞋子怎么了吗？'))!;
  const rows: HistoryExcerpt[] = Array.from({length:80}, (_,i) => ({
    speaker:'user', chatId:'room', timestamp:i+1, text:'早餐吃面包。'
  }));
  const original = '第一场半程马拉松跑到终点时鞋底都掉了。';
  rows[39].text = original;
  rows[40] = {...rows[40], speaker:'ai', text:'第一场比赛把鞋弄丢了。'};
  const seen: string[] = [];
  const result = historyPrompt(request,rows,[],false,undefined,[],'',5600,(_,text)=>seen.push(text));
  expect(result).toContain('没有直接匹配');
  expect(seen).toEqual([original]);
  const fallback: string[] = [];
  historyPrompt({...request,terms:['烟花']},rows,[],false,undefined,[],'',5600,(_,text)=>fallback.push(text));
  expect(fallback.length).toBeLessThanOrEqual(4);
  expect(fallback.join('')).not.toContain('弄丢');
  expect(historyPrompt({...request,terms:[]},rows,[],false)).toContain('面包');
});

it('continues sampling different months after the first idle vector batch', () => {
  const rows = Array.from({length:96},(_,i)=>({chatId:'room',speaker:'user' as const,
    timestamp:Date.UTC(2020,Math.floor(i/6),1+i%6),text:Math.floor(i/6)+'月的事情'+i}));
  const samples = warmHistoryTexts(rows,Date.UTC(2025,0,1));
  expect(new Set(samples).size).toBe(96);
  expect(new Set(samples.slice(16,32).map(s=>s.split('月')[0])).size).toBe(16);
});
