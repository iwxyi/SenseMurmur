import { expect, it, vi } from 'vitest';
import { createTestChat, createTestCharacter } from '../test/fixtures';
import type { Message } from '../types/message';
import { applyPresenceUpdateToTransition } from './characterPresence';
import { diaryActivities, personalActivityCue } from './personalActivity';
import { buildCharacterDailyDiaryContext } from './characterExperienceArtifacts';
import { getDailyMomentMemories } from './dailyMomentRuntime';

const day = 86400000;
const start = new Date(2026, 2, 1, 10).getTime();
function example() {
  const actor = createTestCharacter({ id: 'a', layeredMemories: [] });
  const chat = createTestChat({ type: 'direct', memberIds: ['a'], runtimeEventsV2: [] });
  function record(id: string, status: 'planned' | 'in_progress' | 'cancelled', offset: number, content: string) {
    const change = applyPresenceUpdateToTransition({ chat, now: start + offset * day, characters: [actor],
      transition: { chatPatch: {}, characterPatches: [], runtimeEvents: [] },
      message: { id, senderId: actor.id, type: 'ai', content, metadata: { activityUpdate: {
        title: '阳台种花', kind: 'activity', status, durationMinutes: 30, evidenceText: content,
        calendarItemId: offset ? 'actor-activity-one' : undefined,
      } } } });
    Object.assign(chat, change.chatPatch);
  }
  record('one', 'planned', 0, '明天想在阳台种花。');
  record('two', 'in_progress', 2, '我刚把薄荷种进了蓝盆。');
  record('three', 'cancelled', 5, '这次先不种了。');
  return { actor, chat };
}
it('keeps first and latest eligible reports, without treating elapsed time as completion', () => {
  const { chat } = example();
  const turn = { content: '你最近在忙什么？', timestamp: start + 3 * day } as Message;
  const visible = [
    { id: 'one', type: 'ai', senderId: 'a', content: '明天想在阳台种花。', timestamp: start },
    { id: 'two', type: 'ai', senderId: 'a', content: '我刚把薄荷种进了蓝盆。', timestamp: start + 2 * day },
    { id: 'q', type: 'user', senderId: 'user', content: '你想给薄荷换个盆吗？', timestamp: start + 2 * day + 1 },
    { id: 'a', type: 'ai', senderId: 'a', content: '想试试白瓷的。', timestamp: start + 2 * day + 2 },
  ] as Message[];
  const prompt = personalActivityCue(chat, 'a', turn, [], () => visible);
  expect(prompt).toContain('白瓷');
  const progress = personalActivityCue(chat, 'a', { ...turn, content: '你那盆薄荷后来怎么样了？' }, [], () => visible.slice(0, 2));
  expect(progress).toContain('不补后来的行动');
  expect(progress).not.toContain('白瓷');
  const proofs: string[][] = [];
  for (const content of ['你那盆薄荷后来怎么样了？', '你最近在忙什么？', '刚买了薄荷和蓝盆']) {
    personalActivityCue(chat, 'a', { ...turn, type: 'user', senderId: 'user', content }, [], () => visible,
      undefined, sources => proofs.push(sources.map(s => s.quote)));
  }
  expect(proofs).toEqual([['明天想在阳台种花。', '我刚把薄荷种进了蓝盆。']]);
  expect(personalActivityCue(chat, 'a', turn, [], () => visible.map(m => m.id === 'q'
    ? { ...m, content: '薄荷想不想换个盆，你自己定？' } : m))).toContain('问你的意愿');
  expect(prompt).toContain('打算做');
  expect(prompt).toContain('薄荷');
  expect(prompt).not.toMatch(/先不种了|明确做完了/);
  expect(personalActivityCue(chat, 'a', turn, [], () => visible.filter(m => m.id !== 'two'))).toBe('');
  expect(personalActivityCue(chat, 'a', { ...turn, timestamp: start + 6 * day }, [], () => visible)).toBe('');
  const casual = { ...turn, content: '我给薄荷换了个蓝盆' };
  expect(personalActivityCue(chat, 'a', casual, [{ content: '刚才说过薄荷了' } as Message], () => visible)).toBe('');
});
it('can enter a dated private diary without publishing private words, future stages or other roles', () => {
  const { actor, chat } = example();
  const read = () => (chat.runtimeEventsV2 || []).map(event => ({
    type: 'ai', id: event.evidenceMessageIds?.[0], senderId: 'a',
    content: (event.payload as { evidenceText: string }).evidenceText,
  } as Message));
  expect(diaryActivities([chat], 'a', start + 6 * day, () => [])).toEqual([]);
  const items = diaryActivities([chat], 'a', start + 6 * day, read);
  expect(items).toHaveLength(3);
  const snapshot = { ...actor, layeredMemories: items };
  const context = buildCharacterDailyDiaryContext(snapshot, [], '2026-03-03');
  expect(context.memories[0].text).toContain('当时在做：阳台种花');
  expect(JSON.stringify(context)).not.toMatch(/薄荷|已取消|先不种/);
  expect(getDailyMomentMemories(snapshot, chat, start + 6 * day)).toEqual([]);
  for (const room of [{ ...chat, deletedAt: start }, { ...chat, mode: 'scripted_play' as const },
    { ...chat, runtimeEventsV2: chat.runtimeEventsV2?.map(e => ({ ...e, visibleToIds: ['a'] })) }]) {
    expect(diaryActivities([room], 'a', start + day, read)).toEqual([]);
  }
  expect(diaryActivities([chat], 'b', start + day, read)).toEqual([]);
  const deleted = { ...chat, runtimeEventsV2: [...(chat.runtimeEventsV2 || []), {
    ...chat.runtimeEventsV2![0], id: 'deleted', payload: { calendarItemId: 'actor-activity-one', deleted: true },
  }] };
  expect(diaryActivities([deleted], 'a', start + 6 * day, read)).toEqual([]);
});

it('keeps confirmed work between plans, counts distinct days and forgets stale interests', () => {
  const { chat } = example();
  const events = chat.runtimeEventsV2!;
  const report = (i: number, offset: number, quote: string, status: string) => ({
    ...events[1], id: 'e' + i, evidenceMessageIds: ['m' + i], createdAt: start + offset * day,
    payload: { ...events[1].payload, evidenceText: quote, status },
  });
  chat.runtimeEventsV2 = [...events.slice(0,2), report(4, 2.1, '我给薄荷浇了水。', 'in_progress'),
    report(5, 3, '我给薄荷剪了枝。', 'in_progress'), report(6, 4, '我打算换个新盆。', 'planned')];
  const read = () => chat.runtimeEventsV2!.map(event => ({
    type: 'ai', id: event.evidenceMessageIds?.[0], senderId: 'a', timestamp: event.createdAt,
    content: (event.payload as { evidenceText: string }).evidenceText,
  } as Message));
  const turn = { content: '你最近对什么感兴趣？', timestamp: start + 4.5 * day } as Message;
  const cue = personalActivityCue(chat, 'a', turn, [], read);
  expect(cue).toContain('蓝盆');
  expect(cue).toContain('剪了枝');
  expect(cue).toContain('打算换个新盆');
  expect(cue).toContain('2天提到实际投入');
  expect(personalActivityCue(chat, 'a', turn, [], () => read().filter(m => m.id !== 'm5'))).toBe('');
  expect(personalActivityCue(chat, 'a', { ...turn, timestamp: start + 45 * day }, [], read)).toBe('');
  const diary = diaryActivities([chat], 'a', turn.timestamp, read);
  expect(diary.filter(m => m.text.includes('2天投入过'))).toHaveLength(1);
  chat.runtimeEventsV2 = [...chat.runtimeEventsV2, events[2]];
  expect(personalActivityCue(chat, 'a', { ...turn, timestamp: start + 6 * day }, [], read)).toBe('');
});

