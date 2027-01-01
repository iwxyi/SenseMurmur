import { describe, expect, it } from 'vitest';
import type { Message } from '../../types/message';
import { buildChatRenderItems } from './chatRenderModel';
import {
  buildMessageListRenderItems, callSettlementIds, getAvatarCallBranchEvidence, getUnfinishedAvatarCallIds, isVerifiedAvatarCallMessage, mergeAvatarCallHistory,
} from './messageListRenderItems';
import { getContinuousAiMessageKeys } from './messageListPresentation';
import { shouldMaintainTailAfterMutation } from './messageListTailOwnership';
import { getVisibleNarrativeDisplayBlocks, isNarrativeRevealAllowed } from './messageListPresentation';

function buildMessage(id: string, overrides: Partial<Message> = {}): Message {
  return {
    id,
    chatId: 'chat-1',
    type: 'ai',
    senderId: 'narrator',
    senderName: '旁白',
    content: '',
    emotion: 0,
    timestamp: 1,
    isDeleted: false,
    ...overrides,
  };
}

function buildNarrativeMessage(id: string, overrides: Partial<Message> = {}): Message {
  return buildMessage(id, {
    metadata: {
      narrativeTurn: {
        turnId: id,
        turnKind: 'narrative_beat',
        povActorId: 'narrator',
        blocks: [{
          id: `${id}-narration`,
          actorId: 'narrator',
          actorKind: 'narrator',
          kind: 'prose',
          displayMode: 'paragraph',
          text: '雨还在下，走廊尽头的灯忽明忽暗。',
        }],
      },
    },
    ...overrides,
  });
}

