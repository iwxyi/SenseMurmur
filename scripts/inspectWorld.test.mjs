import { spawnSync } from 'node:child_process';
import { it, expect, vi } from 'vitest';
import { createTestChat, createTestCharacter } from '../src/test/fixtures';
import { useChatStore } from '../src/stores/useChatStore';
import { getRoomTemplate } from '../src/services/roomTemplates';
import { createApplicationSocialScheduler } from '../src/services/worldSocialScheduler';
import { afterGroupSilence, requestPersonalTime } from '../src/services/personalActivity';

const replay = input => spawnSync(process.execPath, ['--import', 'tsx', 'scripts/inspectWorld.mjs'], {
  input, encoding: 'utf8', timeout: 8000, env: { TZ: Intl.DateTimeFormat().resolvedOptions().timeZone },
});

it('reads persisted schedules in two fresh processes and matches application callbacks without exposing content', async () => {
  vi.useFakeTimers();
  const host = createApplicationSocialScheduler();
  try {
    const now = new Date(2026, 11, 1, 12).getTime();
    vi.setSystemTime(now);
    const characters = ['online', 'away', 'off'].map((name, i) => createTestCharacter({
      id: 'secret-' + name, generationPreferences: { diaries: i === 2 ? 'off' : 'on' },
      presence: i === 1 ? { status: 'away', updatedAt: now, unavailableUntil: now + 60000 } : undefined,
    }));
    const memberIds = [...characters.map(a => a.id), 'secret-missing'];
    const start = now - 2 * 86400000;
    const make = (i, actor = 0) => {
      const room = createTestChat({ id: 'secret-' + i, memberIds, isActive: true, lastMessageAt: start,
        scenarioState: { allowQuietPlans: 'follow' } });
      Object.assign(room, requestPersonalTime(room, memberIds[actor], 2, start, 'secret-request-' + i));
      Object.assign(room, afterGroupSilence(room, start));
      return room;
    };
    const rooms = Array.from({ length: 10 }, (_, i) => make(i, i % 4));
    const wake = i => rooms[i].scenarioState.quietPlanWake;
    rooms[4].lastMessageAt++;
    rooms[5].scenarioState.allowQuietPlans = false;
    Object.assign(wake(6), { claimed: true, claimStage: 'opening' });
    Object.assign(wake(7), { claimed: true, claimStage: 'private', remaining: [wake(1)] });
    wake(8).notBefore = now + 20000;
    rooms[9].deletedAt = now;
    rooms.push(createTestChat({ id: 'secret-active', isActive: true }), createTestChat({ id: 'secret-idle' }));
    for (const key of ['story_reader','learning_progress','werewolf','courtroom_deliberation','roundtable_review','murder_mystery','social_simulation']) {
      rooms.push(createTestChat({ id: 'secret-'+key, isActive: true, sessionKind: getRoomTemplate(key).sessionKind,
        runtimeEventsV2: [{ id: 'secret-event', kind: 'event_candidate', summary: '局内隐情', payload: { eventKind: 'check_in' } }] }));
    }
    const { chats } = useChatStore.persist.getOptions().partialize({ ...useChatStore.getState(), chats: rooms });
    const input = JSON.stringify({ version: 1, now, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      chats, characters, enableDiaries: false });
    const result = replay(input);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout).not.toMatch(/secret|局内隐情/);
    expect(replay(input).stdout).toBe(result.stdout);
    const report = JSON.parse(result.stdout);
    expect(report.slice(0,4).map(r => [r.member, r.availability])).toEqual([[1,'online'],[2,'away'],[3,'disabled'],[4,'missing']]);
    expect(report.slice(4,12).map(r => r.state)).toEqual(['invalidated','disabled','outcome_unknown','resume_tail','personal','excluded','world','idle']);
    expect(report.slice(12).map(r => r.state)).toEqual(Array(7).fill('excluded'));
    const restored = JSON.parse(input).chats;
    const observed = [];
    const record = async chat => { observed.push([restored.indexOf(chat) + 1, Date.now()]); };
    host.update(restored, record, error => { throw error; }, record);
    await vi.advanceTimersByTimeAsync(21000);
    expect(observed).toEqual(report.filter(r => r.dueAt).sort((a,b) => a.dueAt - b.dueAt).map(r => [r.room, r.dueAt]));
    expect(restored).toEqual(JSON.parse(input).chats);
  } finally {
    host.dispose();
    vi.useRealTimers();
  }
}, 20000);

it('rejects mismatched time zones and malformed inputs without echoing the snapshot', () => {
  for (const input of ['secret-invalid', JSON.stringify({ version: 1, timeZone: 'secret-zone', now: 0, chats: [], characters: [], enableDiaries: true })]) {
    const result = replay(input);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).not.toContain('secret');
  }
}, 20000);
