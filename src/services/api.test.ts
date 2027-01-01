import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { readAuthSnapshot } from './authSnapshot';
import { ApiError, api } from './api';
import { beginFenceAcquisition, clearChatExecutionFence, setChatExecutionFence } from './chatExecutionFence';
import { AUTH_SESSION_EXPIRED_EVENT } from './authSession';
import { initializeWorkspaceLifecycle, stopWorkspace } from './workspaceLifecycle';

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function installLocalStorage(initial: Record<string, string> = {}) {
  const values = new Map<string, string>(Object.entries(initial));
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
      clear: () => values.clear(),
    },
  });
  return values;
}

function mockJsonFetch(body: Record<string, unknown>) {
  return vi.fn().mockResolvedValue({
    ok: true,
    headers: {
      get: (key: string) => key.toLowerCase() === 'content-type' ? 'application/json' : null,
    },
    json: async () => body,
  });
}

describe('character image deletion', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    [404, [], true],
    [404, [{ id: 'old' }], false],
    [404, null, false],
    [403, [], false],
    [500, [], false],
  ] as const)('checks cloud absence on %s with list %j', async (status, assets, removed) => {
    installLocalStorage();
    const failed = () => new Response(JSON.stringify({ error: '图片不存在' }), {
      status, headers: { 'Content-Type': 'application/json' },
    });
    const request = vi.fn().mockResolvedValueOnce(failed()).mockResolvedValueOnce(assets ? jsonResponse(assets) : failed());
    vi.stubGlobal('fetch', request);
    const result = api.deleteCharacterVisualAsset('person', 'old');
    if (removed) await expect(result).resolves.toEqual({ success: true });
    else await expect(result).rejects.toMatchObject({ status });
    expect(request).toHaveBeenCalledTimes(status === 404 ? 2 : 1);
  });
});

describe('character availability uploads', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('sends only scheduling fields through restore, batch, edit and sync', async () => {
    installLocalStorage();
    const request = mockJsonFetch({});
    vi.stubGlobal('fetch', request);
    const timing = { status: 'away' as const, updatedAt: 10, unavailableUntil: 90, lastAwayAt: 10 };
    const presence = { ...timing, reason: '私事', activity: '写作', locationHint: '家中', sourceMessageId: 'msg', calendarItemId: 'local' };
    const character = { name: '小林', personality: {}, expertise: [], speakingStyle: '', background: '', presence };
    await api.createCharacter(character);
    await api.createCharactersBatch([character]);
    await api.updateCharacter('person', { presence });
    await api.syncCharacterPatch('person', { operationId: 'change', clientTimestamp: 10, patch: { presence } });
    const bodies = request.mock.calls.map(([, options]) => JSON.parse(options.body));
    expect([bodies[0].presence, bodies[1].items[0].presence, bodies[2].presence, bodies[3].patch.presence])
      .toEqual([timing, timing, timing, timing]);
    expect(character.presence.calendarItemId).toBe('local');
  });
});

describe('chat updates during lease acquisition', () => {
  beforeEach(() => { installLocalStorage(); });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('waits only for the same conversation and never replaces an explicit fence', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => jsonResponse({ success: true }));
    vi.stubGlobal('fetch', fetchMock);
    const release = beginFenceAcquisition('room');
    const patch = { operationId: 'patch', clientTimestamp: 1, patch: { name: 'test' } };
    const old = { ownerId: 'prior', generation: 1 };
    const current = { ownerId: 'current', generation: 2 };
    try {
      const waiting = api.syncChatPatch('room', patch);
      await api.syncChatPatch('other', patch);
      await api.syncChatPatch('room', { ...patch, executionFence: old });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(JSON.parse(fetchMock.mock.calls[1][1].body).executionFence).toEqual(old);
      setChatExecutionFence('room', current);
      release();
      await waiting;
      expect(JSON.parse(fetchMock.mock.calls[2][1].body).executionFence).toEqual(current);
    } finally {
      clearChatExecutionFence('room', current);
      release();
    }
  });
});