describe('video call timeline', () => {
  const eventRenderFlags = { developerMode: false, showStateEvents: false, showRelationshipEvents: false, showAffectEvents: false, showMemoryDebug: false, showMemoryDistillationEvents: false, showDetailedFactHints: false, showCalendarEvents: false, showLocalInterceptionHints: false, showConflictEvents: false };

  it('looks up each video room once, including legacy records, without billing local voice IDs', () => {
    const first = 'a0123456-0000-4000-8000-000000000000';
    const second = 'a0123456-0000-4000-8000-000000000001';
    const call = { id: 'voice-example', startedAt: 1000, endedAt: 3000 };
    expect(callSettlementIds({ ...call, mode: 'voice' })).toEqual([]);
    expect(callSettlementIds({ ...call, mode: 'video' })).toEqual([]);
    expect(callSettlementIds({ ...call, id: first })).toEqual([first]);
    expect(callSettlementIds({ ...call, videoSessionIds: [first, second, first, 'invalid'] })).toEqual([first, second]);
  });

  it('keeps voice and video turns in a single locally completed call record', () => {
    const call = { id: 'voice-example', startedAt: 1000, mode: 'voice' as const };
    const first = buildMessage('voice-turn', { type: 'user', timestamp: 1100, metadata: { avatarCall: call } });
    const second = buildMessage('video-turn', { type: 'ai', timestamp: 2000, metadata: { avatarCall: { ...call, mode: 'video' } } });
    const end = buildMessage('end', { type: 'system', timestamp: 3000, metadata: { avatarCall: { ...call, mode: 'video', endedAt: 3000, videoSessionIds: ['a0123456-0000-4000-8000-000000000000'] } } });
    expect(getUnfinishedAvatarCallIds([first, second])).toEqual([]);
    expect(buildMessageListRenderItems({ messages: [first, second, end], eventRenderFlags, showDeveloperDetails: false })).toMatchObject([
      { renderKind: 'avatar-call', callRecord: { mode: 'video', endedAt: 3000, videoSessionIds: ['a0123456-0000-4000-8000-000000000000'] }, callMessages: [{ message: first }, { message: second }] },
    ]);
  });

  it('recovers a single call card from confirmed duration and anchors only on visible messages', () => {
    const call = { id: 'a0123456-0000-4000-8000-000000000000', startedAt: 1000 };
    const start = buildMessage('call-start', { type: 'system', metadata: { avatarCall: call } });
    const utterance = buildMessage('utterance', { type: 'user', timestamp: 2000, content: '明天上午见。', metadata: { avatarCall: call } });
    const end = buildMessage('call-end', { type: 'system', timestamp: 4000, metadata: { avatarCall: { ...call, endedAt: 4000 } } });
    const recovered = { ...call, endedAt: 3000, estimated: true };
    const render = (messages: Message[], recoveredCalls = [recovered]) => buildMessageListRenderItems({
      messages, recoveredCalls, eventRenderFlags, showDeveloperDetails: false,
    });

    expect(getUnfinishedAvatarCallIds([start, utterance])).toEqual([call.id]);
    expect(getUnfinishedAvatarCallIds([start, utterance, end])).toEqual([]);
    expect(render([start, utterance], [])).toMatchObject([{ message: { id: utterance.id }, renderKind: 'bubble' }]);
    expect(render([start, utterance])).toMatchObject([{ renderKind: 'avatar-call', callRecord: recovered, callMessages: [{ message: utterance }] }]);
    expect(render([start])).toMatchObject([{ renderKind: 'avatar-call', callMessages: [] }]);
    expect(render([start, utterance, end])).toMatchObject([{ renderKind: 'avatar-call', callRecord: { endedAt: 4000 } }]);
    expect(render([{ ...utterance, isDeleted: true }])).toEqual([]);
  });

  it('does not request cloud records for legacy room identifiers and still folds locally completed calls', () => {
    const legacy = { id: 'local-call,old', startedAt: 1000 };
    const valid = { id: 'a0123456-0000-4000-8000-000000000001', startedAt: 1000 };
    const oldMessage = buildMessage('legacy', { content: '旧通话', metadata: { avatarCall: legacy } });
    const newMessage = buildMessage('cloud', { metadata: { avatarCall: valid } });
    expect(getUnfinishedAvatarCallIds([oldMessage, newMessage])).toEqual([valid.id]);

    const legacyEnd = buildMessage('legacy-ended', {
      type: 'system', timestamp: 2000, metadata: { avatarCall: { ...legacy, endedAt: 2000 } },
    });
    expect(buildMessageListRenderItems({
      messages: [oldMessage, legacyEnd], eventRenderFlags, showDeveloperDetails: false,
    })).toMatchObject([
      { renderKind: 'avatar-call', callRecord: { id: legacy.id, endedAt: 2000 }, callMessages: [{ message: oldMessage }] },
    ]);
  });

  it('folds only the visible transcript for a completed call and keeps ordinary and incomplete turns visible', () => {
    const avatarCall = { id: 'call-a', startedAt: 1000 };
    const messages = [
      buildMessage('question', { type: 'user', content: '明天见。', timestamp: 2000, metadata: { avatarCall } }),
      buildMessage('ordinary', { senderId: 'character-1', senderName: '小鱼', content: '普通聊天', timestamp: 3000 }),
      buildMessage('answer', { content: '我会记得。', timestamp: 4000, metadata: { avatarCall } }),
      buildMessage('other-branch', { isDeleted: true, timestamp: 4500, metadata: { avatarCall } }),
      buildMessage('call-end', { type: 'system', timestamp: 5000, metadata: { avatarCall: { ...avatarCall, endedAt: 5000 } } }),
      buildMessage('interrupted', { senderId: 'character-1', senderName: '小鱼', content: '刚才说到哪？', timestamp: 6000, metadata: { avatarCall: { id: 'call-b', startedAt: 5200 } } }),
    ];
    const items = buildMessageListRenderItems({
      messages, showDeveloperDetails: false,
      eventRenderFlags,
    });
    expect(items.map(({ message, renderKind }) => [message.id, renderKind])).toEqual([
      ['ordinary', 'bubble'], ['call-end', 'avatar-call'], ['interrupted', 'bubble'],
    ]);
    expect(items[1].callMessages?.map(({ message }) => message.content)).toEqual(['明天见。', '我会记得。']);
    expect(messages[0].content).toBe('明天见。');
  });

  it('fills a missing reply inside the visible call range while excluding sibling branches and duplicates', () => {
    const avatarCall = { id: 'call-a', startedAt: 1000 };
    const node = (id: string, parentNodeId: string | null, timestamp: number) => buildMessage(id, {
      timestamp, metadata: { avatarCall, branching: { nodeId: id, parentNodeId } },
    });
    const earlier = node('earlier', null, 1100);
    const visible = { ...node('local-visible', 'earlier', 1200), serverId: 'server-visible' };
    const serverCopy = { ...visible, id: 'server-visible' };
    const missingReply = node('missing-reply', 'local-visible', 1250);
    const later = node('later', 'missing-reply', 1300);
    const alternative = node('side', 'local-visible', 1400);
    const unrelated = node('ordinary', 'later', 1500);
    unrelated.metadata = { branching: unrelated.metadata?.branching };
    const chat = { messageBranchState: { enabled: true, activeBranchName: 'main', activeLeafNodeId: 'ordinary',
      refs: { main: { headNodeId: 'ordinary' }, sibling: { headNodeId: 'side' } } } };
    const visibleItems = buildChatRenderItems([visible, later, alternative]);
    const result = mergeAvatarCallHistory(avatarCall.id, [earlier, serverCopy, missingReply, later, alternative, unrelated], {
      chat, messages: [visible, later],
    }, visibleItems);
    expect(result.map(({ message }) => message.id)).toEqual(['earlier', 'local-visible', 'missing-reply', 'later']);
    expect(result[1]).toBe(visibleItems[0]);
    expect(result[3]).toBe(visibleItems[1]);
    const partial = [earlier, visible, later, alternative, unrelated];
    const evidence = getAvatarCallBranchEvidence(chat, partial);
    expect([visible, later, alternative].filter((message) => isVerifiedAvatarCallMessage(message, evidence))).toEqual([later]);
    expect(isVerifiedAvatarCallMessage({ ...visible, metadata: { avatarCall } }, evidence)).toBe(true);
    expect(mergeAvatarCallHistory(avatarCall.id, partial, { chat, messages: partial }, visibleItems)
      .map(({ message }) => message.id)).toEqual([later.id]);
  });
});

