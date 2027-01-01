import { expressionHistory, expressionLabel, performanceTags } from './callExpression';
import { describe, expect, it } from 'vitest';
import { createTestCharacter, createTestChat } from '../test/fixtures';
import { DEFAULT_CHARACTER_MEMORY, DEFAULT_PERSONALITY } from '../types/character';
import type { Message } from '../types/message';
import type { RelationshipLedgerEntry, RuntimeEventV2 } from '../types/runtimeEvent';
import { buildAvatarCallSituation } from './avatarCallSituation';
import type { MemoryItem } from './memoryTypes';

const now = Date.parse('2026-06-01T14:00:00+08:00');
const message: Message = {
  id: 'visible-turn', chatId: 'call', type: 'user', senderId: 'user', senderName: '用户',
  content: '你那边怎么样？', emotion: 0, timestamp: now - 1000, isDeleted: false,
};

function activity(id: string, locationHint: string, patch: Partial<RuntimeEventV2> = {}): RuntimeEventV2 {
  return {
    id, conversationId: 'call', kind: 'calendar_item_patch',
    createdAt: now - 30_000, actorIds: ['actor'], visibility: 'public', summary: '正在工作',
    payload: { calendarItemId: id, title: '校对展品', kind: 'activity', status: 'in_progress', locationHint,
      participantIds: ['actor'] },
    ...patch,
  };
}