describe('avatar call background errors', () => {
  beforeEach(() => { installLocalStorage(); });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it.each([
    ['VIDU_BACKGROUND_FAILED', 'render_failed', 'render_failed'],
    ['VIDU_BACKGROUND_FAILED', 'timeout', undefined],
    ['OTHER_ERROR', 'render_failed', undefined],
  ])('only preserves the explicit retryable rendering failure in %s', async (code, reason, expected) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ code, reason }), {
      status: 502, headers: { 'Content-Type': 'application/json' },
    })));
    await expect(api.setAvatarCallBackground('fixture', 'data:image/jpeg;base64,AA==', new AbortController().signal))
      .rejects.toMatchObject({ name: 'ApiError', code, status: 502, reason: expected });
  });
});

describe('avatar call reply interruption', () => {
  beforeEach(() => { installLocalStorage(); });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('aborts the pending room request when the call screen cancels setup', async () => {
    const fetchMock = vi.fn((_url: string, options: RequestInit) => new Promise<Response>((_, reject) => {
      options.signal?.addEventListener('abort', () => reject(options.signal?.reason), { once: true });
    }));
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();
    const setup = api.startAvatarCall('chat-id', 'official-vidu', 'vidu-s3', { signal: controller.signal });
    const failure = expect(setup).rejects.toMatchObject({ name: 'AbortError' });
    controller.abort();
    await failure;
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('only sends the selected character asset identifier to start a video session', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ id: 'room' }));
    vi.stubGlobal('fetch', fetchMock);
    await api.startAvatarCall('chat-id', 'official-vidu', 'vidu-s3', { referenceAssetId: 'second' });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      chatId: 'chat-id', provider: 'official-vidu', model: 'vidu-s3', referenceAssetId: 'second',
    });
  });

  it('posts an interrupt to the existing session without sending audio', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ success: true }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(api.interruptAvatarCallReply('call:test/one', new AbortController().signal)).resolves.toEqual({ success: true });
    const [url, options] = fetchMock.mock.calls[0];
    expect(new URL(String(url), 'http://localhost').pathname).toBe('/api/calls/sessions/call%3Atest%2Fone/interrupt');
    expect(options).toMatchObject({ method: 'POST', body: undefined });
  });

  it('uses the same turn identifier for audio and its stop request', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => jsonResponse({ success: true }));
    vi.stubGlobal('fetch', fetchMock);
    const signal = new AbortController().signal;
    await api.sendAvatarCallReply('call-id', '继续聊。', 'AAAA', signal, '点头', false, 'test-turn', 'previous-action');
    await api.interruptAvatarCallReply('call-id', signal, 'test-turn');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
      turnId: 'test-turn', previousActionId: 'previous-action', pcm: 'AAAA', action: '点头',
    });
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ turnId: 'test-turn' });
  });

  it('identifies a late gesture as part of the current reply', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ success: true, actionSent: true }));
    vi.stubGlobal('fetch', fetchMock);
    await api.sendAvatarCallAction('call-id', '转身', new AbortController().signal, 'reply', 'cue', true);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      action: '转身', actionId: 'reply', previousActionId: 'cue', joinReply: true,
    });
  });

  it('cancels an action without sending a reply interrupt and reads the reset dispatch result', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ success: true }))
      .mockResolvedValueOnce(jsonResponse({ success: true, resetSent: false }));
    vi.stubGlobal('fetch', fetchMock);
    const signal = new AbortController().signal;
    await api.sendAvatarCallAction('call-id', '挥手', signal, 'opening', 'previous-gesture');
    await expect(api.cancelAvatarCallAction('call-id', 'opening', signal)).resolves.toEqual({ success: true, resetSent: false });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ action: '挥手', actionId: 'opening', previousActionId: 'previous-gesture' });
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ actionId: 'opening' });
  });
});

describe('message history pagination', () => {
  beforeEach(() => { installLocalStorage(); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('omits local video sources on both direct import and metadata updates', async () => {
    const request = vi.fn().mockImplementation(async () => jsonResponse({}));
    vi.stubGlobal('fetch', request);
    const video = { kind: 'video', videoDescription: '观察文本', url: 'data:video/mp4;base64,AAA', thumbnailAssetId: 'poster' };
    const metadata = { attachments: [video] };
    await api.createMessage('chat', { type: 'user', senderId: 'user', senderName: '我', content: '配文', metadata });
    await api.updateMessageMetadata('msg', metadata);
    expect(request).toHaveBeenCalledTimes(2);
    for (const [, options] of request.mock.calls) {
      expect(JSON.parse(options.body).metadata.attachments).toEqual([{ kind: 'video', videoDescription: '观察文本' }]);
    }
    expect(video.url).toContain('data:video');
  });

  it('sends both parts of the cursor only when an older message ID is supplied', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => jsonResponse([]));
    vi.stubGlobal('fetch', fetchMock);
    await api.getMessages('chat-id', { before: 1000, limit: 100 });
    await api.getMessages('chat-id', { before: 1000, beforeId: 'cursor-id', limit: 100 });
    const urls = fetchMock.mock.calls.map(([url]) => new URL(String(url), 'http://localhost').searchParams);
    expect(urls[0].get('beforeId')).toBeNull();
    expect(urls[1].get('beforeId')).toBe('cursor-id');
    expect(urls[1].get('before')).toBe('1000');
  });
});

