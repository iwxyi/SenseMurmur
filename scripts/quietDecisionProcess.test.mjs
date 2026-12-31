import { openTrialLedger } from './societyBudget.mjs';
import { expect, it, vi } from 'vitest';
import { createTestCharacter, createTestChat } from '../src/test/fixtures';
import { bindContribution, projectGroupTexts, textContinuation } from '../src/services/groupText';
import { afterGroupSilence, diaryActivities, rememberInterest, requestPersonalTime } from '../src/services/personalActivity';
import { compareQuietDecision, decisionSnapshot, computeInProcess } from './quietDecisionProcess.mjs';

function setup() {
  const start = new Date(2026, 10, 13, 12).getTime();
  const actor = createTestCharacter({ id: 'actor-a', name: '甲', background: '喜欢试印' });
  actor.coreProfile = { valuePriority: ['耐心', '细致'], values: ['未选中的价值'] };
  actor.personality.extroversion = 21;
  actor.emotionalState = { excitement: 72 };
  actor.personalityDrift = { creativity: 8 };
  actor.relationships = [{ characterId: 'actor-b', warmth: 46, competence: 30, trust: 52, threat: 2, note: '私密关系原因' }];
  const peer = createTestCharacter({ id: 'actor-b', name: '乙', background: '私密人物经历' });
  const room = createTestChat({ id: 'trial', isActive: true, lastMessageAt: start + 9, memberIds: [actor.id, peer.id],
    scenarioState: { allowQuietPlans: 'follow' } });
  const rows = ['棉纸在印泥上很容易皱。','棉纸先压平再试。','其他谈话','棉纸的隐藏回复'].map((content, i) => ({
    id: 'message-' + i, chatId: room.id, type: 'ai', senderId: i ? peer.id : actor.id, timestamp: start + i,
    content, metadata: i === 3 ? { visibility: 'role_private' } : { trace: '私密运行记录' },
  }));
  room.runtimeEventsV2 = [...rememberInterest(room, actor.id, rows, '棉纸').runtimeEventsV2.upserts,
    { id: 'peer-draft', conversationId: room.id, actorIds: [peer.id], visibility: 'role_private', kind: 'artifact',
      createdAt: start, payload: { artifactType: 'life_step', choice: 'draft', text: '私密同伴草稿' } }];
  Object.assign(room, requestPersonalTime(room, peer.id, 5, start, 'peer-booking'));
  Object.assign(room, afterGroupSilence(room, start + 10));
  const now = room.scenarioState.quietPlanWake.at;
  let latest = room;
  const ops = {
    now: () => now, isCurrentSource: () => true,
    getChats: () => [latest], getCharacters: () => [actor, peer],
    loadCharacter: async id => id === actor.id ? actor : null, diariesEnabled: c => c.id === actor.id,
    createEventId: () => 'result-id', read: (_, id, before, peers) => rows.filter(r => r.timestamp < before && (peers || r.senderId === id)),
    applyChatRuntimePatch: async (id, build) => {
      expect(id).toBe(room.id);
      const patch = build(latest);
      if (!patch) return false;
      latest = { ...latest, ...patch };
      return true;
    },
  };
  return { room, actor, rows, ops, latest: () => latest };
}

it('excludes other queue members, unrelated messages and relationship notes before crossing the process boundary', () => {
  const { room, actor, ops } = setup();
  const wake = room.scenarioState.quietPlanWake;
  expect(wake.remaining[0].planId).toBe('peer-booking');
  Object.assign(wake, { claimed: true, claimStage: 'private' });
  actor.emotionalState.note = actor.personalityDrift.reason = '私密变化原因';
  const input = decisionSnapshot(room, actor, ops, ops.now());
  expect(JSON.stringify(input)).not.toMatch(/私密|隐藏回复|其他谈话|peer-booking|未选中的价值/);
  const { prompt } = computeInProcess(input);
  const data = JSON.parse(prompt.messages[0].content);
  expect(data).toMatchObject({ reply: '棉纸先压平再试。', values: ['耐心','细致'] });
  expect(data.mood).toBeTruthy();
  expect(data.traits).toContain('外向性 21');
  expect(data.drift).toContain('+8');
  expect(data.myViewOfReplyAuthor.join('')).toContain('信任 52');
  expect(data.time).toBe(new Date(input.now).toLocaleString('zh-CN'));
  expect(JSON.stringify(prompt)).not.toMatch(/actor-|message-|私密|peer-booking/);
  ops.getChats = () => [room, { id: 'other', memberIds: [actor.id],
    runtimeEventsV2: [{ kind: 'artifact', actorIds: [actor.id], createdAt: ops.now(), payload: { artifactType: 'life_step' } }] }];
  expect(decisionSnapshot(room, actor, ops, ops.now())).toBeUndefined();
}, 15000);

