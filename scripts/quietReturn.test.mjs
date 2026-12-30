import { expect, it, vi } from 'vitest';
import { storageKey } from '../src/constants/brand';

// Launched by the disposable MySQL integration test after the host has
// committed the decision. This process has never opened the room.
it.runIf(process.env.WORLD_RETURN_TEST === '1')('recovers the private plan and its next wake on a cold return', async () => {
  const data = new Map([[storageKey('token'), 'synthetic-return'], [storageKey('auth-mode'), 'cloud']]);
  vi.stubGlobal('localStorage', {
    getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key), key: i => [...data.keys()][i] ?? null, get length() { return data.size; },
  });
  const { api } = await import('../src/services/api');
  const { useChatStore } = await import('../src/stores/useChatStore');
  const { diaryActivities } = await import('../src/services/personalActivity');
  const { currentQuietWake } = await import('../src/services/quietReviewSchedule');
  await useChatStore.persist.rehydrate();
  const window = await api.getWorldRuntimeChats();
  const snapshot = await api.getSyncChanges({ scope: 'world-runtime.window' });
  const list = await api.getChats();
  const summaries = await api.getSyncChanges({ scope: 'chats.summary' });
  for (const summary of [list.find(r => r.id === 'decision-a'), summaries.changes.find(c => c.id === 'decision-a')?.patch,
    window.find(r => r.id === 'decision-a'), snapshot.changes.find(c => c.id === 'decision-a')?.patch]) {
    expect(summary?.quietDetailRequired).toBe(true);
    expect(JSON.stringify(summary)).not.toMatch(/夜间观察笔记|private-request|secret-material|life_step/);
  }
  expect(useChatStore.getState().getChat('decision-a')).toBeFalsy();
  await useChatStore.getState().loadChats({ waitForCloud: true });
  const room = useChatStore.getState().getChat('decision-a');
  expect(room?.runtimeDetailLoaded).toBe(true);
  expect(room.isActive).toBe(false);
  const event = room.runtimeEventsV2.find(e => e.payload.artifactType === 'life_step');
  expect(event?.visibility).toBe('role_private');
  expect(currentQuietWake(room)?.followUpId).toBe(event.id);
  const diary = actor => diaryActivities([room], actor, Date.now(), () => []);
  expect(diary('person').map(m => m.text)).toEqual(['我想整理一份夜间观察笔记。']);
  expect(diary('peer')).toEqual([]);
  await useChatStore.getState().loadWorldRuntime();
  expect(currentQuietWake(useChatStore.getState().getChat('decision-a'))?.followUpId).toBe(event.id);
}, 25000);