describe('avatar call hangup after losing connectivity', () => {
  beforeEach(() => { installLocalStorage(); });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('retries the same hangup once when the browser returns online', async () => {
    const network = { onLine: false };
    const browser = new EventTarget();
    const fetchMock = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockImplementation(async () => jsonResponse({ confirmed: true, chargedPoints: 0 }));
    vi.stubGlobal('navigator', network);
    vi.stubGlobal('window', browser);
    vi.stubGlobal('fetch', fetchMock);

    const hangup = api.endAvatarCall('call-id');
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    network.onLine = true;
    browser.dispatchEvent(new Event('online'));
    await expect(hangup).resolves.toEqual({ confirmed: true, chargedPoints: 0 });
    browser.dispatchEvent(new Event('online'));

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe(fetchMock.mock.calls[1][0]);
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ method: 'DELETE', keepalive: true });
  });

  it('discards an offline hangup retry when the account workspace stops', async () => {
    const browser = new EventTarget();
    const network = { onLine: false };
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    vi.stubGlobal('navigator', network);
    vi.stubGlobal('window', browser);
    vi.stubGlobal('document', new EventTarget());
    vi.stubGlobal('fetch', fetchMock);
    const dispose = initializeWorkspaceLifecycle(vi.fn());
    try {
      const result = expect(api.endAvatarCall('call-id')).rejects.toMatchObject({ name: 'AbortError' });
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      stopWorkspace();
      network.onLine = true;
      browser.dispatchEvent(new Event('online'));
      await result;
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      dispose();
    }
  });
});

describe('workflow budget API', () => {
  beforeEach(() => { installLocalStorage(); });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('encodes the Run query and preserves an unconfigured budget as null', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(null));
    vi.stubGlobal('fetch', fetchMock);
    expect(await api.getWorkflowBudget('run:test/one')).toBeNull();
    const url = new URL(String(fetchMock.mock.calls[0][0]), 'http://localhost');
    expect(url.pathname).toBe('/api/ai/usage/workflow/budget');
    expect(url.searchParams.get('runId')).toBe('run:test/one');
  });

  it('sends money as an exact decimal string with the observed revision', async () => {
    const result = { schemaVersion: 1, runId: 'run', revision: 3, limitAmount: '999999999999999999.123456' };
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(result));
    vi.stubGlobal('fetch', fetchMock);
    expect(await api.configureWorkflowBudget('run', { limitAmount: result.limitAmount, billingUnit: 'point', expectedRevision: 2 })).toEqual(result);
    expect(fetchMock.mock.calls[0][1].method).toBe('PUT');
    expect(JSON.parse(String(fetchMock.mock.calls[0][1].body))).toEqual({
      runId: 'run', limitAmount: result.limitAmount, billingUnit: 'point', expectedRevision: 2,
    });
  });
});