it('only brings the matching personal goal back into its own follow-up', async () => {
  const { room, actor, ops, latest } = setup();
  const start = room.lastMessageAt;
  room.isActive = true;
  room.scenarioState = { allowQuietPlans: 'follow' };
  Object.assign(room, requestPersonalTime(room, actor.id, 2, start, 'mine'));
  Object.assign(room, afterGroupSilence(room, start));
  const now = () => latest().scenarioState.quietPlanWake.at;
  const text = '我想写一份木刻构图笔记。';
  await compareQuietDecision(room, { ...ops, now, infer: async () =>
    JSON.stringify({ choice: 'plan', text, returnInDays: 2 }) }, new AbortController().signal);
  const snapshot = structuredClone(latest());
  const wake = snapshot.scenarioState.quietPlanWake;
  expect(wake.followUpId).toBe('result-id');
  Object.assign(wake, { claimed: true, claimStage: 'private' });
  const parent = snapshot.runtimeEventsV2.find(e => e.id === wake.followUpId);
  const input = decisionSnapshot(snapshot, actor, ops, now());
  const { prompt } = computeInProcess(input);
  expect(JSON.parse(prompt.messages[0].content).previousPlan).toBe(text);
  expect(JSON.stringify(prompt)).not.toMatch(/棉纸|私密同伴|peer-booking/);
  const original = parent.payload;
  for (const change of [{ branchName: 'fork' }, { requestedAt: start - 1 }, { followUpId: 'earlier' }]) {
    parent.payload = { ...original, ...change };
    expect(decisionSnapshot(snapshot, actor, ops, now())).toBeUndefined();
  }
}, 15000);

it('takes a coauthor’s addition through private review and a later draft without copying the discussion', async () => {
  const { room, actor, rows, ops, latest } = setup();
  const title = '晚风';
  const addition = '街灯亮得比昨天早。';
  rows[1].content = '不随稿件传入的旁白。' + addition;
  for (const [i, evidenceText] of ['棉纸在印泥上很容易皱。', addition].entries()) {
    rows[i].metadata = { memoryAudience: ['user', ...room.memberIds], groupText: bindContribution({
      title, baseVersion: i, evidenceText }, projectGroupTexts(room, rows.slice(0, i))) };
  }
  ops.readContinuation = (chat, who, source) => textContinuation(projectGroupTexts(chat, rows), who, source);
  const snapshot = structuredClone(room);
  Object.assign(snapshot.scenarioState.quietPlanWake, { claimed: true, claimStage: 'private' });
  const input = decisionSnapshot(snapshot, actor, ops, ops.now());
  expect(input.rows.map(row => row.content)).toEqual(['棉纸']);
  expect(JSON.stringify(input)).not.toMatch(/印泥|旁白|隐藏回复|私密|其他谈话/);
  const open = vi.fn();
  for (const id of ['decision','draft']) {
    const current = latest();
    const infer = vi.fn(async (_, request) => {
      const data = JSON.parse(request.messages[0].content);
      expect(data.continuation).toEqual({ title, revision: 2, addition });
      expect(data.reply).toBeUndefined();
      expect(JSON.stringify(data)).not.toMatch(/message-|actor-|digest|旁白|隐藏回复|私密/);
      if (id === 'decision') return JSON.stringify({ choice: 'plan', text: '我想试写暮色。', discuss: true, returnInDays: 2 });
      expect(data.previousPlan).toBe('我想试写暮色。');
      return JSON.stringify({ choice: 'draft', text: '天色落进了砚台。' });
    });
    await compareQuietDecision(current, { ...ops, infer, createEventId: () => id,
      now: () => current.scenarioState.quietPlanWake.at }, new AbortController().signal, open);
    expect(infer).toHaveBeenCalledOnce();
    const event = latest().runtimeEventsV2.find(e => e.id === id);
    expect(event).toMatchObject({ actorIds: [actor.id], visibility: 'role_private', evidenceMessageIds: ['message-0','message-1'],
      payload: { choice: id === 'decision' ? 'plan' : 'draft', discuss: false, continuationDigest: expect.any(String) } });
    expect(JSON.stringify(event)).not.toContain(addition);
  }
  expect(open).not.toHaveBeenCalled();
  expect(projectGroupTexts(room, rows)[0].versions).toHaveLength(2);
}, 30000);