describe('call situation grounding', () => {
  it('restores delivery on redial without polluting transcript or exposing withdrawn speech', () => {
    const style = '语带笑意；在「回来」前：轻笑；在「那天」前：停顿';
    const tags = performanceTags({ voiceStyle: style, action: '拢起耳边的头发', takeReviewedAction: () => false });
    const previous: Message = { ...message, type: 'ai', senderId: 'actor', content: '等你回来，再说那天的事。',
      metadata: { avatarCall: { id: 'previous', startedAt: now - 5000 }, callExpression: tags } };
    const restored: Message = JSON.parse(JSON.stringify(previous));
    const history = expressionHistory([restored, message]);
    expect(history).toContain('轻笑');
    expect(history).toContain('拢起耳边的头发');
    expect(history).toContain('2026-06-01');
    expect(restored.content).toBe(previous.content);
    expect(expressionLabel(message)).toBe('');
    expect(expressionHistory([{ ...restored, isDeleted: true }])).toBe('');
    expect(expressionHistory([{ ...restored, metadata: { ...restored.metadata, withdrawal: { withdrawn: true } } }])).toBe('');
  });

  it('retains the same preview for neutral results, but honors new vocal evidence', () => {
    const line = (emotion?: string) => expressionHistory([{ ...message, metadata: { callExpression: { emotion, pitchSpan: 7 } } }]);
    expect(line('neutral')).toEqual(line());
    expect(line('angry')).toContain('angry');
    expect(line('angry')).not.toContain('辱骂');
  });
  it('keeps authored dialogue and audio while leaving image and video descriptions out of speech generation', () => {
    const character = createTestCharacter();
    const chat = createTestChat({ id: 'call', type: 'direct', memberIds: [character.id] });
    const shared: Message = { ...message, metadata: { attachments: [
      { id: 'photo', kind: 'image', status: 'ready', altText: '备用的展厅标签', createdAt: now, updatedAt: now },
      { id: 'clip', kind: 'video', status: 'ready', altText: '尚未播放的片头', createdAt: now, updatedAt: now },
      { id: 'audio', kind: 'audio', status: 'ready', altText: '曾说过的话', createdAt: now, updatedAt: now },
    ] } };
    const situation = buildAvatarCallSituation({ chat, character, characters: [character], knownConversations: [], messages: [shared], now });
    expect(situation.generationInputs.messages[0]).toMatchObject({ content: message.content, metadata: {
      attachments: [{ kind: 'audio', altText: '曾说过的话' }],
    } });
    expect(situation.openingContext().recentDialogue.map(({ text }) => text)).toEqual([message.content]);
    expect(shared.metadata?.attachments).toHaveLength(3);
  });

  it('compares a queued reaction against the same conversation after persisting only its own speech', () => {
    const character = createTestCharacter({ id: 'actor' });
    const chat = createTestChat({ id: 'call', type: 'direct', memberIds: [character.id], runtimeEventsV2: [activity('gallery', '展厅')] });
    const history = Array.from({ length: 12 }, (_, index) => ({ ...message, id: `earlier-${index}`, timestamp: now - 2000 + index }));
    const utterance: Message = { ...message, id: 'opening', clientKey: 'call-speech-session-1', type: 'ai', senderId: character.id,
      content: '喂，来得正好。', metadata: { avatarCall: { id: 'session', startedAt: now - 800 } }, timestamp: now - 500 };
    const options = { chat, character, characters: [character], knownConversations: [], now };
    const pending = buildAvatarCallSituation({ ...options, messages: history });
    const withSpeech = buildAvatarCallSituation({ ...options, messages: [...history, utterance] });
    const revalidate = (messages: Message[], currentChat = chat) => buildAvatarCallSituation({ ...options, chat: currentChat, messages,
      ownSpeechClientKey: utterance.clientKey });
    const sameSituation = revalidate([...history, utterance]);
    expect(sameSituation).toMatchObject({ dialogueKey: pending.dialogueKey, activityKey: pending.activityKey, reactionKey: pending.reactionKey });
    expect(withSpeech.openingContext().recentDialogue.at(-1)?.text).toBe(utterance.content);
    const otherSpeech = { ...utterance, id: 'another-speech', clientKey: 'call-speech-session-2', timestamp: now };
    expect(revalidate([...history, utterance, otherSpeech]).dialogueKey).not.toBe(pending.dialogueKey);
    const moved = { ...chat, runtimeEventsV2: [activity('workshop', '工作间')] };
    expect(revalidate([...history, utterance], moved).activityKey).not.toBe(pending.activityKey);
  });

  it('hands the same utterance different personality, relationship, memory and activity cues', () => {
    const familiar = createTestCharacter({
      background: '平时会帮社区剧场保养乐器。',
      speakingStyle: '熟悉时会不自觉放轻声音',
      personality: { ...DEFAULT_PERSONALITY, extroversion: 18 },
      relationships: [
        { characterId: 'another-person', warmth: 50, competence: 50, trust: 45, threat: 0, note: '只与另一人有关的相处经历' },
        { characterId: 'user', warmth: 70, competence: 40, trust: 80, threat: 0, note: '愿意和来电者分享排练感受' },
      ],
      memory: { ...DEFAULT_CHARACTER_MEMORY, longTerm: ['和对方一起修好了一把旧提琴'] },
      presence: { status: 'online', locationHint: '修琴间', activity: '整理工作台', updatedAt: now - 100 },
    });
    const unfamiliar = createTestCharacter({ speakingStyle: '言简意赅', personality: { ...DEFAULT_PERSONALITY, extroversion: 76 } });
    const assemble = (character: typeof familiar, place: string) => buildAvatarCallSituation({
      chat: createTestChat({ id: 'call', type: 'direct', memberIds: [character.id], runtimeEventsV2: [activity('new', place)] }),
      character, characters: [character], knownConversations: [], messages: [message], now,
    });
    const a = assemble(familiar, '音乐馆');
    const b = assemble(unfamiliar, '博物馆');
    expect(a.openingContext().recentDialogue).toEqual(b.openingContext().recentDialogue);
    expect(a.openingContext().continuity).toContain('和对方一起修好了一把旧提琴');
    expect(a.openingContext().continuity).toMatch(/信任\s*80/);
    expect(b.openingContext().continuity).not.toContain('旧提琴');
    expect(a.openingContext().character.personality.extroversion).toBe(18);
    expect(a.openingContext().character.background).toBe(familiar.background);
    expect(a.openingContext().callerRelationshipNote).toBe('愿意和来电者分享排练感受');
    expect(b.openingContext().callerRelationshipNote).toBeUndefined();
    expect(b.openingContext().character.personality.extroversion).toBe(76);
    expect(a.scene.currentPresence.location).toBe('修琴间');
    expect(a.scene.world).toContain('音乐馆');
    expect(b.scene.world).toContain('博物馆');
    expect(a.activityKey).not.toBe(b.activityKey);
  });

  it('invalidates a queued reaction for meaningful affect changes without creating an activity change', () => {
    const character = createTestCharacter({ emotionalState: { irritation: 0, affection: 27, insecurity: 4, excitement: 84, embarrassment: 0 } });
    const chat = createTestChat({ id: 'call', type: 'direct', memberIds: [character.id] });
    const assemble = (emotion: Partial<NonNullable<typeof character.emotionalState>>) => {
      const speaker = { ...character, emotionalState: { ...character.emotionalState!, ...emotion } };
      return buildAvatarCallSituation({ chat, character: speaker, characters: [speaker], messages: [message], knownConversations: [], now });
    };
    const eager = assemble({});
    const drift = assemble({ excitement: 80, affection: 25 });
    const hesitant = assemble({ excitement: 8, embarrassment: 73 });
    expect(drift.reactionKey).toBe(eager.reactionKey);
    expect(hesitant.reactionKey).not.toBe(eager.reactionKey);
    expect(hesitant.activityKey).toBe(eager.activityKey);
    expect(eager.openingContext().character.currentAffect).toEqual(['兴致很高']);
    expect(hesitant.openingContext().character.currentAffect).toEqual(['明显尴尬']);
  });

  it('refreshes a queued reaction when the caller relationship changes without a new note or activity', () => {
    const caller = { characterId: 'user', warmth: 65, trust: 82, threat: 0, competence: 48, note: '以前一起排练' };
    const peer = { ...caller, characterId: 'peer' };
    const chat = createTestChat({ id: 'call', type: 'direct', memberIds: ['actor'] });
    const assemble = (relationships: typeof caller[]) => {
      const character = createTestCharacter({ id: 'actor', relationships });
      return buildAvatarCallSituation({ chat, character, characters: [character], messages: [message], knownConversations: [], now });
    };
    const old = assemble([caller, peer]);
    const updated = assemble([{ ...caller, warmth: -40, trust: -78, threat: 64 }, peer]);
    const unrelated = assemble([caller, { ...peer, trust: -90 }]);
    expect(old.openingContext().continuity).toContain('信任 82');
    expect(updated.openingContext().continuity).toContain('信任 -78');
    expect(updated.callerRelationshipNote).toBe(old.callerRelationshipNote);
    expect(updated.activityKey).toBe(old.activityKey);
    expect(updated.reactionKey).not.toBe(old.reactionKey);
    expect(unrelated.reactionKey).toBe(old.reactionKey);
  });

  it('uses the visible conversation ledger to refresh reactions for older caller relationships', () => {
    const character = createTestCharacter({ id: 'actor', relationships: [] });
    const assemble = (trust: number) => buildAvatarCallSituation({
      chat: createTestChat({
        id: 'call', type: 'direct', memberIds: [character.id],
        // The cloud response omits recentEvents when its list is empty.
        relationshipLedger: [{
          pairKey: 'actor->user', actorId: character.id, targetId: 'user',
          current: { warmth: 12, trust, threat: 0, competence: 32 },
          trend: 'flat', lastUpdatedAt: now,
        } as RelationshipLedgerEntry],
      }),
      character, characters: [character], messages: [message], knownConversations: [], now,
    });
    const old = assemble(25);
    const updated = assemble(58);
    expect(old.openingContext().continuity).toContain('信任 25');
    expect(updated.openingContext().continuity).toContain('信任 58');
    expect(updated.openingContext().character.relationship).toContain('信任 58');
    expect(updated.reactionKey).not.toBe(old.reactionKey);
  });

  it('shares only expressive engagement scores without cancelling a cue on every state update', () => {
    const chat = createTestChat({ id: 'call', type: 'direct', memberIds: ['actor'] });
    const assemble = (energy: number) => {
      const character = createTestCharacter({ soulState: {
        mood: { pleasure: 4, arousal: 0, dominance: 0 }, energy, attention: 82.4, loneliness: 0,
        repression: 0, shame: 0, envy: 0, trustInRoom: 0, ignoredStreak: 0, lastImpulseReason: '内部推断',
      } });
      return buildAvatarCallSituation({ character, chat, messages: [message], characters: [character], knownConversations: [], now });
    };
    const current = assemble(0);
    expect(current.openingContext().character.engagement).toEqual({ energy: 0, attention: 82 });
    expect(JSON.stringify(current.expressionProfile)).not.toContain('内部推断');
    expect(assemble(40).reactionKey).toEqual(current.reactionKey);
  });

  it('shares the character’s learned behavior and expression habits across opening and reply context', () => {
    const character = createTestCharacter();
    const chat = createTestChat({ id: 'call', type: 'direct', memberIds: [character.id] });
    const assemble = (speaker: typeof character) => buildAvatarCallSituation({
      chat, character: speaker, characters: [speaker], messages: [message], knownConversations: [], now,
    });
    const original = assemble(character);
    const current = assemble({ ...character, personalityDrift: { extroversion: 12 },
      coreProfile: { interactionHabits: ['把选择留给对方'], expressionHabits: ['先轻轻应一声'] } });
    expect(current.expressionProfile).toMatchObject({
      behavior: { proactivity: character.behavior.proactivity + 7 },
      interactionHabits: ['把选择留给对方'], expressionHabits: ['先轻轻应一声'], learnedTendencies: '外向性+12',
    });
    expect(current.openingContext().character).toMatchObject(current.expressionProfile);
    expect(current.activityKey).toBe(original.activityKey);
    expect(current.reactionKey).not.toBe(original.reactionKey);
    expect(current.reactionKeyForEmotionalState(current.generationInputs.speaker.emotionalState)).toBe(current.reactionKey);
  });

  it('keeps private events and evidence from other branches out of the call inputs', () => {
    const character = createTestCharacter({ presence: { status: 'away', updatedAt: now, unavailableUntil: now + 30_000,
      locationHint: '另一分支的车站', sourceMessageId: 'other-turn' } });
    const privateEvent = activity('restricted', '仅管理员可见的密室', { visibility: 'moderator_only' });
    const otherBranch = activity('unselected', '其他分支的仓库', { evidenceMessageIds: ['other-turn'] });
    const visible = activity('visible', '正在使用的库房', { evidenceMessageIds: [message.id] });
    const legacy = activity('old-format', '旁支旧约的书屋');
    const oldEvidence: RuntimeEventV2 = { ...legacy, payload: { ...legacy.payload, sourceMessageIds: ['other-turn'] } };
    const oldItemEvidence: RuntimeEventV2 = { ...legacy, id: 'old-item', payload: {
      ...legacy.payload, items: [{ sourceMessageIds: ['other-turn'] }],
    } };
    const oldRelationship: RuntimeEventV2 = {
      id: 'stale-trust', conversationId: 'call', kind: 'relationship_delta', createdAt: now - 36_000,
      evidenceMessageIds: ['other-turn'], summary: '旁支改变了信任',
      payload: { actorId: character.id, targetId: 'user', delta: { trust: -8 } },
    };
    const chat = createTestChat({ id: 'call', type: 'direct', memberIds: [character.id],
      runtimeEventsV2: [privateEvent, otherBranch, visible, oldEvidence, oldItemEvidence, oldRelationship],
      relationshipLedger: [{
        pairKey: `${character.id}->user`, actorId: character.id, targetId: 'user',
        current: { warmth: 20, trust: -81, threat: 5, competence: 32 },
        trend: 'flat', recentEvents: [], lastUpdatedAt: now,
      }],
    });
    chat.messageBranchState = { ...chat.messageBranchState, enabled: true };
    const data = buildAvatarCallSituation({ chat, character, characters: [character], knownConversations: [], messages: [
      message, { ...message, id: 'cross-chat', chatId: 'elsewhere', content: '另外一通电话的内容' },
    ], now });
    expect(data.scene.world).toContain('正在使用的库房');
    expect(data.generationInputs.chat.runtimeEventsV2?.map(({ id }) => id)).toEqual(['visible']);
    expect(data.generationInputs.chat.relationshipLedger).toEqual([]);
    expect(data.openingContext().continuity).not.toContain('信任 -81');
    expect(data.generationInputs.speaker.presence).toBeUndefined();
    expect(JSON.stringify({ scene: data.scene, opening: data.openingContext() })).not.toMatch(/密室|其他分支的仓库|另外一通电话|另一分支的车站|旁支旧约的书屋/);
    const later = buildAvatarCallSituation({ chat: { ...chat, runtimeEventsV2: [visible] }, character, characters: [character],
      knownConversations: [], messages: [message], now: now + 5_000 });
    expect(later.activityKey).toBe(data.activityKey);
  });

  it('tracks a changed public plan detail without changing the character’s current scene', () => {
    const character = createTestCharacter({ id: 'actor' });
    const visit = activity('visit', '桥边', { summary: '东侧入口照常开放。', payload: {
      calendarItemId: 'bridge-walk', title: '桥边散步', kind: 'activity', status: 'confirmed',
      locationHint: '桥边', participantIds: [character.id], startAt: now + 300_000,
    } });
    const current = activity('current', '展厅');
    const assemble = (events: RuntimeEventV2[]) => buildAvatarCallSituation({
      chat: createTestChat({ id: 'call', type: 'direct', memberIds: [character.id], runtimeEventsV2: events }),
      character, characters: [character], messages: [message], knownConversations: [], now,
    });
    const before = assemble([current, visit]);
    const after = assemble([current, { ...visit, summary: '东侧入口封闭，改走西侧。' }]);
    const privateUpdate = assemble([current, visit, { ...visit, id: 'private', summary: '内部临时改到北侧', visibility: 'moderator_only' }]);
    expect(before.scene.world).toContain('东侧入口照常开放');
    expect(after.scene.world).toContain('东侧入口封闭，改走西侧');
    expect(after.sceneKey).toBe(before.sceneKey);
    expect(after.reactionKey).toBe(before.reactionKey);
    expect(after.activityKey).not.toBe(before.activityKey);
    expect(privateUpdate.activityKey).toBe(before.activityKey);
  });

  it('identifies the newest recorded activity even when the earlier dialogue describes a different room', () => {
    const character = createTestCharacter({ presence: { status: 'online', updatedAt: now - 2_000,
      locationHint: '厨房' } });
    const latest = activity('gallery-now', '美术馆', { createdAt: now - 500, summary: '展厅提前开放，来电者可以直接到门口等' });
    const earlier = activity('kitchen-before', '厨房');
    const chat = createTestChat({ id: 'call', type: 'direct', memberIds: [character.id], runtimeEventsV2: [earlier, latest] });
    const data = buildAvatarCallSituation({ chat, character, characters: [character], knownConversations: [], messages: [
      { ...message, content: '我刚在厨房擦灶台。', type: 'ai', senderId: character.id },
    ], now });
    expect(data.scene.latestRecordedActivity).toMatchObject({ location: '美术馆', recordedAt: now - 500,
      summary: '展厅提前开放，来电者可以直接到门口等', newerThanPresenceAndRoleDialogue: true });
    expect(data.openingContext().recentDialogue.at(-1)?.text).toBe('我刚在厨房擦灶台。');
    const leaving = buildAvatarCallSituation({ chat, character, characters: [character], knownConversations: [], messages: [
      { ...message, content: '展签核完了，我现在在展馆门口。', type: 'ai', senderId: character.id, timestamp: now - 100 },
    ], now });
    expect(leaving.scene.latestRecordedActivity?.newerThanPresenceAndRoleDialogue).toBe(false);
    const update = { ...latest, id: 'gallery-update', createdAt: now - 200,
      summary: '入口改到西门，需要告诉来电者。sourceEventIds: gallery-internal' };
    const revised = buildAvatarCallSituation({ chat: { ...chat, runtimeEventsV2: [earlier, latest, update] },
      character, characters: [character], knownConversations: [], messages: [], now });
    expect(revised.scene.latestRecordedActivity?.summary).toBe('入口改到西门，需要告诉来电者。');
    expect(revised.activityKey).not.toBe(data.activityKey);
    expect(revised.sceneKey).not.toBe(data.sceneKey);
    const anotherLine = buildAvatarCallSituation({ chat, character, characters: [character], knownConversations: [],
      messages: [{ ...message, content: '你到了吗？', timestamp: now + 1 }], now: now + 2 });
    expect(anotherLine.scene.latestRecordedActivity?.newerThanPresenceAndRoleDialogue).toBe(true);
    expect(anotherLine.sceneKey).toBe(data.sceneKey);
  });

  it('invalidates the scene when a newer observation changes which current location has priority', () => {
    const character = createTestCharacter({ id: 'actor', presence: { status: 'online', locationHint: '厨房',
      activity: '收拾灶台', updatedAt: now - 2_000 } });
    const gallery = activity('gallery', '展厅', { createdAt: now - 3_000 });
    const assemble = (events: RuntimeEventV2[]) => buildAvatarCallSituation({
      chat: createTestChat({ id: 'call', type: 'direct', memberIds: [character.id], runtimeEventsV2: events }),
      character, characters: [character], knownConversations: [], messages: [message], now,
    });
    const before = assemble([gallery]);
    const refreshed = assemble([gallery, { ...gallery, id: 'gallery-refreshed', createdAt: now - 1_500 }]);
    const confirmed = assemble([gallery, { ...gallery, id: 'gallery-confirmed', createdAt: now - 500 }]);

    expect(before.scene.currentActivityEvidenceAt).toBe(now - 2_000);
    expect(refreshed.scene.currentActivityEvidenceAt).toBe(now - 1_500);
    expect(refreshed.scene.world).toBe(before.scene.world);
    expect(refreshed.dialogueKey).toBe(before.dialogueKey);
    expect(refreshed.sceneKey).not.toBe(before.sceneKey);
    expect(refreshed.activityKey).not.toBe(before.activityKey);
    expect(confirmed.sceneKey).toBe(refreshed.sceneKey);
    expect(confirmed.activityKey).toBe(refreshed.activityKey);
  });

  it('drops elapsed, future and left-early locations from current scene evidence', () => {
    const character = createTestCharacter({ presence: {
      status: 'online', locationHint: '旧展厅', activity: '收展签', updatedAt: now - 400,
      calendarItemId: 'elapsed',
    } });
    const withTiming = (id: string, location: string, payload: Record<string, unknown>) => {
      const entry = activity(id, location);
      return { ...entry, payload: { ...entry.payload, ...payload } };
    };
    const elapsed = withTiming('elapsed', '旧展厅', { title: '收展签', startAt: now - 120_000, endAt: now - 25_000 });
    const future = withTiming('future', '预留展厅', { title: '布置活动', startAt: now + 60_000, endAt: now + 120_000 });
    const left = withTiming('left', '退场的仓库', { title: '归还物品', participantStates: { actor: 'left_early' } });
    const current = withTiming('current', '阅览室', { title: '整理书刊', startAt: now - 25_000, endAt: now + 30_000 });
    const chat = createTestChat({ id: 'call', type: 'direct', memberIds: [character.id],
      runtimeEventsV2: [elapsed, future, left, current] });
    const inputs = { chat, character, characters: [character], knownConversations: [], messages: [message] };
    const situation = buildAvatarCallSituation({ ...inputs, now });
    expect(situation.scene.latestRecordedActivity?.location).toBe('阅览室');
    expect(situation.scene.currentPresence.location).toBeUndefined();
    expect(situation.scene.world).not.toMatch(/旧展厅|预留展厅|退场的仓库/);
    const later = buildAvatarCallSituation({ ...inputs, now: now + 30_000 });
    expect(later.scene.latestRecordedActivity).toBeUndefined();
    expect(later.scene.world).not.toContain('阅览室');
    expect(later.activityKey).not.toBe(situation.activityKey);
  });

  it('does not reuse locations from an expired other-room activity or an expired away state', () => {
    const character = createTestCharacter({ presence: { status: 'away', updatedAt: now - 90_000,
      unavailableUntil: now - 500, locationHint: '站台' } });
    const recorded = activity('other-reading', '旧阅览室', { conversationId: 'other' });
    const other = createTestChat({ id: 'other', memberIds: [character.id], runtimeEventsV2: [{
      ...recorded, payload: { ...recorded.payload, participantStates: { actor: 'going' }, startAt: now - 120_000, endAt: now - 30_000 },
    }] });
    const data = buildAvatarCallSituation({ chat: createTestChat({ id: 'call', type: 'direct', memberIds: [character.id] }),
      character, characters: [character], knownConversations: [other], messages: [message], now });
    expect(data.scene.latestRecordedActivity).toBeUndefined();
    expect(data.scene.currentPresence.location).toBeUndefined();
    expect(data.scene.world).toContain('current attendance or timing unconfirmed');
    expect(data.scene.world).not.toContain('旧阅览室');
  });

  it('keeps a verified current location ahead of newer plans in other rooms and grounds only shareable completions', () => {
    const character = createTestCharacter({ presence: {
      status: 'online', updatedAt: now - 30_000, activity: '校对展品', locationHint: '北楼工作间', calendarItemId: 'active',
    } });
    const record = (id: string, title: string, place: string, patch: Record<string, unknown>) => ({
      ...activity(id, place, { conversationId: 'other' }),
      payload: {
        calendarItemId: id, title, kind: 'activity', locationHint: place, participantIds: [character.id],
        participantStates: { [character.id]: 'going' }, ...patch,
      },
    });
    const active = record('active', '校对展品', '北楼工作间', {
      status: 'in_progress', startAt: now - 60_000, endAt: now + 60_000,
    });
    const planned = (id: string, title: string, place: string) => ({
      ...record(id, title, place, { status: 'planned', startAt: now + 120_000 }),
      createdAt: now - 2000,
    });
    const completed = record('done', '登记借用的灯具', '前厅', {
      status: 'completed', startAt: now - 120_000, endAt: now - 60_000,
    });
    const privateCompletion = {
      ...record('private-completion', '写完不公开的报告', '内室', { status: 'completed' }),
      visibility: 'moderator_only' as const,
    };
    const expired = record('expired', '核对旧物', '旧仓库', {
      status: 'in_progress', startAt: now - 240_000, endAt: now - 180_000,
    });
    const chat = createTestChat({ id: 'call', type: 'direct', memberIds: [character.id] });
    const outside = createTestChat({ id: 'other', memberIds: [character.id], runtimeEventsV2: [
      active, completed, privateCompletion, { ...expired, createdAt: now - 1000 },
      planned('plan-a', '约好搬桌子', '南厅'), planned('plan-b', '打算查看门牌', '西门'),
    ] });

    const situation = buildAvatarCallSituation({
      chat, character, characters: [character], messages: [message], knownConversations: [outside], now,
    });
    expect(situation.scene.latestRecordedActivity?.location).toBe('北楼工作间');
    expect(situation.scene.currentPresence.location).toBe('北楼工作间');
    expect(situation.scene.world).toContain('校对展品');
    expect(situation.scene.recentCompletedActivities.map(({ title }) => title)).toEqual(['登记借用的灯具']);
    expect(JSON.stringify(situation.openingContext())).not.toContain('不公开的报告');
  });

  it('keeps private and withdrawn dialogue out of both generation paths and their event evidence', () => {
    const character = createTestCharacter();
    const privateMessage: Message = { ...message, id: 'private', type: 'ai', senderId: character.id, content: '私下口令',
      metadata: { visibility: 'private', branching: { nodeId: 'hidden-node' } } };
    const withdrawn: Message = { ...message, id: 'withdrawn', content: '已经撤回的内容',
      metadata: { withdrawal: { withdrawn: true } } };
    const chat = createTestChat({ id: 'call', type: 'direct', memberIds: [character.id], runtimeEventsV2: [
      activity('private-event', '私下地点', { evidenceMessageIds: ['hidden-node'] }),
      activity('withdrawn-event', '撤回地点', { evidenceMessageIds: ['withdrawn'] }),
      activity('shared-event', '共享地点', { evidenceMessageIds: [message.id] }),
    ] });
    const data = buildAvatarCallSituation({ chat, character, characters: [character], knownConversations: [],
      messages: [privateMessage, withdrawn, message], now });
    expect(data.generationInputs.messages).toEqual([message]);
    expect(data.openingContext().recentDialogue.map(({ text }) => text)).toEqual([message.content]);
    expect(data.scene.latestRecordedActivity?.location).toBe('共享地点');
    expect(data.scene.world).not.toMatch(/私下地点|撤回地点/);
  });

  it('uses public evidence from the selected branch of another room only when the source can be resolved', () => {
    const character = createTestCharacter();
    const otherId = 'other';
    const makeEvent = (id: string, location: string, evidenceMessageIds?: string[]) => {
      const event = activity(id, location, { conversationId: otherId, evidenceMessageIds });
      return { ...event, payload: { ...event.payload, participantStates: { actor: 'going' } } };
    };
    const outside = createTestChat({ id: otherId, memberIds: [character.id], runtimeEventsV2: [
      makeEvent('selected-event', '正式场地', ['selected-node']),
      makeEvent('other-event', '另一版本的地点', ['other-node']),
      makeEvent('standalone-event', '独立日程地点'),
    ] });
    outside.messageBranchState = { ...outside.messageBranchState, enabled: true, activeLeafNodeId: 'selected-node' };
    const cached = (id: string): Message => ({ ...message, id, chatId: otherId, metadata: { branching: { nodeId: id, parentNodeId: null } } });
    const args = { chat: createTestChat({ id: 'call', type: 'direct', memberIds: [character.id] }), character,
      characters: [character], messages: [message], knownConversations: [outside], now };
    const warm = buildAvatarCallSituation({ ...args, knownMessageWindows: { [otherId]: { messages: [cached('selected-node'), cached('other-node')] } } });
    expect(warm.scene.world).toContain('正式场地');
    expect(warm.scene.world).toContain('独立日程地点');
    expect(warm.scene.world).not.toContain('另一版本的地点');
    const cold = buildAvatarCallSituation(args);
    expect(cold.scene.world).toContain('独立日程地点');
    expect(cold.scene.world).not.toMatch(/正式场地|另一版本的地点/);
    const [branchEvent] = outside.runtimeEventsV2!;
    const olderOutside = { ...outside, runtimeEventsV2: [{
      ...branchEvent, evidenceMessageIds: undefined, payload: { ...branchEvent.payload, sourceMessageIds: ['other-node'] },
    }, {
      ...branchEvent, id: 'legacy-visible', evidenceMessageIds: undefined,
      payload: { ...branchEvent.payload, sourceMessageIds: ['selected-node'] },
    }] };
    const older = buildAvatarCallSituation({ ...args, knownConversations: [olderOutside],
      knownMessageWindows: { [otherId]: { messages: [cached('selected-node'), cached('other-node')] } } });
    expect(older.knownConversations[0].runtimeEventsV2?.map(({ id }) => id)).toEqual(['legacy-visible']);
  });

  it('keeps an observed location from another room only while its public source is on that room’s active branch', () => {
    const character = createTestCharacter({ id: 'actor', presence: { status: 'online', updatedAt: now - 500,
      locationHint: '车站门口', activity: '等人', sourceMessageId: 'room-source', calendarItemId: 'wait-at-station' } });
    const chat = createTestChat({ id: 'call', type: 'direct', memberIds: [character.id] });
    chat.messageBranchState = { ...chat.messageBranchState, enabled: true, activeLeafNodeId: message.id };
    const entry = activity('wait-at-station', '车站门口', { conversationId: 'other', evidenceMessageIds: ['room-source'] });
    const other = createTestChat({ id: 'other', memberIds: [character.id], runtimeEventsV2: [{ ...entry,
      payload: { ...entry.payload, title: '等人', participantStates: { actor: 'going' },
        startAt: now - 10_000, endAt: now + 20_000 },
    }] });
    const source: Message = { ...message, id: 'room-source', chatId: other.id, type: 'ai', senderId: character.id,
      content: '我在车站门口等人。', metadata: { branching: { nodeId: 'room-source', parentNodeId: null } } };
    const sibling: Message = { ...source, id: 'room-sibling', content: '我现在在阅览室。',
      metadata: { branching: { nodeId: 'room-sibling', parentNodeId: null } } };
    const assemble = (head: string, cached: Message[], at = now) => buildAvatarCallSituation({ chat, character,
      characters: [character], messages: [message], now: at,
      knownConversations: [{ ...other, messageBranchState: { ...other.messageBranchState, enabled: true, activeLeafNodeId: head } }],
      knownMessageWindows: { [other.id]: { messages: cached } },
    });

    const visible = assemble(source.id, [source, sibling]);
    expect(visible.scene.currentPresence.location).toBe('车站门口');
    expect(visible.scene.latestRecordedActivity?.location).toBe('车站门口');
    expect(visible.generationInputs.speaker.presence?.locationHint).toBe('车站门口');
    expect(visible.generationInputs.messages).toEqual([message]);

    for (const hidden of [assemble(sibling.id, [source, sibling]), assemble(source.id, []),
      assemble(source.id, [source], now + 30_000),
      assemble(source.id, [{ ...source, metadata: { ...source.metadata, visibility: 'private' } }])]) {
      expect(hidden.scene.currentPresence.location).toBeUndefined();
      expect(hidden.scene.latestRecordedActivity).toBeUndefined();
      expect(hidden.generationInputs.speaker.presence).toBeUndefined();
      expect(hidden.activityKey).not.toBe(visible.activityKey);
    }
  });

  it('keeps cached sibling evidence and memories distilled from it out of both call paths', () => {
    const chatId = 'call';
    const characterId = 'actor';
    const root = { ...message, id: 'root', metadata: { branching: { nodeId: 'root', parentNodeId: null } } };
    const active: Message = { ...message, id: 'active', metadata: {
      branching: { nodeId: 'active', parentNodeId: 'root' },
      attachments: [{ id: 'active-photo', kind: 'image', status: 'ready', altText: '主线展厅', createdAt: now, updatedAt: now }],
    } };
    const sibling = { ...message, id: 'sibling', clientKey: 'sibling-client', metadata: {
      branching: { nodeId: 'sibling-node', parentNodeId: 'root' },
    }, content: '我们刚才说好去旁支的地点。' };
    const memory = (id: string, sourceEventIds: string[], extra: Partial<MemoryItem> = {}): MemoryItem => ({
      id, sourceEventIds, scope: 'character_self', layer: 'long_term', kind: 'decision', ownerId: characterId,
      text: id, salience: 1, confidence: 1, recency: 1, reinforcementCount: 1, createdAt: now, updatedAt: now, ...extra,
    });
    const shared = { scope: 'relationship', visibility: 'pair_private', subjectIds: [characterId, 'user'] } as const;
    const sharedMemory = (id: string, sources: string[], extra: Partial<MemoryItem> = {}) =>
      memory(id, sources, { ...shared, subjectIds: [...shared.subjectIds], ...extra });
    const raw = sharedMemory('来自旁支的约定', ['sibling-client', 'sibling-node']);
    const distilled = sharedMemory('提炼的旁支约定', ['synthetic-id'], { distilledFromIds: [raw.id] });
    const trail = memory('合并后的旁支证据', [], { evidenceTrail: [{ text: '不可见的旁支证据', sourceEventIds: ['sibling-node'] }] });
    const allowed = sharedMemory('主线共有的约定', ['root']);
    const legacy = memory('手工添加的公开经历', []);
    const character = createTestCharacter({ id: characterId, layeredMemories: [distilled, trail, allowed, legacy] });
    const chat = createTestChat({ id: chatId, type: 'direct', memberIds: [character.id], layeredMemories: [raw] });
    chat.messageBranchState = {
      ...chat.messageBranchState, enabled: true, activeBranchName: 'main', activeLeafNodeId: 'active',
      refs: {
        main: { name: 'main', headNodeId: 'active', createdAt: now, updatedAt: now, version: 1 },
        alternate: { name: 'alternate', headNodeId: 'sibling-node', createdAt: now, updatedAt: now, version: 1 },
        earlier: { name: 'earlier', headNodeId: 'root', createdAt: now, updatedAt: now, version: 1 },
      },
    };
    const args = {
      chat, character, characters: [character], knownConversations: [], messages: [active, sibling], now,
      knownMessageWindows: { [chatId]: { messages: [root, sibling, active] } },
    };
    const situation = buildAvatarCallSituation(args);
    expect(situation.generationInputs.messages.map(({ id }) => id)).toEqual([active.id]);
    expect(situation.sceneMessages).toEqual([active]);
    expect(situation.openingContext().recentDialogue.map(({ text }) => text)).toEqual([active.content]);
    expect(situation.generationInputs.speaker.layeredMemories).toEqual([allowed, legacy]);
    expect(situation.generationInputs.chat.layeredMemories).toEqual([]);
    expect(situation.openingContext().continuity).not.toMatch(/旁支/);
    expect(situation.memoryEvidence).toEqual([allowed.text]);
    expect(character.layeredMemories).toHaveLength(4);
    expect(chat.layeredMemories).toEqual([raw]);

    const withoutSiblingCache = buildAvatarCallSituation({
      ...args, messages: [active], knownMessageWindows: { [chatId]: { messages: [root, active] } },
    });
    expect(withoutSiblingCache.generationInputs.chat.layeredMemories).toEqual([]);
    expect(withoutSiblingCache.openingContext().continuity).not.toMatch(/旁支/);
    expect(withoutSiblingCache.memoryEvidence).toEqual([allowed.text]);

    const missingAncestor = buildAvatarCallSituation({
      ...args, messages: [active], knownMessageWindows: { [chatId]: { messages: [active] } },
    });
    expect(missingAncestor.memoryEvidence).toContain(allowed.text);

    const switched = buildAvatarCallSituation({
      ...args, chat: { ...chat, messageBranchState: { ...chat.messageBranchState, activeBranchName: 'alternate' } },
    });
    expect(switched.generationInputs.messages).toEqual([sibling]);
    expect(switched.sceneMessages).toEqual([sibling]);
    expect(switched.memoryEvidence).toEqual(expect.arrayContaining([raw.text, distilled.text]));
  });
});
