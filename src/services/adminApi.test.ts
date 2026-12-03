import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './api';
import { adminApi } from './adminApi';

describe('adminApi error messages', () => {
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

  it.each(['moacode', 'moacode-team'])('sends unsaved balance query values for %s in the request body', async (provider) => {
    const draft = { baseUrl: 'https://draft.example/team', adminBaseUrl: 'https://balance.example', forwardKey: 'draft-cookie' };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ availableBalance: 12 })));
    await expect(adminApi.getAiProviderAccountBalance(provider, draft)).resolves.toMatchObject({ availableBalance: 12 });
    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(String(url)).toContain(`/providers/${provider}/account-balance`);
    expect(String(url)).not.toContain('draft-cookie');
    expect(JSON.parse(String(init?.body))).toEqual(draft);
  });

  it('sends ACE account credentials in request bodies and never in URLs', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => Response.json({ accountTokenConfigured: true })));
    const options = { accountToken: 'private-account-token', applicationId: '00000000-0000-4000-8000-000000000001' };
    await adminApi.updateAceConnection({ apiBaseUrl: 'https://api.example.com', ...options });
    await adminApi.getAiProviderAccountBalance('acedata', options);
    for (const [url, init] of vi.mocked(fetch).mock.calls) {
      expect(String(url)).not.toContain(options.accountToken);
      expect(JSON.parse(String(init?.body))).toMatchObject(options);
    }
  });

  it('surfaces backend login errors instead of a generic failure', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
      error: '管理员用户名、邮箱或密码错误',
    }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    })));

    await expect(adminApi.login('admin', 'wrong')).rejects.toMatchObject({
      name: 'ApiError',
      message: '管理员用户名、邮箱或密码错误',
      status: 401,
    } satisfies Partial<ApiError>);
  });

  it('surfaces html fallback responses as proxy configuration errors', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('<!doctype html><html></html>', {
      status: 404,
      headers: { 'Content-Type': 'text/html' },
    })));

    await expect(adminApi.login('admin', 'admin')).rejects.toMatchObject({
      name: 'ApiError',
      message: '后台接口返回了前端页面，请检查后端服务或开发代理配置（HTTP 404）',
      status: 404,
      code: 'INVALID_ADMIN_API_RESPONSE',
    } satisfies Partial<ApiError>);
  });

  it('surfaces network failures as backend connectivity errors', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new TypeError('fetch failed')));

    await expect(adminApi.login('admin', 'admin')).rejects.toMatchObject({
      name: 'ApiError',
      message: '无法连接后台接口，请检查后端服务或开发代理配置',
      code: 'ADMIN_API_NETWORK_ERROR',
    } satisfies Partial<ApiError>);
  });
});