it.each(['plan', 'withdraw', 'different mood', 'different personality', 'revoke', 'narrow', 'different phase'])('compares both executions before committing a decision (%s)', async mode => {
  const { room, actor, rows, ops, latest } = setup();
  const infer = vi.fn(async () => {
    if (mode === 'withdraw') rows[1].isDeleted = true;
    if (mode === 'different mood') actor.emotionalState = { irritation: 90 };
    if (mode === 'different personality') actor.personality.extroversion = 92;
    if (mode === 'narrow') latest().scenarioState.allowQuietPlans = 'each';
    if (mode === 'revoke') latest().scenarioState.allowQuietPlans = false;
    if (mode === 'different phase') latest().scenarioState.quietPlanWake.claimStage = 'opening';
    return JSON.stringify({ choice: 'plan', text: '我想先压平纸角。', returnInDays: 2 });
  });
  await compareQuietDecision(room, { ...ops, infer }, new AbortController().signal);
  expect(infer).toHaveBeenCalledOnce();
  const result = latest().runtimeEventsV2.find(e => e.id === 'result-id');
  if (mode !== 'plan') {
    expect(result).toBeUndefined();
    if (mode === 'narrow') expect(latest().scenarioState.quietPlanWake.actorId).toBe(actor.id);
    if (mode === 'different phase') expect(latest().scenarioState.quietPlanWake.claimStage).toBe('opening');
    return;
  }
  expect(result).toMatchObject({ actorIds: [actor.id], visibility: 'role_private',
    evidenceMessageIds: ['message-0','message-1'], payload: { choice: 'plan' } });
  expect(latest().scenarioState.quietPlanWake.followUpId).toBe('result-id');
  expect(latest().scenarioState.quietPlanWake.remaining[0].planId).toBe('peer-booking');
}, 20000);

it('checks the permission again after loading the actor and before claiming', async () => {
  const { room, actor, ops, latest } = setup();
  const infer = vi.fn();
  const loadCharacter = async () => {
    latest().scenarioState.allowQuietPlans = 'each';
    return actor;
  };
  expect(await compareQuietDecision(room, { ...ops, infer, loadCharacter }, new AbortController().signal)).toBe(0);
  expect(infer).not.toHaveBeenCalled();
  expect(latest().scenarioState.quietPlanWake.claimed).toBeFalsy();
});

it('refuses inference if the visible reply changed before the worker read it', async () => {
  const { room, ops, latest } = setup();
  const infer = vi.fn();
  let seen = false;
  const read = (source, id, before, peers) => {
    const rows = ops.read(source, id, before, peers);
    if (!peers) return rows;
    if (seen) return rows.map(row => row.id === 'message-1' ? { ...row, content: '棉纸要先晾干。' } : row);
    seen = true;
    return rows;
  };
  await expect(compareQuietDecision(room, { ...ops, infer, read }, new AbortController().signal))
    .rejects.toThrow('独处决策输入不一致');
  expect(infer).not.toHaveBeenCalled();
  expect(latest().scenarioState.quietPlanWake).toMatchObject({ actorId: 'actor-a', claimed: true, claimStage: 'private' });
}, 15000);

it.each(['success','cancelled','in flight','aborted','no receipt'])('gates the independent prompt and result on one authorized charge (%s)', async mode => {
  const { room, ops, latest } = setup();
  const ledger = openTrialLedger(':memory:');
  const controller = new AbortController();
  const authorizeDecision = (id, wake) => {
    const permit = ledger.authorizeDecision('synthetic', id, wake);
    if (mode === 'cancelled') permit.revoke();
    return permit;
  };
  const infer = vi.fn(async (_, request, permit) => {
    expect(request.signal.aborted).toBe(false);
    const id = permit.reserve();
    if (mode === 'in flight') permit.revoke();
    if (mode === 'aborted') {
      controller.abort();
      expect(permit.active()).toBe(false);
    }
    if (mode !== 'no receipt') ledger.settle(id, { prompt_tokens: 100, completion_tokens: 2 }, 'deepseek-flash');
    return JSON.stringify({ choice: 'plan', text: '我想压平纸角。' });
  });
  try {
    const run = compareQuietDecision(room, { ...ops, authorizeDecision, infer }, controller.signal);
    if (mode === 'no receipt') await expect(run).rejects.toThrow('费用回执');
    else await run;
    expect(infer).toHaveBeenCalledTimes(mode === 'cancelled' ? 0 : 1);
    expect(ledger.total()).toBe(mode === 'cancelled' ? 0 : mode === 'no receipt' ? 2_106_752 : 216);
    expect(latest().runtimeEventsV2.some(e => e.id === 'result-id')).toBe(mode === 'success');
    if (mode !== 'success') expect(latest().scenarioState.quietPlanWake.actorId).toBe('actor-a');
  } finally { ledger.close(); }
}, 15000);

it('reports an unavailable action without copying the rejected text into the event or audit', async () => {
  const { room, ops, latest } = setup();
  const onChoiceRejected = vi.fn();
  const infer = async () => JSON.stringify({ choice: 'action', text: '我刚写了未公开的内容。' });
  await compareQuietDecision(room, { ...ops, infer, onChoiceRejected }, new AbortController().signal);
  expect(onChoiceRejected.mock.calls).toEqual([['action_not_allowed']]);
  const event = latest().runtimeEventsV2.find(e => e.id === 'result-id');
  expect(event.payload).toMatchObject({ choice: 'rejected', text: '' });
  expect(JSON.stringify(event)).not.toMatch(/未公开|action_not_allowed/);
}, 15000);

