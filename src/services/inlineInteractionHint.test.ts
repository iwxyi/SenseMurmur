import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AICharacter } from '../types/character';
import type { GroupChat } from '../types/chat';
import { createTestChat, createTestCharacter } from '../test/fixtures';
import { normalizeInteractionHintCollection } from '../types/runtimeEvent';
import type { RuntimeEventV2 } from '../types/runtimeEvent';
import { buildInlineInteractionSections, buildInlineInteractionContract, buildMemberReference, hasInvalidConversationMemberReferences, hasInvalidStateEvidence, invalidStateEvidenceField, parseInlineInteractionEnvelope, resolveConversationMemberReferences } from './inlineInteractionHint';
import { avatarCallBackgroundKey, readAvatarCallPerformance } from './avatarCall';

describe('envelope rejection diagnostics', () => {
  it('keeps optional call performance outside spoken text and only accepts a numbered asset', () => {
    const envelope = parseInlineInteractionEnvelope(JSON.stringify({
      messages: [{ content: '你来啦。' }],
      avatarPerformance: { action: '翻开橱柜旁的食谱', actionRequiresScene: true, voiceStyle: '压低声音', scene: '有白色橱柜的厨房', asset: 2, url: 'https://example.test/background' },
    }));
    expect(envelope?.content).toBe('你来啦。');
    expect(readAvatarCallPerformance(envelope?.avatarPerformance)).toEqual({
      action: '翻开橱柜旁的食谱', actionRequiresScene: true, voiceStyle: '压低声音', scene: '有白色橱柜的厨房', asset: 2,
    });
    expect(readAvatarCallPerformance({ action: [], asset: -1 }).asset).toBeUndefined();
    expect(readAvatarCallPerformance({ actionRequiresScene: 'true' }).actionRequiresScene).toBeUndefined();
    const plan = readAvatarCallPerformance(envelope?.avatarPerformance);
    expect(avatarCallBackgroundKey(plan, [{ url: 'fixture-kitchen-a' }, { url: 'fixture-kitchen-b' }])).toBe('fixture-kitchen-b');
    expect(avatarCallBackgroundKey(plan, [])).toBe('有白色橱柜的厨房');
    const object = readAvatarCallPerformance({ asset: 1, referenceKind: 'object', scene: '不应当作背景' });
    expect(avatarCallBackgroundKey(object, [{ url: 'fixture-prop' }])).toBe('object:fixture-prop');
    expect(avatarCallBackgroundKey(object, [])).toBeUndefined();
    const appearance = readAvatarCallPerformance({ asset: 1, referenceKind: 'appearance' });
    expect(avatarCallBackgroundKey(appearance, [{ url: 'conversation-image' }])).toBeUndefined();
    expect(avatarCallBackgroundKey(appearance, [{ url: 'role-image', appearanceAssetId: 'role-image-id' }])).toBe('appearance:role-image-id');
    expect(readAvatarCallPerformance({ asset: 1, referenceKind: 'appearance', transition: 2 }).transition).toBe(2);
    expect(readAvatarCallPerformance({ asset: 1, referenceKind: 'garment', transition: 2 }).transition).toBeUndefined();
    expect(avatarCallBackgroundKey({ asset: 1 }, [{ url: 'clip', transitionAssetId: 'media-id' }])).toBeUndefined();
    expect(readAvatarCallPerformance({ asset: 1, referenceKind: 'voice' }).referenceKind).toBeUndefined();
    const speaker = { id: 'speaker', name: '角色' } as AICharacter;
    const options = { chat: createTestChat({ type: 'direct', memberIds: [speaker.id] }), speaker, characters: [speaker], recentMessages: [] };
    const ordinaryContract = buildInlineInteractionContract(options);
    expect(ordinaryContract).not.toContain('reactionOnly');
    expect(ordinaryContract).not.toContain('avatarPerformance');
    expect(ordinaryContract).not.toContain('角色此刻愿意分享的部分');
    const voiceContract = buildInlineInteractionContract({ ...options, avatarCall: 'voice' });
    expect(voiceContract).toContain('"reactionOnly":false');
    expect(voiceContract).toContain('只看整段台词判断 reactionOnly');
    const withMedia = buildInlineInteractionContract({ ...options, avatarCall: 'voice',
      mediaCapabilities: { image: true, audio: true, sticker: true } });
    expect(withMedia).not.toContain('mediaDecision');
    expect(withMedia).not.toContain('replyDebtTargets');
    expect(withMedia).toContain('activityUpdate');
    expect(voiceContract).toContain('"avatarPerformance":{"voiceStyle":null,"voiceDelivery":null}');
    expect(voiceContract).toContain('角色此刻愿意分享的部分');
    expect(voiceContract).not.toContain('actionRequiresScene');
    expect(voiceContract).not.toContain('visualEffect');
    const callContract = buildInlineInteractionContract({ ...options, avatarCall: true });
    expect(callContract).toContain('reactionOnly:true');
    expect(callContract).toContain('不看对方的意图或另填的表情动作');
    expect(callContract).toContain('"avatarPerformance":{"voiceStyle":null,"voiceDelivery":null,"action":null,"actionScope":null}');
    expect(callContract).toContain('选填 action');
    expect(callContract).toContain('；起声：轻笑');
    expect(callContract).toContain('garment');
    expect(callContract).not.toContain('When speaking, put a short Chinese tone');
    expect(callContract).not.toContain('"actionTiming":null');
    expect(callContract).toContain('"actionTiming":"listening"');
    expect(callContract).toContain('按取景选择可见部位');
    expect(callContract).toContain('actionSeconds 可填');
    expect(callContract).not.toContain('保持取景和原有坐站姿态');
    expect(voiceContract).not.toContain('actionSeconds');
    expect(callContract).not.toContain('只写一次符合心情的短暂眼神');
    expect(voiceContract).toContain('不念动作说明');
    expect(callContract).toContain('起声标记只允许');
    expect(voiceContract).not.toContain('actionTiming');
    expect(ordinaryContract).not.toContain('actionTiming');
    expect(callContract).toContain('角色此刻愿意分享的部分');
    expect(callContract).toContain('最关键的可见变化放在开头');
    expect(callContract).toContain('掩饰或混合感受');
    expect(callContract).toContain('说话时留出口型');
    expect(callContract).toContain('停在新的神态留到下轮');
    expect(callContract).toContain('外在态度和泄露的真心可以不同');
    expect(callContract).not.toContain('无需为说话预留口型');
    expect(callContract).toContain('不要只换措辞重演');
    expect(voiceContract).not.toContain('实际画风');
    expect(voiceContract).not.toContain('眉眼和视线');
    expect(ordinaryContract).not.toContain('眉眼和视线');
  });

  it('keeps listening gestures separate from speech and drops gestures tied to a scene change', () => {
    const action = '目光稍稍抬起，安静听着';
    const gesture = { action, actionTiming: 'listening' };
    expect(readAvatarCallPerformance(gesture)).toEqual(gesture);
    expect(readAvatarCallPerformance({ ...gesture, actionRequiresScene: true }).action).toBeUndefined();
    expect(readAvatarCallPerformance({ ...gesture, scene: '桥边' }).action).toBeUndefined();
    expect(readAvatarCallPerformance({ actionTiming: 'listening' }).actionTiming).toBeUndefined();
    expect(readAvatarCallPerformance({ action }).actionTiming).toBeUndefined();
  });

  it('keeps model timing only for playable video actions and bounds invalid durations', () => {
    const action = '转过身靠着椅背听';
    const parsed = parseInlineInteractionEnvelope(JSON.stringify({
      messages: [{ content: '我在听。' }], avatarPerformance: { action, actionSeconds: 16.5 },
    }));
    expect(readAvatarCallPerformance(parsed?.avatarPerformance)).toMatchObject({ action, actionSeconds: 16.5 });
    expect(readAvatarCallPerformance({ action, actionSeconds: 999 }).actionSeconds).toBe(20);
    for (const actionSeconds of [NaN, Infinity, '15', null]) {
      expect(readAvatarCallPerformance({ action, actionSeconds }).actionSeconds).toBeUndefined();
    }
    expect(readAvatarCallPerformance({ actionSeconds: 17 }).actionSeconds).toBeUndefined();
    expect(readAvatarCallPerformance({ action, actionSeconds: 17, actionTiming: 'listening', scene: '河边' }).actionSeconds).toBeUndefined();
  });

  it('accepts only local call effect styles and leaves the character line intact', () => {
    const envelope = parseInlineInteractionEnvelope(JSON.stringify({
      messages: [{ content: '准备好了。' }],
      avatarPerformance: { visualEffect: { shape: 'frame', tone: 'cool', label: '直播中', url: 'https://example.test/' } },
    }));
    expect(envelope?.content).toBe('准备好了。');
    expect(readAvatarCallPerformance(envelope?.avatarPerformance).visualEffect).toEqual({ shape: 'frame', tone: 'cool' });
    expect(readAvatarCallPerformance({ visualEffect: { shape: 'recording', tone: 'warm' } }).visualEffect).toBeUndefined();
    expect(readAvatarCallPerformance({ visualEffect: { shape: 'sparks', tone: 'red' } }).visualEffect).toBeUndefined();
  });
  it.each([
    ['group', ['speaker'], false],
    ['group', ['speaker', 'user'], true],
    ['direct', ['speaker'], false],
    ['ai_direct', ['speaker', 'other'], false],
  ] as const)('keeps the %s member registry consistent with routing validation (%j)', (type, ids, allowsUser) => {
    const chat = createTestChat({ type, memberIds: [...ids] });
    const registry = buildMemberReference({ chat, characters: [], speakerId: 'speaker' });
    expect(registry.includes('id=user;')).toBe(allowsUser);
    const envelope = parseInlineInteractionEnvelope(JSON.stringify({ messages: [{ content: '你好。',
      addressedTargets: { targetIds: ['user'], primaryTargetId: 'user' },
    }] }))!;
    const members = [...chat.memberIds];
    expect(hasInvalidConversationMemberReferences(envelope, members, 'speaker')).toBe(!allowsUser);
    expect(resolveConversationMemberReferences(envelope, members, [], 'speaker').errors.length === 0).toBe(allowsUser);
    if (!allowsUser) expect(registry).toContain('human is not a member');
  });

  it('resolves exact names without mutating input and reports unknown, ambiguous and self targets', () => {
    const envelope = parseInlineInteractionEnvelope(JSON.stringify({
      messages: [{ content: '我来核账。', addressedTargets: { targetIds: ['重名', '不存在', '刘备'] } }],
      conversationUpdate: { items: [{ key: 'ledger', kind: 'commitment', status: 'established',
        summary: '核账', participantIds: ['刘备', 'guan-yu'], evidenceText: '我来核账。' }] },
    }))!;
    const result = resolveConversationMemberReferences(envelope, ['liu-bei', 'guan-yu', 'a', 'b'], [
      { id: 'liu-bei', name: '刘备' }, { id: 'guan-yu', name: '关羽' },
      { id: 'a', name: '重名' }, { id: 'b', name: '重名' },
    ], 'liu-bei');
    expect(result.envelope.conversationUpdate?.items[0].participantIds).toEqual(['liu-bei', 'guan-yu']);
    expect(envelope.conversationUpdate?.items[0].participantIds[0]).toBe('刘备');
    expect(result.corrections).toEqual([{ field: 'conversationUpdate.items[0].participantIds[0]', value: '刘备', resolvedId: 'liu-bei' }]);
    expect(result.errors.map((error) => error.reason)).toEqual([
      'ambiguous_member_name', 'unknown_member_id_or_name', 'outgoing_target_is_current_speaker',
    ]);
    expect(result.errors[0].field).toBe('messages[0].addressedTargets.targetIds[0]');
  });

  it('requires exact ids even when continuity context presents participant names', () => {
    const speaker = { id: 'liu-bei', name: '刘备' } as AICharacter;
    const contract = buildInlineInteractionContract({
      chat: createTestChat({ memberIds: ['liu-bei'] }),
      speaker, characters: [speaker], recentMessages: [],
    });
    expect(contract).toContain('Every participantIds entry must be an exact id');
    expect(contract).toContain('never a display name, nickname or alias');
    expect(contract).toContain('id=liu-bei; name=刘备');
  });

  it('preserves per-send nulls, distinct targets and routed sends beyond the legacy text cap', () => {
    const messages = Array.from({ length: 10 }, (_, index) => ({ content: `第${index}条`,
      addressedTargets: index ? { targetIds: ['b'], primaryTargetId: 'b' } : null,
      replyDebtTargets: null }));
    const parsed = parseInlineInteractionEnvelope(JSON.stringify({ messages }));
    expect(parsed?.messages).toEqual(messages.map((part) => ({ ...part, mediaDecision: null })));
    expect(hasInvalidConversationMemberReferences(parsed!, ['a', 'b'], 'a')).toBe(false);
    expect(hasInvalidConversationMemberReferences(parsed!, ['a'], 'a')).toBe(true);
    expect(hasInvalidConversationMemberReferences(parsed!, ['a', 'b'], 'b')).toBe(true);
  });

  it('adds an explicit primary recipient to targetIds when the model omits the duplicate id', () => {
    const parsed = parseInlineInteractionEnvelope(JSON.stringify({
      messages: [{ content: '这件事你来决定。', addressedTargets: {
        targetIds: ['b'], primaryTargetId: 'a', confidence: 0.9, reason: '直接交由甲决定',
      } }],
    }));
    expect(parsed?.messages?.[0].addressedTargets).toMatchObject({
      targetIds: ['a', 'b'], primaryTargetId: 'a',
    });
    expect(hasInvalidConversationMemberReferences(parsed!, ['speaker', 'a', 'b'], 'speaker')).toBe(false);
  });

  it.each([
    { content: '', addressedTargets: null },
    { content: '嗯', addressedTargets: { targetIds: 'b' } },
    { content: '嗯', addressedTargets: { targetIds: [''] } },
  ])('reports malformed per-send routing without salvaging content: %j', (part) => {
    const failures: unknown[] = [];
    expect(parseInlineInteractionEnvelope(JSON.stringify({ messages: [part], content: '不能兜底成这句话' }), {
      onFailure: (failure) => failures.push(failure),
    })).toBeNull();
    expect(failures).toEqual([expect.objectContaining({ stage: 'message_routing' })]);
  });

  it('accepts a known primary target omitted from targetIds but rejects an unknown target later', () => {
    const parsed = parseInlineInteractionEnvelope(JSON.stringify({ messages: [{ content: '嗯',
      replyDebtTargets: { targetIds: ['b'], primaryTargetId: 'c' },
    }] }));
    expect(parsed?.messages?.[0].replyDebtTargets?.targetIds).toEqual(['c', 'b']);
    expect(hasInvalidConversationMemberReferences(parsed!, ['speaker', 'b'], 'speaker')).toBe(true);
  });

  it('accepts explicit no-send without requiring continuity writeback or visible content', () => {
    expect(parseInlineInteractionEnvelope('{"delivery":"no_send","messages":[]}', {
      allowNoSend: true, requireConversationUpdate: true, validateActivityUpdate: true,
    })).toEqual({ delivery: 'no_send', messages: [], content: '' });
  });

  it.each([
    [{ delivery: 'no_send', messages: [] }, false, 'delivery'],
    [{ delivery: 'no_send', messages: [{ content: '嗯' }] }, true, 'messages'],
    [{ delivery: 'no_send', messages: [], content: '嗯' }, true, 'content'],
    [{ delivery: 'no_send', messages: [], presenceUpdate: { status: 'away' } }, true, 'presenceUpdate'],
    [{ delivery: 'no_send', messages: [], conversationUpdate: { items: [] } }, true, 'conversationUpdate'],
    [{ delivery: 'no_send', messages: [], toolRequest: { type: 'web_search', query: '新闻' } }, true, 'toolRequest'],
    [{ delivery: 'silent', messages: [{ content: '嗯' }] }, true, 'delivery'],
    [{ delivery: null, messages: [{ content: '嗯' }] }, true, 'delivery'],
  ])('rejects invalid delivery without salvaging it: %j', (envelope, allowNoSend, field) => {
    const failures: Array<{ stage: string; field?: string }> = [];
    expect(parseInlineInteractionEnvelope(JSON.stringify(envelope), {
      allowNoSend, onFailure: (failure) => failures.push(failure),
    })).toBeNull();
    expect(failures).toEqual([expect.objectContaining({ stage: 'delivery', field })]);
  });

  it.each([{ content: '嗯' }, { delivery: 'send', messages: [{ content: '嗯' }] }])('retains explicit and legacy sends: %j', (envelope) => {
    expect(parseInlineInteractionEnvelope(JSON.stringify(envelope), { allowNoSend: true })?.content).toBe('嗯');
  });

  it('rechecks a complete group envelope with redundant closing delimiters and keeps all validation', () => {
    const frame = JSON.stringify({ messages: [{ content: '看这里 } 本周末去吗？' }], conversationUpdate: null });
    const strict = { allowContentSalvage: false, requireConversationUpdate: true };
    const group = { ...strict, allowRedundantClosing: true };
    for (const suffix of ['}', ']}']) {
      expect(parseInlineInteractionEnvelope(frame + suffix, strict)).toBeNull();
      expect(parseInlineInteractionEnvelope(frame + suffix, group)).toEqual(parseInlineInteractionEnvelope(frame, strict));
    }
    for (const invalid of [frame.slice(0, -1), frame + frame, frame + '{}]}', frame + ',}', frame + '}}}',
      '{"messages":[{"content":"没有状态"}]}]}', '{"messages":[],"delivery":"no_send"}]}']) {
      expect(parseInlineInteractionEnvelope(invalid, group)).toBeNull();
    }
  });

  it.each([
    ['', 'json_extraction'],
    ['plain text', 'json_extraction'],
    ['{"messages":[}', 'json_parse'],
    ['{"messages":[]}', 'visible_content'],
    ['{"content":"你好"}', 'conversation_update'],
    ['{"content":"你好","conversationUpdate":{}}', 'conversation_update'],
  ])('explains the actual rejection of %s', (raw, stage) => {
    const failures: Array<{ stage: string; message: string }> = [];
    expect(parseInlineInteractionEnvelope(raw, { allowContentSalvage: false, requireConversationUpdate: true,
      onFailure: (failure) => failures.push(failure) })).toBeNull();
    expect(failures).toHaveLength(1);
    expect(failures[0].stage).toBe(stage);
    expect(failures[0].message).not.toBe('');
  });
});

