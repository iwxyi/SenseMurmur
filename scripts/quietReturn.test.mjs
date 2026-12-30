import { expect, it, vi } from 'vitest';
import { storageKey } from '../src/constants/brand';

// Launched by the disposable MySQL integration test after the host has
// committed the decision. This process has never opened the room.
it.runIf(process.env.WORLD_RETURN_TEST === '1')('recovers the private plan and its next wake on a cold return', async () => {
  const id = process.env.WORLD_RETURN_ROOM;
  const interest = id === 'autonomous-preparation';
  const data = new Map([[storageKey('token'), 'synthetic-return'], [storageKey('auth-mode'), 'cloud']]);
  vi.stubGlobal('localStorage', {
    getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key), key: i => [...data.keys()][i] ?? null, get length() { return data.size; },
  });
  const { api } = await import('../src/services/api');
  const { useChatStore } = await import('../src/stores/useChatStore');
  const { diaryActivities, quietPlan, interestContext } = await import('../src/services/personalActivity');
  const { currentQuietWake } = await import('../src/services/quietReviewSchedule');
  await useChatStore.persist.rehydrate();
  const window = await api.getWorldRuntimeChats();
  const snapshot = await api.getSyncChanges({ scope: 'world-runtime.window' });
  const list = await api.getChats();
  const summaries = await api.getSyncChanges({ scope: 'chats.summary' });
  for (const summary of [list.find(r => r.id === id), summaries.changes.find(c => c.id === id)?.patch,
    window.find(r => r.id === id), snapshot.changes.find(c => c.id === id)?.patch]) {
    expect(summary?.quietDetailRequired).toBe(true);
    expect(JSON.stringify(summary)).not.toMatch(/夜间观察笔记|换个距离试录|interest-answer|private-request|secret-material|life_step/);
  }
  expect(useChatStore.getState().getChat(id)).toBeFalsy();
  await useChatStore.getState().loadChats({ waitForCloud: true });
  const room = useChatStore.getState().getChat(id);
  expect(room?.runtimeDetailLoaded).toBe(true);
  expect(room.isActive).toBe(false);
  const event = room.runtimeEventsV2.find(e => e.payload.artifactType === 'life_step');
  const { useMessageStore } = await import('../src/stores/useMessageStore');
  const { currentActivityMessages, warmQuietSources } = await import('../src/services/factualMemory');
  async function decideOnCopy(expected, choice, evidenceMessageIds) {
    // Run the decision on a detached copy. The HTTP server
    // remains read-only and the inference boundary is deterministic.
    const { compareQuietDecision } = await import('./quietDecisionProcess.mjs');
    const { createTestCharacter } = await import('../src/test/fixtures');
    const { quietReviewTime } = await import('../src/services/quietReviewSchedule');
    const now = quietReviewTime(currentQuietWake(room).at);
    const author = createTestCharacter({ id: 'person', name: '甲' });
    const peer = createTestCharacter({ id: 'peer', name: '乙' });
    let latest = structuredClone(room);
    const calls = await compareQuietDecision(latest, {
      now: () => now, getChats: () => [latest], getCharacters: () => [author, peer],
      loadCharacter: async who => who === author.id ? author : null,
      diariesEnabled: () => true, isCurrentSource: () => true, read: currentActivityMessages,
      createEventId: () => 'return-choice',
      async infer(who, prompt) {
        expect(who).toBe(author.id);
        const input = JSON.parse(prompt.messages[0].content);
        expect(input).toMatchObject(expected);
        if (!expected.earlierQuote) expect(input.earlierQuote).toBeUndefined();
        if (!expected.reply) expect(input.reply).toBeUndefined();
        if (!expected.inspiration) expect(input.inspiration).toBeUndefined();
        expect(JSON.stringify(prompt.messages)).not.toMatch(/secret|后来的消息|另一个建议|哪段硬/);
        if (!expected.inspiration) expect(JSON.stringify(prompt.messages)).not.toMatch(/声音会炸/);
        if (event) expect(JSON.stringify(prompt.messages)).not.toMatch(/那我把/);
        return JSON.stringify(choice);
      },
      async applyChatRuntimePatch(chatId, build) {
        expect(chatId).toBe(id);
        const patch = build(latest);
        if (!patch) return false;
        latest = { ...latest, ...patch };
        return true;
      },
    }, new AbortController().signal);
    expect(calls).toBe(1);
    expect(latest.runtimeEventsV2.at(-1)).toMatchObject({ visibility: 'role_private', evidenceMessageIds,
      payload: { ...choice, ...(event ? { followUpId: event.id } : {}) } });
    expect(diaryActivities([latest], 'person', now + 1, currentActivityMessages).map(m => m.text)).toEqual([choice.text]);
    expect(diaryActivities([latest], 'peer', now + 1, currentActivityMessages)).toEqual([]);
    return latest;
  }
  if (interest && !event) {
    const wake = currentQuietWake(room);
    const read = (peers, kind) => currentActivityMessages(room, 'person', wake.at + 1, peers, kind);
    await warmQuietSources(room, new AbortController().signal);
    const claimed = { ...room, scenarioState: { ...room.scenarioState, quietPlanWake: { ...wake, claimed: true, claimStage: 'private' } } };
    const loaded = useMessageStore.getState().messageWindowsByChatId[id].messages;
    expect(loaded.map(m => m.id)).toEqual(expect.arrayContaining(['advice', 'answer']));
    const later = wake.branchHead === 'later-reply';
    const repeated = room.runtimeEventsV2.some(e => e.payload.earlierQuoteDigest);
    const peerId = later ? 'later-reply' : 'advice';
    const step = quietPlan(claimed, 'person', wake.at, source => read(false, source), wake);
    expect(step?.messageId).toBe('answer');
    const context = () => interestContext(room, 'person', step, read(true, step));
    const peer = loaded.find(m => m.id === peerId);
    const reference = repeated ? '手指比眼睛先知道' : peer.content;
    expect(context()).toMatchObject({ replyId: peerId, reply: reference });
    expect(Boolean(context().preceding)).toBe(!later);
    expect(read(true).map(m => m.id)).not.toContain(peerId);
    expect(read(true, { ...step, quote: '手机架' })).toEqual([]);
    expect(currentActivityMessages(room, 'peer', wake.at + 1, true, step)).toEqual([]);
    expect(peer.metadata?.memoryAudience).toBeUndefined();
    expect(read(true, 'discussion')).toEqual([]);
    const latest = await decideOnCopy(repeated
      ? { original: '手指比眼睛先知道，这句我记下了。', earlierQuote: reference }
      : { original: '那我把手机架远一点。', [later ? 'reply' : 'inspiration']: peer.content },
      { choice: 'plan', text: repeated ? '我想写写触感。' : later ? '我想在窗边试录。' : '我想换个距离试录。' }, ['answer', peerId]);
    useMessageStore.getState().upsertMessage({ ...peer, isDeleted: true });
    expect(diaryActivities([latest], 'person', wake.at + 86400000, currentActivityMessages)).toEqual([]);
    expect(context()).toBeUndefined();
    return;
  }
  expect(event?.visibility).toBe('role_private');
  expect(currentQuietWake(room)?.followUpId).toBe(event.id);
  const diary = actor => diaryActivities([room], actor, Date.now(), currentActivityMessages);
  const plan = interest ? '我想换个距离试录。' : '我想整理一份夜间观察笔记。';
  if (interest) {
    expect(diary('person')).toEqual([]);
    const store = useMessageStore.getState();
    await warmQuietSources(room, new AbortController().signal);
    const loaded = useMessageStore.getState().messageWindowsByChatId[id]?.messages;
    const evicted = currentQuietWake(room).branchHead === 'tail-44';
    expect(loaded?.some(m => m.id === 'answer')).toBe(!evicted);
    if (evicted) expect(loaded).toHaveLength(40);
    expect(loaded?.some(m => m.metadata?.memoryAudience)).toBe(false);
    expect(currentActivityMessages(room, 'person', Date.now()).map(m => m.id)).toEqual(evicted ? [] : ['answer']);
    if (evicted) {
      const read = (source, quote = '手机架远一点') => currentActivityMessages(source, 'person', Date.now(), true, { messageId: 'answer', quote });
      expect(read(room).map(m => m.content)).toEqual(['手机架远一点']);
      expect(read(room, '手机架')).toEqual([]);
      expect(read({ ...room, memberIds: [...room.memberIds, 'new'] })).toEqual([]);
      expect(read({ ...room, messageBranchState: { activeLeafNodeId: 'aside' } })).toEqual([]);
      expect(currentActivityMessages(room, 'person', Date.now(), true, 'discussion')).toEqual([]);
    }
    expect(useMessageStore.getState().activeChatId).toBe(store.activeChatId);
    const wake = currentQuietWake(room);
    const claimed = { ...room, scenarioState: { ...room.scenarioState, quietPlanWake: { ...wake, claimed: true, claimStage: 'private' } } };
    expect(quietPlan(claimed, 'person', wake.at, source =>
      currentActivityMessages(room, 'person', wake.at + 1, false, source), wake)?.previousPlan).toBe(plan);
    if (evicted) {
      await decideOnCopy({ original: '手机架远一点', previousPlan: plan },
        { choice: 'draft', text: '窗边的雨声慢慢退到远处。' }, ['answer']);
    }
  }
  expect(diary('person').map(m => m.text)).toEqual([plan]);
  expect(diary('peer')).toEqual([]);
  if (interest) {
    expect(currentActivityMessages({ ...room, memberIds: [...room.memberIds, 'new'] }, 'person', Date.now())).toEqual([]);
    expect(currentActivityMessages(room, 'peer', Date.now(), true)).toEqual([]);
    const revoked = { ...room, scenarioState: { ...room.scenarioState, allowQuietPlans: false } };
    expect(currentActivityMessages(revoked, 'person', Date.now())).toEqual([]);
    const original = useMessageStore.getState().messageWindowsByChatId[id].messages.find(m => m.id === 'answer');
    const source = original ?? { chatId: id, id: 'answer', type: 'ai', senderId: 'person', content: '',
      timestamp: room.runtimeEventsV2.find(e => e.id === event.payload.planId).createdAt };
    useMessageStore.getState().upsertMessage({ ...source, isDeleted: true });
    expect(diary('person')).toEqual([]);
  }
  await useChatStore.getState().loadWorldRuntime();
  expect(currentQuietWake(useChatStore.getState().getChat(id))?.followUpId).toBe(event.id);
}, 25000);