it('retains a short subject only when the peer explicitly replies to the person who remembered it', async () => {
  const { room, actor, rows, ops, latest } = setup();
  const own = rows[0], peer = rows[1];
  own.content = '摸鱼中。刚把一段街边录音剪到一半，隔壁装修的电钻声居然还挺有节奏。';
  room.runtimeEventsV2[0].payload.excerpt = '电钻声居然还挺有节奏';
  peer.content = '电钻当鼓点，这剪辑思路有点东西。';
  const snapshot = () => {
    const claimed = structuredClone(room);
    Object.assign(claimed.scenarioState.quietPlanWake, { claimed: true, claimStage: 'private' });
    return decisionSnapshot(claimed, actor, ops, ops.now());
  };
  expect(snapshot().rows).toHaveLength(1);
  peer.addressedTargetIds = ['another'];
  expect(snapshot().rows).toHaveLength(1);
  peer.addressedTargetIds = [actor.id, 'another'];
  expect(snapshot().rows).toHaveLength(1);
  peer.addressedTargetIds = [actor.id];
  expect(snapshot().rows.map(row => row.content)).toEqual([own.content, peer.content]);
  const text = '我想把这段录音剪成一小节鼓点。';
  const infer = vi.fn(async (_, prompt) => {
    expect(JSON.parse(prompt.messages[0].content).reply).toBe(peer.content);
    expect(JSON.stringify(prompt.messages)).not.toMatch(/actor-|message-|私密/);
    return JSON.stringify({ choice: 'plan', text });
  });
  await compareQuietDecision(room, { ...ops, infer }, new AbortController().signal);
  expect(infer).toHaveBeenCalledOnce();
  expect(latest().runtimeEventsV2.find(e => e.id === 'result-id')).toMatchObject({
    evidenceMessageIds: [own.id, peer.id], visibility: 'role_private', payload: { choice: 'plan' } });
  const diary = () => diaryActivities([latest()], actor.id, ops.now() + 1, ops.read).map(item => item.text);
  expect(diary()).toContain(text);
  peer.addressedTargetIds = ['another'];
  expect(diary()).not.toContain(text);
  peer.addressedTargetIds = [actor.id];
  for (const unrelated of ['摸鱼就是舒服。', '晚上几点回家？']) {
    peer.content = unrelated;
    expect(snapshot().rows).toHaveLength(1);
  }
  room.runtimeEventsV2[0].payload.excerpt = '今天想试点新东西';
  own.content = '今天想试点新东西。';
  peer.content = '今天下午有雨吗？';
  expect(snapshot().rows).toHaveLength(1);
}, 15000);

it('keeps a compressed direct echo ahead of a later general quote across a cold decision', async () => {
  const { room, actor, rows, ops, latest } = setup();
  const [own, peer, later] = rows;
  own.content = '你们聊面包，我脑子里已经开始放烤面包机弹起来那声了。';
  room.runtimeEventsV2[0].payload.excerpt = '烤面包机弹起来那声';
  peer.content = '阿远这一说，我脑子里那声也响了。';
  later.content = '烤面包机弹起来那声是挺上头的。';
  const selected = () => {
    const claimed = structuredClone(room);
    Object.assign(claimed.scenarioState.quietPlanWake, { claimed: true, claimStage: 'private' });
    return decisionSnapshot(claimed, actor, ops, ops.now()).rows[1]?.id;
  };
  for (const targets of [[], ['another'], [actor.id, 'another']]) {
    peer.addressedTargetIds = targets;
    expect(selected()).toBe(later.id);
  }
  peer.addressedTargetIds = [actor.id];
  const echo = peer.content;
  for (const aside of ['阿远，我脑子里全是晚餐。', '阿远，晚上几点回家？', '你们聊面包那声太响。']) {
    peer.content = aside;
    expect(selected()).toBe(later.id);
  }
  peer.content = echo;
  expect(selected()).toBe(peer.id);
  const infer = vi.fn(async (_, prompt) => {
    expect(JSON.parse(prompt.messages[0].content).reply).toBe(echo);
    return JSON.stringify({ choice: 'plan', text: '我想录一段烤面包机的声音。' });
  });
  await compareQuietDecision(room, { ...ops, infer }, new AbortController().signal);
  expect(infer).toHaveBeenCalledOnce();
  expect(latest().runtimeEventsV2.find(e => e.id === 'result-id')?.evidenceMessageIds).toEqual([own.id, peer.id]);
});
