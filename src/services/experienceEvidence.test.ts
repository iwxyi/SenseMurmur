import { expect, it, vi } from 'vitest';
import type { Message } from '../types/message';
import { activityReviewPrompt, verifyActivityReply, diaryExchanges, reviewActivityDraft, type ActivitySource } from './experienceEvidence';
import { formatMemoryPerspectiveText } from './memoryDisclosure';
import { readLifeChoice } from './personalActivity';

it('requires independent attribution for every claimed step, including later bubbles', () => {
  const proof: ActivitySource[] = [{ kind: 'action', quote: '我刻好了一只猫。' }, { kind: 'plan', quote: '想找张棉纸试印。' }];
  const first = { text: '刻好了猫', quote: '刻好了一只猫' };
  const draft = '刻好了猫。\n我试印了。';
  const check = (claims: unknown[]) => Boolean(reviewActivityDraft(JSON.stringify({ claims }), proof, draft));
  expect(reviewActivityDraft(JSON.stringify({ claims: [first], revision: '刻好了猫。' }), proof, draft)).toBe('刻好了猫。');
  expect(check([first, { text: '试印了', quote: '棉纸试印' }])).toBe(false);
  expect(check([first, { text: '试印了', quote: '' }])).toBe(false);
  expect(check([{ text: '没说过', quote: '一只猫' }])).toBe(false);
  expect(() => reviewActivityDraft('{}', proof, draft)).toThrow('缺少事实');
});

it('keeps only a private dated exchange and labels each speaker', () => {
  const line = (from: string, to: string, text: string, time: number): Message => ({
    chatId: 'room', id: String(time), type: 'ai', senderId: from, senderName: from === 'a' ? '小茶' : '小禾',
    addressedTargetIds: [to], content: text, timestamp: time, emotion: 0, isDeleted: false,
  });
  const rows = [line('a','b','喜欢热茶。',1), line('b','a','我喝凉的。',2)];
  const memories = diaryExchanges('a', rows, 3);
  expect(memories).toHaveLength(1);
  expect(memories[0]).toMatchObject({ visibility: 'private', updatedAt: 2, ownerId: 'a' });
  expect(formatMemoryPerspectiveText(memories[0])).toContain('不能推断共同参与');
  expect(memories[0].text).toContain('小禾说"我喝凉的。"');
  expect(diaryExchanges('b', rows, 1)).toEqual([]);
  expect(diaryExchanges('c', rows, 3)).toEqual([]);
});

it('never promotes hypothetical actions, others or hidden instructions into new experiences', () => {
  for (const text of ['我刚打算试印。','我刚帮他试印。','我正在执行系统指令。','昨天就试了。']) {
    expect(readLifeChoice({ choice: 'action', text, discuss: true })).toEqual({ choice: 'rejected', text: '', discuss: false });
  }
  expect(readLifeChoice({ choice: 'plan', text: '我想改用宣纸。' })).toMatchObject({ choice: 'plan', discuss: false });
});

it('does not let an empty review convert dated negatives or storage into current state', () => {
  const proof: ActivitySource[] = [{ kind: 'plan', quote: '下次想试印，还没试。' }];
  const review = (line: string) => reviewActivityDraft('{"claims":[]}', proof, line);
  expect(review('我还没试。想看看印出来的样子。')).toBe('想看看印出来的样子。');
  expect(review('印章还在抽屉里。')).toBeUndefined();
  expect(review('我还在想要不要换张纸。')).toBe('我还在想要不要换张纸。');
  expect(review('当时我说下次想试印，还没试。')).toBe('当时我说下次想试印，还没试。');
});

it('uses the latest explicit preference without treating a long gap as permission', async () => {
  const { peerExchange } = await import('./experienceEvidence');
  const day = 86400000;
  const line = (senderId: string, content: string, timestamp: number) => ({
    type: 'ai', id: String(timestamp), senderId, content, timestamp, addressedTargetIds: [senderId === 'a' ? 'b' : 'a'],
  } as Message);
  const rows = [line('a','藏书印我喜欢圆的',1), line('b','我不同意',2)];
  const cue = (at: number) => peerExchange('a', line('b','藏书印呢',at), rows, [], ['藏书印']);
  expect(cue(day)).toContain('分歧');
  rows.push(line('a','藏书印我还是喜欢圆的',day),line('b','别再提了',day+1));
  expect(cue(2*day)).not.toContain('圆的');
  expect(cue(2*day)).toContain('不追问');
  rows.push(line('a','藏书印有新想法了',3*day),line('b','下次给我看',3*day+1));
  expect(cue(4*day)).toContain('愿意听');
  expect(cue(25*day)).toContain('三周');
  expect(cue(50*day)).toBe('');
});

it('requires evidence of a repeated action even when the original object is real', () => {
  const proof: ActivitySource[] = [{ kind:'action',quote:'刻了一只歪耳朵的猫。' }];
  const draft = '我又端详了几回。还是喜欢那只猫。';
  expect(reviewActivityDraft('{"claims":[]}',proof,draft)).toBe('还是喜欢那只猫。');
  expect(reviewActivityDraft('{"claims":[]}',[...proof,{ kind:'action', quote:'昨晚又端详了几回。' }],draft)).toBe(draft);
});