it('remembers only the promises personally addressed to the current peer in this public group', async () => {
  const { chat } = example();
  chat.type = 'group';
  chat.memberIds = ['a', 'b', 'c'];
  const { peerActivityCue } = await import('./factualMemory');
  const { useMessageStore } = await import('../stores/useMessageStore');
  const previous = useMessageStore.getState();
  const audience = ['user', ...chat.memberIds];
  const turn = { content: '你最近在忙什么？', type: 'ai', chatId: chat.id, senderId: 'b', addressedTargetIds: ['a'],
    timestamp: start + 4 * day, metadata: { memoryAudience: audience } } as Message;
  const rows = chat.runtimeEventsV2!.slice(0,2).map(event => ({
    ...turn, id: event.evidenceMessageIds?.[0], senderId: 'a', timestamp: event.createdAt, addressedTargetIds: ['b'],
    content: (event.payload as { evidenceText: string }).evidenceText,
  } as Message));
  rows.push({ ...rows[1], id: 'later', timestamp: start + 3 * day, content: '下次拍薄荷给你看。' });
  const cue = (message: Message) => peerActivityCue(chat, 'a', message, [], ['最近']);
  try {
    useMessageStore.setState({ messages: rows });
    expect(await cue(turn)).toContain('下次拍薄荷');
    expect(await cue(turn)).toContain('不同日子');
    expect(await cue({ ...turn, senderId: 'c' })).not.toContain('不同日子');
    expect(await peerActivityCue(chat, 'a', { ...turn, content: '上次说的阳台种花后来怎么样了？' }, [], [])).toContain('薄荷');
    expect(await cue({ ...turn, senderId: 'c' })).not.toContain('下次拍薄荷');
    expect(await cue({ ...turn, addressedTargetIds: ['c'] })).toBe('');
    expect(await cue({ ...turn, metadata: { memoryAudience: ['a','b'] } })).toBe('');
    expect(await cue({ ...turn, chatId: 'other' })).toBe('');
    useMessageStore.setState({ messages: rows.map(m => ({ ...m, metadata: { memoryAudience: ['a','b'] } })) });
    expect(await cue(turn)).toBe('');
    const diary = diaryActivities([chat], 'a', turn.timestamp, () => rows);
    expect(diary[0].text).toContain('向成员说起');
    expect(JSON.stringify(diary)).not.toContain('下次拍');
  } finally {
    useMessageStore.setState(previous, true);
  }
});

it('lets separate attempts shape a free-time choice without merging their outcomes', () => {
  const { chat } = example();
  const prior = chat.runtimeEventsV2![1];
  const texts = ['我种完了一盆薄荷。', '我种好了一盆罗勒。'];
  chat.runtimeEventsV2 = texts.map((text, i) => ({
    ...prior, id: 'session' + i, createdAt: start + i * day, evidenceMessageIds: ['source' + i],
    payload: { ...prior.payload, calendarItemId: 'garden' + i, participantIds: ['a'], status: 'completed', evidenceText: text },
  }));
  const read = () => texts.map((content, i) => ({ type: 'ai', senderId: 'a', id: 'source' + i, content } as Message));
  const turn = { content: '周末想干什么？', timestamp: start + 2 * day } as Message;
  const cue = personalActivityCue(chat, 'a', turn, [], read);
  expect(cue).toContain('2天提到实际投入');
  expect(cue).toContain('罗勒');
  expect(cue).not.toContain('已隔一周');
  expect(personalActivityCue(chat, 'a', { ...turn, timestamp: start + 10 * day }, [], read)).toContain('已隔一周');
  expect(cue).not.toContain('薄荷');
  expect(diaryActivities([chat], 'a', turn.timestamp, read)[1].text).toContain('2天投入过');
});

it('recalls reciprocal exchanges with the same peer without requiring a calendar', async () => {
  const { peerActivityCue } = await import('./factualMemory');
  const { useMessageStore } = await import('../stores/useMessageStore');
  const previous = useMessageStore.getState();
  const chat = createTestChat({ memberIds: ['a','b','c'] });
  const line = (from: string, to: string, content: string, t: number) => ({
    id: String(t), type: 'ai', chatId: chat.id, senderId: from, senderName: from, content,
    timestamp: start + t, metadata: { memoryAudience: ['user', ...chat.memberIds] },
    addressedTargetIds: [to], emotion: 0, isDeleted: false,
  } satisfies Message);
  const turn = line('b', 'a', '上次那个藏书印还记得吗？', 5 * day);
  const rows = [line('a','b','藏书印我喜欢圆的。',1),line('b','a','我觉得方的好。',2),
    line('b','a','藏书印还是方的耐看。',day),line('a','b','我还是喜欢圆的。',day+1)];
  const cue = (m: Message, recent: Message[] = []) => peerActivityCue(chat, 'a', m, recent, ['藏书印']);
  try {
    useMessageStore.setState({ messages: rows });
    expect(await cue(turn)).toContain('不同日子');
    expect(await cue(turn)).toContain('你说过"我还是喜欢圆的。"');
    expect(await peerActivityCue(chat, 'a', { ...turn, content: '藏书印我还记得。' }, [], ['藏书'])).toContain('圆的');
    expect(await cue({ ...turn, senderId: 'c' })).toBe('');
    expect(await cue(turn, rows)).toBe('');
    useMessageStore.setState({ messages: rows.filter(m => m.senderId === 'a') });
    expect(await cue(turn)).toBe('');
    useMessageStore.setState({ messages: rows.map(m => m.senderId === 'b'
      ? { ...m, metadata: { memoryAudience: ['a','b'] } } : m) });
    expect(await cue(turn)).toBe('');
  } finally { useMessageStore.setState(previous, true); }
});

