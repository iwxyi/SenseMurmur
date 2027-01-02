import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GroupChat } from '../types/chat';
import type { Message } from '../types/message';
import type { APIConfig } from '../types/settings';

import { setChatMemoryRuntimeConfig } from './chatMemoryRuntimeConfig';
import { adoptWorkspaceSession } from './workspaceLifecycle';

const mocks = vi.hoisted(() => ({ embed: vi.fn(), generate: vi.fn(), flush: vi.fn(), report: vi.fn(), warn: vi.fn(), request: vi.fn(), cloud: false,
  messages: [] as Message[], chats: [] as GroupChat[],
  pendingOperations: [] as Array<{ entityId: string; kind: 'patch'; patch: Partial<GroupChat> }> }));
vi.mock('./aiClient', () => ({ generateJsonResponse: mocks.generate, generateEmbeddings: mocks.embed }));
vi.mock('./api', async (importOriginal) => ({
  ...await importOriginal<typeof import('./api')>(), api: { request: mocks.request },
}));
vi.mock('./diagnostics', () => ({ reportRecoverableError: mocks.report, reportRecoverableWarning: mocks.warn }));
vi.mock('./cloudSyncPreference', () => ({ isCloudSyncEnabled: () => mocks.cloud }));
vi.mock('../stores/useAuthStore', () => ({ useAuthStore: { getState: () => ({ authMode: 'cloud', user: { id: 'test-owner' } }) } }));
vi.mock('../stores/useChatStore', () => ({ useChatStore: { getState: () => ({ chats: mocks.chats, pendingOperations: mocks.pendingOperations }) } }));
vi.mock('../stores/useMessageStore', () => ({ useMessageStore: { getState: () => ({ messages: mocks.messages, messageWindowsByChatId: {}, pendingOperations: [] }) } }));
vi.mock('../stores/storePersistenceScope', async (importOriginal) => ({
  ...await importOriginal<typeof import('../stores/storePersistenceScope')>(),
  flushBufferedPersistenceWrites: mocks.flush,
}));

import { voluntaryGroupCue, visibleTraceEvidence, captureFactEvidence, currentActivityMessages, callHistoryEvidence, localAssociationSnapshot, peerActivityCue, relatedFactPrompt, warmPrivateHistory, recallHistory, buildDetailedFactPrompt, scheduleFactRecording, scheduleFactTurn, flushFactRecording, listDetailedFacts, listConversationDetailedFacts, recallLocalFacts, setDetailedFactArchived, setDetailedFactDeleted } from './factualMemory';
import { useFactArchiveStore } from '../stores/useFactArchiveStore';
import { ApiError } from './api';