describe('known activity writeback context', () => {
  // These fixtures use timestamps 100–2000. Keep them on their simulated day.
  beforeEach(() => {
    vi.useFakeTimers({ toFake:['Date'] });
    vi.setSystemTime(1200);
    return () => vi.useRealTimers();
  });
  const speaker = { id: 'speaker', name: '张飞' } as AICharacter;
  const other = { id: 'other', name: '刘备' } as AICharacter;
  function context(events: RuntimeEventV2[]) {
    const contract = buildInlineInteractionContract({
      chat: createTestChat({ id: 'room', memberIds: ['speaker', 'other'], runtimeEventsV2: events }),
      speaker, characters: [speaker, other], recentMessages: [],
    });
    const match = contract.match(/Known speaker activity records: (\[.*\])\./);
    expect(match).not.toBeNull();
    return JSON.parse(match![1]);
  }
  const invitation: RuntimeEventV2 = {
    id: 'invite', conversationId: 'room', kind: 'artifact', createdAt: 100,
    actorIds: ['other'], targetIds: ['speaker'], visibility: 'derived_public', summary: '明日巡城',
    payload: { eventKind: 'social_outing', title: '巡城', participantIds: ['other', 'speaker'],
      participantStates: { other: 'going', speaker: 'invited' }, dedupeKey: 'patrol',
      timeHint: '明日', locationHint: '北门', autoTravel: false },
  };
  const patch = (payload: Record<string, unknown>, createdAt = 200): RuntimeEventV2 => ({
    id: `patch-${createdAt}`, conversationId: 'room', kind: 'calendar_item_patch', createdAt,
    actorIds: ['other'], visibility: 'derived_public', summary: '活动更新',
    payload: { calendarItemId: 'patrol', ...payload },
  });

  it('distinguishes open calls for volunteers from confirmed shared outings', () => {
    const options = { chat: createTestChat({ memberIds: ['speaker', 'other'] }),
      speaker, characters: [speaker, other], recentMessages: [] };
    const contract = buildInlineInteractionSections({ ...options, allowNoSend: true }).contract;
    expect(contract).toContain('本人之外的明确参与者或受邀者');
    expect(contract).toContain('open issue');
    expect(contract).toContain('泛泛感兴趣不算承诺');
    expect(contract).toContain('沿用同一事项的 key');
    expect(buildInlineInteractionSections(options).contract).not.toContain('向全群征集');
  });

  it('keeps personal data and mutable outing state after the reusable protocol', () => {
    const sections = (events: RuntimeEventV2[]) => buildInlineInteractionSections({
      chat: createTestChat({ id: 'room', memberIds: ['speaker', 'other'], runtimeEventsV2: events }),
      speaker, characters: [speaker, other], recentMessages: [],
    });
    const initial = sections([]);
    const invited = sections([invitation]);
    expect(initial.prefix).toBe(invited.prefix);
    expect(invited.prefix).toContain('social_outing');
    expect(invited.prefix).not.toMatch(/张飞|刘备|巡城|patrol/);
    expect(invited.contract).toContain('巡城');
    expect(initial.contract).not.toContain('巡城');
    expect(invited.contract.indexOf('"messages"')).toBeLessThan(invited.contract.indexOf('"delivery"'));
    expect(invited.contract).not.toContain('Interaction shape:');
    expect(initial.prefix).toContain('No prior public items');
    expect(initial.contract).not.toContain('No prior public items');
    expect(initial.prefix).toContain('room optionally reports');
    expect(invited.contract).not.toContain('room optionally reports');
    expect(initial.contract).toContain('"socialEventHints":null');
    expect(invited.contract).toContain('"outingAttendance":null');
    expect(initial.contract).not.toContain('Reuse the known key');
    const example = initial.contract.split('\n').find(line => line.startsWith('{"messages":'));
    expect(example).toBeDefined();
    expect(parseInlineInteractionEnvelope(example!, { requireConversationUpdate: true })).toMatchObject({
      messages: [{ content: 'visible send', addressedTargets: null, replyDebtTargets: null }],
    });
  });

  it('reads invitations and merges title-free changes made by another participant', () => {
    const records = context([invitation, patch({ addParticipantStates: { speaker: 'going' },
      startAt: 1000, endAt: 2000, status: 'in_progress', timeHint: '现在', locationHint: '南门' })]);
    expect(records).toEqual([{ calendarItemId: 'patrol', writebackChannel: 'socialEventHints', title: '巡城', kind: 'activity',
      status: 'in_progress', startAt: 1000, endAt: 2000, timeHint: '现在', locationHint: '南门',
      participantStates: { other: 'going', speaker: 'going' } }]);
    expect(records[0]).not.toHaveProperty('durationMinutes');
    expect(records[0]).not.toHaveProperty('sourceRefs');
  });

  it.each([{ status: 'completed' }, { cancelled: true }])('reads terminal changes without a repeated title: %j', (change) => {
    expect(context([invitation, patch(change)])[0]?.status).toBe(change.status || 'cancelled');
  });

  it('offers the activity channel only for a speaker-owned public record', () => {
    const own = { ...patch({ participantIds: ['speaker'], title: '探路', status: 'in_progress' }),
      actorIds: ['speaker'], visibility: 'public' as const };
    expect(context([own])[0]?.writebackChannel).toBe('activityUpdate');
  });

  it('excludes private activity patches from public generation context', () => {
    const privatePatch = { ...patch({ title: '私下密会', participantIds: ['speaker'] }), visibility: 'pair_private' as const };
    expect(context([privatePatch])).toEqual([]);
    expect(context([invitation, privatePatch])[0]?.title).toBe('巡城');
  });

  it('does not offer inferred preparation and rest as separate shared activities to update', () => {
    const event = { ...invitation, payload: { ...invitation.payload, startAt: Date.now() + 60_000,
      durationMinutes: 120, autoPreparationRest: true } };
    expect(context([event]).map((item: { calendarItemId: string }) => item.calendarItemId)).toEqual(['patrol']);
  });

  it('does not expose an event merely because the speaker authored its patch', () => {
    const event = { ...patch({ participantIds: ['other'], title: '留守' }), actorIds: ['speaker'] };
    expect(context([event])).toEqual([]);
  });

  it('orders recent activity updates first and retains individual withdrawal', () => {
    const own = patch({ participantIds: ['speaker'], title: '探路', status: 'planned' });
    own.payload = { ...own.payload, calendarItemId: 'scout' };
    const records = context([invitation, own, patch({ addParticipantStates: { speaker: 'withdrawn' } }, 300)]);
    expect(records.map((item: { calendarItemId: string }) => item.calendarItemId)).toEqual(['patrol', 'scout']);
    expect(records[0].participantStates.speaker).toBe('withdrawn');
  });
});