it('reopens an inactive direct room only for grounded practice, preserving cancellation and privacy', async () => {
  const { quietPlan, directLifeShare } = await import('./personalActivity');
  const { chat } = example();
  chat.isActive = false;
  chat.lastMessageAt = start + 2 * day;
  const prior = chat.runtimeEventsV2![1];
  const texts = ['我给阳台种花换了个蓝盆。', '我又在阳台种花了。'];
  chat.runtimeEventsV2 = texts.map((text, i) => ({
    ...prior, id: 'session' + i, createdAt: start + i * day, evidenceMessageIds: ['source' + i],
    payload: { ...prior.payload, calendarItemId: 'garden' + i, participantIds: ['a'], status: 'completed', evidenceText: text },
  }));
  const rows = texts.map((content,i) => ({ type: 'ai', senderId: 'a', id: 'source' + i, content, timestamp: start + i * day } as Message));
  const now = start + 6 * day;
  expect(quietPlan(chat,'a',now,() => rows.slice(1))).toBeUndefined();
  expect(quietPlan({ ...chat, isActive: true },'a',now,() => rows)).toBeUndefined();
  expect(quietPlan(chat,'a',now,() => rows)?.id).toBe('session1');
  const event = { ...prior, id: 'goal', kind: 'artifact' as const, visibility: 'role_private' as const,
    createdAt: now - day, evidenceMessageIds: ['source1'], payload: { artifactType: 'life_step', planId: 'session1',
      choice: 'plan', text: '我想试试种香草。', discuss: false } };
  chat.runtimeEventsV2 = [...chat.runtimeEventsV2, event];
  rows.push({ type: 'user', senderId: 'user', content: '我也喜欢阳台种花，想听后续。', timestamp: start } as Message);
  expect(directLifeShare(chat,'a',now,rows)).toBeUndefined();
  event.payload.discuss = true;
  expect(directLifeShare(chat,'a',now,rows)?.life.text).toContain('种香草');
  expect(directLifeShare(chat,'a',now,rows.slice(1))).toBeUndefined();
  expect(quietPlan(chat,'a',now + 3*day,() => rows)).toBeUndefined();
});

it('retains a dated move between the first and last steps without leaking withdrawn placements', () => {
  const { chat } = example();
  const prior = chat.runtimeEventsV2![1];
  const texts = ['我在阳台种花。', '我把蓝盆放在书架上。', '我把蓝盆移到窗边了。', '今天剪了两片叶子。'];
  chat.runtimeEventsV2 = texts.map((text, i) => ({
    ...prior, id: 'update' + i, createdAt: start + i * day, evidenceMessageIds: ['source' + i],
    payload: { ...prior.payload, calendarItemId: 'garden', participantIds: ['a'], status: 'in_progress', evidenceText: text },
  }));
  const rows = texts.map((content, i) => ({ type: 'ai', senderId: 'a', id: 'source' + i, content, timestamp: start + i * day } as Message));
  const cue = () => personalActivityCue(chat, 'a', { content: '你最近在忙什么？', timestamp: start + 5 * day } as Message, [], () => rows);
  expect(cue()).toContain('移到窗边');
  expect(cue()).not.toContain('书架');
  rows.splice(1,2);
  expect(cue()).not.toMatch(/窗边|书架/);
});

it('lets repeated practice fade, and only recognizes a return from fresh action', () => {
  const { chat } = example();
  const prior = chat.runtimeEventsV2![1];
  const rows: Message[] = [];
  chat.runtimeEventsV2 = [];
  function record(d: number, status: string, content: string) {
    const time = start + d*day;
    chat.runtimeEventsV2 = [...chat.runtimeEventsV2!, { ...prior, id:'step'+d, createdAt:time, evidenceMessageIds:['m'+d],
      payload:{ ...prior.payload,calendarItemId:'garden'+d,participantIds:['a'],status,evidenceText:content } }];
    rows.push({ id:'m'+d, type:'ai', senderId:'a', content, timestamp:time } as Message);
  }
  const ask = (d:number) => personalActivityCue(chat,'a',{ content:'你最近对什么感兴趣？',timestamp:start+d*day } as Message,[],()=>rows);
  record(0,'completed','我给月季换了盆。');
  record(3,'completed','我把薄荷修剪好了。');
  record(5,'completed','我刚剪了两根枝条。');
  expect(ask(6)).toContain('反复尝试');
  expect(ask(29)).toBe('');
  record(79,'planned','我想重新种花。');
  expect(ask(80)).toBe('');
  record(84,'in_progress','我在给阳台的花松土。');
  expect(ask(85)).toContain('又拾起');
  expect(ask(114)).toBe('');
  record(115,'cancelled','这次到此为止。');
  expect(ask(116)).toBe('');
});

it('keeps a public invitation opportunity after a willing private step without disclosing its text', async () => {
  const { groupInterest, quietPlan } = await import('./personalActivity');
  const { circleOpening } = await import('./sharedOuting');
  const { chat } = example();
  const plan = chat.runtimeEventsV2![0];
  const life = { ...plan, id: 'life', kind: 'artifact' as const, visibility: 'role_private' as const,
    createdAt: start + 3 * day, payload: { artifactType: 'life_step', planId: plan.id,
      choice: 'action', text: '我刚买了一只秘密花盆。', discuss: true } };
  const room = { ...chat, type: 'group' as const, memberIds: ['a','b'], isActive: true,
    lastMessageAt: start + day, runtimeEventsV2: [plan, life] };
  const rows = [
    { id: 'one', type: 'ai', senderId: 'a', content: '明天想在阳台种花。', timestamp: start },
    { id: 'peer', type: 'ai', senderId: 'b', senderName: '小乙', content: '我也想试试阳台种花。', timestamp: start + day },
  ] as Message[];
  const now = start + 4 * day;
  expect(quietPlan(room, 'a', now, () => rows)).toBeUndefined();
  const interest = groupInterest(room, 'a', now, rows);
  const cue = circleOpening(room, 'a', rows, now, new Set(['b']), interest);
  expect(cue).toContain('小乙');
  expect(cue).not.toContain('秘密花盆');
  expect(groupInterest(room, 'a', now, rows.slice(1))).toBeUndefined();
  expect(groupInterest({ ...room, lastMessageAt: now }, 'a', now, rows)).toBeUndefined();
  expect(groupInterest(room, 'a', now + 4 * day, rows)).toBeUndefined();
  life.payload.discuss = false;
  expect(groupInterest(room, 'a', now, rows)).toBeUndefined();
});

it('uses a recorded solo start, never waking early or converting elapsed time into progress', async () => {
  const { afterGroupSilence, quietPlan } = await import('./personalActivity');
  const plan = example().chat.runtimeEventsV2![0];
  const at = start + day;
  const room = createTestChat({ memberIds: ['a','b'], isActive: true, lastMessageAt: start,
    scenarioState: { allowQuietPlans: true },
    runtimeEventsV2: [{ ...plan, payload: { ...plan.payload, startAt: at } }] });
  const stop = afterGroupSilence(room, start);
  const wake = stop.scenarioState?.quietPlanWake;
  expect(wake?.at).toBe(at);
  if (!wake) throw Error('missing scheduled plan');
  const current = { ...room, ...stop, scenarioState: { ...stop.scenarioState, quietPlanWake: { ...wake, claimed: true } } };
  const read = () => [{ id: 'one', type: 'ai', senderId: 'a', content: '明天想在阳台种花。' } as Message];
  expect(quietPlan(current, 'a', at - 1, read, wake)).toBeUndefined();
  expect(quietPlan(current, 'a', at, read, wake)?.stage).toBe('planned');
  expect(quietPlan(current, 'a', at, () => [], wake)).toBeUndefined();
  for (const messageBranchState of [{ activeBranchName: 'fork' }, { activeLeafNodeId: 'edited' }]) {
    expect(quietPlan({ ...current, messageBranchState }, 'a', at, read, wake)).toBeUndefined();
  }
});

