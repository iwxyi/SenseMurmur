import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { scopedStorageKey } from '../constants/brand';
import { createBufferedJsonStorage } from '../stores/storePersistenceScope';
import { AUTH_SNAPSHOT_KEY } from './authSnapshot';
import { api, ApiError } from './api';
import { getChatExecutionFence, pendingFenceAcquisition } from './chatExecutionFence';
import { commitChatExecutionCheckpoint, assertChatExecutionLease, refreshChatExecutionLeaseBeforeWrite, runWithChatExecutionLease, runWithChatExecutionLeaseWhenAvailable } from './chatExecutionLease';
import { useMessageStore } from '../stores/useMessageStore';
import { createTestChat } from '../test/fixtures';
import { sameQuietCheckpoint } from './quietReviewSchedule';
import { readCommittedChatForExecution, useChatStore } from '../stores/useChatStore';

vi.mock('./api', () => ({
  ApiError: class ApiError extends Error { code?: string; constructor(message: string, options?: { code?: string }) { super(message); this.code = options?.code; } },
  api: {
    getChat: vi.fn(), acquireChatExecutionLease: vi.fn(), renewChatExecutionLease: vi.fn(), releaseChatExecutionLease: vi.fn(),
  },
}));

vi.mock('../stores/storeSyncHelpers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../stores/storeSyncHelpers')>();
  return {
    ...actual,
    canAttemptOnlineSync: () => true,
    getCloudSyncSkipDiagnostics: () => ({ reasons: [] }),
  };
});

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  const local = storage();
  local.setItem(AUTH_SNAPSHOT_KEY, JSON.stringify({ version: 1, generation: 'test', token: 'token', refreshToken: null, user: { id: 'user-test' }, mode: 'cloud' }));
  vi.stubGlobal('localStorage', local);
  vi.stubGlobal('sessionStorage', storage());
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setInterval, clearInterval }));
  vi.mocked(api.acquireChatExecutionLease).mockResolvedValue({ generation: 1, expiresAt: Date.now() + 45_000 });
  vi.mocked(api.renewChatExecutionLease).mockResolvedValue({ generation: 1, expiresAt: Date.now() + 45_000 });
  vi.mocked(api.releaseChatExecutionLease).mockResolvedValue({ released: true });
  useMessageStore.setState({ pendingOperations: [] });
  useChatStore.setState({ pendingOperations: [] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

describe('chat execution lease', () => {
  it('releases waiting updates on both acquisition failure and successful entry into work', async () => {
    vi.mocked(api.acquireChatExecutionLease).mockRejectedValueOnce(new Error('denied'));
    const work = vi.fn(async () => {
      expect(pendingFenceAcquisition('room')).toBeUndefined();
      expect(getChatExecutionFence('room')).toBeDefined();
    });
    const denied = runWithChatExecutionLease('room', work);
    const pending = pendingFenceAcquisition('room');
    expect(pending).toBeDefined();
    await expect(denied).rejects.toThrow('denied');
    await pending;
    expect(pendingFenceAcquisition('room')).toBeUndefined();
    expect(work).not.toHaveBeenCalled();
    await runWithChatExecutionLease('room', work);
    expect(work).toHaveBeenCalledOnce();
    expect(pendingFenceAcquisition('room')).toBeUndefined();
  });

  it('does not run a private choice on a server acknowledging only the room', async () => {
    const work = vi.fn();
    await expect(runWithChatExecutionLease('one', work, undefined, 'person')).rejects.toThrow('角色运行权');
    expect(work).not.toHaveBeenCalled();
    expect(api.releaseChatExecutionLease).toHaveBeenCalledOnce();
  });

  it('keeps the same actor through renewal and release without adding it to the write fence', async () => {
    const ack = { generation: 1, expiresAt: Date.now() + 45000, quietActorLocked: true };
    const quietDeferredUntil = Date.now() + 3600000;
    vi.mocked(api.acquireChatExecutionLease).mockResolvedValue({ ...ack, quietDeferredUntil });
    vi.mocked(api.renewChatExecutionLease).mockResolvedValue(ack);
    await runWithChatExecutionLease('one', async (_signal, until) => {
      expect(until).toBe(quietDeferredUntil);
      expect(getChatExecutionFence('one')).not.toHaveProperty('quietActorId');
      await vi.advanceTimersByTimeAsync(15000);
    }, undefined, 'person');
    expect(api.acquireChatExecutionLease).toHaveBeenCalledWith('one', expect.any(String), 'person');
    expect(api.renewChatExecutionLease).toHaveBeenCalledWith('one', expect.objectContaining({ quietActorId: 'person' }));
    expect(api.releaseChatExecutionLease).toHaveBeenCalledWith('one', expect.objectContaining({ quietActorId: 'person' }));
  });

  it('sees a previous tab’s durable claim without trusting the in-memory queue', async () => {
    localStorage.setItem(AUTH_SNAPSHOT_KEY, JSON.stringify({ version: 1, generation: 'local', token: null,
      refreshToken: null, user: { id: 'second-tab' }, mode: 'local' }));
    const room = createTestChat({ memberIds: ['a'], scenarioState: { allowQuietPlans: true,
      quietPlanWake: { actorId: 'a', planId: 'one', at: 10, sourceAt: 1 } } });
    const key = scopedStorageKey('chats-second-tab');
    const previous = structuredClone(room);
    previous.scenarioState!.quietPlanWake!.claimed = true;
    localStorage.setItem(key, JSON.stringify({ state: { chats: [previous] } }));
    useChatStore.setState({ chats: [room] });
    const saved = await readCommittedChatForExecution(room.id);
    expect(saved?.scenarioState?.quietPlanWake?.claimed).toBe(true);
    expect(sameQuietCheckpoint(room, saved!)).toBe(false);
    expect(api.getChat).not.toHaveBeenCalled();
    useChatStore.setState({ chats: [] });
  });

  it('compares the committed queue under a new lease even when the cached head still looks valid', async () => {
    const head = { actorId: 'a', planId: 'one', at: 21, sourceAt: 1 };
    const room = createTestChat({ memberIds: ['a','b'], scenarioState: { allowQuietPlans: 'follow',
      quietPlanWake: { ...head, remaining: [{ ...head, actorId: 'b', planId: 'two' }] } } });
    const saved = structuredClone(room);
    vi.mocked(api.getChat).mockImplementation(async () => ({ ...saved }));
    await runWithChatExecutionLease(room.id, async () => {
      const matches = async () => sameQuietCheckpoint(room, (await readCommittedChatForExecution(room.id))!);
      expect(await matches()).toBe(true);
      const wake = saved.scenarioState!.quietPlanWake!;
      wake.claimed = true;
      expect(await matches()).toBe(false);
      wake.claimed = false;
      wake.remaining![0].notBefore = 22;
      expect(await matches()).toBe(false);
      delete wake.remaining![0].notBefore;
      saved.scenarioState!.allowQuietPlans = 'each';
      expect(await matches()).toBe(false);
      vi.mocked(api.getChat).mockRejectedValueOnce(new Error('offline'));
      await expect(matches()).rejects.toThrow('offline');
    });
  });

  it.each([new TypeError('Failed to fetch'), Object.assign(new ApiError('Unavailable'), { status: 503 })])(
    'retries a dropped acquisition with the same owner and runs the reply once (%s)', async (error) => {
      const acquire = vi.mocked(api.acquireChatExecutionLease).mockRejectedValueOnce(error);
      const work = vi.fn(async () => 'reply');
      const result = expect(runWithChatExecutionLeaseWhenAvailable('call', work)).resolves.toBe('reply');
      await Promise.all([result, vi.advanceTimersByTimeAsync(600)]);
      expect(acquire).toHaveBeenCalledTimes(2);
      expect(acquire.mock.calls[1]).toEqual(acquire.mock.calls[0]);
      expect(work).toHaveBeenCalledOnce();
      expect(api.releaseChatExecutionLease).toHaveBeenCalledOnce();
    },
  );

  it('stops after one reconnect and explains that the server is unreachable', async () => {
    vi.mocked(api.acquireChatExecutionLease).mockRejectedValue(new TypeError('Load failed'));
    const work = vi.fn();
    const result = expect(runWithChatExecutionLease('call', work)).rejects.toThrow('暂时无法连接服务器');
    await Promise.all([result, vi.advanceTimersByTimeAsync(5_000)]);
    expect(api.acquireChatExecutionLease).toHaveBeenCalledTimes(2);
    expect(work).not.toHaveBeenCalled();
  });

  it.each(['hangup', 'logout'])('cancels a pending reconnect on %s', async (reason) => {
    vi.mocked(api.acquireChatExecutionLease).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const controller = new AbortController();
    const work = vi.fn();
    const result = runWithChatExecutionLease('call', work, controller.signal).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(10);
    if (reason === 'hangup') controller.abort();
    else localStorage.removeItem(AUTH_SNAPSHOT_KEY);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await result).toMatchObject({ name: 'AbortError' });
    expect(api.acquireChatExecutionLease).toHaveBeenCalledOnce();
    expect(work).not.toHaveBeenCalled();
  });

  it('does not reconnect on permission errors', async () => {
    const denied = Object.assign(new ApiError('Access denied'), { status: 403 });
    vi.mocked(api.acquireChatExecutionLease).mockRejectedValueOnce(denied);
    await expect(runWithChatExecutionLease('call', vi.fn())).rejects.toBe(denied);
    expect(api.acquireChatExecutionLease).toHaveBeenCalledOnce();
  });

  it('does not replay a failed model request after acquiring the lease', async () => {
    const error = new TypeError('Failed to fetch');
    const work = vi.fn().mockRejectedValue(error);
    await expect(runWithChatExecutionLeaseWhenAvailable('call', work)).rejects.toBe(error);
    expect(api.acquireChatExecutionLease).toHaveBeenCalledOnce();
    expect(work).toHaveBeenCalledOnce();
  });

  it('does not replace a completed result when the release request fails', async () => {
    vi.mocked(api.releaseChatExecutionLease).mockRejectedValue(new Error('network unavailable'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(runWithChatExecutionLease('chat-one', async () => 'completed')).resolves.toBe('completed');
    expect(getChatExecutionFence('chat-one')).toBeUndefined();
    expect(warn).toHaveBeenCalledWith('[chat-execution-lease:release-failed]');
    warn.mockRestore();
  });

  it('stops new work after renewal fails and clears the fence on exit', async () => {
    vi.mocked(api.renewChatExecutionLease).mockRejectedValue(new Error('lease lost'));
    let finish!: () => void;
    const work = new Promise<void>((resolve) => { finish = resolve; });
    let leaseSignal: AbortSignal | undefined;
    const running = runWithChatExecutionLease('chat-two', async (signal) => {
      leaseSignal = signal;
      await work;
      assertChatExecutionLease('chat-two');
    });
    await vi.waitFor(() => expect(getChatExecutionFence('chat-two')).toBeDefined());
    await vi.advanceTimersByTimeAsync(15_000);
    expect(leaseSignal?.aborted).toBe(true);
    expect(leaseSignal?.reason).toMatchObject({ name: 'AbortError', message: '会话运行权续期请求失败：lease lost。当前步骤结果尚未确认，请核对后继续' });
    expect(() => assertChatExecutionLease('chat-two')).toThrow('lease lost');
    finish();
    await expect(running).rejects.toThrow('lease lost');
    expect(getChatExecutionFence('chat-two')).toBeUndefined();
  });

  it('renews a delayed lease before saving after the page resumes', async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const running = runWithChatExecutionLease('chat-delayed', async () => {
      await pending;
      await refreshChatExecutionLeaseBeforeWrite('chat-delayed');
      return 'saved';
    });
    await vi.waitFor(() => expect(getChatExecutionFence('chat-delayed')).toBeDefined());
    vi.setSystemTime(Date.now() + 60_000);
    finish();
    await expect(running).resolves.toBe('saved');
    expect(api.renewChatExecutionLease).toHaveBeenCalledOnce();
    expect(api.renewChatExecutionLease).toHaveBeenCalledWith('chat-delayed', expect.objectContaining({ generation: 1 }));
  });

  it('forwards cancellation to the protected work', async () => {
    const controller = new AbortController();
    let leaseSignal: AbortSignal | undefined;
    const running = runWithChatExecutionLease('chat-cancel', async (signal) => {
      leaseSignal = signal;
      await new Promise<void>((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    }, controller.signal);
    await vi.waitFor(() => expect(leaseSignal).toBeDefined());
    controller.abort(new Error('workspace stopped'));
    await expect(running).rejects.toThrow('workspace stopped');
    expect(leaseSignal?.aborted).toBe(true);
  });

  it('waits for a foreign device lease without invoking work until it can acquire ownership', async () => {
    vi.mocked(api.acquireChatExecutionLease)
      .mockRejectedValueOnce(new ApiError('此会话正在另一台设备运行', { code: 'CHAT_EXECUTION_OWNED' }))
      .mockResolvedValueOnce({ generation: 2, expiresAt: Date.now() + 45_000 });
    const work = vi.fn(async () => 'completed');
    const running = runWithChatExecutionLeaseWhenAvailable('chat-owned', work);
    await vi.waitFor(() => expect(api.acquireChatExecutionLease).toHaveBeenCalledTimes(1));
    expect(work).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(running).resolves.toBe('completed');
    expect(api.acquireChatExecutionLease).toHaveBeenCalledTimes(2);
    expect(work).toHaveBeenCalledOnce();
  });

  it('confirms the message before release without starting a sync for another chat', async () => {
    const sequence: string[] = [];
    const flushChats = vi.spyOn(useChatStore.getState(), 'flushPendingOperations').mockResolvedValue();
    useChatStore.setState({ pendingOperations: [{ id: 'other-edit', entityId: 'other', targetIds: ['other'],
      status: 'pending', kind: 'patch', patch: { topic: 'other' }, clientTimestamp: 1, attemptCount: 0 }] });
    const flush = vi.spyOn(useMessageStore.getState(), 'flushPendingOperations').mockImplementation(async () => {
      sequence.push('flush');
      useMessageStore.setState({ pendingOperations: [] });
    });
    vi.mocked(api.releaseChatExecutionLease).mockImplementation(async () => {
      sequence.push('release');
      return { released: true };
    });
    await runWithChatExecutionLease('chat-three', async () => {
      const fence = getChatExecutionFence('chat-three')!;
      useMessageStore.setState({ pendingOperations: [{ id: 'message-test', chatId: 'chat-three', executionFence: fence, status: 'pending', attemptCount: 0, createdAt: Date.now(), kind: 'create' }] });
    });
    expect(sequence).toEqual(['flush', 'release']);
    expect(flushChats).not.toHaveBeenCalled();
    expect(useChatStore.getState().pendingOperations[0].id).toBe('other-edit');
    flushChats.mockRestore();
    flush.mockRestore();
  });

  it('rechecks the chat queue for an edit added while confirming the message', async () => {
    const sequence: string[] = [];
    const queue = (id: string) => useChatStore.setState({ pendingOperations: [{ id, entityId: 'call', targetIds: ['call'],
      status: 'pending', kind: 'patch', patch: { topic: id }, clientTimestamp: 1, attemptCount: 0, executionFence: getChatExecutionFence('call')! }] });
    const flushChats = vi.spyOn(useChatStore.getState(), 'flushPendingOperations').mockImplementation(async () => {
      sequence.push(...useChatStore.getState().pendingOperations.map(op => op.id));
      useChatStore.setState({ pendingOperations: [] });
    });
    const flushMessages = vi.spyOn(useMessageStore.getState(), 'flushPendingOperations').mockImplementation(async () => {
      sequence.push('message');
      queue('follow-up');
      useMessageStore.setState({ pendingOperations: [] });
    });
    await runWithChatExecutionLease('call', async () => {
      queue('initial');
      useMessageStore.setState({ pendingOperations: [{ id: 'line', chatId: 'call', kind: 'create', status: 'pending',
        attemptCount: 0, createdAt: 1, executionFence: getChatExecutionFence('call')! }] });
    });
    expect(sequence).toEqual(['initial', 'message', 'follow-up']);
    expect(api.releaseChatExecutionLease).toHaveBeenCalledOnce();
    flushMessages.mockRestore();
    flushChats.mockRestore();
  });

  it('drains more than one sync batch before releasing the lease', async () => {
    let flushCount = 0;
    const flush = vi.spyOn(useMessageStore.getState(), 'flushPendingOperations').mockImplementation(async () => {
      flushCount += 1;
      useMessageStore.setState((state) => ({ pendingOperations: state.pendingOperations.slice(3) }));
    });
    await runWithChatExecutionLease('chat-many-writes', async () => {
      const fence = getChatExecutionFence('chat-many-writes')!;
      useMessageStore.setState({ pendingOperations: Array.from({ length: 7 }, (_, index) => ({
        id: `message-${index}`, chatId: 'chat-many-writes', executionFence: fence, status: 'pending' as const,
        attemptCount: 0, createdAt: Date.now(), kind: 'create' as const,
      })) });
    });
    expect(flushCount).toBe(3);
    expect(useMessageStore.getState().pendingOperations).toHaveLength(0);
    flush.mockRestore();
  });

  it('continues draining when syncing one write replaces it with another', async () => {
    let flushCount = 0;
    const flush = vi.spyOn(useMessageStore.getState(), 'flushPendingOperations').mockImplementation(async () => {
      flushCount += 1;
      if (flushCount === 1) {
        const fence = getChatExecutionFence('chat-replaced-write')!;
        useMessageStore.setState({ pendingOperations: [{ id: 'replacement', chatId: 'chat-replaced-write', executionFence: fence,
          status: 'pending', attemptCount: 0, createdAt: Date.now(), kind: 'create' }] });
      } else useMessageStore.setState({ pendingOperations: [] });
    });
    await runWithChatExecutionLease('chat-replaced-write', async () => {
      const fence = getChatExecutionFence('chat-replaced-write')!;
      useMessageStore.setState({ pendingOperations: [{ id: 'original', chatId: 'chat-replaced-write', executionFence: fence,
        status: 'pending', attemptCount: 0, createdAt: Date.now(), kind: 'create' }] });
    });
    expect(flushCount).toBe(2);
    flush.mockRestore();
  });

  it.each(['ack', 'relogin', 'abort'])('waits for the account snapshot and rejects a retired session (%s)', async mode => {
    const session = { version: 1, generation: 'first', token: null, refreshToken: null, user: { id: 'local-owner' }, mode: 'local' };
    localStorage.setItem(AUTH_SNAPSHOT_KEY, JSON.stringify(session));
    const controller = new AbortController();
    const write = vi.fn(() => new Promise<void>(resolve => { setTimeout(resolve, 400); }));
    const store = createBufferedJsonStorage({ ...storage(), setItem: write });
    store.setItem(scopedStorageKey('chats-local-owner'), { state: { claimed: true } });
    const infer = vi.fn();
    const result = commitChatExecutionCheckpoint('quiet', controller.signal).then(infer);
    expect(write).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(399);
    expect(infer).not.toHaveBeenCalled();
    if (mode === 'relogin') localStorage.setItem(AUTH_SNAPSHOT_KEY, JSON.stringify({ ...session, generation: 'next' }));
    if (mode === 'abort') controller.abort();
    const checked = mode === 'ack' ? result : expect(result).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(1);
    await checked;
    expect(infer).toHaveBeenCalledTimes(mode === 'ack' ? 1 : 0);
    expect(api.acquireChatExecutionLease).not.toHaveBeenCalled();
  });

  it.each(['saved', 'lost claim', 'lost decision'])('verifies the stored result after an acknowledged merge (%s)', async mode => {
    const room = createTestChat({ memberIds: ['a'], scenarioState: { allowQuietPlans: true,
      quietPlanWake: { actorId: 'a', planId: 'one', at: 10, sourceAt: 1, claimed: true, claimStage: 'private' } } });
    const remote = structuredClone(room);
    if (mode === 'lost claim') remote.scenarioState!.quietPlanWake!.claimed = false;
    useChatStore.setState({ chats: [room] });
    vi.mocked(api.getChat).mockResolvedValue({ ...remote });
    const infer = vi.fn();
    const task = runWithChatExecutionLease(room.id, async signal => {
      await commitChatExecutionCheckpoint(room.id, signal, { room, addedEventIds: mode === 'lost decision' ? ['absent'] : [] });
      infer();
    });
    if (mode === 'saved') await task;
    else await expect(task).rejects.toThrow('未能确认');
    expect(infer).toHaveBeenCalledTimes(mode === 'saved' ? 1 : 0);
    useChatStore.setState({ chats: [] });
  });

  it('blocks the next paid action until the current checkpoint is acknowledged', async () => {
    const infer = vi.fn();
    const running = runWithChatExecutionLease('quiet', async signal => {
      const fence = getChatExecutionFence('quiet')!;
      useChatStore.setState({ pendingOperations: [{ id: 'patch', entityId: 'quiet', executionFence: fence,
        status: 'syncing', attemptCount: 0, clientTimestamp: Date.now(), kind: 'patch', patch: { isActive: false }, targetIds: [] }] });
      setTimeout(() => useChatStore.setState({ pendingOperations: [] }), 400);
      await commitChatExecutionCheckpoint('quiet', signal);
      infer();
    });
    await vi.advanceTimersByTimeAsync(399);
    expect(infer).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await running;
    expect(infer).toHaveBeenCalledOnce();
  });

  it('will not use a missing cloud lease or proceed past a rejected checkpoint', async () => {
    const infer = vi.fn();
    await expect(commitChatExecutionCheckpoint('quiet', new AbortController().signal)).rejects.toThrow('执行环境');
    await expect(runWithChatExecutionLease('quiet', async signal => {
      const fence = getChatExecutionFence('quiet')!;
      useChatStore.setState({ pendingOperations: [{ id: 'patch', entityId: 'quiet', executionFence: fence,
        status: 'failed', lastError: 'conflict', attemptCount: 1, clientTimestamp: Date.now(),
        kind: 'patch', patch: { isActive: false }, targetIds: [] }] });
      await commitChatExecutionCheckpoint('quiet', signal);
      infer();
    })).rejects.toThrow('conflict');
    expect(infer).not.toHaveBeenCalled();
  });

  it('keeps an unsynced fenced write visible and reports incomplete delivery', async () => {
    const flush = vi.spyOn(useMessageStore.getState(), 'flushPendingOperations').mockResolvedValue();
    await expect(runWithChatExecutionLease('chat-four', async () => {
      const fence = getChatExecutionFence('chat-four')!;
      useMessageStore.setState({ pendingOperations: [{ id: 'message-test', chatId: 'chat-four', executionFence: fence, status: 'failed', attemptCount: 1, lastError: 'network: server unavailable', createdAt: Date.now(), kind: 'create' }] });
    })).rejects.toThrow('network: server unavailable');
    expect(useMessageStore.getState().pendingOperations).toHaveLength(1);
    expect(api.releaseChatExecutionLease).toHaveBeenCalledOnce();
    flush.mockRestore();
  });

  it('releases immediately when the last background upload finishes without polling the queues', async () => {
    const flush = vi.spyOn(useMessageStore.getState(), 'flushPendingOperations').mockResolvedValue();
    const running = runWithChatExecutionLease('chat-uploading', async () => {
      const fence = getChatExecutionFence('chat-uploading')!;
      useMessageStore.setState({ pendingOperations: [{ id: 'message-test', chatId: 'chat-uploading', executionFence: fence,
        status: 'syncing', attemptCount: 0, createdAt: Date.now(), kind: 'create' }] });
      useChatStore.setState({ pendingOperations: [{ id: 'patch-test', entityId: 'chat-uploading', executionFence: fence,
        status: 'syncing', attemptCount: 0, clientTimestamp: Date.now(), kind: 'patch', patch: { lastMessageAt: 1 }, targetIds: [] }] });
      setTimeout(() => useMessageStore.setState({ pendingOperations: [] }), 2400);
      setTimeout(() => useChatStore.setState({ pendingOperations: [] }), 2437);
      return 'saved';
    });
    await vi.advanceTimersByTimeAsync(2436);
    expect(api.releaseChatExecutionLease).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(api.releaseChatExecutionLease).toHaveBeenCalledOnce();
    await expect(running).resolves.toBe('saved');
    expect(flush).not.toHaveBeenCalled();
    flush.mockRestore();
  });

  it('keeps a failed background write visible and stops waiting as soon as its status changes', async () => {
    const running = runWithChatExecutionLease('chat-failure', async () => {
      const fence = getChatExecutionFence('chat-failure')!;
      useMessageStore.setState({ pendingOperations: [{ id: 'failed', chatId: 'chat-failure', executionFence: fence,
        status: 'syncing', attemptCount: 0, createdAt: Date.now(), kind: 'create' }] });
    });
    const failed = expect(running).rejects.toThrow('upload rejected');
    await vi.advanceTimersByTimeAsync(17);
    useMessageStore.setState(({ pendingOperations }) => ({
      pendingOperations: pendingOperations.map(op => ({ ...op, status: 'failed', lastError: 'upload rejected' })),
    }));
    await vi.advanceTimersByTimeAsync(0);
    expect(api.releaseChatExecutionLease).toHaveBeenCalledOnce();
    await failed;
    expect(useMessageStore.getState().pendingOperations).toHaveLength(1);
  });

  it('reports an unconfirmed upload once the sync deadline expires', async () => {
    const flush = vi.spyOn(useMessageStore.getState(), 'flushPendingOperations').mockResolvedValue();
    const running = runWithChatExecutionLease('chat-pending-state', async () => {
      const fence = getChatExecutionFence('chat-pending-state')!;
      useMessageStore.setState({ pendingOperations: [{ id: 'message-test', chatId: 'chat-pending-state', executionFence: fence,
        status: 'syncing', attemptCount: 2, createdAt: Date.now(), kind: 'create', targetLabel: '团队任务消息' }] });
    });
    const result = expect(running).rejects.toThrow('未确认操作：create「团队任务消息」（syncing，尝试 2）');
    await vi.advanceTimersByTimeAsync(46_000);
    await result;
    expect(api.releaseChatExecutionLease).toHaveBeenCalledOnce();
    flush.mockRestore();
  });

  it('stops waiting on hangup without discarding an upload in progress', async () => {
    const controller = new AbortController();
    const running = runWithChatExecutionLease('chat-stop', async () => {
      const fence = getChatExecutionFence('chat-stop')!;
      useMessageStore.setState({ pendingOperations: [{ id: 'upload', chatId: 'chat-stop', executionFence: fence,
        status: 'syncing', attemptCount: 0, createdAt: Date.now(), kind: 'create' }] });
    }, controller.signal);
    await vi.advanceTimersByTimeAsync(15);
    controller.abort(new Error('hangup'));
    await expect(running).rejects.toThrow('hangup');
    expect(useMessageStore.getState().pendingOperations[0]?.status).toBe('syncing');
    expect(api.releaseChatExecutionLease).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('confirms local writes before release even when the task itself fails', async () => {
    const sequence: string[] = [];
    const flush = vi.spyOn(useMessageStore.getState(), 'flushPendingOperations').mockImplementation(async () => {
      sequence.push('flush');
      useMessageStore.setState({ pendingOperations: [] });
    });
    vi.mocked(api.releaseChatExecutionLease).mockImplementation(async () => {
      sequence.push('release');
      return { released: true };
    });
    await expect(runWithChatExecutionLease('chat-five', async () => {
      const fence = getChatExecutionFence('chat-five')!;
      useMessageStore.setState({ pendingOperations: [{ id: 'message-test', chatId: 'chat-five', executionFence: fence, status: 'pending', attemptCount: 0, createdAt: Date.now(), kind: 'create' }] });
      throw new Error('task failed');
    })).rejects.toThrow('task failed');
    expect(sequence).toEqual(['flush', 'release']);
    flush.mockRestore();
  });
});
