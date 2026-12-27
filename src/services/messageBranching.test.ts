import { describe, expect, it, vi } from 'vitest';
import type { GroupChat } from '../types/chat';
import type { Message } from '../types/message';
import {
  buildBranchStateWithHead,
  buildMessageBranchVersionInfoByMessageId,
  createMessageRevisionDraft,
  attachMessageToActiveBranch,
  forkBranchState,
  getRevisionSiblingIndex,
  collectActiveBranchEvidence,
  switchRevisionState,
  storedBranchHead,
  isMessageBranchingEnabled,
  projectActiveBranchMessages,
  resolveMessageBranchNodes,
} from './messageBranching';

function chat(overrides: Partial<GroupChat> = {}): GroupChat {
  return {
    id: 'chat-1', type: 'group', mode: 'open_chat',
    sessionKind: { topology: 'group', family: 'conversation', scenarioId: 'open-chat', surfaceProfile: 'text' },
    modeConfig: { freeSpeaking: true, allowInterruptions: true, allowPrivateThreads: true, allowDirectorInterventions: true, showRoleActions: true },
    modeState: { phase: 'free' }, name: 'test', topic: 'test', style: 'free', runtimeEvolutionIntensity: 'balanced',
    memberIds: ['user'], speed: 1, isActive: true, allowIntervention: true, showRoleActions: true, topicSeed: '',
    governance: { ownerCharacterId: null, adminCharacterIds: [], autoModeration: false, allowMute: true, allowPrivateThreads: true },
    dramaRules: { allowCliques: false, allowMockery: false, allowAlliances: true, allowContempt: false },
    worldState: { phase: 'idle', mood: '', focus: '', recentEvent: '', conflictAxes: [] },
    directorControls: { allowSpeakAs: true, allowDirectorMode: true, allowEventInjection: true, allowForcedReply: true },
    createdAt: 1, updatedAt: 1, lastMessageAt: 1, ...overrides,
  };
}

function message(id: string, type: Message['type'], parentNodeId: string | null, sequence: number, content = id, revisionOfNodeId?: string): Message {
  return {
    id, clientKey: id, chatId: 'chat-1', type, senderId: type === 'user' ? 'user' : 'char', senderName: type === 'user' ? '我' : '角色', content, emotion: 0, timestamp: sequence,
    isDeleted: false,
    metadata: { branching: { nodeId: id, parentNodeId, rootNodeId: parentNodeId ? 'root' : id, sequence, ...(revisionOfNodeId ? { revisionOfNodeId } : {}) } },
  };
}