describe('state evidence source boundary', () => {
  const item = (evidenceText: string) => ({ key: 'report', kind: 'commitment', status: 'resolved',
    summary: '收到记录', participantIds: ['speaker'], evidenceText });

  it.each([
    { messages: [{ content: '看过了。' }, { content: '记录在我这里。' }] },
    { content: '看过了。', extraMessages: ['记录在我这里。'] },
  ])('accepts evidence in a later send: %j', (speech) => {
    const parsed = parseInlineInteractionEnvelope(JSON.stringify({ ...speech,
      conversationUpdate: { items: [item('记录在我这里')] } }));
    expect(parsed?.conversationUpdate?.items).toHaveLength(1);
    expect(hasInvalidStateEvidence(parsed!)).toBe(false);
  });

  it.each(['上一轮交过记录', '看过了。记录在我这里。'])('rejects absent or cross-send evidence: %s', (quote) => {
    const parsed = parseInlineInteractionEnvelope(JSON.stringify({
      messages: [{ content: '看过了。' }, { content: '记录在我这里。' }],
      conversationUpdate: { items: [item(quote)] },
    }));
    expect(parsed?.conversationUpdate?.items).toHaveLength(1);
    expect(hasInvalidStateEvidence(parsed!)).toBe(true);
  });

  it.each([
    { conversationUpdate: { items: [], room: { summary: '各忙各的', evidenceText: '旧台词' } } },
    { conversationUpdate: { items: [], settled: { evidenceText: '旧台词' } } },
    { activityUpdate: { title: '探路', kind: 'travel', status: 'in_progress', evidenceText: '旧台词' } },
    { presenceUpdate: { status: 'away', evidenceText: '旧台词' } },
    { conflictFocus: { key: 'gate', type: 'goal', participantIds: ['speaker', 'other'], severity: 4, evidenceText: '旧台词' } },
    { socialEventHints: [{ eventKind: 'social_outing', evidenceText: '旧台词' }] },
  ])('checks each durable state update: %j', (update) => {
    expect(hasInvalidStateEvidence({ content: '本轮台词', ...update } as Parameters<typeof hasInvalidStateEvidence>[0])).toBe(true);
  });

  it('locates invalid evidence without copying the quote into the retry diagnostic', () => {
    expect(invalidStateEvidenceField({ content: '快到啦', outingAttendance: { key: 'walk', evidenceText: '我到了' } }))
      .toBe('outingAttendance');
  });

  it('allows a turn without state updates', () => {
    expect(hasInvalidStateEvidence({ content: '看过了。', conversationUpdate: null })).toBe(false);
  });

  it('requires a quote to assign a social event to one send while accepting legacy single sends', () => {
    const socialEventHints = [{ eventKind: 'social_outing' as const }];
    expect(hasInvalidStateEvidence({ content: '去逛逛？', socialEventHints })).toBe(false);
    expect(hasInvalidStateEvidence({ content: '吃过了。', messages: [{ content: '吃过了。' }, { content: '去逛逛？' }], socialEventHints })).toBe(true);
    expect(hasInvalidStateEvidence({ content: '吃过了。', messages: [{ content: '吃过了。' }, { content: '去逛逛？' }],
      socialEventHints: [{ ...socialEventHints[0], evidenceText: '去逛逛' }] })).toBe(false);
  });
});

