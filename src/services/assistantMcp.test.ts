import { afterEach, expect, it, vi } from 'vitest';
import type { GroupChat } from '../types/chat';
import type { Message } from '../types/message';
import type { APIConfig } from '../types/settings';
import { generateResponse } from './aiClient';
import { needsAssistantToolTurn, runAssistantToolTurn } from './assistantSkillTurn';
import { useAssistantPermissionRequests } from './assistantPermissionRequest';
import { inspectAssistantMcp, setAssistantMcpLocalCredential } from './assistantMcp';

vi.mock('./aiClient', () => ({ generateResponse: vi.fn() }));
vi.mock('../stores/useAuthStore', () => ({ useAuthStore: { getState: () => ({ authMode: 'local' }) } }));
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

const chat = { id: 'test', type: 'assistant', modeState: { agentCapabilities: { enabled: true } } } as GroupChat;
const message = { content: '用 MCP 把 2 和 3 相加' } as Message;
const url = 'https://example.com/mcp';

it('explains opaque browser failures for local MCP without claiming a specific cause', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
  await expect(inspectAssistantMcp({ name: 'Local', url: 'http://127.0.0.1:8123/mcp' }))
    .rejects.toThrow(/initialize 未收到浏览器可读取的 HTTP 响应.*CORS.*本地网络访问权限/);
});

it.each([
  { status: 401, body: 'private fixture', message: /initialize 返回 HTTP 401.*API Key/ },
  { status: 404, body: 'private fixture', message: /initialize 返回 HTTP 404.*端点路径/ },
  { status: 200, body: '<html>private fixture</html>', message: /initialize 返回了无效的 JSON 数据/ },
])('reports HTTP $status without exposing the response body', async ({ status, body, message }) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body, { status })));
  const failure = inspectAssistantMcp({ name: 'Local', url: 'http://127.0.0.1:8123/mcp' });
  await expect(failure).rejects.toThrow(message);
  await expect(failure).rejects.not.toThrow('private fixture');
});