it('only offers a willing actor a public topic after a peer expressed interest', async () => {
  const { quietOpening } = await import('./personalActivity');
  const plan = example().chat.runtimeEventsV2![0];
  const now = start + 3 * day;
  const wake = { claimed: true, at: now, sourceAt: start + day, actorId: 'a', planId: plan.id };
  const room = createTestChat({ memberIds: ['a','b'], isActive: false, lastMessageAt: wake.sourceAt,
    scenarioState: { allowQuietPlans: 'offer', quietPlanWake: wake }, runtimeEventsV2: [plan, {
      ...plan, conversationId: 'chat', id: 'life', kind: 'artifact', visibility: 'role_private', createdAt: now,
      payload: { artifactType: 'life_step', planId: plan.id, choice: 'action', text: '我刚买了一只秘密花盆。', discuss: true },
    }] });
  const rows: Message[] = [
    { id: 'one', chatId: room.id, type: 'ai', senderId: 'a', senderName: '甲', content: '明天想在阳台种花。', timestamp: start, emotion: 0, isDeleted: false },
    { id: 'peer', chatId: room.id, type: 'ai', senderId: 'b', senderName: '小乙', content: '我也想试试阳台种花。', timestamp: start + day, emotion: 0, isDeleted: false },
  ];
  const offer = (messages = rows, peers = ['a','b']) => quietOpening(room, wake, messages, new Set(peers), now);
  expect(offer()?.instruction).toContain('小乙');
  expect(offer()?.instruction).not.toContain('秘密花盆');
  expect(offer(rows.slice(1))).toBeUndefined();
  expect(offer(rows.slice(0,1))).toBeUndefined();
  expect(offer(rows,['a'])).toBeUndefined();
  expect(offer([...rows, { ...rows[1], id: 'refusal', content: '我不想去了。' }])).toBeUndefined();
  room.scenarioState!.allowQuietPlans = true;
  expect(offer()).toBeUndefined();
  room.scenarioState!.allowQuietPlans = 'offer';
  room.isActive = true;
  expect(offer()).toBeUndefined();
});

it('binds personal interests to a real public turn and prioritizes calendar commitments', async () => {
  const { rememberInterest, afterGroupSilence } = await import('./personalActivity');
  const room = createTestChat({ memberIds: ['a','b'], isActive: true, lastMessageAt: start,
    scenarioState: { allowQuietPlans: true } });
  const source = { id: 'topic', type: 'ai', chatId: room.id, senderId: 'b', timestamp: start, content: '有股松木香。' } as Message;
  const record = (row = source, excerpt = '松木') => rememberInterest(room, 'b', [row], excerpt);
  expect(record(source, '咖啡')).toBeUndefined();
  const mixed = { ...source, content: '我先停水，把它挪到阴凉处。要是真爬出来，我拍给你们看。' };
  expect(record(mixed, '拍给你们看')).toBeUndefined();
  expect(record(mixed, '停水挪到阴凉处')).toBeUndefined();
  expect(record(mixed, '挪到阴凉处')?.runtimeEventsV2.upserts[0].evidenceMessageIds).toEqual([mixed.id]);
  expect(record({ ...source, senderId: 'a' })).toBeUndefined();
  expect(record({ ...source, isDeleted: true })).toBeUndefined();
  expect(record({ ...source, metadata: { withdrawal: { withdrawn: true } } })).toBeUndefined();
  const interest = record()?.runtimeEventsV2.upserts[0];
  if (!interest) throw Error('missing personal interest');
  room.runtimeEventsV2 = [interest];
  expect(record()).toBeUndefined();
  expect(afterGroupSilence(room, start).scenarioState?.quietPlanWake?.actorId).toBe('b');
  const later = example().chat.runtimeEventsV2![0];
  room.runtimeEventsV2 = [interest, { ...later, payload: { ...later.payload, startAt: start + 4 * day } }];
  expect(afterGroupSilence(room, start).scenarioState?.quietPlanWake?.actorId).toBe('a');
});

it('anchors relative reviews at the original send, without inventing attendance or a start time', async () => {
  const { afterGroupSilence } = await import('./personalActivity');
  const { currentGroupCalendar } = await import('./worldEventPrompt');
  const { projectWorldCalendar } = await import('./worldRuntimeProjection');
  const sent = new Date(2026, 11, 29, 23, 59).getTime();
  const processed = new Date(2026, 11, 30, 0, 1).getTime();
  const room = createTestChat({ memberIds: ['a','b'], isActive: true, lastMessageAt: sent, scenarioState: { allowQuietPlans: true } });
  function planned(content: string) {
    const change = applyPresenceUpdateToTransition({ chat: room, now: processed,
      transition: { chatPatch: {}, characterPatches: [], runtimeEvents: [] },
      message: { id: 'bird', type: 'ai', senderId: 'a', timestamp: sent, content, metadata: { activityUpdate: {
        title: '观鸟', kind: 'activity', status: 'planned', timeHint: content, evidenceText: content,
      } } } });
    return { ...room, ...change.chatPatch };
  }
  const tomorrow = planned('明早去观鸟。');
  expect(afterGroupSilence(tomorrow, processed).scenarioState?.quietPlanWake?.at).toBe(new Date(2026, 11, 30, 8).getTime());
  const friday = new Date(2027, 0, 1, 12).getTime();
  const [item] = currentGroupCalendar(projectWorldCalendar([tomorrow], [], { now: friday }).items, friday);
  expect(item.status).toBe('planned');
  expect(item.startAt == null).toBe(true);
  expect(item.timeHint).toBeNull();
  expect(afterGroupSilence(planned('下周六去观鸟。'), processed).scenarioState?.quietPlanWake?.at)
    .toBe(new Date(2027, 0, 9, 8).getTime());
});

it('recalls a related public paraphrase without borrowing another topic or a withdrawn reply', async () => {
  const { interestContext } = await import('./personalActivity');
  const room = createTestChat({ memberIds: ['a', 'b'], scenarioState: { allowQuietPlans: true } });
  const own = { id: 'own', chatId: room.id, senderId: 'a', type: 'ai', timestamp: start,
    content: '气吹可以清理木屑。龟背竹根须缠得有点密，过两天理一下。' } as Message;
  const plan = { id: 'p', messageId: own.id, reviewKind: 'interest', time: start, title: '理根', stage: 'planned',
    quote: '根须缠得有点密' } as const;
  const unrelated = { ...own, id: 'wrong', senderId: 'b', timestamp: start + 1, content: '气吹确实能清理木屑。' };
  const peer = { ...unrelated, id: 'peer', timestamp: start + 2, content: '龟背竹根须缠密了，换水时可以修剪老根。' };
  const context = (other: Message) => interestContext(room, 'a', plan, [own, unrelated, other]);
  expect(context(peer)?.reply).toBe(peer.content);
  expect(context({ ...peer, metadata: { withdrawal: { withdrawn: true } } })?.reply).toBeUndefined();
  expect(context({ ...peer, timestamp: start + 1800001 })?.reply).toBeUndefined();
  expect(context({ ...peer, senderId: 'outsider' })?.reply).toBeUndefined();
});