describe('continuity member reference boundary', () => {
  it.each([
    { addAlliances: [['speaker', 'unknown']] },
    { removeAlliances: [['speaker', 'unknown']] },
    { addConflictPairs: [['speaker', 'unknown']] },
    { removeConflictPairs: [['speaker', 'unknown']] },
    { pileOnTarget: 'unknown' },
    { silencedActors: ['unknown'] },
  ])('checks each room structural reference: %j', (room) => {
    const parsed = parseInlineInteractionEnvelope(JSON.stringify({ content: '本轮台词',
      conversationUpdate: { items: [], room: { ...room, evidenceText: '本轮台词' } },
    }));
    expect(hasInvalidConversationMemberReferences(parsed!, ['speaker', 'other'])).toBe(true);
  });

  it('rejects unknown participant and room member ids instead of allowing commit-time loss', () => {
    const parsed = parseInlineInteractionEnvelope(JSON.stringify({
      messages: [{ content: '我接下巡城。' }],
      conversationUpdate: {
        items: [{ key: 'patrol', kind: 'commitment', status: 'established', summary: '接下巡城', participantIds: ['speaker', '曹操'], evidenceText: '我接下巡城' }],
        room: { addConflictPairs: [['speaker', '曹操']], evidenceText: '我接下巡城' },
      },
    }));
    expect(parsed).not.toBeNull();
    expect(hasInvalidConversationMemberReferences(parsed!, ['speaker', 'other'])).toBe(true);
  });

  it('accepts the user only when user is explicitly in the member list', () => {
    const parsed = parseInlineInteractionEnvelope(JSON.stringify({
      messages: [{ content: '我接下巡城。' }],
      conversationUpdate: {
        items: [{ key: 'patrol', kind: 'commitment', status: 'established', summary: '接下巡城', participantIds: ['speaker', 'user'], evidenceText: '我接下巡城' }],
      },
    }));
    expect(hasInvalidConversationMemberReferences(parsed!, ['speaker', 'other'])).toBe(true);
    expect(hasInvalidConversationMemberReferences(parsed!, ['speaker', 'other', 'user'])).toBe(false);
  });
});