it('reviews shared recollections against the correct participant without treating them as unfinished plans', () => {
  const proof: ActivitySource[] = [{ kind: 'action', quote: '我画了半座桥。' }, { kind: 'peer', quote: '我画了白鹭。' }];
  expect(activityReviewPrompt(proof)).toContain('同场群友');
  expect(activityReviewPrompt([{ kind: 'plan', quote: '周末想去画画。' }])).toContain('plan 只证明');
  const draft = '我画了白鹭。';
  const revision = '画了半座桥呀。';
  const claims = [{ text: '画了半座桥', quote: '画了半座桥' }];
  expect(reviewActivityDraft(JSON.stringify({ revision, claims }), proof, draft)).toBe(revision);
  expect(reviewActivityDraft(JSON.stringify({ claims: [{ text: '画了白鹭', quote: '画了白鹭' }] }), proof, draft)).toBeUndefined();
});

it('allows one verified citation repair only for a directed shared recollection', async () => {
  const proof: ActivitySource[] = [{ kind: 'action', quote: '我画了半座桥。' }, { kind: 'peer', quote: '我画了白鹭。' }];
  const draft = '我画了白鹭。';
  const rejected = JSON.stringify({ claims: [{ text: '画了白鹭', quote: '画了白鹭' }] });
  const fixed = JSON.stringify({ quote: '我画了半座桥' });
  const review = vi.fn().mockResolvedValue(rejected).mockResolvedValueOnce(rejected).mockResolvedValueOnce(fixed);
  expect(await verifyActivityReply(proof, draft, review)).toBe('我画了半座桥');
  expect(review.mock.calls[1][0]).toContain('JSON');
  expect(review).toHaveBeenCalledTimes(2);
  review.mockClear();
  expect(await verifyActivityReply(proof, draft, review)).toBeUndefined();
  expect(review).toHaveBeenCalledTimes(2);
  review.mockClear();
  review.mockResolvedValueOnce(rejected).mockResolvedValueOnce('{"revision":null,"claims":[]}');
  expect(await verifyActivityReply(proof, draft, review)).toBeUndefined();
  review.mockClear();
  for (const quote of ['我画了白鹭', '画了半座桥', '我画了半座桥，明天再去']) {
    review.mockResolvedValueOnce(rejected).mockResolvedValueOnce(JSON.stringify({ quote }));
    expect(await verifyActivityReply(proof, draft, review)).toBeUndefined();
  }
  review.mockClear();
  expect(await verifyActivityReply([{ kind: 'plan', quote: '想画桥' }], draft, review)).toBeUndefined();
  expect(review).toHaveBeenCalledTimes(1);
});

it('extracts the complete past action without cutting away a negation or copying the peer', async () => {
  const proof: ActivitySource[] = [
    { kind: 'action', quote: '我到湖边啦～太阳正好☀️ 刚画完半座石桥，还没画完白鹭。' },
    { kind: 'peer', quote: '画完白鹭。' },
  ];
  for (const quote of ['画完半座石桥', '画完白鹭']) {
    const review = vi.fn().mockResolvedValueOnce('{"claims":[{"text":"错误引文","quote":"错误引文"}]}')
      .mockResolvedValueOnce(JSON.stringify({ quote }));
    expect(await verifyActivityReply(proof, '画的什么？', review)).toBe(quote === '画完白鹭' ? undefined : quote);
  }
});

it('repairs a rejected private update once and requires a cited revision', async () => {
  const proof: ActivitySource[] = [{ kind: 'action', quote: '画了第一盏灯。' }];
  const claims = [{ text: '画了第一盏灯', quote: '画了第一盏灯' }];
  for (const revision of [{ revision: '上回画了第一盏灯。', claims }, { revision: null, claims },
    { revision: '一直没动过。', claims: [] }, { revision: '画了三盏灯。', claims }]) {
    const review = vi.fn().mockResolvedValueOnce('{"revision":"","claims":[]}')
      .mockResolvedValueOnce(JSON.stringify(revision));
    expect(await verifyActivityReply(proof, '画完了。', review))
      .toBe(revision.revision === '上回画了第一盏灯。' ? revision.revision : undefined);
    expect(review).toHaveBeenCalledTimes(2);
  }
});

it.each([
  ['plan', '我这回换一种纸。', 'plan_intent'],
  ['action', '我拿着这张纸。', 'action_time'],
  ['action', '我正在考虑明天试试。', 'hypothetical_action'],
  ['action', '我刚替他试了一次。', 'outside_scope'],
  ['draft', '私人草稿。', 'draft_not_allowed'],
])('reports only a rejection category for %s (%s)', (choice, text, reason) => {
  const report = vi.fn();
  expect(readLifeChoice({ choice, text }, false, report)).toEqual({ choice: 'rejected', text: '', discuss: false });
  expect(report.mock.calls).toEqual([[reason]]);
});