it.each([
  { header: undefined, expectedHeader: 'Authorization', expectedValue: 'Bearer fixture' },
  { header: 'X-API-Key', expectedHeader: 'X-API-Key', expectedValue: 'fixture' },
])('sends local credentials directly using $expectedHeader', async ({ header, expectedHeader, expectedValue }) => {
  const storage = new Map<string, string>();
  vi.stubGlobal('sessionStorage', { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage) });
  const endpoint = 'http://127.0.0.1:8123/mcp';
  const fetchMock = vi.fn(async (target: string, request: RequestInit) => {
    expect(target).toBe(endpoint);
    expect(new Headers(request.headers).get(expectedHeader)).toBe(expectedValue);
    const rpc = JSON.parse(String(request.body));
    if (rpc.method === 'notifications/initialized') return new Response(null, { status: 202 });
    const result = rpc.method === 'initialize'
      ? { protocolVersion: '2025-06-18', capabilities: { tools: {} } }
      : { tools: [{ name: 'example' }] };
    return Response.json({ id: rpc.id, result });
  });
  vi.stubGlobal('fetch', fetchMock);
  setAssistantMcpLocalCredential('test-owner', endpoint, { header, secret: 'fixture' });
  await expect(inspectAssistantMcp({ name: 'Local', url: endpoint }, 'test-owner')).resolves.toEqual(['example']);
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it('asks for add permission on a local MCP retry without crypto.randomUUID', async () => {
  vi.stubGlobal('crypto', { randomUUID: undefined });
  const setItem = vi.fn();
  vi.stubGlobal('localStorage', { getItem: () => null, setItem });
  const localUrl = 'http://127.0.0.1:8123/mcp';
  const previousUserMessages = ['请添加这个连接\n' + JSON.stringify({ mcpServers: { example: { url: localUrl, headers: { Authorization: 'private-fixture' } } } })];
  const retry = { ...message, content: '还是用刚才那个，帮我弄好' };
  expect(needsAssistantToolTurn(chat, retry.content)).toBe(true);
  vi.mocked(generateResponse).mockImplementationOnce(async (_api, _prompt, messages) => {
    expect(messages[0]?.content).toContain(localUrl);
    expect(messages[0]?.content).not.toContain('private-fixture');
    return JSON.stringify({ action: 'mcp_create', name: '本地 MCP', url: localUrl });
  }).mockResolvedValueOnce('{"action":"done"}');
  const controller = new AbortController();
  const pending = runAssistantToolTurn({ chat: () => chat, message: retry, previousUserMessages, api: {} as APIConfig, assertCurrent: () => {}, signal: controller.signal });
  try {
    await vi.waitFor(() => expect(useAssistantPermissionRequests.getState()[chat.id]?.permission).toBe('mcpCreate'));
    expect(setItem).not.toHaveBeenCalled();
    useAssistantPermissionRequests.getState()[chat.id]?.decide('once');
    expect((await pending).reply).toContain('MCP 连接已添加');
    expect(setItem).toHaveBeenCalledWith('assistant-mcp:v1:local:local', JSON.stringify([{ name: 'example', url: localUrl }]));
  } finally {
    controller.abort();
  }
});

it.each(['本地 MCP', 'local MCP', 'local-mcp'])('repairs the name %s after update authorization and preserves tool access', async (name) => {
  const existing = { name, url, allowedTools: ['add'], webCredential: 'fixture-reference' };
  const setItem = vi.fn();
  vi.stubGlobal('localStorage', { getItem: (key: string) => key.startsWith('assistant-mcp:') ? JSON.stringify([existing]) : null, setItem });
  vi.mocked(generateResponse).mockResolvedValueOnce(JSON.stringify({ action: 'mcp_create', name: existing.name, url }));
  const controller = new AbortController();
  const pending = runAssistantToolTurn({
    chat: () => chat,
    message,
    previousUserMessages: [JSON.stringify({ mcpServers: { utools: { url } } })],
    api: {} as APIConfig,
    assertCurrent: () => {},
    signal: controller.signal,
  });
  try {
    await vi.waitFor(() => expect(useAssistantPermissionRequests.getState()[chat.id]?.permission).toBe('mcpUpdate'));
    expect(setItem).not.toHaveBeenCalled();
    useAssistantPermissionRequests.getState()[chat.id]?.decide('once');
    expect((await pending).reply).toContain('utools');
    expect(setItem).toHaveBeenCalledWith('assistant-mcp:v1:local:local', JSON.stringify([{ ...existing, name: 'utools' }]));
  } finally {
    controller.abort();
  }
});

function setUp() {
  vi.stubGlobal('localStorage', { getItem: (key: string) => key.startsWith('assistant-mcp:')
    ? JSON.stringify([{ name: 'Calculator', url, allowedTools: ['add'] }]) : null });
  const fetchMock = vi.fn(async (_url: string, request: RequestInit) => {
    const headers = new Headers(request.headers);
    if (request.method === 'DELETE') {
      expect(headers.get('Mcp-Session-Id')).toBe('test-session');
      return new Response(null, { status: 204 });
    }
    const rpc = JSON.parse(String(request.body));
    if (rpc.method === 'initialize') {
      return Response.json({ id: rpc.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} } } },
        { headers: { 'Mcp-Session-Id': 'test-session' } });
    }
    expect(headers.get('Mcp-Session-Id')).toBe('test-session');
    expect(headers.get('MCP-Protocol-Version')).toBe('2025-06-18');
    if (rpc.method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (rpc.method === 'tools/list') return Response.json({ id: rpc.id, result: rpc.params.cursor
      ? { tools: [{ name: 'add', inputSchema: { type: 'object' } }] }
      : { tools: [{ name: 'private' }], nextCursor: 'second' } });
    expect(rpc.method).toBe('tools/call');
    expect(rpc.params).toEqual({ name: 'add', arguments: { a: 2, b: 3 } });
    return new Response(`data: ${JSON.stringify({ id: rpc.id, result: { content: [{ type: 'text', text: 'sum=5' }] } })}\n\n`,
      { headers: { 'Content-Type': 'text/event-stream' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

it('discovers authorized MCP tools, calls one and returns its result to the reply context', async () => {
  const fetchMock = setUp();
  const model = vi.mocked(generateResponse);
  model.mockResolvedValueOnce('{"action":"mcp_list","server":1}')
    .mockImplementationOnce(async (_api, _prompt, messages) => {
      expect(messages[0]?.content).toContain('inputSchema');
      expect(messages[0]?.content).not.toContain('private');
      return '{"action":"mcp_call","server":1,"name":"add","input":{"a":2,"b":3}}';
    }).mockResolvedValueOnce('{"action":"done"}');
  expect(needsAssistantToolTurn(chat, message.content)).toBe(true);
  const controller = new AbortController();
  const pending = runAssistantToolTurn({ chat: () => chat, message, api: {} as APIConfig, assertCurrent: () => {}, signal: controller.signal });
  try {
    for (const permission of ['externalWrite', 'externalData']) {
      await vi.waitFor(() => expect(useAssistantPermissionRequests.getState()[chat.id]?.permission).toBe(permission));
      expect(fetchMock.mock.calls.some(([, request]) => String(request.body).includes('tools/call'))).toBe(false);
      useAssistantPermissionRequests.getState()[chat.id]?.decide('once');
    }
    expect((await pending).context).toContain('sum=5');
  } finally {
    controller.abort();
  }
  expect(fetchMock).toHaveBeenCalledTimes(8);
  expect(fetchMock).toHaveBeenLastCalledWith(url, expect.objectContaining({ method: 'DELETE' }));
});

it('rejects a tool outside the allowlist before making a network request', async () => {
  const fetchMock = setUp();
  vi.mocked(generateResponse).mockResolvedValueOnce('{"action":"mcp_call","server":1,"name":"private"}')
    .mockResolvedValueOnce('{"action":"done"}');
  const result = await runAssistantToolTurn({ chat: () => chat, message, api: {} as APIConfig, assertCurrent: () => {} });
  expect(result.context).toContain('MCP 工具未授权');
  expect(fetchMock).not.toHaveBeenCalled();
  expect(needsAssistantToolTurn({ ...chat, modeState: { ...chat.modeState, assistantSkillPermissions: { mcp: false } } }, message.content)).toBe(true);
});