describe('parseInlineInteractionEnvelope story events', () => {
  const activity = { title: '巡城', kind: 'activity', status: 'in_progress', evidenceText: '还在巡城' };
  it.each([
    { availability: true }, { availability: 'available' }, { startsNow: 'true' },
    { startAt: '1000' }, { startAt: -1 }, { durationMinutes: 0 }, { durationMinutes: '30' },
    { participantIds: ['mei', 1] }, { participantIds: 'mei' }, { participantIds: [''] },
    { calendarItemId: 1 }, { timeHint: {} }, { locationHint: ['南门'] }, { title: '' },
  ])('rejects malformed activity fields before normalization in strict mode: %j', (fields) => {
    const raw = JSON.stringify({ messages: [{ content: '还在巡城。' }], activityUpdate: { ...activity, ...fields } });
    expect(parseInlineInteractionEnvelope(raw)).not.toBeNull();
    expect(parseInlineInteractionEnvelope(raw, { validateActivityUpdate: true })).toBeNull();
  });

  it.each([undefined, null, activity, { ...activity, availability: 'online', startsNow: false,
    startAt: null, durationMinutes: null, participantIds: null, calendarItemId: null }])(
    'keeps absent, null and valid optional activity fields compatible: %j', (activityUpdate) => {
      expect(parseInlineInteractionEnvelope(JSON.stringify({ messages: [{ content: '还在巡城。' }], activityUpdate }),
        { validateActivityUpdate: true })).not.toBeNull();
    });

  it.each([
    {}, { conversationUpdate: 'none' }, { conversationUpdate: [] }, { conversationUpdate: {} },
    { conversationUpdate: { items: null } }, { metadata: { conversationUpdate: null } },
  ])('rejects an unreported or malformed required continuity judgement: %j', (fields) => {
    const raw = JSON.stringify({ messages: [{ content: '看过了。' }], ...fields });
    expect(parseInlineInteractionEnvelope(raw)).not.toBeNull();
    expect(parseInlineInteractionEnvelope(raw, { requireConversationUpdate: true })).toBeNull();
  });

  it.each([null, { items: [] }])('accepts an explicit unchanged continuity judgement: %j', (conversationUpdate) => {
    expect(parseInlineInteractionEnvelope(JSON.stringify({ messages: [{ content: '看过了。' }], conversationUpdate }),
      { requireConversationUpdate: true })?.content).toBe('看过了。');
  });

  it('does not salvage malformed JSON around a required continuity judgement', () => {
    expect(parseInlineInteractionEnvelope('{"content":"看过了。","conversationUpdate":',
      { requireConversationUpdate: true })).toBeNull();
  });

  it('allows callers to reject content salvaged from a malformed envelope', () => {
    const raw = '{"messages":[{"content":"明早点卯，我接。"},{"content":"二哥，粮册你自己看。"}],"conversationUpdate":';
    expect(parseInlineInteractionEnvelope(raw)?.content).toBe('明早点卯，我接。');
    expect(parseInlineInteractionEnvelope(raw, { allowContentSalvage: false })).toBeNull();
    const valid = JSON.stringify({ messages: [{ content: '明早点卯，我接。' }, { content: '二哥，粮册你自己看。' }], conversationUpdate: null });
    expect(parseInlineInteractionEnvelope(valid, { allowContentSalvage: false })?.messages).toHaveLength(2);
  });

  it('includes the speaker as a valid participant without making them a reply target', () => {
    const contract = buildInlineInteractionContract({
      chat: createTestChat({ id: 'room', memberIds: ['speaker', 'other'] }),
      speaker: { id: 'speaker', name: '张飞' } as AICharacter,
      characters: [{ id: 'speaker', name: '张飞' }, { id: 'other', name: '刘备' }, { id: 'outsider', name: '曹操' }] as AICharacter[],
      recentMessages: [],
    });
    expect(contract).toContain('id=speaker; name=张飞');
    expect(contract).toContain('current speaker: valid participant, never an outgoing interaction or reply target');
    expect(contract).toContain('id=other; name=刘备');
    expect(contract).not.toContain('id=outsider');
    expect(contract).toContain('include the speaker for their own promise');
  });

  it('preserves calendar fields and a multi-day departure in the production envelope', () => {
    const parsed = parseInlineInteractionEnvelope(JSON.stringify({ messages: [{ content: '我去襄阳，三日后回来。' }],
      activityUpdate: { title: '探路', kind: 'travel', status: 'in_progress', startsNow: true,
        durationMinutes: 4320, locationHint: '襄阳', availability: 'away', evidenceText: '三日后回来' },
      presenceUpdate: { status: 'away', durationMinutes: 4320, evidenceText: '三日后回来' },
    }));
    expect(parsed?.activityUpdate).toMatchObject({ kind: 'travel', durationMinutes: 4320, locationHint: '襄阳' });
    expect(parsed?.presenceUpdate?.durationMinutes).toBe(4320);
  });
  it('preserves normalized continuity writeback from the production messages envelope', () => {
    const parsed = parseInlineInteractionEnvelope(JSON.stringify({
      messages: [{ content: '每天戌时我来点粮。' }],
      conversationUpdate: {
        items: [{ key: 'count-grain', kind: 'commitment', status: 'established', summary: '每天戌时点粮', participantIds: ['speaker'], evidenceText: '每天戌时我来点粮' }],
        settled: { evidenceText: '每天戌时我来点粮' },
      },
    }));
    expect(parsed?.content).toBe('每天戌时我来点粮。');
    expect(parsed?.conversationUpdate?.items[0]).toMatchObject({ key: 'count-grain', participantIds: ['speaker'] });
    expect(parsed?.conversationUpdate?.settled).toEqual({ evidenceText: '每天戌时我来点粮' });
  });

  it('keeps immediate social effects even when no relationship delta is warranted', () => {
    const hints = normalizeInteractionHintCollection({
      primary: { targetId: 'target', kind: 'probe', tone: 'cold', intensity: 4, confidence: 0.93, evidenceText: '为什么不敢看我', relationship: undefined },
      secondary: [],
    }, 'speaker', '你为什么不敢看我？');

    expect(hints).toHaveLength(1);
    expect(hints[0]).toMatchObject({ actorId: 'speaker', targetId: 'target', kind: 'probe', intensity: 4 });
    expect(hints[0].relationship).toBeUndefined();
  });

  it('keeps bounded model-authored immediate impact without interpreting the prose locally', () => {
    const hints = normalizeInteractionHintCollection({
      primary: {
        targetId: 'target',
        kind: 'boundary',
        tone: 'defensive',
        intensity: 4,
        confidence: 0.94,
        evidenceText: '过不了我不签',
        immediateImpact: {
          speakerEmotionDelta: { irritation: -9, insecurity: -6 },
          targetEmotionDelta: { irritation: 7, insecurity: 53 },
          roomDelta: { heat: 8, cohesion: -3, topicDrift: 40 },
        },
      },
      secondary: [],
    }, 'speaker', '过不了我不签。');

    expect(hints[0].immediateImpact).toEqual({
      speakerEmotionDelta: { irritation: -9, insecurity: -6 },
      targetEmotionDelta: { irritation: 7, insecurity: 40 },
      roomDelta: { heat: 8, cohesion: -3, topicDrift: 20 },
    });
  });

  it('drops an interaction hint without a verifiable visible quote', () => {
    const hints = normalizeInteractionHintCollection({
      primary: { targetId: 'target', kind: 'support', tone: 'warm', intensity: 3, confidence: 0.9 },
      secondary: [],
    }, 'speaker', '把话写清楚，别只留两个字。');

    expect(hints).toEqual([]);
  });

  it('keeps social outing participant states from inline diagnostics', () => {
    const parsed = parseInlineInteractionEnvelope(JSON.stringify({
      content: '周末一起去吃火锅吧。',
      extraMessages: null,
      intentionalRepeat: false,
      conflictFocus: null,
      interactionHints: null,
      socialEventHints: [{
        eventKind: 'social_outing',
        participantIds: ['speaker', 'friend'],
        targetIds: ['friend'],
        reasonType: 'chat_activity_invite',
        confidence: 0.88,
        urgency: 'soon',
        seedIntent: '把聊天里的邀约作为候选活动。',
        visibilityPlan: 'public',
        expectedArtifacts: ['outing_summary'],
        title: '吃火锅',
        activityType: '聚餐',
        timeHint: '周末',
        locationHint: null,
        dedupeKey: 'outing-hotpot',
        participantStates: { speaker: 'interested', friend: 'invited', invalid: 'unknown' },
      }],
    }));

    expect(parsed?.socialEventHints?.[0]?.participantStates).toEqual({ speaker: 'interested', friend: 'invited' });
  });

  it('accepts story-reader output with empty content when storyEvents have visible narration', () => {
    const parsed = parseInlineInteractionEnvelope(JSON.stringify({
      content: '',
      storyEvents: [
        { type: 'narration', text: '雨水顺着医院旧楼的铁门往下流。' },
        { type: 'speech', characterId: 'lin', speakerName: '林医生', text: '不要开那扇门。' },
      ],
      storyChoices: null,
      extraMessages: null,
      intentionalRepeat: false,
      conflictFocus: null,
      interactionHints: null,
      socialEventHints: null,
    }));

    expect(parsed?.content).toBe('');
    expect(parsed?.storyEvents).toEqual([
      { type: 'narration', text: '雨水顺着医院旧楼的铁门往下流。' },
      { type: 'speech', characterId: 'lin', speakerName: '林医生', text: '不要开那扇门。' },
    ]);
  });

  it('drops abstract or malformed storyEvents instead of treating them as visible output', () => {
    const parsed = parseInlineInteractionEnvelope(JSON.stringify({
      content: '',
      storyEvents: [
        { type: 'narration', text: '   ' },
        { type: 'choice_point', choices: [{ label: '追查线索' }] },
      ],
      extraMessages: null,
    }));

    expect(parsed).toBeNull();
  });
});

