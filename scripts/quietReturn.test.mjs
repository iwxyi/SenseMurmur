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
  const { diaryActivities, quietPlan } = await import('../src/services/personalActivity');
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
  expect(event?.visibility).toBe('role_private');
  expect(currentQuietWake(room)?.followUpId).toBe(event.id);
  const { useMessageStore } = await import('../src/stores/useMessageStore');
  const { currentActivityMessages, warmQuietSources } = await import('../src/services/factualMemory');
  const diary = actor => diaryActivities([room], actor, Date.now(), currentActivityMessages);
  const plan = interest ? '我想换个距离试录。' : '我想整理一份夜间观察笔记。';
  if (interest) {
    expect(diary('person')).toEqual([]);
    const store = useMessageStore.getState();
    await warmQuietSources(room, new AbortController().signal);
    const loaded = useMessageStore.getState().messageWindowsByChatId[id]?.messages;
    expect(loaded?.some(m => m.id === 'answer')).toBe(true);
    expect(loaded?.some(m => m.metadata?.memoryAudience)).toBe(false);
    expect(currentActivityMessages(room, 'person', Date.now()).map(m => m.id)).toEqual(['answer']);
    expect(useMessageStore.getState().activeChatId).toBe(store.activeChatId);
    const wake = currentQuietWake(room);
    const claimed = { ...room, scenarioState: { ...room.scenarioState, quietPlanWake: { ...wake, claimed: true, claimStage: 'private' } } };
    expect(quietPlan(claimed, 'person', wake.at, source =>
      currentActivityMessages(room, 'person', wake.at + 1, false, source), wake)?.previousPlan).toBe(plan);
  }
  expect(diary('person').map(m => m.text)).toEqual([plan]);
  expect(diary('peer')).toEqual([]);
  if (interest) {
    expect(currentActivityMessages({ ...room, memberIds: [...room.memberIds, 'new'] }, 'person', Date.now())).toEqual([]);
    expect(currentActivityMessages(room, 'peer', Date.now(), true)).toEqual([]);
    const revoked = { ...room, scenarioState: { ...room.scenarioState, allowQuietPlans: false } };
    expect(currentActivityMessages(revoked, 'person', Date.now())).toEqual([]);
    const original = useMessageStore.getState().messageWindowsByChatId[id].messages.find(m => m.id === 'answer');
    useMessageStore.getState().upsertMessage({ ...original, isDeleted: true });
    expect(diary('person')).toEqual([]);
  }
  await useChatStore.getState().loadWorldRuntime();
  expect(currentQuietWake(useChatStore.getState().getChat(id))?.followUpId).toBe(event.id);
}, 25000);