describe('api sync changes', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
      clear: vi.fn(),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('rebuilds the current scope when a log cursor has expired', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        status: 'reset_required',
        code: 'SYNC_CURSOR_EXPIRED',
        scope: 'chats.summary',
        cursor: 'log:120',
        revision: 'log:120',
        changes: [],
        hasMore: false,
      }))
      .mockResolvedValueOnce(jsonResponse({
        status: 'modified',
        scope: 'chats.summary',
        cursor: 'log:150',
        revision: 'log:150',
        changes: [{ op: 'delete', entity: 'chat_summary', id: 'chat-1', revision: 150 }],
        hasMore: false,
      }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await api.getSyncChanges({ scope: 'chats.summary', since: 'log:1' });

    expect(result.status).toBe('modified');
    expect(result.cursor).toBe('log:150');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/sync/changes?scope=chats.summary&since=log%3A1');
    expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/sync/changes?scope=chats.summary');
  });

  it('does not retry ordinary sync responses', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({
      status: 'not_modified',
      scope: 'characters.summary',
      cursor: 'log:10',
      revision: 'log:10',
      changes: [],
      hasMore: false,
    }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await api.getSyncChanges({ scope: 'characters.summary', since: 'log:10' });

    expect(result.status).toBe('not_modified');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/sync/changes?scope=characters.summary&since=log%3A10');
  });

  it('dispatches a session expired event when an authenticated request returns 401', async () => {
    installLocalStorage({
      'pneumata-auth-mode': 'cloud',
      'pneumata-token': 'token-1',
    });
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
      error: '登录已过期，请重新登录',
    }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('CustomEvent', class<T = unknown> extends Event {
      detail: T;
      constructor(type: string, init?: CustomEventInit<T>) {
        super(type);
        this.detail = init?.detail as T;
      }
    });
    const eventTarget = new EventTarget();
    Object.defineProperty(eventTarget, 'location', {
      value: { pathname: '/chats/1', search: '?tab=0', hash: '' },
    });
    vi.stubGlobal('window', eventTarget);
    const events: unknown[] = [];
    window.addEventListener(AUTH_SESSION_EXPIRED_EVENT, (event) => events.push((event as CustomEvent).detail));

    await expect(api.getMe()).rejects.toBeInstanceOf(ApiError);

    expect(events).toEqual([
      expect.objectContaining({ status: 401, path: '/api/auth/me', reason: 'refresh_token_missing' }),
    ]);
  });

  it('does not dispatch a session expired event for local-only requests that return 401', async () => {
    installLocalStorage({
      'pneumata-auth-mode': 'local',
    });
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
      error: '需要登录',
    }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('CustomEvent', class<T = unknown> extends Event {
      detail: T;
      constructor(type: string, init?: CustomEventInit<T>) {
        super(type);
        this.detail = init?.detail as T;
      }
    });
    const eventTarget = new EventTarget();
    Object.defineProperty(eventTarget, 'location', {
      value: { pathname: '/characters/create', search: '', hash: '' },
    });
    vi.stubGlobal('window', eventTarget);
    const events: unknown[] = [];
    window.addEventListener(AUTH_SESSION_EXPIRED_EVENT, (event) => events.push((event as CustomEvent).detail));

    await expect(api.getMe()).rejects.toBeInstanceOf(ApiError);

    expect(events).toEqual([]);
  });

  it.each(['network', 'server', 'invalid-response'])('retains credentials when refresh has a temporary %s failure', async (failure) => {
    installLocalStorage({
      'pneumata-auth-mode': 'cloud',
      'pneumata-token': 'expired-token',
      'pneumata-refresh-token': 'refresh-token-1',
    });
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ code: 'TOKEN_EXPIRED' }), {
      status: 401, headers: { 'Content-Type': 'application/json' },
    }));
    if (failure === 'network') fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    else if (failure === 'server') fetchMock.mockResolvedValueOnce(new Response('{}', { status: 500 }));
    else fetchMock.mockResolvedValueOnce(jsonResponse({}));
    vi.stubGlobal('fetch', fetchMock);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(api.getMe()).rejects.toMatchObject({ code: 'AUTH_REFRESH_UNAVAILABLE', status: 503 });

    expect(localStorage.getItem('pneumata-token')).toBe('expired-token');
    expect(localStorage.getItem('pneumata-refresh-token')).toBe('refresh-token-1');
    expect(warn).toHaveBeenCalledWith('[auth] session refresh unavailable; retaining login', expect.objectContaining({
      reason: failure === 'network' ? 'refresh_network_error' : failure === 'server' ? 'refresh_rejected' : 'refresh_response_invalid',
    }));
  });

  it('reports refresh rejection with its status and safe server code', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2000);
    installLocalStorage({
      'pneumata-auth-mode': 'cloud',
      'pneumata-token': 'expired-token',
      'pneumata-refresh-token': 'refresh-token-1',
    });
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response('{}', { status: 401, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'TOKEN_EXPIRED', error: 'private response text' }), {
        status: 401, headers: { 'Content-Type': 'application/json' },
      })));
    vi.stubGlobal('CustomEvent', class<T = unknown> extends Event {
      detail: T;
      constructor(type: string, init?: CustomEventInit<T>) {
        super(type);
        this.detail = init?.detail as T;
      }
    });
    const target = new EventTarget();
    Object.defineProperty(target, 'location', { value: { pathname: '/', search: '', hash: '' } });
    vi.stubGlobal('window', target);
    const events: unknown[] = [];
    target.addEventListener(AUTH_SESSION_EXPIRED_EVENT, (event) => events.push((event as CustomEvent).detail));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(api.getMe()).rejects.toMatchObject({ status: 401 });
    expect(events).toEqual([expect.objectContaining({ reason: 'refresh_rejected', diagnostic: 'TOKEN_EXPIRED' })]);
    expect(JSON.stringify(events)).not.toContain('private response text');
    expect(JSON.stringify(events)).not.toContain('refresh-token-1');
  });

  it('refreshes an expired access token and retries the original request', async () => {
    installLocalStorage({
      'pneumata-auth-mode': 'cloud',
      'pneumata-token': 'expired-token',
      'pneumata-refresh-token': 'refresh-token-1',
    });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: '登录已过期' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(jsonResponse({ token: 'token-2', refreshToken: 'refresh-token-2' }))
      .mockResolvedValueOnce(jsonResponse({ id: 'user-1', phone: '+8613800000000', nickname: '用户', avatar: '🍵' }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(api.getMe()).resolves.toMatchObject({ id: 'user-1' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(readAuthSnapshot()).toMatchObject({ token: 'token-2', refreshToken: 'refresh-token-2' });
    expect(localStorage.getItem('pneumata-token')).toBeNull();
    expect(localStorage.getItem('pneumata-refresh-token')).toBeNull();
    expect(new Headers(fetchMock.mock.calls[2]?.[1]?.headers).get('Authorization')).toBe('Bearer token-2');
  });

  it('accepts a refresh token rotated by another tab', async () => {
    installLocalStorage({
      'pneumata-auth-mode': 'cloud',
      'pneumata-token': 'expired-token',
      'pneumata-refresh-token': 'refresh-token-1',
    });
    const refreshResponse = new Response(JSON.stringify({ error: '会话已被刷新' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: '登录已过期' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockImplementationOnce(async () => {
        localStorage.setItem('pneumata-token', 'token-from-other-tab');
        localStorage.setItem('pneumata-refresh-token', 'refresh-token-from-other-tab');
        return refreshResponse;
      })
      .mockResolvedValueOnce(jsonResponse({ id: 'user-1', phone: '+8613800000000', nickname: '用户', avatar: '🍵' }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(api.getMe()).resolves.toMatchObject({ id: 'user-1' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(localStorage.getItem('pneumata-refresh-token')).toBe('refresh-token-from-other-tab');
  });
});

describe('api getAiBalance cache', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useRealTimers();
    installLocalStorage({ 'pneumata-token': 'token-1' });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('reuses in-flight and fresh cached balance requests per provider', async () => {
    const fetchMock = mockJsonFetch({ availableBalance: 12 });
    vi.stubGlobal('fetch', fetchMock);
    const { api: freshApi } = await import('./api');

    const [first, second] = await Promise.all([
      freshApi.getAiBalance('deepseek'),
      freshApi.getAiBalance('deepseek'),
    ]);
    const third = await freshApi.getAiBalance('deepseek');

    expect(first).toEqual({ availableBalance: 12 });
    expect(second).toEqual({ availableBalance: 12 });
    expect(third).toEqual({ availableBalance: 12 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('/api/ai/balance?provider=deepseek', expect.objectContaining({
      method: 'GET',
    }));
  });

  it('bypasses cached balance when force is requested', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        headers: { get: () => 'application/json' },
        json: async () => ({ availableBalance: 1 }),
      })
      .mockResolvedValueOnce({
        ok: true,
        headers: { get: () => 'application/json' },
        json: async () => ({ availableBalance: 2 }),
      });
    vi.stubGlobal('fetch', fetchMock);
    const { api: freshApi } = await import('./api');

    await expect(freshApi.getAiBalance('deepseek')).resolves.toEqual({ availableBalance: 1 });
    await expect(freshApi.getAiBalance('deepseek', { force: true })).resolves.toEqual({ availableBalance: 2 });

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