describe('detailed fact recording notifications', () => {
  const chat = { id: 'chat-1', mode: 'open_chat', memberIds: ['actor-1'] } as GroupChat;
  const message = {
    id: 'message-1', chatId: chat.id, senderId: 'actor-1', senderName: '角色', type: 'ai',
    content: '暗号定为青梅煮酒', timestamp: 100, isDeleted: false,
  } as Message;
  const facts = [{ text: '暗号定为青梅煮酒', status: 'agreed', sourceIds: [message.id] }];
  beforeEach(async () => {
    await flushFactRecording();
    await useFactArchiveStore.persist.rehydrate();
    useFactArchiveStore.setState({ chats: {} });
    vi.clearAllMocks();
    mocks.cloud = false;
    mocks.messages = [];
    mocks.chats = [];
    mocks.pendingOperations = [];
    mocks.flush.mockResolvedValue(undefined);
    mocks.generate.mockResolvedValue(JSON.stringify({ facts }));
  });

  it('rechecks only the requested public excerpt for an evicted private reminder', async () => {
    const room: GroupChat = { ...chat, type: 'group', memberIds: [message.senderId, 'b'] };
    captureFactEvidence(room, [], message);
    mocks.chats = [room];
    const request = { messageId: message.id, quote: '青梅' };
    const read = (source = room, who = message.senderId) => currentActivityMessages(source, who, 3 * 86400000, false, request);
    expect(read()).toEqual([]);
    scheduleFactRecording({ api: {} as APIConfig, chat: room, messages: [], message, appendEventMessage: vi.fn() });
    await flushFactRecording();
    expect(read().map(m => m.content)).toEqual(['青梅']);
    expect(read(room, 'b')).toEqual([]);
    expect(read({ ...room, memberIds: [...room.memberIds, 'c'] })).toEqual([]);
    expect(read({ ...room, messageBranchState: { activeLeafNodeId: 'other' } })).toEqual([]);
    expect(read({ ...room, messageBranchState: { activeBranchName: 'fork' } })).toEqual([]);
    mocks.cloud = true;
    expect(read()).toEqual([]);
    mocks.cloud = false;
    mocks.messages = [{ ...message, isDeleted: true }];
    expect(read()).toEqual([]);
    mocks.messages = [{ ...message, content: '改了' }];
    expect(read().some(m => m.content.includes(request.quote))).toBe(false);
    mocks.messages = [];
    useFactArchiveStore.getState().invalidate([message.id]);
    expect(read()).toEqual([]);
  });

  it('rechecks only the bound peer after both turns leave the local window', async () => {
    const { rememberInterest, selectedInspiration, afterGroupSilence, quietPlan, interestContext, diaryActivities } = await import('./personalActivity');
    const { createTestChat } = await import('../test/fixtures');
    const now = new Date(2026, 11, 1, 12).getTime();
    const room = createTestChat({ id: 'street', memberIds: ['a','b'], isActive: true, lastMessageAt: now,
      scenarioState: { allowQuietPlans: 'follow' } });
    const peer = { ...message, id: 'peer', chatId: room.id, senderId: 'b', content: '下午斜一点的时候好看。', timestamp: now - 1000 };
    const own = { ...peer, id: 'own', senderId: 'a', content: '那就等斜光，花瓣边缘应该会透亮。', timestamp: now };
    const other = { ...peer, id: 'other', content: '另一个人说的话。', timestamp: now - 500 };
    mocks.chats = [room];
    const store = useFactArchiveStore.getState();
    for (const row of [peer, other, own]) {
      const sources = captureFactEvidence(room, [], row);
      store.save(room.id, { messageId: row.id, sources, facts: [{ status: 'asserted', text: row.content, sourceIds: [row.id] }] });
    }
    const selected = selectedInspiration(room, 'a', [peer], '下午斜一点');
    room.runtimeEventsV2 = rememberInterest(room, 'a', [own], '等斜光', selected, [peer, own])!.runtimeEventsV2.upserts;
    Object.assign(room, afterGroupSilence(room, now, () => [peer, other, own]));
    const wake = room.scenarioState!.quietPlanWake!;
    const source = { messageId: own.id, quote: '等斜光' };
    const read = () => currentActivityMessages(room, 'a', wake.at + 1, true, source);
    expect(read().map(row => row.content)).toEqual([source.quote]);
    room.scenarioState!.quietPlanWake = { ...wake, claimed: true, claimStage: 'private' };
    const plan = quietPlan(room, 'a', wake.at, item => currentActivityMessages(room, 'a', wake.at + 1, false, item), wake)!;
    expect(interestContext(room, 'a', plan, read())).toMatchObject({ original: source.quote, replyId: peer.id, reply: peer.content });
    expect(read().map(row => row.id).sort()).toEqual(['own','peer']);
    expect(currentActivityMessages(room, 'a', wake.at + 1, true, 'discussion')).toEqual([]);
    expect(currentActivityMessages(room, 'a', wake.at + 1, false, source).map(m => m.id)).toEqual(['own']);
    expect(currentActivityMessages(room, 'a', wake.at + 1, true, { ...source, quote: '花瓣' }).some(m => m.id === peer.id)).toBe(false);
    expect(currentActivityMessages(room, 'a', wake.at + 1, true, { ...source, liveOnly: true })).toEqual([]);
    expect(currentActivityMessages({ ...room, memberIds: ['a','b','c'] }, 'a', wake.at + 1, true, source)).toEqual([]);
    expect(currentActivityMessages({ ...room, messageBranchState: { activeBranchName: 'fork' } }, 'a', wake.at + 1, true, source)).toEqual([]);
    mocks.cloud = true;
    expect(read()).toEqual([]);
    mocks.cloud = false;
    room.scenarioState!.quietPlanWake = { ...wake, claimed: true, claimStage: 'opening' };
    expect(read().map(m => m.id)).toEqual(['own']);
    room.scenarioState!.quietPlanWake = { ...wake, claimed: true, claimStage: 'private' };
    mocks.messages = [{ ...peer, isDeleted: true }];
    expect(read().map(m => m.id)).toEqual(['own']);
    mocks.messages = [{ ...peer, content: '我改主意了。' }];
    expect(interestContext(room, 'a', plan, read())?.replyId).toBeUndefined();
    mocks.messages = [];
    store.setDeletion(room.id, 'peer:0', true, false);
    expect(read().map(m => m.id)).toEqual(['own']);
    store.setDeletion(room.id, 'peer:0', false, false);
    expect(read()).toHaveLength(2);
    const draft = '花瓣像半透明的信纸。';
    room.runtimeEventsV2.push({ id: 'written', conversationId: room.id, kind: 'artifact', createdAt: wake.at,
      actorIds: ['a'], visibility: 'role_private', evidenceMessageIds: [own.id, peer.id], summary: '私人草稿',
      payload: { artifactType: 'life_step', planId: wake.planId, choice: 'draft', discuss: false, text: draft } });
    delete room.scenarioState!.quietPlanWake;
    const drafts = (id = 'a') => diaryActivities([room], id, wake.at + 1, currentActivityMessages)
      .filter(item => item.sourceTag === 'private_draft');
    expect(read().map(m => m.id)).toEqual(['own']);
    expect(drafts('b')).toEqual([]);
    expect(drafts()).toEqual([expect.objectContaining({ ownerId: 'a', visibility: 'private', text: draft })]);
    store.setDeletion(room.id, 'peer:0', true, false);
    expect(drafts()).toEqual([]);
    store.setDeletion(room.id, 'peer:0', false, false);
    store.invalidate([own.id]);
    expect(drafts()).toEqual([]);
    expect(read()).toEqual([]);
  });

  it('keeps a proven interest readable while newer turns queue for fact extraction', async () => {
    const room: GroupChat = { ...chat, type: 'group', memberIds: [message.senderId, 'b'],
      messageBranchState: { activeLeafNodeId: 'first' } };
    const row = (id: string, nodeId: string, parentNodeId: string | null, timestamp: number): Message => ({
      ...message, id, timestamp, metadata: { branching: { nodeId, parentNodeId }, memoryAudience: ['user', ...room.memberIds] },
    });
    const first = row(message.id, 'first', null, 100);
    const second = row('second-id', 'second', 'first', 200);
    const third = row('third-id', 'third', 'second', 300);
    mocks.chats = [room];
    const commit = (m: Message) => {
      room.messageBranchState = { activeLeafNodeId: m.metadata!.branching!.nodeId };
      scheduleFactRecording({ api: {} as APIConfig, chat: room, messages: [...mocks.messages], message: m, appendEventMessage: vi.fn() });
      mocks.messages.push(m);
    };
    const read = () => currentActivityMessages(room, message.senderId, 400, false,
      { messageId: first.id, quote: '青梅' }).some(m => m.id === first.id);
    commit(first);
    await flushFactRecording();
    expect(read()).toBe(true);
    let release!: (value: string) => void;
    mocks.generate.mockReturnValueOnce(new Promise<string>(resolve => { release = resolve; }))
      .mockResolvedValueOnce('{"facts":[]}');
    try {
      commit(second);
      await vi.waitFor(() => expect(mocks.generate).toHaveBeenCalledTimes(2));
      expect(read()).toBe(true);
      commit(third);
      expect(read()).toBe(true);
      expect(mocks.generate).toHaveBeenCalledTimes(2);
      useFactArchiveStore.getState().invalidate([first.id]);
      expect(read()).toBe(false);
    } finally {
      release('{"facts":[]}');
      await flushFactRecording();
    }
  });

  it('preserves cross-day evidence and attribution in compact context rows', async () => {
    const direct: GroupChat = { ...chat, type:'direct' };
    const history = ['旧闲聊','我提议设个暗号','就用青梅煮酒','好的'].map((content,i) =>
      ({...message, id:'prior'+i, content, timestamp:100+i}));
    scheduleFactRecording({ api:{} as APIConfig, chat:direct, messages:history,
      message:{...message,timestamp:3*86400000}, appendEventMessage:vi.fn() });
    await flushFactRecording();
    const input = JSON.parse(mocks.generate.mock.calls[0][2][0].content);
    expect(input.contextMessages).toEqual(history.map(m=>[m.id,'role',m.senderName,m.content]));
    expect(input.newMessage.content).toBe(message.content);
    expect(useFactArchiveStore.getState().chats[chat.id].nodes.prior0).toBeDefined();
  });

  it('drops invalidated evidence while queued and does not publish a stale result', async () => {
    const { withChatPriority } = await import('./chatRequestBudget');
    const appendEventMessage = vi.fn();
    const task = { api:{} as APIConfig, chat, messages:[], message, appendEventMessage };
    await withChatPriority(async () => {
      scheduleFactRecording(task);
      await vi.waitFor(()=>expect(useFactArchiveStore.getState().chats[chat.id]?.nodes[message.id]).toBeDefined());
      useFactArchiveStore.getState().invalidate([message.id]);
    });
    await flushFactRecording();
    expect(mocks.generate).not.toHaveBeenCalled();
    const next = {...message,id:'later'};
    mocks.generate.mockImplementationOnce(async () => {
      useFactArchiveStore.getState().invalidate([next.id]);
      return JSON.stringify({facts:[{...facts[0],sourceIds:[next.id]}]});
    });
    scheduleFactRecording({...task,message:next});
    await flushFactRecording();
    expect(mocks.generate).toHaveBeenCalledTimes(1);
    expect(appendEventMessage).not.toHaveBeenCalled();
    expect(useFactArchiveStore.getState().chats[chat.id].entries[next.id]).toBeUndefined();
  });

  it('recovers only authorized cold group outings and drops an in-flight result after a member change', async () => {
    mocks.cloud = true;
    const group: GroupChat = { ...chat,type:'group',memberIds:['actor-1','b'] };
    mocks.chats = [group];
    const turn:Message = {...message,senderId:'b',addressedTargetIds:['actor-1'],timestamp:100*86400000,content:'上次湖畔写生画的是什么？'};
    const reports = ['湖畔写生去吗','我画了石桥','我画了白鹭'].map((quote,i)=>({
      id:'cold'+i,senderId:i===2?'b':'actor-1',senderName:i===2?'小禾':'小茶',timestamp:200+i,
      report:{key:'k',title:i?'':'湖畔写生',quote,invited:i?[]:['b'],state:i?'attended':'invited'},
    }));
    const ask = () => peerActivityCue(group,'actor-1',turn,[],['湖畔','写生']);
    mocks.request.mockResolvedValueOnce({reports});
    expect(await ask()).toContain('我画了石桥');
    expect(mocks.request).toHaveBeenCalledWith('POST','/chats/chat-1/outing-history',expect.objectContaining({
      audience:['user','actor-1','b'],head:null}),expect.anything());
    mocks.request.mockImplementationOnce(async () => {
      mocks.chats = [{...group,memberIds:[...group.memberIds,'new']}];
      return {reports};
    });
    expect(await ask()).toBe('');
    mocks.chats = [group];
    await peerActivityCue(group,'actor-1',{...turn,content:'午饭吃撑啦'},[],['午饭']);
    expect(mocks.request).toHaveBeenCalledTimes(2);
    mocks.request.mockResolvedValueOnce({reports});
    const user:Message = {...turn,senderId:'user',type:'user',content:'你们那次湖畔写生画了什么？'};
    const answer = await recallHistory(group,'actor-1',{from:0,before:turn.timestamp,terms:['湖畔','写生']},[],undefined,undefined,user);
    expect(answer).toContain('你本人当时说"我画了石桥"');
    expect(answer).toContain('我画了白鹭');
    expect(mocks.request).toHaveBeenCalledTimes(3);
  });

  it('uses a strong personal post cue without a second lookup, only in direct chat', async () => {
    const direct: GroupChat = { ...chat, type: 'direct' };
    const source = { ...chat, type: 'group', id: 'group', runtimeEventsV2: [{
      id: 'pub', kind: 'artifact', visibility: 'derived_public', actorIds: ['actor-1'], createdAt: 2,
      payload: { eventKind: 'post_moment', artifactType: 'moment_text', text: '红窗台上的茉莉花茶已经凉了' },
    }] } as GroupChat;
    mocks.cloud = true;
    mocks.chats = [direct, source];
    const query = { association: true as const, terms: ['茉莉花茶', '窗台上'], before: 200, from: 0 };
    const turn = '我在窗台上放了一杯茉莉花茶';
    expect(await recallHistory(direct, 'actor-1', query, [], undefined, undefined, turn)).toContain('红窗台');
    expect(mocks.request).not.toHaveBeenCalled();
    expect(mocks.embed).not.toHaveBeenCalled();
    mocks.request.mockResolvedValueOnce({ excerpts: [], incomplete: false });
    expect(await recallHistory(source, 'actor-1', query, [], undefined, undefined, turn)).not.toContain('红窗台');
  });

  it('does not reuse fictional dialogue as ordinary chat evidence even when the family is conversation', async () => {
    const story: GroupChat = { ...chat, id: 'novel', type: 'group', mode: 'scripted_play',
      sessionKind: { family: 'conversation', scenarioId: 'story-reader', topology: 'group', surfaceProfile: 'hybrid' } };
    mocks.chats = [story];
    mocks.messages = [{ ...message, chatId: story.id, metadata: { memoryAudience: ['actor-1', 'user'] } }];
    const query = { terms: [], from: 0, before: 200 };
    expect(await recallHistory(chat, 'actor-1', query, [])).not.toContain(message.content);
    await expect(recallHistory(story, 'actor-1', query, [])).rejects.toThrow('MEMORY_HISTORY_ROOM_FORBIDDEN');
    expect(await listDetailedFacts('actor-1', story)).toEqual([]);
  });

  it('recalls an authored opener only on the active private branch', async () => {
    const direct = { ...chat, type: 'direct', messageBranchState: { activeLeafNodeId: 'r' } } as GroupChat;
    mocks.chats = [direct];
    mocks.messages = [{ ...message, metadata: { branching: { nodeId: 'r' },
      runtimeDecision: { companionshipContext: { phase: 'fond' } } } }] as Message[];
    const read = () => recallHistory(direct, 'actor-1', { terms: [], from: 0, before: 200 }, []);
    expect(await read()).toContain(message.content);
    mocks.chats = [{ ...direct, memberIds: ['other'] }];
    expect(await read()).not.toContain(message.content);
    mocks.chats = [direct];
    useFactArchiveStore.getState().capture(chat.id, [{ id: message.id, nodeId: 'r', content: message.content,
      senderId: message.senderId, senderName: message.senderName, timestamp: 100, audience: ['actor-1'] }]);
    expect(await read()).not.toContain(message.content);
    useFactArchiveStore.setState({ chats: {} });
    mocks.messages[0].metadata!.memoryAudience = [];
    expect(await read()).not.toContain(message.content);
  });

  it('restores only the original private pair with an active companion reply', async () => {
    const direct = { ...chat, type: 'direct', messageBranchState: { activeLeafNodeId: 'r' } } as GroupChat;
    mocks.chats = [direct];
    mocks.messages = [
      { ...message, id: 'q', senderId: 'user', type: 'user', content: '以前在竹林', timestamp: 1,
        metadata: { branching: { nodeId: 'q' } } },
      { ...message, id: 'r', timestamp: 2, metadata: { branching: { nodeId: 'r', parentNodeId: 'q' },
        runtimeDecision: { companionshipContext: { phase: 'fond' } } } },
    ] as Message[];
    const read = (dest: GroupChat) => recallHistory(dest, 'actor-1', { terms: [], from: 0, before: 4 }, []);
    expect(await read(direct)).toContain('以前在竹林');
    expect(await read({ ...direct, type: 'group' })).not.toContain('以前在竹林');
    mocks.messages[1].isDeleted = true;
    expect(await read(direct)).not.toContain('以前在竹林');
  });

  it('uses cloud history only for the current audience and drops unsynced branches', async () => {
    mocks.cloud = true;
    mocks.chats = [chat, { ...chat, id: 'other' }];
    mocks.pendingOperations = [{ entityId: 'other', kind: 'patch', patch: { messageBranchState: undefined } }];
    mocks.request.mockResolvedValueOnce({ excerpts: [
      { chatId: 'other', timestamp: 2, speaker: 'user', text: '旧分支内容' },
      { chatId: chat.id, timestamp: 3, speaker: 'user', text: '之前一起看星星' },
    ], incomplete: false });
    const prompt = await recallHistory(chat, 'actor-1', { terms: [], from: 0, before: 4 }, []);
    expect(mocks.request).toHaveBeenCalledWith('POST', '/chats/chat-1/memory-history',
      { actorId: 'actor-1', audience: ['user', 'actor-1'], from: 0, before: 4, terms: [] }, expect.anything());
    expect(prompt).toContain('一起看星星');
    expect(prompt).not.toContain('旧分支内容');
    expect(prompt).not.toContain('chat-1');
  });

  it('never falls back to an unverified local message when history lookup fails', async () => {
    mocks.cloud = true;
    mocks.request.mockRejectedValueOnce(new Error('offline'));
    await expect(recallHistory(chat, 'actor-1', { terms: [], from: 0, before: 4 }, [])).rejects.toThrow('offline');
  });

  it('distinguishes speakers with identical names and labels only the sources a fact actually cites', async () => {
    mocks.chats = [chat];
    const user: Message = { ...message, id: 'plan', timestamp: 99, senderId: 'user', type: 'user',
      content: '想开一家花店', metadata: { memoryAudience: ['user', 'actor-1'] } };
    const reply = { ...message, content: '我觉得门口可以摆白色雏菊' };
    mocks.generate.mockResolvedValueOnce(JSON.stringify({ facts: [
      { text: '角色想象的白色雏菊', status: 'asserted', sourceIds: [reply.id] },
      { text: '双方聊过花店', status: 'asserted', sourceIds: [user.id, reply.id] },
    ] }));
    scheduleFactRecording({ api: {} as APIConfig, chat, message: reply, messages: [user], appendEventMessage: vi.fn() });
    await flushFactRecording();
    const input = JSON.parse(mocks.generate.mock.calls[0][2][0].content);
    expect(input.contextMessages[0]).toEqual([user.id,'user',user.senderName,user.content]);
    expect(input.newMessage.author).toBe('role');
    const items = recallLocalFacts('actor-1', chat);
    expect(items.map(f => f.evidenceOrigin)).toEqual(['role', 'mixed']);
    expect(relatedFactPrompt(items, ['白色雏菊'], 110)).toBe('');
    expect(relatedFactPrompt(items, ['聊过花店'], 110)).toContain('混合来源');
    const prompt = await buildDetailedFactPrompt({} as APIConfig, chat, 'actor-1', [], items);
    expect(prompt).toContain('仅引角色发言');
    expect(prompt).toContain('混合来源');
    expect(prompt).not.toContain('actor-1');
  });

  it('只从当前私聊已有权限的同角色发言提取取舍，同一次查询不扩大受众', async () => {
    const direct = { ...chat, type:'direct' as const };
    const day = 86400000;
    const turn: Message = {...message,type:'user',senderId:'user',content:'我在挑耳机，还没选好。',timestamp:20*day};
    const first = {...message,content:'我选能换灯泡的。',metadata:{memoryAudience:['actor-1','user']}};
    const second = {...first,id:'second',content:'我喜欢方便带的轻便款。',timestamp:5*day};
    const receive = vi.fn();
    const read = (room: GroupChat) => recallHistory(room,'actor-1',{from:0,before:turn.timestamp,terms:['耳机'],association:true},
      [],undefined,undefined,turn,[],undefined,undefined,undefined,receive);
    mocks.chats = [direct];
    const repair = {...second,content:'我选能自己修的。'};
    mocks.messages = [first,repair];
    await read(direct);
    expect(receive).toHaveBeenCalledWith('坏了能否修好、长久用下去');
    receive.mockClear();
    await read({...direct,type:'group'});
    for (const unavailable of [second,{...repair,isDeleted:true},{...repair,senderId:'peer'},
      {...repair,metadata:{memoryAudience:['actor-1']}},{...repair,metadata:{...repair.metadata,withdrawal:{withdrawn:true}}}]) {
      mocks.messages = [first,unavailable];
      await read(direct);
    }
    expect(receive).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it('rechecks original evidence against the current destination audience, deletion and source edits', () => {
    const direct = { ...chat, type: 'direct' as const };
    const source = {...message, type:'user' as const, senderId:'user', metadata:{memoryAudience:['user','actor-1']}};
    mocks.messages = [source];
    mocks.chats = [direct];
    const evidence = { kind:'user' as const, time:message.timestamp, room:chat.id, text:message.content, sent:[1] };
    const trace = { actor:'actor-1', room:chat.id, audience:direct.memberIds, evidence:[evidence] };
    expect(visibleTraceEvidence(trace).has(evidence)).toBe(true);
    const group = {...direct,id:'group',type:'group' as const,memberIds:['actor-1','actor-2']};
    mocks.chats.push(group);
    expect(visibleTraceEvidence({...trace,room:group.id,audience:group.memberIds}).size).toBe(0);
    for (const row of [{...source,isDeleted:true},{...source,content:'changed'},
      {...source,metadata:{memoryAudience:['user']}},{...source,metadata:{withdrawal:{withdrawn:true}}}]) {
      mocks.messages = [row];
      expect(visibleTraceEvidence(trace).size).toBe(0);
    }
  });

  it('uses the same sanitized call excerpt and rechecks visibility before speaking', async () => {
    const direct = { ...chat, type: 'direct' as const };
    const original: Message = { ...message, type:'user', senderId:'user', content:'山茶花\n  开了。',
      metadata:{memoryAudience:['user','actor-1']} };
    mocks.messages = [original];
    mocks.chats = [direct];
    const review = callHistoryEvidence('actor-1');
    expect(review.used).toBe(false);
    const prompt = await recallHistory(direct,'actor-1',{terms:['山茶花'],from:0,before:200},[],undefined,
      undefined,undefined,[],900,review.witness);
    expect(prompt).toContain('山茶花 开了');
    expect(review.read()).toHaveLength(1);
    for (const metadata of [{withdrawal:{withdrawn:true}}, {memoryAudience:['user']}, {visibility:'private'}]) {
      mocks.messages = [{ ...original,metadata:{...original.metadata,...metadata} }];
      expect(review.read()).toEqual([]);
      expect(review.used).toBe(true);
      expect(currentActivityMessages(direct,'actor-1',200)).toEqual([]);
    }
    captureFactEvidence(direct,[],mocks.messages[0]);
    expect(useFactArchiveStore.getState().chats[direct.id].nodes[original.id].audience).toEqual(['user']);
    mocks.messages = [{ ...original,content:'换过的正文' }];
    expect(review.read()).toEqual([]);
    mocks.messages = [original];
    const group = { ...direct,id:'group',type:'group' as const,memberIds:['actor-1','b'] };
    mocks.chats = [direct,group];
    expect(await recallHistory(group,'actor-1',{terms:['山茶花'],from:0,before:200},[])).not.toContain('山茶花');
  });

  it('uses a prior private parent for delivery only and rechecks its visibility', async () => {
    const direct = { ...chat,type:'direct' as const,messageBranchState:{activeLeafNodeId:'r'} } as GroupChat;
    const parent = { ...message,id:'q',timestamp:99,type:'user',senderId:'user',content:'昨天的私聊',
      metadata:{branching:{nodeId:'q',parentNodeId:null}} } as Message;
    const answer = { ...message,id:'r',metadata:{branching:{nodeId:'r',parentNodeId:'q'},
      runtimeDecision:{companionshipContext:{phase:'fond'}}} } as Message;
    mocks.chats = [direct];
    mocks.messages = [parent,answer];
    const read = () => recallHistory(direct,'actor-1',{terms:[],from:100,before:101},[]);
    const excerpt = await read();
    expect(excerpt).toContain(answer.content);
    expect(excerpt).not.toContain(parent.content);
    const known = (m: Message): Message => ({ ...m,metadata:{ ...m.metadata,memoryAudience:['user','actor-1'] } });
    mocks.messages = [known(parent),answer];
    expect(await read()).toContain(answer.content);
    mocks.messages = [parent,known(answer)];
    const both = () => recallHistory(direct,'actor-1',{terms:[],from:0,before:101},[]);
    expect(await both()).toContain(parent.content);
    mocks.messages = [parent,{ ...answer,metadata:{...answer.metadata,memoryAudience:['actor-1']} }];
    expect(await both()).not.toContain(parent.content);
    const malformed = { ...parent };
    Object.assign(malformed, { metadata:{ ...parent.metadata,memoryAudience:'user,actor-1' } });
    mocks.messages = [malformed,answer];
    expect(await both()).not.toContain(parent.content);
    expect(await both()).not.toContain(answer.content);
    mocks.messages = [{ ...parent,isDeleted:true },answer];
    expect(await read()).not.toContain(answer.content);
    mocks.messages = [{ ...parent,metadata:{...parent.metadata,memoryAudience:['user']} },answer];
    expect(await read()).not.toContain(answer.content);
  });

  it('keeps authorized originals available after extraction but excludes archived sources', async () => {
    const direct = { ...chat, type: 'direct' as const };
    const user: Message = { ...message, id: 'orig', senderId: 'user', type: 'user', timestamp: 99,
      content: '在山顶公园捡到的小狗叫白糖。', metadata: { memoryAudience: ['user','actor-1'] } };
    mocks.messages = [user, message];
    mocks.chats = [direct];
    mocks.generate.mockResolvedValueOnce(JSON.stringify({ facts: [
      { text: '公园里的小狗', status: 'asserted', sourceIds: [user.id, message.id] },
    ] }));
    scheduleFactRecording({ api: {} as APIConfig, chat: direct, message, messages: [user], appendEventMessage: vi.fn() });
    await flushFactRecording();
    const cue = { association: true, terms: ['山顶公园', '小狗'], from: 0, before: 200 };
    const read = async () => recallHistory(direct, 'actor-1', cue, await localAssociationSnapshot('actor-1', direct) ?? []);
    const items = await localAssociationSnapshot('actor-1', direct);
    expect(items).toHaveLength(1);
    expect(await read()).toContain('白糖');
    const review = callHistoryEvidence('actor-1');
    review.witness({ chatId: direct.id, timestamp: 99, speaker: 'user', text: user.content }, user.content);
    expect(review.read()).toHaveLength(1);
    expect(currentActivityMessages(direct, 'actor-1', 200)).toContain(user);
    await setDetailedFactArchived(items![0], true);
    expect(await read()).toBe('');
    expect(review.read()).toEqual([]);
    expect(currentActivityMessages(direct, 'actor-1', 200)).not.toContain(user);
    mocks.cloud = true;
    expect(localAssociationSnapshot('actor-1', direct)).toBeUndefined();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it('bounds a large archive to one ranking call and keeps ordinary associations local', async () => {
    const items = Array.from({ length: 10000 }, (_, i) => ({ id: 'source-' + i, chatId: chat.id,
      text: i === 1 ? '青梅煮酒是暗号' : '无关资料' + i, status: 'agreed' as const, timestamp: i, knownByIds: ['actor-1'] }));
    expect(relatedFactPrompt(items, ['青梅煮酒'], 11000)).toContain('青梅煮酒');
    expect(relatedFactPrompt([{ ...items[1], retracted: true }], ['青梅煮酒'], 11000)).toBe('');
    expect(mocks.generate).not.toHaveBeenCalled();
    mocks.generate.mockResolvedValueOnce('{"ids":["0"]}');
    await buildDetailedFactPrompt({} as APIConfig, chat, 'actor-1', [message], items);
    expect(mocks.generate).toHaveBeenCalledTimes(1);
    expect(JSON.parse(mocks.generate.mock.calls[0][2][0].content).candidates).toHaveLength(34);
  });

  it('selects detailed facts with temporary references instead of persistent identifiers', async () => {
    mocks.generate.mockResolvedValueOnce('{"ids":["6"]}');
    const candidates = Array.from({ length: 7 }, (_, i) => ({ id: 'message-secret-' + i, chatId: 'room-secret',
      text: '回忆' + i, status: 'asserted' as const, timestamp: i, knownByIds: ['actor-secret'] }));
    const prompt = await buildDetailedFactPrompt({} as APIConfig, chat, 'actor-1', [], candidates);
    expect(prompt).toContain('回忆6');
    expect(prompt).not.toContain('回忆0');
    expect(mocks.generate.mock.calls[0][2][0].content).not.toContain('secret');
  });

  it('lists saved facts in a moderator-only source-linked hint after durable save', async () => {
    const appendEventMessage = vi.fn(async () => {
      expect(mocks.flush).toHaveBeenCalledOnce();
      expect(useFactArchiveStore.getState().chats[chat.id].entries[message.id].facts).toEqual(facts);
    });
    const params = { api: {} as APIConfig, chat, message, messages: [], appendEventMessage };
    scheduleFactRecording(params);
    scheduleFactRecording(params);
    await flushFactRecording();
    expect(appendEventMessage).toHaveBeenCalledExactlyOnceWith(chat.id, {
      eventType: 'detailed_fact_recorded', title: '详细事实已保存',
      summary: '新增 1 条详细事实：\n1. 暗号定为青梅煮酒',
      visibilityScope: 'moderator_only',
    }, message.id);
    scheduleFactRecording(params);
    await flushFactRecording();
    expect(appendEventMessage).toHaveBeenCalledOnce();
  });

  it('does not notify when no facts were extracted', async () => {
    mocks.generate.mockResolvedValue(JSON.stringify({ facts: [] }));
    const appendEventMessage = vi.fn();
    scheduleFactRecording({ api: {} as APIConfig, chat, message, messages: [], appendEventMessage });
    await flushFactRecording();
    expect(appendEventMessage).not.toHaveBeenCalled();
  });

  it('stores titles and related earlier details together with their evidence and debug hint', async () => {
    mocks.chats = [chat];
    const earlier = { ...message, id: 'earlier', content: '盘缠十五贯、草料九贯、打点四贯，合二十八贯。', timestamp: 99 };
    const fact = { title: '关羽的支用与礼数账目', text: '路上支用二十八贯，其中盘缠十五贯、草料九贯、打点四贯；礼数十二贯，分列核账。',
      status: 'asserted', sourceIds: [earlier.id, message.id] };
    mocks.generate.mockResolvedValue(JSON.stringify({ facts: [fact] }));
    const appendEventMessage = vi.fn();
    scheduleFactRecording({ api: {} as APIConfig, chat, message, messages: [earlier], appendEventMessage });
    await flushFactRecording();
    expect(useFactArchiveStore.getState().chats[chat.id].entries[message.id].facts).toEqual([fact]);
    expect(await listConversationDetailedFacts(chat.id)).toMatchObject([{ title: fact.title, text: fact.text }]);
    expect(appendEventMessage.mock.calls[0][1].summary).toContain(`${fact.title}\n${fact.text}`);
    expect(JSON.parse(mocks.generate.mock.calls[0][2][0].content).contextMessages).toEqual([[earlier.id,'role',earlier.senderName,earlier.content]]);
  });

  it('persists deletion and undo without removing the shared fact or changing its index', async () => {
    mocks.chats = [chat];
    scheduleFactRecording({ api: {} as APIConfig, chat, message, messages: [], appendEventMessage: vi.fn() });
    await flushFactRecording();
    const [fact] = await listConversationDetailedFacts(chat.id);
    await setDetailedFactDeleted(fact, true);
    expect(await listConversationDetailedFacts(chat.id)).toEqual([]);
    expect(recallLocalFacts('actor-1')).toEqual([]);
    expect(useFactArchiveStore.getState().chats[chat.id].entries[message.id].facts).toEqual(facts);
    expect(mocks.flush).toHaveBeenCalled();
    await setDetailedFactDeleted(fact, false);
    expect(await listConversationDetailedFacts(chat.id)).toMatchObject([{ id: fact.id, text: fact.text }]);
  });

  it('automatically archives expired temporary facts and keeps them visible only in the source archive', async () => {
    mocks.chats = [chat];
    const temporary = { ...facts[0], lifecycle: 'temporary' };
    mocks.generate.mockResolvedValue(JSON.stringify({ facts: [temporary] }));
    scheduleFactRecording({ api: {} as APIConfig, chat, message, messages: [], appendEventMessage: vi.fn() });
    await flushFactRecording();
    expect(recallLocalFacts('actor-1')).toEqual([]);
    expect(await listConversationDetailedFacts(chat.id)).toMatchObject([{ text: temporary.text, archived: true, lifecycle: 'temporary' }]);
  });

  it('manually archives and restores a fact without deleting its evidence', async () => {
    mocks.chats = [chat];
    scheduleFactRecording({ api: {} as APIConfig, chat, message, messages: [], appendEventMessage: vi.fn() });
    await flushFactRecording();
    const [fact] = await listConversationDetailedFacts(chat.id);
    await setDetailedFactArchived(fact, true);
    expect(recallLocalFacts('actor-1')).toEqual([]);
    expect(await listConversationDetailedFacts(chat.id)).toMatchObject([{ id: fact.id, archived: true }]);
    await setDetailedFactArchived(fact, false);
    expect(recallLocalFacts('actor-1')).toMatchObject([{ id: fact.id, archived: false }]);
  });

  it('cloud deletion tombstones suppress stale local copies and cloud undo restores them', async () => {
    mocks.chats = [chat];
    scheduleFactRecording({ api: {} as APIConfig, chat, message, messages: [], appendEventMessage: vi.fn() });
    await flushFactRecording();
    const [fact] = await listConversationDetailedFacts(chat.id);
    useFactArchiveStore.getState().save(chat.id, { ...useFactArchiveStore.getState().chats[chat.id].entries[message.id], synced: true });
    mocks.cloud = true;
    mocks.request.mockResolvedValue({ items: [{ ...fact, userDeleted: true }] });
    expect(await listConversationDetailedFacts(chat.id)).toEqual([]);
    expect(recallLocalFacts('actor-1')).toEqual([]);
    mocks.request.mockResolvedValue({ items: [{ ...fact, userDeleted: false }] });
    expect(await listConversationDetailedFacts(chat.id)).toMatchObject([{ id: fact.id }]);
    mocks.request.mockRejectedValue(new Error('offline'));
    await expect(setDetailedFactDeleted(fact, true)).rejects.toThrow('offline');
    expect(useFactArchiveStore.getState().chats[chat.id].deletions?.[fact.id]).toEqual({ deleted: false, synced: true });
  });

  it('lists only the source conversation facts even when its messages are outside the UI window', async () => {
    const otherChat = { ...chat, id: 'other-chat', memberIds: ['other-actor'] };
    mocks.chats = [chat, otherChat];
    scheduleFactRecording({ api: {} as APIConfig, chat, message, messages: [], appendEventMessage: vi.fn() });
    const otherMessage = { ...message, id: 'other-message', chatId: otherChat.id, senderId: 'other-actor' };
    mocks.generate.mockResolvedValueOnce(JSON.stringify({ facts }))
      .mockResolvedValueOnce(JSON.stringify({ facts: [{ ...facts[0], text: '另一会话的约定', sourceIds: [otherMessage.id] }] }));
    scheduleFactRecording({ api: {} as APIConfig, chat: otherChat, message: otherMessage, messages: [], appendEventMessage: vi.fn() });
    await flushFactRecording();
    mocks.messages = [];
    expect((await listConversationDetailedFacts(chat.id)).map((fact) => fact.text)).toEqual([facts[0].text]);
    expect((await listConversationDetailedFacts(otherChat.id)).map((fact) => fact.text)).toEqual(['另一会话的约定']);
    useFactArchiveStore.getState().invalidate([message.id]);
    expect(await listConversationDetailedFacts(chat.id)).toEqual([]);
  });

  it('reads a source archive from the cloud without impersonating a character', async () => {
    mocks.cloud = true;
    const items = [{ id: 'cloud-old:0', chatId: chat.id, text: facts[0].text, status: 'agreed', timestamp: 1 }];
    mocks.request.mockResolvedValueOnce({ items });
    expect(await listConversationDetailedFacts(chat.id)).toEqual(items);
    expect(mocks.request).toHaveBeenCalledExactlyOnceWith('POST', '/chats/chat-1/fact-archive/list', {});
  });

  it('keeps the pending cloud fallback scoped to the requested source conversation', async () => {
    mocks.chats = [chat];
    scheduleFactRecording({ api: {} as APIConfig, chat, message, messages: [], appendEventMessage: vi.fn() });
    await flushFactRecording();
    mocks.cloud = true;
    mocks.request.mockResolvedValueOnce({ saved: 1 })
      .mockRejectedValueOnce(new ApiError('尚未同步', { status: 409, code: 'MEMORY_BRANCH_SOURCE_MISSING' }));
    expect((await listConversationDetailedFacts(chat.id)).map((fact) => fact.text)).toEqual([facts[0].text]);
    expect(mocks.warn).not.toHaveBeenCalled();
    expect(mocks.report).not.toHaveBeenCalled();
  });

  it('retains a choice linked to the original plan beyond unrelated sends, quoting only visible first-person evidence', async () => {
    const now = Date.now();
    const actor = message.senderId;
    const metadata = { memoryAudience: ['user', actor, 'peer'] };
    const plan = { ...message, metadata, timestamp: now - 10000, content: '想设计一个三人桌游。' };
    const choice = { ...plan, timestamp: now - 8000, id: 'choice', content: '每轮翻一张公共牌当规则。' };
    const room: GroupChat = { ...chat, type: 'group', memberIds: [actor, 'peer'], isActive: true, lastMessageAt: now - 1000,
      runtimeEventsV2: [{ id: 'decision', kind: 'calendar_item_patch', conversationId: chat.id, visibility: 'public',
        summary: '三人桌游', actorIds: [actor], evidenceMessageIds: [plan.id], createdAt: plan.timestamp,
        payload: { source: 'actor_activity', calendarItemId: 'game', participantIds: [actor], title: '三人桌游',
          kind: 'activity', status: 'planned', evidenceText: plan.content } }] };
    mocks.chats = [room];
    mocks.messages = [plan, choice, { ...choice, timestamp: now - 3000, id: 'a', content: '咖啡挺香。' },
      { ...choice, timestamp: now - 1000, id: 'b', content: '有几只鸟。' }];
    mocks.generate.mockResolvedValueOnce(JSON.stringify({ facts: [{
      text: plan.content, status: 'asserted', sourceIds: [plan.id],
    }] })).mockResolvedValueOnce(JSON.stringify({ facts: [{
      text: '错误摘要，已经制作完成。', status: 'asserted', sourceIds: [choice.id], mergeWith: ['f0'],
    }] }));
    for (const row of [plan, choice]) scheduleFactRecording({ api: {} as APIConfig, chat: room, messages: [], message: row, appendEventMessage: vi.fn() });
    await flushFactRecording();
    expect(mocks.generate).toHaveBeenCalledTimes(2);
    const input = JSON.parse(mocks.generate.mock.calls[1][2][0].content);
    expect(input.personalPlans).toEqual([{ title: '三人桌游', sourceId: plan.id }]);
    const recall = () => voluntaryGroupCue(room, actor, new Set(['peer']));
    const cue = await recall();
    expect(cue).toContain(choice.content);
    expect(cue).toContain('打算做');
    expect(cue).not.toContain('制作完成');
    expect(cue).not.toContain('咖啡');
    expect(cue).toContain('可能与计划无关');
    expect(cue).toContain('有几只鸟');
    const store = useFactArchiveStore.getState();
    store.setDeletion(room.id, 'choice:0', true, false);
    expect(await recall()).toBe('');
    store.setDeletion(room.id, 'choice:0', false, false);
    expect(await recall()).toContain(choice.content);
    expect(await voluntaryGroupCue(room, 'peer', new Set([actor]))).toBe('');
    mocks.messages[1] = { ...choice, content: '改成又一个提议。' };
    expect(await recall()).not.toContain('改成又一个提议');
    mocks.messages[1] = { ...choice, isDeleted: true };
    expect(await recall()).not.toContain(choice.content);
    mocks.messages[1] = choice;
    useFactArchiveStore.getState().invalidate([plan.id]);
    expect(await recall()).toBe('');
  });

  it('batches committed bubbles, retaining each source and anchoring on the last cited bubble', async () => {
    const next = { ...message, id: 'next', content: '渡口见', timestamp: 101 };
    mocks.generate.mockResolvedValueOnce(JSON.stringify({ facts: [...facts,
      { ...facts[0], text: '渡口见，暗号青梅煮酒', sourceIds: [message.id, next.id] }] }));
    const task = { api: {} as APIConfig, chat, messages: [], turn: [message, next], appendEventMessage: vi.fn() };
    scheduleFactTurn(task);
    scheduleFactRecording({ ...task, message });
    await flushFactRecording();
    expect(mocks.generate).toHaveBeenCalledOnce();
    const input = JSON.parse(mocks.generate.mock.calls[0][2][0].content);
    expect(input.newMessages.map((m: Message) => m.id)).toEqual([message.id, next.id]);
    const entries = useFactArchiveStore.getState().chats[chat.id].entries;
    expect(entries[message.id].facts[0].sourceIds).toEqual([message.id]);
    expect(entries[next.id].facts[0].sourceIds).toEqual([message.id, next.id]);
  });

  it('keeps different audiences separate and skips withdrawn bubbles', async () => {
    const next = { ...message, id: 'next', metadata: { memoryAudience: ['actor-1'] } };
    mocks.generate.mockResolvedValueOnce('{"facts":[]}').mockResolvedValueOnce('{"facts":[]}');
    scheduleFactTurn({ api: {} as APIConfig, chat, messages: [], turn: [message, next,
      { ...message, id: 'removed', isDeleted: true }], appendEventMessage: vi.fn() });
    await flushFactRecording();
    expect(mocks.generate.mock.calls.map(call => JSON.parse(call[2][0].content).newMessageId)).toEqual([message.id, next.id]);
  });

  it('reads a committed snapshot during pending extraction without waiting or draining the outbox', async () => {
    let finish!: (value: string) => void;
    const pending = new Promise<string>(resolve => { finish = resolve; });
    mocks.generate.mockReturnValueOnce(pending);
    mocks.chats = [chat];
    scheduleFactRecording({ api: {} as APIConfig, chat, message, messages: [], appendEventMessage: vi.fn() });
    try {
      expect(await listDetailedFacts('actor-1', chat, false, {})).toEqual([]);
    } finally {
      finish(JSON.stringify({ facts }));
      await flushFactRecording();
    }
    mocks.cloud = true;
    mocks.request.mockResolvedValueOnce({ items: [] });
    await listDetailedFacts('actor-1', chat, false, {});
    expect(mocks.request.mock.calls.map(call => call[1])).toEqual(['/chats/chat-1/fact-recall']);
  });

  it('keeps an old relevant correction candidate in a bounded maintenance prompt', async () => {
    mocks.cloud = true;
    const items = Array.from({ length: 1000 }, (_, i) => ({
      id: 'old' + i + ':0', messageId: 'old' + i, factIndex: 0, chatId: chat.id,
      fact: { text: i ? '过去的旅行路线' + i : '暗号青梅煮酒', sourceIds: ['old' + i], status: 'agreed' },
      sources: [{ id: 'old' + i, nodeId: 'old' + i, timestamp: i, content: '旧消息', audience: ['user','actor-1'] }],
    }));
    mocks.request.mockResolvedValueOnce({ items });
    mocks.generate.mockResolvedValueOnce('{"facts":[]}');
    scheduleFactRecording({ api: {} as APIConfig, chat, message, messages: [{ ...message, id: 'long', content: '远'.repeat(4000) }], appendEventMessage: vi.fn() });
    await flushFactRecording();
    const input = JSON.parse(mocks.generate.mock.calls[0][2][0].content);
    expect(input.existingFacts.length).toBeLessThanOrEqual(12);
    expect(input.existingFacts[0].text).toEqual('暗号青梅煮酒');
    expect(input.contextMessages).toEqual([]);
  });

  it('serializes bubbles and supplies already saved facts separately from new evidence', async () => {
    const next = { ...message, id: 'message-2', content: '好，我记下了', timestamp: 101 };
    const appendEventMessage = vi.fn();
    // Even an exact duplicate with a fresh source must not produce a second archive fact.
    mocks.generate.mockResolvedValueOnce(JSON.stringify({ facts }))
      .mockResolvedValueOnce(JSON.stringify({ facts: [{ ...facts[0], sourceIds: [next.id] }] }));
    scheduleFactRecording({ api: {} as APIConfig, chat, message, messages: [], appendEventMessage });
    scheduleFactRecording({ api: {} as APIConfig, chat, message: next, messages: [message], appendEventMessage });
    await flushFactRecording();
    const input = JSON.parse(mocks.generate.mock.calls[1][2][0].content);
    expect(input.newMessage).toEqual({ id: next.id, speaker: next.senderName, author: 'role', content: next.content });
    expect(input.contextMessages).toEqual([[message.id,'role',message.senderName,message.content]]);
    expect(input.existingFacts).toEqual([{ ref: 'f0', text: facts[0].text, status: facts[0].status, lifecycle: 'ongoing', sourceIds: facts[0].sourceIds }]);
    expect(useFactArchiveStore.getState().chats[chat.id].entries[next.id].facts).toEqual([]);
    expect(appendEventMessage).toHaveBeenCalledOnce();
  });

  it('does not upload empty extraction checkpoints or unrelated context evidence', async () => {
    mocks.cloud = true;
    mocks.request.mockResolvedValueOnce({ items: [] }).mockResolvedValue({ saved: 1 });
    const previous = { ...message, id: 'previous', content: '普通接话', timestamp: 99 };
    scheduleFactRecording({ api: {} as APIConfig, chat, message, messages: [previous], appendEventMessage: vi.fn() });
    await flushFactRecording();
    expect(mocks.request).toHaveBeenNthCalledWith(2, 'POST', '/chats/chat-1/fact-archive', {
      messageId: message.id, facts, sources: [{ id: message.id, content: message.content }],
    });
    mocks.request.mockClear();
    mocks.request.mockResolvedValueOnce({ items: [] });
    mocks.generate.mockResolvedValue(JSON.stringify({ facts: [] }));
    scheduleFactRecording({ api: {} as APIConfig, chat, message: { ...message, id: 'empty' }, messages: [], appendEventMessage: vi.fn() });
    await flushFactRecording();
    expect(mocks.request).toHaveBeenCalledExactlyOnceWith('POST', '/chats/chat-1/fact-maintenance-context', { messageId: 'empty' });
    expect(useFactArchiveStore.getState().chats[chat.id].entries.empty.synced).toBe(true);
  });

  it.each(['message', 'branch'])('records facts locally while the cloud %s is pending', async (pending) => {
    mocks.cloud = true;
    const anchor = pending === 'message' ? { ...message, id: 'local-message-100-test' } : message;
    if (pending === 'branch') mocks.pendingOperations.push({ entityId: chat.id, kind: 'patch', patch: { messageBranchState: null } });
    mocks.generate.mockResolvedValue(JSON.stringify({ facts: [{ ...facts[0], sourceIds: [anchor.id] }] }));
    scheduleFactRecording({ api: {} as APIConfig, chat, messages: [], message: anchor, appendEventMessage: vi.fn() });
    await flushFactRecording();
    expect(mocks.request).not.toHaveBeenCalled();
    expect(useFactArchiveStore.getState().chats[chat.id].entries[anchor.id]).toMatchObject({
      facts: [{ ...facts[0], sourceIds: [anchor.id] }],
    });
  });

  it.each(['valid', 'retracted', 'deleted', 'archived', 'restricted'])('rechecks an interest after a fact merge (%s)', async mode => {
    const room: GroupChat = { ...chat, type: 'group', memberIds: ['actor-1', 'actor-2'] };
    const later = { ...message, id: 'later', content: '明早用这个暗号。', timestamp: 200 };
    mocks.chats = [room];
    mocks.generate.mockResolvedValueOnce(JSON.stringify({ facts })).mockResolvedValueOnce(JSON.stringify({
      facts: [{ text: '明早接头暗号为青梅煮酒', status: 'agreed', sourceIds: [later.id], mergeWith: ['f0'],
        ...(mode === 'retracted' ? { retracted: true } : {}) }],
    }));
    for (const row of [message, later]) scheduleFactRecording({ api: {} as APIConfig, chat: room,
      message: row, messages: row === message ? [] : [message], appendEventMessage: vi.fn() });
    await flushFactRecording();
    const store = useFactArchiveStore.getState();
    expect(store.chats[room.id].entries[later.id].facts[0].sourceIds).toContain(message.id);
    if (mode === 'deleted') store.setDeletion(room.id, 'later:0', true, false);
    if (mode === 'archived') store.setLifecycle(room.id, 'later:0', true, 300, false);
    const target = mode === 'restricted' ? { ...room, memberIds: [...room.memberIds, 'new'] } : room;
    const read = () => currentActivityMessages(target, message.senderId, 300, true, { messageId: message.id, quote: '青梅' });
    mocks.messages = [message, later];
    expect(read().some(row => row.id === message.id)).toBe(mode === 'valid');
    const comment = () => currentActivityMessages(target, 'actor-2', 300, true, 'discussion')
      .find(row => row.id === message.id);
    expect(comment()).toEqual(mode === 'valid' ? message : undefined);
    mocks.messages = [{ ...message, content: '已经编辑过的文字' }, later];
    expect(comment()).toBeUndefined();
    mocks.messages = [{ ...message, isDeleted: true }, later];
    expect(comment()).toBeUndefined();
    mocks.messages = [message, later];
    expect(currentActivityMessages(target, message.senderId, 300, true).some(row => row.id === message.id)).toBe(false);
    if (mode === 'valid') expect(recallLocalFacts(message.senderId, room).map(f => f.id)).toEqual(['later:0']);
    mocks.messages = [];
    expect(comment()).toBeUndefined();
    expect(read().map(row => row.content)).toEqual(mode === 'valid' ? ['青梅'] : []);
    expect(currentActivityMessages(target, message.senderId, 300, true)).toEqual([]);
  });

  it.each([false, true])('presents, syncs and restores a merged fact when old evidence is inherited: %s', async (inheritEvidence) => {
    mocks.chats = [chat];
    const next = { ...message, id: 'message-2', content: '暗号用于明早接头', timestamp: 101 };
    const merged = { text: '明早接头暗号为青梅煮酒', status: 'agreed', sourceIds: inheritEvidence ? [next.id] : [message.id, next.id], mergeWith: ['f0'] };
    mocks.generate.mockResolvedValueOnce(JSON.stringify({ facts }))
      .mockResolvedValueOnce(JSON.stringify({ facts: [merged] }));
    const appendEventMessage = vi.fn();
    scheduleFactRecording({ api: {} as APIConfig, chat, message, messages: [], appendEventMessage });
    scheduleFactRecording({ api: {} as APIConfig, chat, message: next, messages: [message], appendEventMessage });
    await flushFactRecording();
    expect(recallLocalFacts('actor-1', chat).map((fact) => fact.text)).toEqual([merged.text]);
    expect(appendEventMessage.mock.calls[1][1].summary).toBe(`合并更新 1 条详细事实：\n1. 【合并更新】${merged.text}`);
    mocks.cloud = true;
    mocks.messages = [{ ...message, serverId: 'server-1' }, { ...next, serverId: 'server-2' }];
    mocks.request.mockResolvedValueOnce({ saved: 1 }).mockResolvedValueOnce({ saved: 1 })
      .mockResolvedValueOnce({ items: [{ id: 'server-1:0', chatId: chat.id, text: facts[0].text, status: 'agreed', timestamp: 100 }] });
    const result = await listDetailedFacts('actor-1', chat);
    expect(result.map((fact) => fact.text)).toEqual([merged.text]);
    expect(mocks.request.mock.calls[1][2].facts[0]).toEqual({ text: merged.text, status: 'agreed', lifecycle: 'ongoing', sourceIds: inheritEvidence ? ['server-2', 'server-1'] : ['server-1', 'server-2'],
      mergedFrom: [{ messageId: 'server-1', factIndex: 0 }] });
    useFactArchiveStore.getState().invalidate([next.id]);
    expect(recallLocalFacts('actor-1', chat).map((fact) => fact.text)).toEqual([facts[0].text]);
  });

  it('labels additions and merged updates separately when a message produces both', async () => {
    const next = { ...message, id: 'message-mixed', content: '明早接头用青梅煮酒，我还欠张飞三两银子', timestamp: 101 };
    const merged = { text: '明早接头暗号为青梅煮酒', status: 'agreed', sourceIds: [message.id, next.id], mergeWith: ['f0'] };
    const added = { text: '说话人欠张飞三两银子', status: 'asserted', sourceIds: [next.id] };
    mocks.generate.mockResolvedValueOnce(JSON.stringify({ facts }))
      .mockResolvedValueOnce(JSON.stringify({ facts: [merged, added] }));
    const appendEventMessage = vi.fn();
    scheduleFactRecording({ api: {} as APIConfig, chat, message, messages: [], appendEventMessage });
    scheduleFactRecording({ api: {} as APIConfig, chat, message: next, messages: [message], appendEventMessage });
    await flushFactRecording();
    expect(appendEventMessage.mock.calls[1][1].summary).toBe(
      `新增 1 条，合并更新 1 条详细事实：\n1. 【合并更新】${merged.text}\n2. ${added.text}`,
    );
  });

  it('maintains facts whose original messages are outside the recent context window', async () => {
    mocks.chats = [chat];
    const appendEventMessage = vi.fn();
    scheduleFactRecording({ api: {} as APIConfig, chat, message, messages: [], appendEventMessage });
    await flushFactRecording();
    const next = { ...message, id: 'later', timestamp: 200, content: '这个暗号只在渡口使用' };
    const merged = { text: '渡口接头暗号为青梅煮酒', status: 'agreed', sourceIds: [message.id, next.id], mergeWith: ['f0'] };
    mocks.generate.mockResolvedValueOnce(JSON.stringify({ facts: [merged] }));
    scheduleFactRecording({ api: {} as APIConfig, chat, message: next, messages: [], appendEventMessage });
    await flushFactRecording();
    const input = JSON.parse(mocks.generate.mock.calls[1][2][0].content);
    expect(input.contextMessages).toEqual([]);
    expect(input.existingFacts[0].text).toBe(facts[0].text);
    expect(recallLocalFacts('actor-1').map((item) => item.text)).toEqual([merged.text]);
    expect(mocks.report).not.toHaveBeenCalled();
  });

  it('stores one fact for multiple knowers without granting it to a later member', async () => {
    const group = { ...chat, memberIds: ['actor-1', 'actor-2'] };
    mocks.chats = [group];
    scheduleFactRecording({ api: {} as APIConfig, chat: group, message, messages: [], appendEventMessage: vi.fn() });
    await flushFactRecording();
    expect(recallLocalFacts('actor-1')[0].id).toBe(recallLocalFacts('actor-2')[0].id);
    expect(recallLocalFacts('actor-2')[0].knownByIds).toEqual(['user', 'actor-1', 'actor-2']);
    mocks.chats = [{ ...group, memberIds: [...group.memberIds, 'actor-3'] }];
    expect(recallLocalFacts('actor-3')).toEqual([]);
    expect(Object.values(useFactArchiveStore.getState().chats[chat.id].entries)).toHaveLength(1);
  });

  it('retracts a mistaken record for those who heard the correction and restores it if that evidence is withdrawn', async () => {
    mocks.chats = [chat];
    const appendEventMessage = vi.fn();
    scheduleFactRecording({ api: {} as APIConfig, chat, message, messages: [], appendEventMessage });
    await flushFactRecording();
    const next = { ...message, id: 'correction', timestamp: 200, content: '你记错了，刚才是演练台词，不是接头约定' };
    mocks.generate.mockResolvedValueOnce(JSON.stringify({ facts: [{ text: '刚才暗号约定被误记，实际是演练台词',
      status: 'agreed', sourceIds: [message.id, next.id], mergeWith: ['f0'], retracted: true }] }));
    scheduleFactRecording({ api: {} as APIConfig, chat, message: next, messages: [], appendEventMessage });
    await flushFactRecording();
    expect(recallLocalFacts('actor-1')).toEqual([]);
    expect(appendEventMessage.mock.calls[1][1].summary).toContain('作废 1 条详细事实');
    mocks.cloud = true;
    mocks.request.mockResolvedValueOnce({ saved: 1 }).mockResolvedValueOnce({ saved: 1 })
      .mockResolvedValueOnce({ items: [{ id: `${message.id}:0`, chatId: chat.id, ...facts[0], timestamp: 100 }] });
    expect(await listDetailedFacts('actor-1')).toEqual([]);
    useFactArchiveStore.getState().invalidate([next.id]);
    expect(recallLocalFacts('actor-1').map((item) => item.text)).toEqual([facts[0].text]);
  });

  it('uses cloud-only archived facts for maintenance without requiring original messages in the UI window', async () => {
    mocks.cloud = true;
    mocks.chats = [chat];
    const oldSource = { id: 'old', nodeId: 'old', content: '约定暗号青梅煮酒', senderId: 'actor-1', senderName: '角色',
      timestamp: 1, audience: ['user', 'actor-1'] };
    mocks.request.mockResolvedValueOnce({ items: [{ messageId: 'old', factIndex: 0,
      fact: { ...facts[0], sourceIds: ['old'] }, sources: [oldSource] }] }).mockResolvedValueOnce({ saved: 1 });
    mocks.generate.mockResolvedValueOnce(JSON.stringify({ facts: [{ text: '渡口暗号为青梅煮酒', status: 'agreed',
      sourceIds: ['old', message.id], mergeWith: ['f0'] }] }));
    scheduleFactRecording({ api: {} as APIConfig, chat, message, messages: [], appendEventMessage: vi.fn() });
    await flushFactRecording();
    expect(JSON.parse(mocks.generate.mock.calls[0][2][0].content).existingFacts[0].text).toBe(facts[0].text);
    expect(mocks.request.mock.calls[1][2].sources).toContainEqual({ id: oldSource.id, content: oldSource.content });
    expect(mocks.report).not.toHaveBeenCalled();
  });

  it('reports maintenance read failure and does not extract against a silently empty archive', async () => {
    mocks.cloud = true;
    mocks.request.mockRejectedValueOnce(new Error('archive read failed'));
    scheduleFactRecording({ api: {} as APIConfig, chat, message, messages: [], appendEventMessage: vi.fn() });
    await flushFactRecording();
    expect(mocks.generate).not.toHaveBeenCalled();
    expect(mocks.report).toHaveBeenCalledWith(expect.objectContaining({ location: 'memory.fact-record' }));
  });

  it('retains server aliases from archived evidence so an unloaded local source cannot resurrect after retraction', async () => {
    mocks.chats = [chat];
    const local = { ...message, id: 'local-message-old' };
    mocks.generate.mockResolvedValueOnce(JSON.stringify({ facts: [{ ...facts[0], sourceIds: [local.id] }] }));
    scheduleFactRecording({ api: {} as APIConfig, chat, message: local, messages: [], appendEventMessage: vi.fn() });
    await flushFactRecording();
    const next = { ...message, id: 'server-next', content: '那是演练台词，记成真实约定是错的', timestamp: 200 };
    mocks.cloud = true;
    mocks.request.mockResolvedValueOnce({ items: [{ messageId: 'server-old', factIndex: 0,
      fact: { ...facts[0], sourceIds: ['server-old'] }, sources: [{ id: 'server-old', nodeId: local.id,
        senderId: local.senderId, senderName: local.senderName, content: local.content, timestamp: 100, audience: ['user', 'actor-1'] }] }] })
      .mockResolvedValueOnce({ saved: 1 });
    mocks.generate.mockResolvedValueOnce(JSON.stringify({ facts: [{ text: '原记录误提取演练台词，作废', status: 'agreed',
      sourceIds: [local.id, next.id], mergeWith: ['f0'], retracted: true }] }));
    scheduleFactRecording({ api: {} as APIConfig, chat, message: next, messages: [], appendEventMessage: vi.fn() });
    await flushFactRecording();
    expect(JSON.parse(mocks.generate.mock.calls[1][2][0].content).existingFacts).toHaveLength(1);
    expect(mocks.request.mock.calls[1][2].facts[0].mergedFrom).toEqual([{ messageId: 'server-old', factIndex: 0 }]);
    mocks.request.mockResolvedValueOnce({ saved: 1 }).mockResolvedValueOnce({ items: [
      { id: 'server-old:0', chatId: chat.id, text: facts[0].text, status: 'agreed', timestamp: 100 },
    ] });
    expect(await listDetailedFacts('actor-1')).toEqual([]);
    expect(mocks.report).not.toHaveBeenCalled();
  });

  it('uses validated local facts without warnings while cloud evidence is pending', async () => {
    mocks.chats = [chat];
    scheduleFactRecording({ api: {} as APIConfig, chat, message, messages: [], appendEventMessage: vi.fn() });
    await flushFactRecording();
    mocks.cloud = true;
    mocks.request.mockResolvedValueOnce({ saved: 1 })
      .mockRejectedValueOnce(new ApiError('来源未齐', { code: 'MEMORY_BRANCH_SOURCE_MISSING', status: 409 }));
    expect((await listDetailedFacts('actor-1', chat)).map((fact) => fact.text)).toEqual([facts[0].text]);
    expect(mocks.warn).not.toHaveBeenCalled();
    expect(mocks.report).not.toHaveBeenCalled();
  });

  it('keeps maintenance and save pending without warnings and retries without duplicate extraction', async () => {
    mocks.cloud = true;
    mocks.request.mockRejectedValueOnce(new ApiError('新消息未同步', { code: 'MEMORY_BRANCH_SOURCE_MISSING', status: 409 }))
      .mockRejectedValueOnce(new ApiError('来源未齐', { code: 'MEMORY_BRANCH_SOURCE_MISSING', status: 409 }));
    const appendEventMessage = vi.fn();
    scheduleFactRecording({ api: {} as APIConfig, chat, message, messages: [], appendEventMessage });
    await flushFactRecording();
    expect(mocks.report).not.toHaveBeenCalled();
    expect(mocks.warn).not.toHaveBeenCalled();
    expect(useFactArchiveStore.getState().chats[chat.id].entries[message.id].synced).toBeUndefined();
    mocks.request.mockResolvedValueOnce({ saved: 1 }).mockResolvedValueOnce({ items: [] });
    await listDetailedFacts('actor-1', chat);
    expect(useFactArchiveStore.getState().chats[chat.id].entries[message.id].synced).toBe(true);
    expect(appendEventMessage).toHaveBeenCalledOnce();
    expect(mocks.generate).toHaveBeenCalledOnce();
  });

  it('retries an invalid source using the precise field diagnostic and saves only the validated result', async () => {
    mocks.generate.mockResolvedValueOnce(JSON.stringify({ facts: [{ ...facts[0], sourceIds: ['角色'] }] }))
      .mockResolvedValueOnce(JSON.stringify({ facts }));
    const appendEventMessage = vi.fn();
    scheduleFactRecording({ api: {} as APIConfig, chat, message, messages: [], appendEventMessage });
    await flushFactRecording();
    expect(mocks.generate).toHaveBeenCalledTimes(2);
    expect(mocks.generate.mock.calls[1][1]).toContain('facts[0].sourceIds[0]');
    expect(mocks.generate.mock.calls[1][2]).toEqual(mocks.generate.mock.calls[0][2]);
    expect(mocks.warn).toHaveBeenCalledWith(expect.objectContaining({ location: 'memory.fact-record-validation' }));
    expect(mocks.report).not.toHaveBeenCalled();
    expect(useFactArchiveStore.getState().chats[chat.id].entries[message.id].facts).toEqual(facts);
    expect(appendEventMessage).toHaveBeenCalledOnce();
  });

  it('reports persistent contract failure without saving invalid facts or emitting success', async () => {
    mocks.generate.mockResolvedValue(JSON.stringify({ facts: [{ ...facts[0], status: 'established' }] }));
    const appendEventMessage = vi.fn();
    scheduleFactRecording({ api: {} as APIConfig, chat, message, messages: [], appendEventMessage });
    await flushFactRecording();
    expect(mocks.generate).toHaveBeenCalledTimes(2);
    expect(useFactArchiveStore.getState().chats[chat.id].entries[message.id]).toBeUndefined();
    expect(appendEventMessage).not.toHaveBeenCalled();
    expect(mocks.report).toHaveBeenLastCalledWith(expect.objectContaining({
      location: 'memory.fact-record', error: expect.objectContaining({ field: 'facts[0].status' }),
    }));
  });

  it('excludes context-only facts with a field diagnostic while saving new facts without retry or invented evidence', async () => {
    const previous = { ...message, id: 'previous', content: '之前的约定', timestamp: 99 };
    mocks.generate.mockResolvedValueOnce(JSON.stringify({ facts: [
      ...facts, { text: '之前的约定', status: 'agreed', sourceIds: [previous.id] },
    ] }));
    scheduleFactRecording({ api: {} as APIConfig, chat, message, messages: [previous], appendEventMessage: vi.fn() });
    await flushFactRecording();
    expect(mocks.generate).toHaveBeenCalledOnce();
    expect(useFactArchiveStore.getState().chats[chat.id].entries[message.id].facts).toEqual(facts);
    expect(mocks.warn).toHaveBeenCalledWith(expect.objectContaining({
      location: 'memory.fact-record-context-only', error: expect.objectContaining({ field: 'facts[1].sourceIds' }),
    }));
    expect(mocks.report).not.toHaveBeenCalled();
  });

  it('maps fact references and evidence snapshots to the same server ids when retrying a local archive', async () => {
    scheduleFactRecording({ api: {} as APIConfig, chat, message, messages: [], appendEventMessage: vi.fn() });
    await flushFactRecording();
    mocks.cloud = true;
    mocks.messages = [{ ...message, serverId: 'server-message-1' }];
    mocks.request.mockResolvedValueOnce({ saved: 1 }).mockResolvedValueOnce({ items: [] });
    await listDetailedFacts('actor-1', chat);
    expect(mocks.request).toHaveBeenNthCalledWith(1, 'POST', '/chats/chat-1/fact-archive', {
      messageId: 'server-message-1', facts: [{ ...facts[0], sourceIds: ['server-message-1'] }],
      sources: [{ id: 'server-message-1', content: message.content }],
    });
    expect(useFactArchiveStore.getState().chats[chat.id].entries[message.id].synced).toBe(true);
  });

  it('continues cloud recall when an unsynced archive fails to upload and keeps it retryable', async () => {
    scheduleFactRecording({ api: {} as APIConfig, chat, message, messages: [], appendEventMessage: vi.fn() });
    await flushFactRecording();
    mocks.cloud = true;
    const items = [{ id: 'cloud-fact', text: '已同步事实', status: 'agreed', timestamp: 1, chatId: chat.id }];
    mocks.request.mockRejectedValueOnce(new Error('save failed')).mockResolvedValueOnce({ items });
    expect(await listDetailedFacts('actor-1', chat)).toEqual(items);
    expect(mocks.request).toHaveBeenLastCalledWith('POST', '/chats/chat-1/fact-recall', { actorId: 'actor-1' });
    expect(useFactArchiveStore.getState().chats[chat.id].entries[message.id].synced).toBeUndefined();
    expect(mocks.report).toHaveBeenCalledWith(expect.objectContaining({ location: 'memory.fact-sync' }));
  });

  it('reports failed persistence without emitting a success hint', async () => {
    mocks.flush.mockRejectedValueOnce(new Error('storage failure'));
    const appendEventMessage = vi.fn();
    scheduleFactRecording({ api: {} as APIConfig, chat, message, messages: [], appendEventMessage });
    await flushFactRecording();
    expect(appendEventMessage).not.toHaveBeenCalled();
    expect(mocks.report).toHaveBeenCalledWith(expect.objectContaining({ location: 'memory.fact-record' }));
  });

  it('distinguishes hint delivery failure from fact extraction failure', async () => {
    const appendEventMessage = vi.fn().mockRejectedValue(new Error('event failure'));
    scheduleFactRecording({ api: {} as APIConfig, chat, message, messages: [], appendEventMessage });
    await flushFactRecording();
    expect(useFactArchiveStore.getState().chats[chat.id].entries[message.id].facts).toEqual(facts);
    expect(mocks.report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ location: 'memory.fact-record-hint' }));
  });

  it('still notifies local save success if cloud synchronization fails', async () => {
    mocks.cloud = true;
    mocks.request.mockResolvedValueOnce({ items: [] }).mockRejectedValueOnce(new Error('network failure'));
    const appendEventMessage = vi.fn().mockResolvedValue(undefined);
    scheduleFactRecording({ api: {} as APIConfig, chat, message, messages: [], appendEventMessage });
    await flushFactRecording();
    expect(appendEventMessage).toHaveBeenCalledOnce();
    expect(useFactArchiveStore.getState().chats[chat.id].entries[message.id].synced).toBeUndefined();
    expect(mocks.report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ location: 'memory.fact-sync' }));
  });
});