describe('messageBranching v2', () => {
  it('uses the same committed tail for memory and the next append, ignoring stale leaf aliases', () => {
    const state = { ...buildBranchStateWithHead(null, 'u'), activeLeafNodeId: 'obsolete' };
    const current = chat({ messageBranchState: state });
    const rows = [message('u', 'user', null, 1), message('a', 'ai', 'u', 2)];
    expect([...collectActiveBranchEvidence(current, rows, () => true)]).toEqual(['a', 'u']);
    expect(attachMessageToActiveBranch(current, rows, { id: 'next' }).metadata?.branching).toMatchObject({ parentNodeId: 'a', appendBranch: 'main' });
    expect(buildBranchStateWithHead(state, 'u').stateVersion).toBe(state.stateVersion);
    expect(storedBranchHead(buildBranchStateWithHead(state, null))).toBeNull();
  });

  it('returns to the chosen nested revision after reload and refuses a missing saved child', () => {
    const rows = [message('root', 'user', null, 1), message('left', 'ai', 'root', 2),
      message('chosen', 'user', 'left', 3), message('newer', 'user', 'left', 4, 'edit', 'chosen'),
      message('right', 'ai', 'root', 5, 'alternate', 'left')];
    const current = chat({ messageBranchState: buildBranchStateWithHead(null, 'chosen') });
    const nodes = resolveMessageBranchNodes(rows);
    current.messageBranchState = JSON.parse(JSON.stringify(switchRevisionState(current, nodes, 'right')));
    expect(storedBranchHead(current.messageBranchState)).toBe('right');
    expect(switchRevisionState(current, nodes.filter(node => node.nodeId !== 'chosen'), 'left')).toBeNull();
    expect(storedBranchHead(switchRevisionState(current, nodes.reverse(), 'left'))).toBe('chosen');
  });

  it('keeps a linear group conversation with standalone events and an unbranched opening without reporting disconnected history', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const opening = { ...message('linear-opening', 'god', null, 1), metadata: undefined };
      let current = chat({ messageBranchState: { enabled: true } });
      const messages: Message[] = [opening];
      const expectCompleteTimeline = () => {
        expect(projectActiveBranchMessages(current, messages).map((item) => item.id)).toEqual(messages.map((item) => item.id));
      };
      expectCompleteTimeline();
      let parent: string | null = null;
      for (let turn = 0; turn < 16; turn += 1) {
        const reply = message(`linear-reply-${turn}`, 'ai', parent, turn * 2 + 2);
        messages.push(reply);
        current = { ...current, messageBranchState: buildBranchStateWithHead(current.messageBranchState, reply.id) };
        expectCompleteTimeline();
        messages.push({ ...message(`linear-event-${turn}`, 'event', null, turn * 2 + 3), metadata: undefined });
        expectCompleteTimeline();
        parent = reply.id;
      }
      const reloaded = JSON.parse(JSON.stringify(messages)) as Message[];
      expect(projectActiveBranchMessages(current, reloaded).map((item) => item.id)).toEqual(messages.map((item) => item.id));
      expect(error).not.toHaveBeenCalled();
    } finally { error.mockRestore(); }
  });

  it('shows severed historical roots chronologically and reports the contraction without developer mode', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const messages = [message('severed-ai', 'ai', null, 1), message('severed-user', 'user', null, 2), message('severed-reply', 'ai', null, 3)];
      const current = chat({ messageBranchState: buildBranchStateWithHead({ enabled: true }, 'severed-reply') });
      expect(projectActiveBranchMessages(current, messages).map((item) => item.id)).toEqual(messages.map((item) => item.id));
      expect(error).toHaveBeenCalledWith(expect.stringContaining('[dev:message-branch:projection-fallback] error'));
      expect(error.mock.calls[0]?.[0]).toContain('reason=disconnected-history');
      expect(error.mock.calls[0]?.[0]).toContain('fallbackMessages=3');
    } finally { error.mockRestore(); }
  });

  it('uses the stable timeline on a partial window while excluding known alternative revisions and descendants', () => {
    const messages = [message('selected', 'ai', 'unloaded', 2), message('alternative', 'ai', 'unloaded', 3, 'other', 'selected'), message('other-tail', 'user', 'alternative', 4)];
    const current = chat({ messageBranchState: buildBranchStateWithHead({ enabled: true }, 'selected') });
    const fallback = [message('unloaded', 'user', null, 1), messages[0]];
    expect(projectActiveBranchMessages(current, messages, { fallbackMessages: fallback }).map((item) => item.id)).toEqual(['unloaded', 'selected']);
  });

  it('falls back for cycles instead of returning an incomplete ancestor traversal', () => {
    const messages = [message('cycle-history', 'user', null, 1), message('cycle-a', 'ai', 'cycle-b', 2), message('cycle-b', 'user', 'cycle-a', 3)];
    const current = chat({ messageBranchState: buildBranchStateWithHead({ enabled: true }, 'cycle-b') });
    expect(projectActiveBranchMessages(current, messages).map((item) => item.id)).toEqual(messages.map((item) => item.id));
  });

  it('does not restore deleted messages from the stable fallback', () => {
    const removed = message('removed-prefix', 'user', null, 1);
    const tail = message('deleted-test-tail', 'ai', 'missing-prefix', 2);
    const current = chat({ messageBranchState: buildBranchStateWithHead({ enabled: true }, tail.id) });
    expect(projectActiveBranchMessages(current, [{ ...removed, isDeleted: true }, tail], { fallbackMessages: [removed, tail] }).map((item) => item.id)).toEqual([tail.id]);
  });

  it('excludes sibling paths even when their shared ancestor is outside the window and no revision label exists', () => {
    const nodes = [message('window-a', 'ai', 'window-missing', 1), message('window-b', 'ai', 'window-missing', 2), message('window-b-tail', 'user', 'window-b', 3)];
    const current = chat({ messageBranchState: buildBranchStateWithHead({ enabled: true }, 'window-a') });
    expect(projectActiveBranchMessages(current, nodes).map((item) => item.id)).toEqual(['window-a']);
  });

  it('does not discard a potentially shared prefix of an inactive ref when the active bridge is unloaded', () => {
    const nodes = [message('shared-prefix', 'user', null, 1), message('original-ref', 'ai', 'shared-prefix', 2), message('active-with-gap', 'ai', 'unloaded-bridge', 3)];
    let state = buildBranchStateWithHead({ enabled: true }, 'active-with-gap');
    state = forkBranchState(state, 'original-ref', 'original');
    const current = chat({ messageBranchState: state });
    expect(projectActiveBranchMessages(current, nodes).map((item) => item.id)).toContain('shared-prefix');
  });

  it('retains the legacy prefix after multiple new messages acquire branch edges', () => {
    const legacy = [message('old-user', 'user', null, 1), message('old-ai', 'ai', null, 2)].map((item) => ({ ...item, metadata: undefined }));
    const messages = [...legacy, message('u2', 'user', 'old-ai', 3), message('a2', 'ai', 'u2', 4), message('revision', 'ai', 'u2', 5, '另一回复', 'a2')];
    const current = chat({ messageBranchState: buildBranchStateWithHead({ enabled: true }, 'a2') });
    expect(projectActiveBranchMessages(current, messages).map((item) => item.id)).toEqual(['old-user', 'old-ai', 'u2', 'a2']);
  });

  it('preserves an unloaded active parent across alternating sends and reload', () => {
    let current = chat({ messageBranchState: buildBranchStateWithHead({ enabled: true }, 'a1') });
    const first = message('a1', 'ai', null, 1);
    const draft = attachMessageToActiveBranch(current, [], { ...message('u2', 'user', null, 2), metadata: undefined });
    expect(draft.metadata?.branching?.parentNodeId).toBe('a1');
    current = { ...current, messageBranchState: buildBranchStateWithHead(current.messageBranchState, draft.metadata!.branching!.nodeId!) };
    const reply = attachMessageToActiveBranch(current, [draft], { ...message('a2', 'ai', null, 3), metadata: undefined });
    current = { ...current, messageBranchState: buildBranchStateWithHead(current.messageBranchState, reply.metadata!.branching!.nodeId!) };
    const reloaded = JSON.parse(JSON.stringify([first, draft, reply])) as Message[];
    expect(projectActiveBranchMessages(current, reloaded).map((item) => item.id)).toEqual(['a1', 'u2', 'a2']);
  });

  it('continues a fresh direct chat from the saved replies when the main head lags behind', () => {
    const current = chat({ type: 'direct', messageBranchState: buildBranchStateWithHead(null, 'u1') });
    const messages = [message('u1', 'user', null, 1), message('a1', 'ai', 'u1', 2), message('a2', 'ai', 'a1', 3)];
    expect(projectActiveBranchMessages(current, [...messages].reverse())).toEqual(messages);
    const next = attachMessageToActiveBranch(current, messages, { id: 'u2', type: 'user' });
    expect(next.metadata?.branching?.parentNodeId).toBe('a2');
    current.messageBranchState = forkBranchState(current.messageBranchState, 'a2', 'saved');
    expect(projectActiveBranchMessages(current, messages)).toEqual(messages.slice(0, 1));
  });

  it('restores alternating turns after reload without crossing revisions or pending previews', () => {
    const current = chat({ type: 'direct', messageBranchState: buildBranchStateWithHead(null, 'u1') });
    const history = [message('u1', 'user', null, 1), message('a1', 'ai', 'u1', 2),
      message('u2', 'user', 'a1', 3), message('a2', 'ai', 'u2', 4)];
    const reloaded: Message[] = JSON.parse(JSON.stringify(history)).reverse();
    const preview = { ...message('preview', 'ai', 'a2', 5), isStreaming: true };
    expect(projectActiveBranchMessages(current, [...reloaded, preview])).toEqual(history);
    expect(attachMessageToActiveBranch(current, reloaded, { id: 'u3' }).metadata?.branching?.parentNodeId).toBe('a2');
    const alternate = message('alt', 'ai', 'u1', 6, 'other', 'a1');
    current.messageBranchState = buildBranchStateWithHead(current.messageBranchState, 'alt');
    expect(projectActiveBranchMessages(current, [...reloaded, alternate])).toEqual([history[0], alternate]);
    expect(attachMessageToActiveBranch(current, [...reloaded, alternate], { id: 'u3' }).metadata?.branching?.parentNodeId).toBe('alt');
  });

  it('projects only the active ref ancestor path', () => {
    const messages = [message('u1', 'user', null, 1), message('a1', 'ai', 'u1', 2), message('u2', 'user', 'a1', 3), message('a2', 'ai', 'u2', 4)];
    const state = buildBranchStateWithHead({ enabled: true }, 'a2');
    expect(projectActiveBranchMessages(chat({ messageBranchState: state }), messages).map((item) => item.id)).toEqual(['u1', 'a1', 'u2', 'a2']);
  });

  it('switches refs without changing the node graph', () => {
    const messages = [message('u1', 'user', null, 1), message('a1', 'ai', 'u1', 2), message('a2', 'ai', 'u1', 3, '另一种回答', 'a1')];
    let state = buildBranchStateWithHead({ enabled: true }, 'a1');
    state = forkBranchState(state, 'a1', 'original');
    state = buildBranchStateWithHead(state, 'a2', 'main');
    expect(projectActiveBranchMessages(chat({ messageBranchState: state }), messages).map((item) => item.id)).toEqual(['u1', 'a2']);
    expect(projectActiveBranchMessages(chat({ messageBranchState: { ...state, activeBranchName: 'original' } }), messages).map((item) => item.id)).toEqual(['u1', 'a1']);
    expect(resolveMessageBranchNodes(messages)).toHaveLength(3);
  });

  it.each(['follow-up', 'reply'])('keeps only the selected revision after deleting %s', (deletedId) => {
    const prefix = message('prefix', 'ai', null, 1);
    const revisions = Array.from({ length: 4 }, (_, index) => message(
      `revision-${index}`, 'user', prefix.id, index + 2, `版本 ${index + 1}`, index ? 'revision-0' : undefined,
    ));
    const selected = revisions[3];
    const followUp = { ...message('follow-up', 'ai', selected.id, 6), serverId: 'cloud-follow-up' };
    const reply = message('reply', 'user', followUp.serverId, 7);
    let state = buildBranchStateWithHead({ enabled: true }, reply.id);
    for (const revision of revisions.slice(0, -1)) state = forkBranchState(state, revision.id, revision.id);
    const current = chat({ messageBranchState: state });
    const beforeDeletion = [prefix, selected, followUp, reply];
    const messages = [prefix, ...revisions, followUp, reply].map((item) => ({ ...item, isDeleted: item.id === deletedId }));

    expect(projectActiveBranchMessages(current, messages, { fallbackMessages: beforeDeletion }).map((item) => item.id))
      .toEqual(beforeDeletion.filter((item) => item.id !== deletedId).map((item) => item.id));
    expect(getRevisionSiblingIndex(current, messages, selected.id)).toBe('4/4');
    const original = chat({ messageBranchState: { ...state, activeBranchName: revisions[0].id } });
    expect(projectActiveBranchMessages(original, messages).map((item) => item.id)).toEqual([prefix.id, revisions[0].id]);
  });

  it('keeps a deleted parent revision selectable and preserves both child revisions and their replies', () => {
    const messages = [
      message('shared', 'user', null, 1),
      { ...message('parent', 'ai', 'shared', 2), isDeleted: true },
      message('other-parent', 'ai', 'shared', 3, '另一父版本', 'parent'),
      message('child', 'user', 'parent', 4),
      message('child-reply', 'ai', 'child', 5),
      message('edited-child', 'user', 'parent', 6, '另一子版本', 'child'),
      message('edited-child-reply', 'ai', 'edited-child', 7),
    ];
    let state = buildBranchStateWithHead({ enabled: true }, 'edited-child-reply');
    state = forkBranchState(state, 'child-reply', 'original-child');
    state = forkBranchState(state, 'other-parent', 'other-parent');
    for (const [name, child, reply] of [
      ['main', 'edited-child', 'edited-child-reply'],
      ['original-child', 'child', 'child-reply'],
    ]) {
      const current = chat({ messageBranchState: { ...state, activeBranchName: name } });
      expect(projectActiveBranchMessages(current, messages).map((item) => item.id)).toEqual(['shared', child, reply]);
      const info = buildMessageBranchVersionInfoByMessageId(current, messages, [child, 'parent']);
      expect(info.parent).toBeUndefined();
      expect(info[child]).toMatchObject([
        { revisionNodeId: 'parent', index: 1, total: 2, isActive: true, nodeIds: ['parent', 'other-parent'] },
        { revisionNodeId: child, index: child === 'child' ? 1 : 2, total: 2, isActive: true, nodeIds: ['child', 'edited-child'] },
      ]);
    }
    const other = chat({ messageBranchState: { ...state, activeBranchName: 'other-parent' } });
    expect(projectActiveBranchMessages(other, messages).map((item) => item.id)).toEqual(['shared', 'other-parent']);
    expect(buildMessageBranchVersionInfoByMessageId(other, messages, ['other-parent'])['other-parent']).toMatchObject([
      { revisionNodeId: 'other-parent', index: 2, total: 2, nodeIds: ['parent', 'other-parent'] },
    ]);
  });

  it('puts the switch on a surviving reply when both parent and child revisions are deleted', () => {
    const messages = [
      message('prefix', 'user', null, 1),
      { ...message('parent', 'ai', 'prefix', 2), isDeleted: true },
      message('alternate-parent', 'ai', 'prefix', 3, '另一父版本', 'parent'),
      { ...message('child', 'user', 'parent', 4), isDeleted: true },
      message('reply', 'ai', 'child', 5),
      message('alternate-child', 'user', 'parent', 6, '另一子版本', 'child'),
    ];
    const current = chat({ messageBranchState: buildBranchStateWithHead({ enabled: true }, 'reply') });
    expect(projectActiveBranchMessages(current, messages).map((item) => item.id)).toEqual(['prefix', 'reply']);
    expect(buildMessageBranchVersionInfoByMessageId(current, messages, ['reply']).reply).toMatchObject([
      { revisionNodeId: 'parent', nodeIds: ['parent', 'alternate-parent'] },
      { revisionNodeId: 'child', nodeIds: ['child', 'alternate-child'] },
    ]);
  });

  it('preserves both child paths when their shared parent message is deleted', () => {
    const messages = [
      { ...message('shared-parent', 'user', null, 1), isDeleted: true },
      message('first-child', 'ai', 'shared-parent', 2),
      message('first-reply', 'user', 'first-child', 3),
      message('second-child', 'ai', 'shared-parent', 4, '另一子版本', 'first-child'),
      message('second-reply', 'user', 'second-child', 5),
    ];
    let state = buildBranchStateWithHead({ enabled: true }, 'second-reply');
    state = forkBranchState(state, 'first-reply', 'original');
    const reloaded = JSON.parse(JSON.stringify(messages)) as Message[];
    const selected = chat({ messageBranchState: state });
    const original = chat({ messageBranchState: { ...state, activeBranchName: 'original' } });
    expect(projectActiveBranchMessages(selected, reloaded).map((item) => item.id)).toEqual(['second-child', 'second-reply']);
    expect(getRevisionSiblingIndex(selected, reloaded, 'second-child')).toBe('2/2');
    expect(projectActiveBranchMessages(original, reloaded).map((item) => item.id)).toEqual(['first-child', 'first-reply']);
    expect(getRevisionSiblingIndex(original, reloaded, 'first-child')).toBe('1/2');
  });

  it('omits a deleted revision without visible descendants while retaining the other versions', () => {
    const messages = [
      message('prefix', 'ai', null, 1),
      { ...message('deleted-original', 'user', 'prefix', 2), isDeleted: true },
      message('edit-1', 'user', 'prefix', 3, '第一次编辑', 'deleted-original'),
      message('edit-2', 'user', 'prefix', 4, '第二次编辑', 'deleted-original'),
    ];
    const current = chat({ messageBranchState: buildBranchStateWithHead({ enabled: true }, 'edit-2') });
    expect(projectActiveBranchMessages(current, messages).map((item) => item.id)).toEqual(['prefix', 'edit-2']);
    expect(buildMessageBranchVersionInfoByMessageId(current, messages, ['edit-2'])['edit-2']).toMatchObject([
      { revisionNodeId: 'edit-2', index: 2, total: 2, nodeIds: ['edit-1', 'edit-2'] },
    ]);
  });

  it('treats siblings under one parent as revisions', () => {
    const messages = [message('u1', 'user', null, 1), message('a1', 'ai', 'u1', 2), message('a2', 'ai', 'u1', 3, '新回答', 'a1')];
    const state = buildBranchStateWithHead({ enabled: true }, 'a2');
    const info = buildMessageBranchVersionInfoByMessageId(chat({ messageBranchState: state }), messages, ['a1', 'a2']);
    expect(info.a1).toMatchObject([{ index: 1, total: 2, isActive: false }]);
    expect(info.a2).toMatchObject([{ index: 2, total: 2, isActive: true }]);
    expect(getRevisionSiblingIndex(chat({ messageBranchState: state }), messages, 'a2')).toBe('2/2');
  });

  it('creates a new immutable sibling revision draft', () => {
    const source = message('a1', 'ai', 'u1', 2, '旧回答');
    const draft = createMessageRevisionDraft({ sourceMessage: source, parentNodeId: 'u1', content: '新回答', nodeId: 'a2' });
    expect(draft.content).toBe('新回答');
    expect(draft.metadata?.branching).toMatchObject({ nodeId: 'a2', parentNodeId: 'u1', revisionOfNodeId: 'a1' });
    expect(source.content).toBe('旧回答');
  });

  it('does not infer parent links from array order', () => {
    const messages = [message('a2', 'ai', null, 2), message('a1', 'ai', null, 1)];
    expect(resolveMessageBranchNodes(messages).map((node) => node.parentNodeId)).toEqual([null, null]);
  });

  it('does not expose sibling timeline when an ancestor is outside the window', () => {
    const messages = [message('tail', 'ai', 'missing-parent', 3), message('other', 'user', null, 4)];
    const state = buildBranchStateWithHead({ enabled: true }, 'tail');
    expect(projectActiveBranchMessages(chat({ messageBranchState: state }), messages).map((item) => item.id)).toEqual(['tail', 'other']);
  });

  it('disables branching for explicit stateful scenarios', () => {
    expect(isMessageBranchingEnabled(chat())).toBe(true);
    expect(isMessageBranchingEnabled(chat({ messageBranchState: { enabled: false } }))).toBe(false);
    expect(isMessageBranchingEnabled(chat({ mode: 'scripted_play', sessionKind: { topology: 'group', family: 'conversation', scenarioId: 'story-reader', surfaceProfile: 'hybrid' } }))).toBe(false);
  });

  it('honors explicit v2 state for chats without a scenario id', () => {
    const plainChat = chat({
      // Simulate legacy persisted data written before scenarioId became required.
      sessionKind: { topology: 'group', family: 'conversation', surfaceProfile: 'text' } as GroupChat['sessionKind'],
      messageBranchState: { enabled: true },
    });
    const messages = [message('u1', 'user', null, 1), message('a1', 'ai', 'u1', 2), message('a2', 'ai', 'u1', 3)];
    const state = buildBranchStateWithHead(plainChat.messageBranchState, 'a2');
    expect(isMessageBranchingEnabled(plainChat)).toBe(true);
    expect(projectActiveBranchMessages({ ...plainChat, messageBranchState: state }, messages).map((item) => item.id)).toEqual(['u1', 'a2']);
  });

  it('keeps a legacy timeline when the branch flag has no message metadata', () => {
    const plainChat = chat({
      sessionKind: { topology: 'group', family: 'conversation', surfaceProfile: 'text' } as GroupChat['sessionKind'],
      messageBranchState: { enabled: true, activeLeafNodeId: 'latest' },
    });
    const messages = [
      { ...message('first', 'user', null, 1), metadata: undefined },
      { ...message('middle', 'ai', null, 2), metadata: undefined },
      { ...message('latest', 'ai', null, 3), metadata: undefined },
    ];
    expect(projectActiveBranchMessages(plainChat, messages).map((item) => item.id)).toEqual(['first', 'middle', 'latest']);
  });

  it('keeps the full timeline when only the latest message has branch metadata', () => {
    const plainChat = chat({ messageBranchState: { enabled: true, activeLeafNodeId: 'latest' } });
    const messages = [
      { ...message('first', 'user', null, 1), metadata: undefined },
      { ...message('middle', 'ai', null, 2), metadata: undefined },
      message('latest', 'ai', null, 3),
    ];
    expect(projectActiveBranchMessages(plainChat, messages).map((item) => item.id)).toEqual(['first', 'middle', 'latest']);
  });

  it('assigns a node id before persisting a new draft message', () => {
    const plainChat = chat({ messageBranchState: { enabled: true } });
    const draft = attachMessageToActiveBranch(plainChat, [], {
      chatId: plainChat.id,
      type: 'user',
      senderId: 'user',
      senderName: '我',
      content: 'hello',
      emotion: 0,
    });
    expect(draft.metadata?.branching?.nodeId).toEqual(expect.any(String));
  });

  it('repairs partially supplied branching metadata instead of returning it unchanged', () => {
    const plainChat = chat({ messageBranchState: { enabled: true } });
    const draft = attachMessageToActiveBranch(plainChat, [], {
      chatId: plainChat.id,
      type: 'user',
      senderId: 'user',
      senderName: '我',
      content: 'hello',
      emotion: 0,
      metadata: { branching: { parentNodeId: null } },
    });
    expect(draft.metadata?.branching?.nodeId).toEqual(expect.any(String));
  });

  it('keeps rich multi-part and media metadata isolated to the active revision', () => {
    const original = message('a1', 'ai', 'u1', 2, '原始回答');
    original.metadata = {
      branching: { nodeId: 'a1', parentNodeId: 'u1', rootNodeId: 'u1', sequence: 2 },
      narrativeTurn: { turnId: 'original', turnKind: 'character_reaction', blocks: [
        { id: 'original-1', actorId: 'ai', actorKind: 'character', kind: 'dialogue', displayMode: 'bubble', text: '原始回答' },
        { id: 'original-2', actorId: 'ai', actorKind: 'character', kind: 'dialogue', displayMode: 'bubble', text: '第二段' },
      ] },
      attachments: [{ id: 'original', kind: 'image', status: 'ready', altText: '原始图片', createdAt: 1, updatedAt: 1, assetId: 'asset-original', mimeType: 'image/png' }],
    };
    const revision = message('a2', 'ai', 'u1', 3, '替代回答', 'a1');
    revision.metadata = {
      branching: { nodeId: 'a2', parentNodeId: 'u1', rootNodeId: 'u1', sequence: 3, revisionOfNodeId: 'a1' },
      narrativeTurn: { turnId: 'revision', turnKind: 'character_reaction', blocks: [
        { id: 'revision-1', actorId: 'ai', actorKind: 'character', kind: 'dialogue', displayMode: 'bubble', text: '替代回答' },
        { id: 'revision-2', actorId: 'ai', actorKind: 'character', kind: 'prose', displayMode: 'paragraph', text: 'const ok = true;' },
      ] },
      attachments: [{ id: 'revision', kind: 'audio', status: 'ready', altText: '替代音频', createdAt: 1, updatedAt: 1, assetId: 'asset-revision', mimeType: 'audio/mpeg' }],
    };
    const state = buildBranchStateWithHead({ enabled: true }, 'a2');
    const projected = projectActiveBranchMessages(chat({ messageBranchState: state }), [
      message('u1', 'user', null, 1, '问题'), original, revision,
    ]);
    expect(projected.map((item) => item.id)).toEqual(['u1', 'a2']);
    expect(projected[1]?.metadata).toMatchObject({
      narrativeTurn: { turnId: 'revision', blocks: [{ text: '替代回答' }, { text: 'const ok = true;' }] },
      attachments: [{ assetId: 'asset-revision', mimeType: 'audio/mpeg' }],
    });
    expect(projected[1]?.metadata).not.toMatchObject({ attachments: [{ assetId: 'asset-original' }] });
  });

  it('keeps long branch paths deterministic when nodes arrive out of order', () => {
    const nodes = Array.from({ length: 80 }, (_, index) => message(
      `n-${index + 1}`,
      index % 2 ? 'ai' : 'user',
      index ? `n-${index}` : null,
      index + 1,
    ));
    const state = buildBranchStateWithHead({ enabled: true }, 'n-80');
    const shuffled = [...nodes].sort((left, right) => right.timestamp - left.timestamp);
    expect(projectActiveBranchMessages(chat({ messageBranchState: state }), shuffled).map((item) => item.id)).toEqual(nodes.map((item) => item.id));
  });
});