describe('MessageList narrative reveal eligibility', () => {
  it('groups adjacent AI bubbles from the same character, but not separated or stale messages', () => {
    const items = buildMessageListRenderItems({
      messages: [
        buildMessage('one', { senderId: 'char-1', timestamp: 1_000 }),
        buildMessage('two', { senderId: 'char-1', timestamp: 2_000 }),
        buildMessage('three', { senderId: 'char-2', timestamp: 3_000 }),
        buildMessage('four', { senderId: 'char-2', timestamp: 100_000 }),
      ],
      eventRenderFlags: { developerMode: false, showStateEvents: false, showRelationshipEvents: false, showAffectEvents: false, showMemoryDebug: false, showMemoryDistillationEvents: false, showDetailedFactHints: false, showCalendarEvents: false, showLocalInterceptionHints: false, showConflictEvents: false },
      showDeveloperDetails: false,
    });

    expect(getContinuousAiMessageKeys(items)).toEqual(new Set([items[1].key]));
  });

  it('requires an explicit live story node key for node animation', () => {
    const [item] = buildChatRenderItems([
      buildNarrativeMessage('story-live', { clientKey: 'client-story-live', serverId: 'server-story-live', timestamp: 2 }),
    ]);

    expect(item).toBeTruthy();
    expect(isNarrativeRevealAllowed({ item, revealMessageKeys: new Set() })).toBe(false);
    expect(isNarrativeRevealAllowed({ item, revealMessageKeys: new Set(['other-message']) })).toBe(false);
    expect(isNarrativeRevealAllowed({ item, revealMessageKeys: new Set(['client-story-live']) })).toBe(true);
    expect(isNarrativeRevealAllowed({ item, revealMessageKeys: new Set(['server-story-live']) })).toBe(true);
  });

  it('flattens story narrative blocks into separate virtual rows', () => {
    const items = buildMessageListRenderItems({
      messages: [
        buildNarrativeMessage('story-node', {
          metadata: {
            narrativeTurn: {
              turnId: 'story-node',
              turnKind: 'narrative_beat',
              povActorId: 'narrator',
              blocks: [
                {
                  id: 'story-node-prose',
                  actorId: 'narrator',
                  actorKind: 'narrator',
                  kind: 'prose',
                  displayMode: 'paragraph',
                  text: '雨还在下。',
                },
                {
                  id: 'story-node-line',
                  actorId: 'char-1',
                  actorKind: 'character',
                  kind: 'dialogue',
                  displayMode: 'bubble',
                  text: '别回头。',
                },
              ],
            },
          },
        }),
      ],
      eventRenderFlags: {
        developerMode: false,
        showStateEvents: false,
        showRelationshipEvents: false,
        showAffectEvents: false,
        showMemoryDebug: false,
        showMemoryDistillationEvents: false,
        showDetailedFactHints: false,
        showCalendarEvents: false,
        showLocalInterceptionHints: false,
        showConflictEvents: false,
      },
      showDeveloperDetails: false,
    });

    expect(items.map((item) => item.renderKind)).toEqual([
      'narrative-block',
      'narrative-block',
    ]);
    expect(items[0]).toMatchObject({ key: expect.stringContaining(':block:story-node-prose') });
    expect(items[1]).toMatchObject({ key: expect.stringContaining(':block:story-node-line') });
  });

  it('hides developer-only story panels from the normal narrative stream', () => {
    const systemPanelOnly = buildMessage('choice-diagnostic', {
      metadata: {
        narrativeTurn: {
          turnId: 'choice-diagnostic',
          turnKind: 'choice_prompt',
          povActorId: 'narrator',
          blocks: [{
            id: 'choice-diagnostic-panel',
            actorId: 'narrator',
            actorKind: 'system',
            kind: 'system_note',
            displayMode: 'system_panel',
            text: '新的抉择点\n前情：走廊尽头还有脚步声。',
          }],
        },
        storyChoices: [
          { label: '让林医生推门查看脚步声来源', prompt: '林医生推门查看脚步声来源' },
          { label: '让护士守在楼梯口观察退路', prompt: '护士守住楼梯口' },
        ],
      },
    });

    expect(getVisibleNarrativeDisplayBlocks(systemPanelOnly, false)).toEqual([]);
    expect(getVisibleNarrativeDisplayBlocks(systemPanelOnly, true)).toEqual([
      expect.objectContaining({ displayMode: 'system_panel', text: expect.stringContaining('新的抉择点') }),
    ]);
  });
});

describe('MessageList tail ownership', () => {
  it('keeps a viewport at the tail across streaming growth', () => {
    expect(shouldMaintainTailAfterMutation({
      autoStickToBottom: true,
      wasPinnedBeforeMutation: true,
      isUserPointerHeld: false,
    })).toBe(true);
  });

  it('does not move a reader who is above the tail, even without a new input event', () => {
    expect(shouldMaintainTailAfterMutation({
      autoStickToBottom: true,
      wasPinnedBeforeMutation: false,
      isUserPointerHeld: false,
    })).toBe(false);
  });

  it('does not follow tail changes when automatic tail following is disabled', () => {
    expect(shouldMaintainTailAfterMutation({
      autoStickToBottom: false,
      wasPinnedBeforeMutation: true,
      isUserPointerHeld: false,
    })).toBe(false);
  });

  it('does not move the viewport while a user is holding the chat surface', () => {
    expect(shouldMaintainTailAfterMutation({
      autoStickToBottom: true,
      wasPinnedBeforeMutation: true,
      isUserPointerHeld: true,
    })).toBe(false);
  });
});