it('keeps a third party’s exchange out of a personal reply and prefers a relevant direct response', async () => {
  const { interestContext } = await import('./personalActivity');
  const room = createTestChat({ memberIds: ['a','b','c'], scenarioState: { allowQuietPlans: 'follow' } });
  const own = { id: 'root', chatId: room.id, type: 'ai', senderId: 'a', timestamp: start,
    content: '龟背竹根须缠得有点密，过两天理一下。' } as Message;
  const plan = { id: 'p', messageId: own.id, reviewKind: 'interest', time: start, title: '理根', stage: 'planned',
    quote: '根须缠得有点密' } as const;
  const aside = { ...own, id: 'aside', senderId: 'c', timestamp: start + 1, content: '你那盆也根须缠得有点密？' };
  const direct = { ...own, id: 'answer', senderId: 'b', timestamp: start + 2,
    addressedTargetIds: ['a'], content: '龟背竹根须缠密了，换水时可以修剪老根。' };
  const select = (...rows: Message[]) => interestContext(room, 'a', plan, [own, ...rows])?.replyId;
  expect(select({ ...aside, primaryAddressedTargetId: 'b' })).toBeUndefined();
  expect(select({ ...aside, addressedTargetIds: ['b'] }, direct)).toBe(direct.id);
  expect(select(aside, direct)).toBe(direct.id);
  expect(select(aside, { ...direct, content: '晚上几点回家？' })).toBe(aside.id);
  expect(select(aside, { ...direct, isDeleted: true })).toBe(aside.id);
});

it('ignores a repeated lead-in when the remembered idea is later in the same sentence', async () => {
  const { interestContext } = await import('./personalActivity');
  const room = createTestChat({ memberIds: ['a', 'b'], scenarioState: { allowQuietPlans: true } });
  const own = { id: 'ride', chatId: room.id, senderId: 'a', type: 'ai', timestamp: start,
    content: '拍照的骑最后面，那正好，我骑车就爱听轮子压过落叶的声音，停下来还能录一段。' } as Message;
  const plan = { id: 'p', messageId: own.id, reviewKind: 'interest', time: start, title: '落叶', stage: 'planned',
    quote: '轮子压过落叶的声音' } as const;
  const echo = { ...own, id: 'echo', senderId: 'b', timestamp: start + 1, content: '拍照的骑最后面，那前面的人得有人负责喊停。' };
  const related = { ...echo, id: 'sound', timestamp: start + 2, content: '轮子压过落叶时听得见风声吗？' };
  expect(interestContext(room, 'a', plan, [own, echo])?.reply).toBeUndefined();
  expect(interestContext(room, 'a', plan, [own, echo, related])?.reply).toBe(related.content);
});

it('only schedules a still-current promise accepted in its author’s own public turn', async () => {
  const { rememberInterest, afterGroupSilence, quietPlan } = await import('./personalActivity');
  const { applyConversationUpdate } = await import('./conversationContinuity');
  const room = createTestChat({ memberIds: ['a','b'], isActive: true, lastMessageAt: start, scenarioState: { allowQuietPlans: true } });
  const item = { key: 'edit', kind: 'commitment' as const, status: 'established' as const, participantIds: ['a'],
    summary: '整理录音', evidenceText: '我明早整理录音。' };
  const source: Message = { id: 'source', chatId: room.id, senderId: 'a', senderName: '甲', timestamp: start, type: 'ai',
    isDeleted: false, emotion: 0, content: item.evidenceText, metadata: { conversationUpdate: { items: [item] } } };
  const apply = (change: Partial<typeof item> | { kind: 'decision' } | { status: 'open' | 'retracted' | 'resolved' }, id = source.id) => {
    room.worldState.conversationContinuity = applyConversationUpdate(room, {
      ...source, id, metadata: { conversationUpdate: { items: [{ ...item, ...change }] } },
    }, null).continuity;
  };
  const remember = (message = source) => rememberInterest(room, 'a', [message]);
  apply({ kind: 'decision' });
  expect(remember()).toBeUndefined();
  apply({ status: 'open' });
  expect(remember()).toBeUndefined();
  apply({ participantIds: ['a','b'] });
  expect(remember()).toBeUndefined();
  apply({ participantIds: ['b'] });
  expect(remember()).toBeUndefined();
  apply({});
  expect(remember({ ...source, id: 'different' })).toBeUndefined();
  expect(remember({ ...source, senderId: 'b' })).toBeUndefined();
  expect(remember({ ...source, content: '改主意了。' })).toBeUndefined();
  expect(remember({ ...source, metadata: { withdrawal: { withdrawn: true } } })).toBeUndefined();
  const reminder = rememberInterest(room, 'a', [source], '录音');
  expect(reminder?.runtimeEventsV2.upserts).toHaveLength(1);
  room.runtimeEventsV2 = reminder!.runtimeEventsV2.upserts;
  const stop = afterGroupSilence(room, start);
  const wake = stop.scenarioState!.quietPlanWake!;
  expect(wake.at).toBe(start + 22 * 3600000);
  wake.claimed = true;
  const pending = () => quietPlan({ ...room, ...stop }, 'a', wake.at, () => [source], wake);
  expect(pending()?.reviewKind).toBe('commitment');
  expect(quietPlan(room, 'a', start + 3 * day, () => [source])).toBeUndefined();
  for (const status of ['retracted', 'resolved'] as const) {
    apply({ status }, status);
    expect(pending()).toBeUndefined();
    expect(afterGroupSilence(room, start).scenarioState?.quietPlanWake).toBeFalsy();
  }
  apply({}, 'replaced');
  expect(pending()).toBeUndefined();
});

