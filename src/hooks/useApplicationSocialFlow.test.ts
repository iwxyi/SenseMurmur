import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestChat } from '../test/fixtures';
import type { GroupChat } from '../types/chat';
import { setBackgroundExecutionMaxActiveConversations } from '../services/backgroundExecutionPreferences';
import { getBackgroundExecutionSummary, scheduleBackgroundExecution } from '../services/backgroundExecutionScheduler';
import { runScheduledQuietPlan, createApplicationSocialScheduler, getDailyMomentImageErrorMessage } from './useApplicationSocialFlow';

describe('daily moment image failure feedback', () => {
  it('distinguishes service limits and quota without showing provider details', () => {
    expect(getDailyMomentImageErrorMessage({ diagnostic: { status: 429 } })).toContain('请求受限');
    expect(getDailyMomentImageErrorMessage({ diagnostic: { status: 403, code: 'insufficient_user_quota' } })).toContain('额度不足');
    expect(getDailyMomentImageErrorMessage({ diagnostic: { status: 403 } })).toContain('无权访问');
    expect(getDailyMomentImageErrorMessage(new Error('secret provider response'))).toBe('朋友圈配图生成失败，本次发布文字动态。');
  });
});

describe('application social execution host', () => {
  let host: ReturnType<typeof createApplicationSocialScheduler>;
  beforeEach(() => { vi.useFakeTimers(); host = createApplicationSocialScheduler(); });
  afterEach(() => { host.dispose(); vi.useRealTimers(); });
  const chat = (id: string): GroupChat => ({ id, type: 'group', mode: 'open_chat', runtimeEventsV2: [
    { id: `${id}-candidate`, kind: 'event_candidate', payload: { eventKind: 'check_in' } },
  ] } as GroupChat);

  it('keeps each room deadline across application updates and uses the latest callback', async () => {
    const oldRun = vi.fn();
    const run = vi.fn().mockResolvedValue({});
    host.update([chat('a'), chat('b')], oldRun, vi.fn());
    await vi.advanceTimersByTimeAsync(4000);
    host.update([chat('a'), chat('b')], run, vi.fn());
    await vi.advanceTimersByTimeAsync(4000);
    expect(oldRun).not.toHaveBeenCalled();
    expect(run.mock.calls.map(([room]) => room.id)).toEqual(['a', 'b']);
    host.update([chat('a'), chat('b')], run, vi.fn());
    await vi.advanceTimersByTimeAsync(8000);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it.each(['before', 'queued'])('keeps an unstarted private review when background work stops (%s)', async mode => {
    const at = new Date(2026, 9, 14, 14).getTime();
    vi.setSystemTime(at);
    vi.stubGlobal('navigator', { locks: { request: vi.fn() } });
    setBackgroundExecutionMaxActiveConversations(1);
    const room = createTestChat({ memberIds: ['a'], isActive: false, lastMessageAt: at - 1000,
      scenarioState: { allowQuietPlans: true, quietPlanWake: { at, actorId: 'a', planId: 'plan', sourceAt: at - 1000 } } });
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const other = scheduleBackgroundExecution('other', () => gate);
    try {
      if (mode === 'before') setBackgroundExecutionMaxActiveConversations(0);
      const pending = runScheduledQuietPlan(room);
      if (mode === 'queued') {
        expect(getBackgroundExecutionSummary().queued).toBe(1);
        setBackgroundExecutionMaxActiveConversations(0);
      }
      setBackgroundExecutionMaxActiveConversations(1);
      expect(await pending).toBe('busy');
      expect(navigator.locks.request).not.toHaveBeenCalled();
      expect(room.scenarioState?.quietPlanWake?.claimed).toBeUndefined();
    } finally {
      release();
      await other;
      setBackgroundExecutionMaxActiveConversations(1);
      vi.unstubAllGlobals();
    }
  });

  it.each(['pending', 'revoked', 'unknown'])('rechecks a review after background execution resumes (%s)', async mode => {
    const at = new Date(2026, 9, 14, 14).getTime();
    vi.setSystemTime(at);
    const room = createTestChat({ memberIds: ['a'], isActive: false, lastMessageAt: at - 1000,
      scenarioState: { allowQuietPlans: true, quietPlanWake: { at, actorId: 'a', planId: 'plan', sourceAt: at - 1000 } } });
    const run = vi.fn(async () => {
      if (mode === 'unknown') throw Error('unknown outcome');
      return 'busy' as const;
    });
    const error = vi.fn();
    host.update([room], vi.fn(), error, run);
    await vi.advanceTimersByTimeAsync(1);
    host.update([room], vi.fn(), error, undefined);
    await vi.advanceTimersByTimeAsync(3600000);
    expect(run).toHaveBeenCalledOnce();
    if (mode === 'revoked') room.scenarioState!.allowQuietPlans = false;
    const resumed = vi.fn();
    host.update([room], vi.fn(), error, resumed);
    await vi.advanceTimersByTimeAsync(60000);
    expect(resumed).toHaveBeenCalledTimes(mode === 'pending' ? 1 : 0);
    expect(error).toHaveBeenCalledTimes(mode === 'unknown' ? 1 : 0);
  });

  it.each(['busy', 'unknown'])('only retries a refusal before starting a private choice (%s)', async mode => {
    const at = new Date(2026, 9, 14, 14).getTime();
    vi.setSystemTime(at);
    const room = createTestChat({ type: 'group', mode: 'open_chat', memberIds: ['a'], isActive: false,
      lastMessageAt: at - 1000, scenarioState: { allowQuietPlans: true,
        quietPlanWake: { at, actorId: 'a', planId: 'plan', sourceAt: at - 1000 } } });
    const run = vi.fn(async () => {
      if (mode === 'unknown') throw Error('unknown outcome');
      return 'busy' as const;
    });
    const error = vi.fn();
    host.update([room], vi.fn(), error, run);
    await vi.advanceTimersByTimeAsync(29999);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(300000);
    expect(run).toHaveBeenCalledTimes(mode === 'busy' ? 3 : 1);
    expect(error).toHaveBeenCalledOnce();
  });

  it.each(['restart', 'suspend', 'revoked'])('does not consume an overdue private review at night (%s)', async mode => {
    const at = new Date(2026, 9, 14, 14).getTime();
    const night = new Date(2026, 9, 14, 23).getTime();
    const room = createTestChat({ type: 'group', mode: 'open_chat', memberIds: ['a'], isActive: false,
      lastMessageAt: at - 1000, scenarioState: { allowQuietPlans: true,
        quietPlanWake: { at, actorId: 'a', planId: 'plan', sourceAt: at - 1000 } } });
    const run = vi.fn();
    vi.setSystemTime(mode === 'suspend' ? at - 1 : night);
    host.update([room], vi.fn(), vi.fn(), run);
    if (mode === 'suspend') vi.setSystemTime(night);
    await vi.advanceTimersByTimeAsync(9 * 3600000 - 1);
    expect(run).not.toHaveBeenCalled();
    if (mode === 'revoked') {
      room.scenarioState!.allowQuietPlans = false;
      host.update([room], vi.fn(), vi.fn(), run);
    }
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(mode === 'revoked' ? 0 : 1);
  });

  it('stops removed, deleted and private rooms and clears timers on disposal', async () => {
    const run = vi.fn();
    host.update([chat('a'), chat('b')], run, vi.fn());
    host.update([{ ...chat('a'), deletedAt: 1 }, { ...chat('b'), type: 'direct' }], run, vi.fn());
    await vi.advanceTimersByTimeAsync(8000);
    expect(run).not.toHaveBeenCalled();
    host.update([chat('c')], run, vi.fn());
    host.dispose();
    await vi.advanceTimersByTimeAsync(8000);
    expect(run).not.toHaveBeenCalled();
  });
});