describe('opt-in ACE private callbacks', () => {
  const chat = { id: 'room', type: 'direct', mode: 'open_chat', memberIds: ['actor'] } as GroupChat;
  const request = { association: true, terms: ['幼犬'], from: 0, before: 90 };
  const row = { chatId: 'visible', timestamp: 2, speaker: 'user', text: '小狗叫花卷' };
  const query = '家里幼犬在啃鞋子';
  const recall = (target = chat, signal?: AbortSignal) => recallHistory(target, 'actor', request, [], signal, undefined, query);
  beforeEach(async () => {
    await useFactArchiveStore.persist.rehydrate();
    vi.clearAllMocks();
    vi.stubGlobal('indexedDB', new IDBFactory());
    mocks.cloud = true;
    mocks.chats = [chat, { ...chat, id: 'removed', deletedAt: 10 }];
    mocks.messages = [];
    mocks.pendingOperations = [];
    mocks.request.mockResolvedValue({ excerpts: [row, { ...row, chatId: 'removed', text: '已移除的话' },
      { ...row, text: '密码保密' }, { ...row, speaker: 'ai', text: '它爱吃什么？', timestamp: 4 }], incomplete: false });
    setChatMemoryRuntimeConfig({ aceSemanticRecall: true });
    return () => { vi.unstubAllGlobals(); setChatMemoryRuntimeConfig(null); };
  });
  const warm = async () => {
    mocks.embed.mockResolvedValueOnce({ embeddings: [[1,0]] });
    await warmPrivateHistory(chat, new AbortController().signal);
  };
  it('uses a cached paraphrase when an explicit question misses literal terms', async () => {
    await warm();
    const question = '还记得家里那只幼犬叫什么吗？';
    mocks.request.mockResolvedValueOnce({ excerpts: [row, ...Array.from({ length: 12 }, (_, i) =>
      ({ ...row, timestamp: 10 + i, text: '今天出去散步遇见小猫' + i }))], incomplete: true });
    mocks.embed.mockResolvedValueOnce({ embeddings: [[1,0]] });
    const result = await recallHistory(chat, 'actor', { ...request, association: false }, [], undefined, undefined, question);
    expect(mocks.embed.mock.calls.at(-1)?.[1]).toEqual([question]);
    expect(result).toContain(row.text);
  });
  it('retains lexical evidence without a second vector wait once the shared deadline passes', async () => {
    await warm();
    const result = await recallHistory(chat, 'actor', { ...request, terms: ['小狗'] }, [], undefined, undefined,
      query, [], undefined, undefined, undefined, undefined, undefined, performance.now() - 1);
    expect(result).toContain(row.text);
    expect(mocks.embed).toHaveBeenCalledOnce();
  });
  it('never sends history in foreground and warms only eligible texts when idle', async () => {
    expect(await recall()).toBe('');
    expect(mocks.embed).not.toHaveBeenCalled();
    await warm();
    expect(mocks.embed.mock.calls[0][1]).toEqual([row.text]);
    await warmPrivateHistory(chat, new AbortController().signal);
    expect(mocks.embed).toHaveBeenCalledOnce();
    mocks.embed.mockResolvedValueOnce({ embeddings: [[1,0]] });
    expect(await recall()).toContain('小狗叫花卷');
    expect(mocks.embed).toHaveBeenCalledWith(expect.objectContaining({ provider: 'official-acedata', model: 'text-embedding-3-small' }),
      [query], expect.anything());
    expect(mocks.request.mock.calls[0][2].semantic).toBe(true);
  });
  it('never embeds by default, in groups, with implicit recall or offline', async () => {
    const signal = new AbortController().signal;
    await warmPrivateHistory({ ...chat, type: 'group' }, signal);
    await recall({ ...chat, type: 'group' });
    setChatMemoryRuntimeConfig(null);
    await warmPrivateHistory(chat, signal);
    await recall();
    setChatMemoryRuntimeConfig({ aceSemanticRecall: true, visibleRecallMode: 'implicit' });
    await recall();
    setChatMemoryRuntimeConfig({ aceSemanticRecall: true });
    mocks.cloud = false;
    await warmPrivateHistory(chat, signal);
    await recall();
    expect(mocks.embed).not.toHaveBeenCalled();
  });
  it('rejects stale work before sending the background batch', async () => {
    mocks.request.mockImplementationOnce(async () => {
      mocks.pendingOperations = [{ entityId: 'visible', kind: 'patch', patch: { messageBranchState: undefined } }];
      return { excerpts: [row] };
    });
    await warmPrivateHistory(chat, new AbortController().signal);
    expect(mocks.embed).not.toHaveBeenCalled();
  });
  it('drops stale results after a branch change or an account switch', async () => {
    await warm();
    mocks.embed.mockImplementationOnce(async () => {
      mocks.pendingOperations = [{ entityId: 'visible', kind: 'patch', patch: { messageBranchState: undefined } }];
      return { embeddings: [[1],[1]] };
    });
    expect(await recall()).toBe('');
    mocks.pendingOperations = [];
    vi.stubGlobal('indexedDB', new IDBFactory());
    await warm();
    mocks.embed.mockImplementationOnce(async () => {
      adoptWorkspaceSession();
      return { embeddings: [[1],[1]] };
    });
    await expect(recall()).rejects.toMatchObject({ name: 'AbortError' });
  });
  it('reports an embedding timeout and uses only lexical hits, while respecting cancellation', async () => {
    mocks.request.mockResolvedValue({ excerpts: [{ ...row, text: '幼犬叫花卷' }], incomplete: false });
    await warm();
    mocks.embed.mockRejectedValueOnce(new DOMException('time', 'TimeoutError'));
    expect(await recall()).toContain('幼犬叫花卷');
    expect(mocks.warn).toHaveBeenCalledWith(expect.objectContaining({ location: 'memory.semantic' }));
    const controller = new AbortController();
    mocks.embed.mockImplementationOnce(async () => { controller.abort(); throw controller.signal.reason; });
    await expect(recall(chat, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });
});

it('freezes the latest readable choice without borrowing a withdrawn source or switching after the stop', async () => {
  const { afterGroupSilence, rememberInterest, quietPlan } = await import('./personalActivity');
  const { createTestChat } = await import('../test/fixtures');
  const saved = mocks.messages;
  const savedChats = mocks.chats;
  const savedCloud = mocks.cloud;
  const now = new Date(2026, 11, 1, 12).getTime();
  const room = createTestChat({ id: 'choice-room', isActive: true, memberIds: ['a','b'], lastMessageAt: now,
    scenarioState: { allowQuietPlans: 'follow' } });
  const first: Message = { id: 'first', chatId: room.id, type: 'ai', senderId: 'a', senderName: '甲',
    content: '我想琢磨一下水面的光。', timestamp: now - 900, emotion: 0, isDeleted: false,
    metadata: { memoryAudience: ['a','b','user'] } };
  const second = { ...first, id: 'second', content: '也想画画翅膀。', timestamp: now };
  try {
    mocks.cloud = false;
    mocks.chats = [room];
    room.runtimeEventsV2 = rememberInterest(room, 'a', [first], '水面的光')!.runtimeEventsV2.upserts;
    room.runtimeEventsV2.push(...rememberInterest(room, 'a', [second], '画画翅膀')!.runtimeEventsV2.upserts);
    mocks.messages = [first, second];
    const freeze = () => afterGroupSilence(room, now, currentActivityMessages);
    expect(freeze().scenarioState?.quietPlanWake?.planId).toBe('interest-second');
    room.runtimeEventsV2.reverse();
    expect(freeze().scenarioState?.quietPlanWake?.planId).toBe('interest-second');
    mocks.messages = [first, { ...second, isDeleted: true }];
    expect(freeze().scenarioState?.quietPlanWake?.planId).toBe('interest-first');
    mocks.messages = [{ ...first, metadata: { memoryAudience: ['a'] } }, second];
    expect(freeze().scenarioState?.quietPlanWake?.planId).toBe('interest-second');
    mocks.messages = [first, second].map(row => ({ ...row, isDeleted: true }));
    expect(freeze().scenarioState?.quietPlanWake).toBeUndefined();
    mocks.messages = [{ ...first, isDeleted: true }, second];
    Object.assign(room, freeze());
    const wake = room.scenarioState!.quietPlanWake!;
    expect(wake.planId).toBe('interest-second');
    room.scenarioState!.quietPlanWake = { ...wake, claimed: true, claimStage: 'private' };
    const review = () => quietPlan(room, 'a', wake.at, source => currentActivityMessages(room, 'a', wake.at + 1, false, source), wake);
    expect(review()?.quote).toBe('画画翅膀');
    mocks.messages = [first, { ...second, isDeleted: true }];
    expect(review()).toBeUndefined();
  } finally {
    mocks.messages = saved;
    mocks.chats = savedChats;
    mocks.cloud = savedCloud;
  }
});