it('lets a witnessed reply invite a conversation without inferring willingness to join an activity', async () => {
  const { quietOpening, rememberInterest, afterGroupSilence, interestContext, quietPlan } = await import('./personalActivity');
  const room = createTestChat({ memberIds: ['a','b','c'], isActive: true, lastMessageAt: start + 1000,
    scenarioState: { allowQuietPlans: 'follow' } });
  const own: Message = { chatId: room.id, type: 'ai', emotion: 0, isDeleted: false, id: 'own',
    senderId: 'a', senderName: '阿远', timestamp: start, content: '你们这已经聊到砂纸目数了，我插一句：刻的时候旁边要是有点动静，那声音挺好听的。' };
  const peer: Message = { ...own, id: 'peer', senderId: 'b', senderName: '小汐', timestamp: start + 1000,
    content: '阿远这句我懂。刀一下一下走，旁边有点声音，反而像有人在陪着。' };
  const rows = [own, peer];
  room.runtimeEventsV2 = rememberInterest(room, 'a', rows, '声音')!.runtimeEventsV2.upserts;
  Object.assign(room, afterGroupSilence(room, start + 2000));
  const wake = room.scenarioState!.quietPlanWake!;
  room.scenarioState!.quietPlanWake = { ...wake, claimed: true, claimStage: 'opening' };
  const plan = quietPlan(room, 'a', wake.at, () => [own], wake);
  if (!plan || plan.stage === 'personal') throw Error('missing interest');
  expect(interestContext(room, 'a', plan, rows)?.replyId).toBe(peer.id);
  room.runtimeEventsV2!.push({ id: 'choice', conversationId: room.id, kind: 'artifact', createdAt: wake.at,
    actorIds: ['a'], evidenceMessageIds: [own.id, peer.id], visibility: 'role_private', summary: '私人选择',
    payload: { artifactType: 'life_step', planId: wake.planId, choice: 'plan', text: '我想整理秘密录音。', discuss: true } });
  const offer = (messages = rows, peers = ['a','b','c']) => quietOpening(room, wake, messages, new Set(peers), wake.at);
  const opening = offer();
  expect(opening?.peerId).toBe('b');
  expect(opening?.instruction).toContain('交流看法');
  expect(opening?.instruction).not.toContain('一起试试');
  expect(JSON.stringify(opening)).not.toContain('秘密录音');
  const verify = (ordinary: Message[], checked: Message[]) =>
    quietOpening(room, wake, ordinary, new Set(room.memberIds), wake.at, undefined, () => checked);
  expect(verify([own], rows)?.discussion?.comment).toBe(peer.content);
  expect(verify([own], [own, { ...peer, content: '我喜欢这个声音。' }])).toBeUndefined();
  expect(verify([own, { ...peer, id: 'stop', content: '别再聊这个了。' }], rows)).toBeUndefined();
  expect(verify(rows, [own])).toBeUndefined();
  const echo = { ...peer, content: '那声音挺好听的，我也觉得有人陪着。' };
  expect(offer([own, echo])?.discussion?.comment).toBe(echo.content);
  expect(offer([own, { ...echo, addressedTargetIds: ['c'] }])).toBeUndefined();
  expect(offer([own, { ...echo, id: 'other', senderId: 'c', timestamp: start - 1 }, echo])).toBeUndefined();
  expect(offer([own, { ...echo, content: '砂纸目数了，我倒想聊聊声音。' }])).toBeUndefined();
  expect(offer([own, { ...echo, content: '那声音挺好听的，但别再聊这个了。' }])).toBeUndefined();
  const remark = { ...peer, content: '旁边的声音倒像有人在陪着。' };
  expect(offer([own, remark])).toBeUndefined();
  const blocked: string[] = [];
  for (const sample of [[own, remark], [own], [peer], rows]) {
    quietOpening(room, wake, sample, new Set(sample === rows ? ['a'] : room.memberIds), wake.at, reason => blocked.push(reason));
  }
  expect(blocked).toEqual(['no_direct_reply', 'missing_reply', 'missing_original', 'peer_unavailable']);
  expect(offer([own, { ...remark, addressedTargetIds: ['a'] }])?.peerId).toBe('b');
  expect(offer([own, { ...peer, primaryAddressedTargetId: 'c' }])).toBeUndefined();
  expect(offer([own])).toBeUndefined();
  expect(offer(rows, ['a'])).toBeUndefined();
  expect(offer([own, { ...peer, id: 'replacement', senderId: 'c' }])).toBeUndefined();
  expect(offer([own, { ...peer, metadata: { visibility: 'role_private' } }])).toBeUndefined();
  expect(offer([own, { ...peer, isDeleted: true }])).toBeUndefined();
  expect(offer([...rows, { ...peer, id: 'no', content: '别再提这个了。' }])).toBeUndefined();
  room.scenarioState!.allowQuietPlans = true;
  expect(offer()).toBeUndefined();
});

it('recognizes a quoted response from group 414 without assuming its routing or invitation outcome', async () => {
  const { interestContext } = await import('./personalActivity');
  const room = createTestChat({ memberIds: ['a', 'b'], scenarioState: { allowQuietPlans: 'follow' } });
  const own = { id: 'own', chatId: room.id, senderId: 'a', type: 'ai', timestamp: start,
    content: '剪枝声、刻东西声，这安静里其实挺热闹的。我要是把麦架这儿，录下来能当白噪音卖。' } as Message;
  const peer = { ...own, id: 'peer', senderId: 'b', timestamp: start + 8000,
    content: '录下来能当白噪音卖，拍下来就只剩一张图。我还是想拍，光这玩意儿，得自己站那儿看才作数。' };
  const plan = { id: 'p', messageId: own.id, reviewKind: 'interest', time: start, title: '录音', stage: 'planned',
    quote: '白噪音' } as const;
  expect(interestContext(room, 'a', plan, [own, peer])).toMatchObject({ replyId: peer.id, quoted: true });
  expect(interestContext(room, 'a', plan, [own, { ...peer, content: '白噪音卖不了几个钱。' }])?.quoted).toBe(false);
});

it('nominates adjacent paraphrases for model verification without enforcing Chinese word order', async () => {
  const { quietOpening, rememberInterest, afterGroupSilence } = await import('./personalActivity');
  const room = createTestChat({ memberIds: ['a','b','c'], isActive: true, lastMessageAt: start + 1000,
    scenarioState: { allowQuietPlans: 'follow' } });
  const own: Message = { chatId: room.id, type: 'ai', emotion: 0, isDeleted: false, id: 'own',
    senderId: 'a', senderName: '阿远', timestamp: start,
    content: '我这儿刚录到楼下收废品的喇叭，一句“旧冰箱旧电视”循环了八遍，比什么白噪音都上头。' };
  const peer = { ...own, id: 'peer', senderId: 'b', senderName: '陶然', timestamp: start + 1000,
    content: '收废品喇叭循环八遍，这要是录下来当闹钟，估计没人敢赖床。' };
  room.runtimeEventsV2 = rememberInterest(room, 'a', [own, peer], '喇叭')!.runtimeEventsV2.upserts;
  Object.assign(room, afterGroupSilence(room, start + 2000));
  const wake = room.scenarioState!.quietPlanWake!;
  room.scenarioState!.quietPlanWake = { ...wake, claimed: true, claimStage: 'opening' };
  room.runtimeEventsV2!.push({ id: 'choice', conversationId: room.id, kind: 'artifact', createdAt: wake.at,
    actorIds: ['a'], evidenceMessageIds: [own.id, peer.id], visibility: 'role_private', summary: '私人选择',
    payload: { artifactType: 'life_step', planId: wake.planId, choice: 'plan', text: '我想整理声音。', discuss: true } });
  const offer = (reply: Message, ...extra: Message[]) =>
    quietOpening(room, wake, [reply, ...extra, own], new Set(room.memberIds), wake.at);
  expect(offer(peer)?.discussion?.comment).toBe(peer.content);
  const other = { ...own, senderId: 'c', id: 'other', timestamp: start - 1000 };
  expect(offer(peer, other)).toBeUndefined();
  expect(offer(peer, { ...other, timestamp: start + 500, content: '等等。' })).toBeUndefined();
  expect(offer(peer, { ...other, type: 'user', senderId: 'user', timestamp: start + 500, content: '等等。' })).toBeUndefined();
  const reordered = '换我得疯，循环八遍的收废品喇叭也太吵了。';
  expect(offer({ ...peer, content: reordered })?.discussion).toMatchObject({ comment: reordered, original: own.content });
  // Independent interest can still qualify for an ordinary invitation.
  const suggestion = offer({ ...peer, content: '喇叭收废品循环八遍，我有点好奇。' });
  expect(suggestion?.peerId).toBe('b');
  expect(suggestion?.discussion).toBeUndefined();
  expect(offer({ ...peer, addressedTargetIds: ['c'] })).toBeUndefined();
  // A different story about the same object can reach verification, not publication.
  // The unrelated restatement integration case exercises rejection before commit.
  const unrelated = '收废品喇叭突然坏了，我也不知道怎么办。';
  expect(offer({ ...peer, content: unrelated })?.discussion?.comment).toBe(unrelated);
  expect(offer({ ...peer, content: '喇叭循环播放，跟我昨天遇到的一样。' })).toBeUndefined();
});