describe('buildInlineInteractionContract analysis room detection', () => {
  it('asks study rooms for structured evidence instead of local text guessing', () => {
    const contract = buildInlineInteractionContract({
      chat: {
        id: 'study-1', type: 'group', mode: 'classroom', memberIds: ['teacher', 'user'], runtimeEventsV2: [],
        sessionKind: { topology: 'group', family: 'study', scenarioId: 'learning-progress', surfaceProfile: 'hybrid' },
      } as unknown as GroupChat,
      speaker: { id: 'teacher', name: '老师' } as AICharacter,
      characters: [{ id: 'teacher', name: '老师' } as AICharacter],
      recentMessages: [],
    });

    expect(contract).toContain('"studyUpdate"');
    expect(contract).toContain("teacher's explicit judgement of the most recent learner turn");
    expect(contract).toContain('studyUpdate is required for every learning-progress reply');
    expect(contract).toContain('knowledgeObservations:[]');
    expect(contract).toContain('Never infer mastery from encouragement');
  });

  it('requires deliberation artifacts when scenario resolves to analysis even if family is stale', () => {
    const contract = buildInlineInteractionContract({
      chat: {
        id: 'chat-1',
        type: 'group',
        mode: 'group_discussion',
        sessionKind: { topology: 'group', family: 'conversation', scenarioId: 'opinion-review', surfaceProfile: 'text' },
        memberIds: ['speaker'],
        runtimeEventsV2: [],
      } as unknown as GroupChat,
      speaker: { id: 'speaker', name: '审议者' } as AICharacter,
      characters: [{ id: 'speaker', name: '审议者' } as AICharacter],
      recentMessages: [],
    });

    expect(contract).toContain('"deliberationArtifacts": {"claims"');
    expect(contract).not.toContain('"deliberationArtifacts": null');
    expect(contract).toContain('Rules for deliberationArtifacts');
    expect(contract).toContain('visible content must either make a deliberative move');
  });

  it('keeps ordinary group send boundaries free of previous-send and ceiling cues', () => {
    const speaker = { id: 'speaker', name: '说话人' } as AICharacter;
    const contract = buildInlineInteractionContract({
      chat: createTestChat({ id: 'room', memberIds: ['speaker', 'other'] }),
      speaker,
      characters: [speaker, { id: 'other', name: '对方' } as AICharacter],
      recentMessages: [],
      richDelivery: { multiBubble: { proactivity: 'high', maxBubbles: 5, organization: 'conversational' },
        image: { proactivity: 'off', explicitRequest: true }, audio: { proactivity: 'off', explicitRequest: true },
        sticker: { proactivity: 'off', explicitRequest: true } },
      turnPlan: { rhythm: 'multi_bubble', maxBubbleCount: 5, lengthBand: 'medium',
        allowExtraMessages: true, waitSensitive: false, reasons: ['test'] },
    });
    expect(contract).toContain('"messages":[{"content":"visible send"');
    expect(contract).toContain("One thought may be enough, or more may follow");
    expect(contract).toContain('not a checklist or a pattern for how many sends');
    expect(contract).not.toContain('later text sends=');
    expect(contract).not.toContain('soft ceiling is 5');
    expect(contract).not.toContain('A shift from speaking to one person to speaking to another');
  });

  it('lets conversational follow-ups be separate sends without making each a self-contained point', () => {
    const contract = buildInlineInteractionContract({
      chat: {
        id: 'chat-1',
        type: 'direct',
        memberIds: ['speaker'],
        runtimeEventsV2: [],
      } as unknown as GroupChat,
      speaker: { id: 'speaker', name: '说话人' } as AICharacter,
      characters: [{ id: 'speaker', name: '说话人' } as AICharacter],
      recentMessages: [],
      richDelivery: { multiBubble: { proactivity: 'high', maxBubbles: 5, organization: 'conversational' }, image: { proactivity: 'off', explicitRequest: true }, audio: { proactivity: 'off', explicitRequest: true }, sticker: { proactivity: 'off', explicitRequest: true } },
      turnPlan: {
        rhythm: 'multi_bubble',
        maxBubbleCount: 3,
        lengthBand: 'medium',
        allowExtraMessages: true,
        waitSensitive: false,
        reasons: ['test'],
      },
    });

    expect(contract).toContain('"messages":[{"content":"visible send"');
    expect(contract).toContain('including a single send');
    expect(contract).not.toContain('"messages":null');
    expect(contract).toContain('a contribution to an ongoing exchange, not a complete answer to everything');
    expect(contract).toContain('semantic, expressive, or temporal');
    expect(contract).toContain('natural rhythm of thought, feeling, or addressing different people');
    expect(contract).not.toContain('first compose the complete thing');
    expect(contract).not.toContain('only when there is a real temporal boundary');
    expect(contract).not.toContain('Keep one coherent response in one bubble');
    expect(contract).not.toContain('One send is the usual default');
    expect(contract).toContain('A shift from speaking to one person to speaking to another can be a separate send');
    expect(contract).not.toContain('need not be self-contained');
    expect(contract.match(/Send boundaries:/g)).toHaveLength(1);
    expect(contract.match(/soft ceiling/g)).toHaveLength(1);
    expect(contract).not.toContain('rhythm=');
    expect(contract).not.toContain('independently sendable communicative act');
    expect(contract).not.toContain('Most ordinary turns stay in one bubble');
    expect(contract).toContain('this is chat even when the topic is serious');
    expect(contract).toContain('punctuation follows the voice and moment');
    expect(contract).toContain('No duplicate top-level content or extraMessages is needed');
    expect(contract).toContain('Audio must be the only media in its item');
    expect(contract).toContain('splitting mechanically');
  });

  it('distinguishes reply targets from members who are only mentioned or affected', () => {
    const contract = buildInlineInteractionContract({
      chat: {
        id: 'chat-1',
        type: 'group',
        memberIds: ['speaker', 'mentioned', 'answerer'],
        runtimeEventsV2: [],
      } as unknown as GroupChat,
      speaker: { id: 'speaker', name: '闻溪' } as AICharacter,
      characters: [
        { id: 'speaker', name: '闻溪' } as AICharacter,
        { id: 'mentioned', name: '程野' } as AICharacter,
        { id: 'answerer', name: '许棠' } as AICharacter,
      ],
      recentMessages: [],
    });

    expect(contract).toContain('"addressedTargets":null');
    expect(contract).toContain('Each messages[] item has its own addressedTargets and replyDebtTargets');
    expect(contract).toContain('addressedTargets records who this send is actually directed to');
    expect(contract).toContain('Merely mentioning or affecting someone is not addressing them');
    expect(contract).toContain('only when this send actually expects that member to answer next');
    expect(contract).toContain('a goodbye alone need not create a debt');
    expect(contract).toContain('Top-level routing is legacy only');
    expect(contract).not.toContain('a goodbye with no expected immediate reply has addressedTargets=null');
  });

  it('shortens conversation guidance without removing the shared runtime protocol', () => {
    const params = {
      chat: { id: 'chat-1', type: 'group', memberIds: ['speaker'], runtimeEventsV2: [] } as unknown as GroupChat,
      speaker: { id: 'speaker', name: '说话人' } as AICharacter,
      characters: [{ id: 'speaker', name: '说话人' } as AICharacter],
      recentMessages: [],
    };
    const contract = buildInlineInteractionContract(params);
    expect(contract).not.toContain("Before writing, appraise the latest visible human turn's immediate effect");
    expect(contract).toContain('"primary":interaction,"secondary":[]');
    expect(contract).toContain('then report only effects supported by a short exact evidenceText quote');
    expect(contract).toContain('Do not add an agreement, concession, apology, or named preface');
    expect(contract).toContain('speakerEmotionDelta/targetEmotionDelta');
    expect(contract).toContain('Short-term emotion is not a lasting relationship change');
    expect(contract).toContain('"presenceUpdate":null');
    expect(contract).toContain('"conflictFocus":null');
    expect(contract).toContain('"messages":[{"content":"visible send"');
    const analysisContract = buildInlineInteractionContract({
      ...params,
      chat: { ...params.chat, sessionKind: { topology: 'group', family: 'analysis', scenarioId: 'opinion-review', surfaceProfile: 'text' } } as GroupChat,
    });
    expect(analysisContract).toContain("Before writing, appraise the latest visible human turn's immediate effect");
    expect(contract.length).toBeLessThan(analysisContract.length);
  });

  it('exposes room delivery policy without turning it into a media quota', () => {
    const contract = buildInlineInteractionContract({
      chat: { id: 'chat-1', type: 'direct', memberIds: ['speaker'], runtimeEventsV2: [] } as unknown as GroupChat,
      speaker: { id: 'speaker', name: '说话人' } as AICharacter,
      characters: [{ id: 'speaker', name: '说话人' } as AICharacter],
      recentMessages: [],
      mediaCapabilities: { image: true, audio: true, sticker: true },
      richDelivery: {
        multiBubble: { proactivity: 'medium', maxBubbles: 2 },
        image: { proactivity: 'medium', explicitRequest: true },
        audio: { proactivity: 'off', explicitRequest: true },
        sticker: { proactivity: 'off', explicitRequest: true },
      },
    });

    expect(contract).toContain('Delivery policy for this room');
    expect(contract).toContain('image=medium');
    expect(contract).toContain('audio=off');
    expect(contract).toContain('not a quota or target');
  });

  it('uses the style policy ceiling rather than a fixed target bubble count', () => {
    const contract = buildInlineInteractionContract({
      chat: { id: 'chat-1', type: 'direct', memberIds: ['speaker'], runtimeEventsV2: [] } as unknown as GroupChat,
      speaker: { id: 'speaker', name: '说话人' } as AICharacter,
      characters: [{ id: 'speaker', name: '说话人' } as AICharacter], recentMessages: [],
      richDelivery: { multiBubble: { proactivity: 'high', maxBubbles: 5 }, image: { proactivity: 'off', explicitRequest: true }, audio: { proactivity: 'off', explicitRequest: true }, sticker: { proactivity: 'off', explicitRequest: true } },
      turnPlan: { rhythm: 'multi_bubble', maxBubbleCount: 2, lengthBand: 'short', allowExtraMessages: true, waitSensitive: false, reasons: ['test'] },
    });
    expect(contract).toContain("soft ceiling is 5");
    expect(contract).not.toContain('usual soft ceiling is 2');
    expect(contract).toContain('not a target or hard limit');
    expect(contract).toContain('preserve meaningful sends rather than splitting mechanically');
    expect(contract).toContain('splitting mechanically');
  });

  it.each(['structured', 'balanced'] as const)('projects %s organization without imposing conversational splitting', (organization) => {
    const contract = buildInlineInteractionContract({
      chat: { id: 'chat-1', type: 'direct', memberIds: ['speaker'], runtimeEventsV2: [] } as unknown as GroupChat,
      speaker: { id: 'speaker', name: '说话人' } as AICharacter,
      characters: [{ id: 'speaker', name: '说话人' } as AICharacter], recentMessages: [],
      richDelivery: { multiBubble: { proactivity: 'low', maxBubbles: 5, organization }, image: { proactivity: 'off', explicitRequest: true }, audio: { proactivity: 'off', explicitRequest: true }, sticker: { proactivity: 'off', explicitRequest: true } },
      turnPlan: { rhythm: 'full_reply', maxBubbleCount: 5, lengthBand: 'long', allowExtraMessages: true, waitSensitive: false, reasons: ['test'] },
    });

    expect(contract).toContain(organization === 'structured'
      ? 'keep connected reasoning or steps together with paragraphs or lists'
      : 'whether this is a brief reaction, a developed answer, or several conversational beats');
    expect(contract).not.toContain('In conversational chat');
    expect(contract).toContain('semantic, expressive, or temporal');
    expect(contract).not.toContain('first compose the complete thing');
    expect(contract).not.toContain('only when there is a real temporal boundary');
  });

  it('keeps a one-bubble turn policy consistent with the shared message format', () => {
    const contract = buildInlineInteractionContract({
      chat: { id: 'chat-1', type: 'direct', memberIds: ['speaker'], runtimeEventsV2: [] } as unknown as GroupChat,
      speaker: { id: 'speaker', name: '说话人' } as AICharacter,
      characters: [{ id: 'speaker', name: '说话人' } as AICharacter], recentMessages: [],
      turnPlan: { rhythm: 'full_reply', maxBubbleCount: 1, lengthBand: 'long', allowExtraMessages: false, waitSensitive: false, reasons: ['test'] },
    });
    expect(contract).toContain('this turn uses one bubble');
    expect(contract).not.toContain('soft ceiling');
    expect(contract.match(/Send boundaries:/g)).toHaveLength(1);
  });

  it('parses the messages protocol and keeps per-message media decisions', () => {
    const parsed = parseInlineInteractionEnvelope(JSON.stringify({
      content: '第一句',
      messages: [
        { content: '第一句', mediaDecision: null },
        { content: '第二句', mediaDecision: { audio: { shouldGenerate: true, text: '第二句' } } },
      ],
      extraMessages: null,
    }));
    expect(parsed?.messages).toEqual([
      { content: '第一句', mediaDecision: null },
      { content: '第二句', mediaDecision: { audio: { shouldGenerate: true, text: '第二句' } } },
    ]);
  });

  it('uses the send list as the single source for one or several bubbles', () => {
    for (const contents of [['嗯'], ['等等', '这事我得想一下']]) {
      const parsed = parseInlineInteractionEnvelope(JSON.stringify({
        messages: contents.map(content => ({ content })),
      }));
      expect(parsed?.content).toBe(contents[0]);
      expect(parsed?.messages?.map(part => part.content)).toEqual(contents);
    }
    const parsed = parseInlineInteractionEnvelope(JSON.stringify({
      content: '旧字段不能覆盖发送列表',
      messages: [{ content: '实际发送' }],
    }));
    expect(parsed?.content).toBe('实际发送');
  });

  it('uses a defensive message cap without dropping overflow text', () => {
    const parsed = parseInlineInteractionEnvelope(JSON.stringify({
      content: '一',
      messages: Array.from({ length: 10 }, (_, index) => ({ content: String(index + 1), mediaDecision: null })),
      extraMessages: null,
    }));
    expect(parsed?.messages).toHaveLength(8);
    expect(parsed?.messages?.[7]?.content).toBe('8\n9\n10');
  });

  it('keeps an overflow send with its own media decision', () => {
    const parsed = parseInlineInteractionEnvelope(JSON.stringify({
      content: '一',
      messages: Array.from({ length: 9 }, (_, index) => ({
        content: String(index + 1),
        mediaDecision: index === 8 ? { audio: { shouldGenerate: true, text: '9' } } : null,
      })),
      extraMessages: null,
    }));
    expect(parsed?.messages).toHaveLength(9);
    expect(parsed?.messages?.[8]?.mediaDecision?.audio?.shouldGenerate).toBe(true);
  });

  it('includes generated image prompts as lightweight image reference summaries', () => {
    const contract = buildInlineInteractionContract({
      chat: {
        id: 'chat-1',
        type: 'group',
        memberIds: ['speaker'],
        runtimeEventsV2: [],
      } as unknown as GroupChat,
      speaker: { id: 'speaker', name: '说话人' } as AICharacter,
      characters: [{ id: 'speaker', name: '说话人' } as AICharacter],
      recentMessages: [{
        id: 'message-image',
        chatId: 'chat-1',
        type: 'ai',
        senderId: 'speaker',
        senderName: '说话人',
        content: '这张红烧肉照片可以用作封面。',
        emotion: 0,
        timestamp: 10,
        isDeleted: false,
        metadata: {
          attachments: [{
            id: 'image-1',
            kind: 'image',
            status: 'ready',
            altText: '红烧肉照片',
            caption: '红烧肉成品图',
            promptText: 'A realistic braised pork belly dish, glossy sauce, warm restaurant lighting',
            semanticSummary: '模型识别：红烧肉色泽红亮，适合做封面。',
            url: 'data:image/png;base64,AAA',
            mimeType: 'image/png',
            createdAt: 10,
            updatedAt: 10,
          }],
        },
      }],
      mediaCapabilities: { image: true, audio: false },
      mediaRequested: true,
    });

    expect(contract).toContain('imageReferenceRegistry');
    expect(contract).toContain('Infer the user\'s actual image goal from the latest message plus recent conversation');
    expect(contract).toContain('Each image prompt must be final model-ready text');
    expect(contract).toContain('"refId":"message-image:image-1"');
    expect(contract).toContain('"promptText":"A realistic braised pork belly dish');
    expect(contract).toContain('"semanticSummary":"模型识别：红烧肉色泽红亮，适合做封面。"');
    expect(contract).not.toContain('data:image/png;base64,AAA');
  });

  it('still allows paragraph breaks inside one-bubble turns', () => {
    const contract = buildInlineInteractionContract({
      chat: {
        id: 'chat-1',
        type: 'group',
        memberIds: ['speaker'],
        runtimeEventsV2: [],
      } as unknown as GroupChat,
      speaker: { id: 'speaker', name: '说话人' } as AICharacter,
      characters: [{ id: 'speaker', name: '说话人' } as AICharacter],
      recentMessages: [],
      turnPlan: {
        rhythm: 'short_reply',
        maxBubbleCount: 1,
        lengthBand: 'short',
        allowExtraMessages: false,
        waitSensitive: false,
        reasons: ['test'],
      },
    });

    expect(contract).toContain('this turn uses one bubble');
    expect(contract).toContain('paragraphs may organize related thoughts within it');
  });

  it('documents social outing fields and model-authored follow-up updates', () => {
    const contract = buildInlineInteractionContract({
      chat: {
        id: 'chat-1',
        type: 'group',
        memberIds: ['speaker', 'friend'],
        runtimeEventsV2: [],
      } as unknown as GroupChat,
      speaker: { id: 'speaker', name: '说话人' } as AICharacter,
      characters: [
        { id: 'speaker', name: '说话人' } as AICharacter,
        { id: 'friend', name: '朋友' } as AICharacter,
      ],
      recentMessages: [],
    });

    expect(contract).toContain('socialEventHints reports either changes to a concrete shared social event OR the result of a known pending social intention');
    expect(contract).toContain('"eventKind":"social_outing"');
    expect(contract).toContain('eventKind is REQUIRED');
    expect(contract).toContain('"participantIds"');
    expect(contract).toContain('"targetIds"');
    expect(contract).toContain('existing dedupeKey when updating');
    expect(contract).toContain('availability changes ONLY this speaker');
    expect(contract).toContain('future plans are planned and never set current availability');
  });
});