it('binds only a unique visible inspiration and never uses it as an invitation', async () => {
  const { selectedInspiration, rememberInterest, afterGroupSilence, quietOpening } = await import('./personalActivity');
  const room = createTestChat({ isActive: true, lastMessageAt: start + 1000, memberIds: ['a', 'b', 'c'], scenarioState: { allowQuietPlans: 'follow' } });
  const peer = { id: 'peer', chatId: room.id, senderId: 'b', senderName: '小陶', type: 'ai', timestamp: start,
    content: '别离得太近，声音会炸。', addressedTargetIds: ['a'] } as Message;
  const own = { ...peer, id: 'own', timestamp: start + 1000, senderId: 'a', senderName: '阿远', content: '把手机架远一点。' };
  const select = (...rows: Message[]) => selectedInspiration(room, 'a', rows, '别离得太近');
  expect(select(peer, { ...peer, id: 'echo', senderId: 'c' })).toBeUndefined();
  expect(select({ ...peer, metadata: { memoryAudience: ['a','b'] } })).toBeUndefined();
  expect(select({ ...peer, senderId: 'a' })).toBeUndefined();
  expect(select({ ...peer, chatId: 'other' })).toBeUndefined();
  expect(select(peer, ...Array<Message>(8).fill(own))).toBeUndefined();
  const source = select(peer);
  const retain = (row: Message) => rememberInterest(room, 'a', [own], '手机架远一点', source, [row])!.runtimeEventsV2.upserts;
  expect(retain({ ...peer, content: '别离得太近，改主意了。' })[0].evidenceMessageIds).toEqual(['own']);
  expect(retain({ ...peer, isDeleted: true })[0].evidenceMessageIds).toEqual(['own']);
  const earlier = { ...own, id: 'earlier', timestamp: start - 1000, content: '想把手机架近一点。' };
  room.runtimeEventsV2 = rememberInterest(room, 'a', [earlier], '手机架近一点')!.runtimeEventsV2.upserts;
  room.runtimeEventsV2.push(...retain(peer));
  expect(room.runtimeEventsV2[1].evidenceMessageIds).toEqual(['own','peer']);
  Object.assign(room, afterGroupSilence(room, start + 2000, () => [earlier, peer, own]));
  const wake = room.scenarioState!.quietPlanWake!;
  expect(wake.planId).toBe('interest-own');
  expect(wake.remaining).toBeUndefined();
  room.scenarioState!.quietPlanWake = { ...wake, claimed: true, claimStage: 'opening' };
  room.runtimeEventsV2.push({ id: 'choice', conversationId: room.id, kind: 'artifact', createdAt: wake.at,
    actorIds: ['a'], evidenceMessageIds: [own.id, peer.id], visibility: 'role_private', summary: '私人选择',
    payload: { artifactType: 'life_step', planId: wake.planId, choice: 'plan', text: '我想试试距离。', discuss: true } });
  expect(quietOpening(room, wake, [peer, own], new Set(room.memberIds), wake.at)).toBeUndefined();
});

it('only carries untouched appointments across the publisher’s exact branch extension', async () => {
  const { afterQuietExchange, currentQuietWake } = await import('./quietReviewSchedule');
  const { buildBranchStateWithHead } = await import('./messageBranching');
  const wake = { actorId: 'a', planId: 'p', at: start, sourceAt: start - day, branchHead: 'old' };
  const other = { ...wake, actorId: 'b', planId: 'later', notBefore: start + day };
  const before = createTestChat({ id: 'group', isActive: false, memberIds: ['a','b'], lastMessageAt: wake.sourceAt,
    messageBranchState: buildBranchStateWithHead(undefined, 'old'),
    scenarioState: { allowQuietPlans: 'follow', quietPlanWake: { ...wake, claimed: true, claimStage: 'opening', remaining: [other] } } });
  const sent = { chatId: before.id, type: 'ai', senderId: 'a', timestamp: start,
    metadata: { proactiveOpening: true, branching: { parentNodeId: 'old', nodeId: 'new' } } } as Message;
  const room = { ...before, lastMessageAt: start, messageBranchState: buildBranchStateWithHead(before.messageBranchState, 'new') };
  const patch = afterQuietExchange(before, room, wake, [sent]);
  expect(currentQuietWake({ ...room, ...patch })).toMatchObject({ actorId: 'b', notBefore: start + day, branchHead: 'new' });
  for (const change of [{ isActive: true }, { memberIds: ['a'] }, { lastMessageAt: start + 1 },
    { messageBranchState: buildBranchStateWithHead(room.messageBranchState, 'other') },
    { scenarioState: { ...room.scenarioState, quietPlanWake: null } },
    { scenarioState: { ...room.scenarioState, quietPlanWake: { ...before.scenarioState!.quietPlanWake!, remaining: [] } } }]) {
    expect(afterQuietExchange(before, { ...room, ...change }, wake, [sent])).toBeNull();
  }
  const interrupted = { ...sent, metadata: { proactiveOpening: true, branching: { parentNodeId: 'user-interjection', nodeId: 'new' } } };
  expect(afterQuietExchange(before, room, wake, [interrupted])).toBeNull();
});

it('retains a unique earlier occurrence of a chosen line without inventing an endorsement (428)', async () => {
  const { rememberInterest, interestContext } = await import('./personalActivity');
  const room = createTestChat({ memberIds: ['a','b','c'], isActive: true, scenarioState: { allowQuietPlans: 'follow' } });
  const quote = '手指比眼睛先知道';
  const peer = { id: 'peer', chatId: room.id, senderId: 'b', type: 'ai', timestamp: start,
    content: '下刀前摸一遍。哪段硬、哪段软，手指比眼睛先知道。' } as Message;
  const own = { ...peer, id: 'own', senderId: 'a', timestamp: start + 1, content: '手指比眼睛先知道，这句我记下了。' };
  const retain = (before: Message[], excerpt = quote) => rememberInterest(room, 'a', [own], excerpt,
    undefined, [...before, own])!.runtimeEventsV2.upserts[0];
  const event = retain([peer]);
  expect(event.evidenceMessageIds).toEqual(['own', 'peer']);
  expect(event.payload).not.toHaveProperty('inspirationDigest');
  expect(JSON.stringify(event)).not.toContain('下刀前');
  for (const prior of [[peer, { ...peer, id: 'same', senderId: 'c' }], [{ ...peer, isDeleted: true }],
    [{ ...peer, metadata: { memoryAudience: ['b'] } }], [{ ...peer, timestamp: start - 31 * 60000 }],
    [{ ...peer, content: '别说手指比眼睛先知道。' }]]) {
    expect(retain(prior).evidenceMessageIds).toEqual(['own']);
  }
  expect(retain([peer], '手指比眼睛').evidenceMessageIds).toEqual(['own']);
  room.runtimeEventsV2 = [event];
  const step = { id: event.id, messageId: own.id, quote, stage: 'planned', reviewKind: 'interest', time: own.timestamp, title: quote } as const;
  const read = (...others: Message[]) => interestContext(room, 'a', step, [own, ...others]);
  expect(read(peer)).toMatchObject({ preceding: true, earlierQuote: true, replyId: peer.id, sender: 'b', reply: quote });
  expect(read({ ...peer, content: '改了。' + peer.content })?.replyId).toBeUndefined();
  expect(read({ ...peer, isDeleted: true })?.replyId).toBeUndefined();
  const later = { ...peer, id: 'later', senderId: 'c', timestamp: start + 2, addressedTargetIds: ['a'] };
  expect(read(peer, later)?.replyId).toBe(later.id);
});

it('keeps the chosen topic and date together without booking a second private task', async () => {
  const { afterGroupSilence, rememberInterest, quietPlan } = await import('./personalActivity');
  const room = createTestChat({ isActive: true, lastMessageAt: start, memberIds: ['a','b'], scenarioState: { allowQuietPlans: 'follow' } });
  const own = { id: 'mine', type: 'ai', chatId: room.id, senderId: 'a', timestamp: start, content: '想再听听雨声。' } as Message;
  room.runtimeEventsV2 = rememberInterest(room, 'a', [own], '雨声', undefined, [own], 5)!.runtimeEventsV2.upserts;
  Object.assign(room, afterGroupSilence(room, start + 1000));
  const wake = room.scenarioState!.quietPlanWake!;
  expect(wake.at).toBe(start + 5 * day);
  expect(wake.remaining).toBeUndefined();
  room.scenarioState!.quietPlanWake = { ...wake, claimed: true, claimStage: 'private' };
  expect(quietPlan(room, 'a', wake.at - 1, () => [own], wake)).toBeUndefined();
  expect(quietPlan(room, 'a', wake.at, () => [own], wake)).toMatchObject({ quote: '雨声', reviewKind: 'interest' });
});

it('offers an optional personal topic only from the speaker’s still-public activity in an active AI group', async () => {
  const events = example().chat.runtimeEventsV2!;
  const chat = createTestChat({ type: 'group', memberIds: ['a', 'b', 'c'], isActive: true,
    lastMessageAt: start + 2 * day, runtimeEventsV2: events.slice(0, 2) });
  const { peerActivityCue, voluntaryGroupCue } = await import('./factualMemory');
  const { useMessageStore } = await import('../stores/useMessageStore');
  const previous = useMessageStore.getState();
  const turn = { content: '街口的路灯修好了。', type: 'ai', chatId: chat.id, senderId: 'b',
    timestamp: start + 3 * day, metadata: { memoryAudience: ['user', ...chat.memberIds] } } as Message;
  const rows = chat.runtimeEventsV2!.map(event => ({
    ...turn, id: event.evidenceMessageIds?.[0], senderId: 'a', timestamp: event.createdAt,
    content: (event.payload as { evidenceText: string }).evidenceText,
  } as Message));
  const cue = (actor = 'a', message = turn) => peerActivityCue(chat, actor, message, [], ['路灯']);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(turn.timestamp);
  try {
    useMessageStore.setState({ messages: rows });
    expect(await cue()).toContain('薄荷');
    expect(await voluntaryGroupCue(chat, 'a', new Set(['b']))).toContain('薄荷');
    expect(await cue('c')).toBe('');
    expect(await cue('a', { ...turn, addressedTargetIds: ['c'] })).toBe('');
    expect(await cue('a', { ...turn, replyDebtTargetIds: [], primaryReplyDebtTargetId: 'a' })).toBe('');
    chat.isActive = false;
    expect(await cue()).toBe('');
    chat.isActive = true;
    chat.memberIds = [...chat.memberIds, 'user'];
    expect(await cue()).toBe('');
    chat.memberIds = ['a', 'b', 'c'];
    useMessageStore.setState({ messages: rows.map(row => ({ ...row, metadata: { memoryAudience: ['a', 'b'] } })) });
    expect(await cue()).toBe('');
    useMessageStore.setState({ messages: rows.map(row => ({ ...row, metadata: { ...row.metadata,
      withdrawal: { withdrawn: true, withdrawnAt: turn.timestamp } } })) });
    expect(await cue()).toBe('');
    useMessageStore.setState({ messages: rows.map(row => ({ ...row, isDeleted: true })) });
    expect(await cue()).toBe('');
    useMessageStore.setState({ messages: rows });
    chat.runtimeEventsV2 = events;
    expect(await cue('a', { ...turn, timestamp: start + 6 * day })).toBe('');
  } finally {
    clock.mockRestore();
    useMessageStore.setState(previous, true);
  }
});

it('retains the latest explicit choice on a plan without inventing work or reviving a withdrawn choice', async () => {
  const { ownTopicCue } = await import('./personalActivity');
  const actor = createTestCharacter({ id: 'a' });
  const chat = createTestChat({ type: 'group', memberIds: ['a', 'b'], isActive: true, runtimeEventsV2: [] });
  const rows = ['我想拼个旧街角。', '行，那就巷口。'].map((content, i) => ({
    id: 'decision-' + i, type: 'ai', chatId: chat.id, senderId: actor.id, timestamp: start + i, content,
  } as Message));
  for (const [i, row] of rows.entries()) {
    const change = applyPresenceUpdateToTransition({ chat, now: row.timestamp, characters: [actor],
      transition: { chatPatch: {}, characterPatches: [], runtimeEvents: [] },
      message: { ...row, metadata: { activityUpdate: {
        calendarItemId: i ? 'actor-activity-decision-0' : undefined, title: '拼旧街角', kind: 'activity',
        status: 'planned', evidenceText: row.content,
      } } },
    });
    Object.assign(chat, change.chatPatch);
  }
  const cue = ownTopicCue(chat, actor.id, rows, start + 2);
  expect(cue).toContain('打算做');
  expect(cue).toContain(rows[1].content);
  expect(cue).not.toContain(rows[0].content);
  expect(ownTopicCue(chat, actor.id, rows.slice(0, 1), start + 2)).toBe('');
});