it('keeps private routing consistent and expands calendar instructions when a record is active', () => {
  const speaker = { id: 'speaker', name: '甲' } as AICharacter;
  const chat = createTestChat({ type: 'direct', memberIds: [speaker.id] });
  const params = { chat, speaker, characters: [speaker], recentMessages: [] };
  const compact = buildInlineInteractionContract(params);
  expect(compact).toContain('Leave addressedTargets, replyDebtTargets and outgoing interactionHints null');
  expect(compact).not.toContain('"primaryTargetId":"user"');
  expect(compact).toContain('activityUpdate=null unless');
  expect(compact).toContain('conflictFocus=null unless');
  const active = buildInlineInteractionContract({ ...params, speaker: { ...speaker,
    presence: { status: 'away', calendarItemId: 'record', updatedAt: 1 } as AICharacter['presence'] } });
  expect(active).toContain('Use the exact known calendarItemId');
  expect(active.length).toBeGreaterThan(compact.length);
});

it('offers optional media without a full empty media form in every ordinary group send', () => {
  const speaker = createTestCharacter({id:'me'});
  const prompt = buildInlineInteractionContract({chat:createTestChat({memberIds:['me','peer']}),speaker,
    characters:[speaker], recentMessages:[],mediaCapabilities:{image:true,audio:true}});
  expect(prompt).toContain('omit unchanged optional top-level fields');
  expect(prompt).toContain('"images"');
  expect(prompt).toContain('"audio"');
  expect(prompt).toContain('"mediaDecision":{"images"');
});

it('only accepts an isolated, explicitly enabled private time request', () => {
  const valid = { delivery: 'private_time', messages: [], privateTimeDays: 3 };
  const read = (overrides: Record<string, unknown>, allowNoSend = true, allowPrivateTime = true) =>
    parseInlineInteractionEnvelope(JSON.stringify({ ...valid, ...overrides }), { allowNoSend, allowPrivateTime });
  expect(read({})).toEqual({ delivery: 'no_send', content: '', messages: [], privateTimeDays: 3 });
  expect(read({}, false)).toBeNull();
  expect(read({}, true, false)).toBeNull();
  for (const invalid of [0, 1, 2.5, 13, '3', null]) expect(read({ privateTimeDays: invalid })).toBeNull();
  expect(read({ delivery: 'no_send' })).toBeNull();
  expect(read({ messages: [{ content: '秘密' }] })).toBeNull();
  expect(read({ toolRequest: { type: 'web_search' } })).toBeNull();
  expect(read({ activityUpdate: {} })).toBeNull();
});

it('accepts a private booking with an explicit voluntary departure only', () => {
  const read = (extra: Record<string, unknown>, allowNoSend = true, allowPrivateTime = true) =>
    parseInlineInteractionEnvelope(JSON.stringify({ delivery: 'send', messages: [{ content: '好呀。' }],
      attention: 'leave', privateTimeDays: 3, ...extra }), { allowNoSend, allowPrivateTime });
  expect(read({})).toMatchObject({ content: '好呀。', privateTimeDays: 3 });
  expect(read({}, false)).toBeNull();
  expect(read({}, true, false)).toBeNull();
  for (const extra of [{ attention: 'stay' }, { attention: undefined }, { delivery: undefined },
    { privateTimeDays: 1 }, { privateTimeDays: 13 }, { privateTimeDays: 3.5 }, { privateTimeDays: '3' }]) {
    expect(read(extra)).toBeNull();
  }
});
