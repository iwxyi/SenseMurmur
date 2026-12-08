import { api } from './api';

export interface AssistantMcpServer {
  name: string;
  url: string;
  allowedTools?: string[];
  desktopId?: string;
  webCredential?: string;
}

const localCredentialKey = (owner: string, url: string) => JSON.stringify(['assistant-mcp-local', owner, url]);

export function hasAssistantMcpLocalCredential(owner: string, url: string) {
  return Boolean(url && typeof sessionStorage !== 'undefined' && sessionStorage.getItem(localCredentialKey(owner, url)));
}

export function setAssistantMcpLocalCredential(owner: string, url: string, credential?: { header?: string; secret: string }) {
  const key = localCredentialKey(owner, url);
  if (!credential) {
    if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(key);
    return;
  }
  if (!isAssistantMcpLoopback(new URL(url))) throw new Error('仅本机 MCP 支持浏览器直连凭据');
  const { header, secret } = credential;
  if (!secret || /[\r\n]/.test(secret) || (header !== undefined && !/^(?:x-[a-z0-9-]+|api-key)$/i.test(header))) {
    throw new Error('请输入有效的 MCP 凭据和请求头');
  }
  sessionStorage.setItem(key, JSON.stringify([header ?? 'Authorization', header ? secret : 'Bearer ' + secret]));
}

export type DesktopMcpConfig =
  | { transport: 'http'; url: string; header?: string; secret: string }
  | { transport: 'stdio'; command: string; args: string[]; cwd?: string; env: Record<string, string> };

type RpcResponse = { id?: number; result?: unknown; error?: { message?: string } };

export async function saveAssistantMcpWebCredential(config: { url: string; header?: string; secret: string }) {
  if (isAssistantMcpLoopback(new URL(config.url))) throw new Error('本机 MCP 需要客户端直连。带凭据的本机连接请在桌面端配置。');
  return (await api.request<{ credential: string }>('POST', '/mcp/credential', config)).credential;
}

export function getDesktopMcpBridge() {
  if (typeof window === 'undefined') return undefined;
  return (window as Window & { electronAPI?: { mcp?: {
    save: (config: DesktopMcpConfig) => Promise<string | null>;
    remove: (id: string) => Promise<void>;
    open: (id: string) => Promise<string>;
    send: (request: { token: string; rpc: object }) => Promise<RpcResponse | undefined>;
    close: (token: string) => Promise<void>;
  } } }).electronAPI?.mcp;
}

export function listAssistantMcpServers(owner: string): AssistantMcpServer[] {
  if (typeof localStorage === 'undefined') return [];
  return JSON.parse(localStorage.getItem(`assistant-mcp:v1:${owner}`) || '[]') as AssistantMcpServer[];
}

export function saveAssistantMcpServers(owner: string, servers: AssistantMcpServer[]) {
  localStorage.setItem(`assistant-mcp:v1:${owner}`, JSON.stringify(servers));
}

export function isAssistantMcpLoopback(url: URL) {
  return url.hostname === 'localhost' || url.hostname === '[::1]' || /^127\./.test(url.hostname) && /^\d+(?:\.\d+){3}$/.test(url.hostname);
}

export function getAssistantMcpUrl(value: string) {
  const url = new URL(value);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && isAssistantMcpLoopback(url))) || url.username || url.password || url.hash || url.search) {
    throw new Error('请输入 HTTPS 地址或本机 HTTP 地址，地址中不可包含凭据、查询参数或片段');
  }
  return url.href;
}

export async function connectAssistantMcp(server: AssistantMcpServer, parentSignal?: AbortSignal, owner?: string) {
  const desktop = server.desktopId ? getDesktopMcpBridge() : undefined;
  if (server.desktopId && !desktop) throw new Error('此 MCP 连接需要 Electron 桌面版');
  parentSignal?.throwIfAborted();
  const token = desktop && server.desktopId ? await desktop.open(server.desktopId) : undefined;
  const url = token ? '' : getAssistantMcpUrl(server.url);
  const loopback = Boolean(url && isAssistantMcpLoopback(new URL(url)));
  if (loopback && server.webCredential) {
    throw new Error('本机 MCP 需要客户端直连。带凭据的本机连接请在桌面端配置。');
  }
  const headers = new Headers({ 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' });
  if (loopback && owner && typeof sessionStorage !== 'undefined') {
    const credential = sessionStorage.getItem(localCredentialKey(owner, url));
    if (credential) {
      const [header, value] = JSON.parse(credential) as [string, string];
      headers.set(header, value);
    }
  }
  let webSession: string | undefined;
  let webVersion: string | undefined;
  const close = async () => {
    if (desktop && token) {
      parentSignal?.removeEventListener('abort', cancelDesktop);
      await desktop.close(token);
      return;
    }
    if (server.webCredential) {
      if (webSession) await api.request('POST', '/mcp/request', {
        credential: server.webCredential, session: webSession, version: webVersion, close: true,
      }, { signal: AbortSignal.timeout(3_000) });
      return;
    }
    if (!headers.has('Mcp-Session-Id')) return;
    const response = await fetch(url, { method: 'DELETE', headers, credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(2_000) });
    await response.body?.cancel();
    if (!response.ok && response.status !== 405) throw new Error(`MCP HTTP ${response.status}`);
  };
  const cancelDesktop = () => void close().catch(reportMcpCleanup);
  if (token) parentSignal?.addEventListener('abort', cancelDesktop, { once: true });
  const unwrap = (result: RpcResponse | undefined, id: number) => {
    if (result?.error) throw new Error(result.error.message || 'MCP request failed');
    if (result?.id !== id || !result.result || typeof result.result !== 'object') throw new Error('MCP 响应格式无效');
    return result.result as Record<string, unknown>;
  };
  let nextId = 0;
  const send = async (method: string, params: unknown, notification = false) => {
    const id = notification ? undefined : ++nextId;
    const rpc = { jsonrpc: '2.0', method, params, id };
    parentSignal?.throwIfAborted();
    if (desktop && token) {
      const result = await desktop.send({ token, rpc });
      parentSignal?.throwIfAborted();
      return id === undefined ? undefined : unwrap(result, id);
    }
    const timeout = AbortSignal.timeout(10_000);
    const signal = parentSignal ? AbortSignal.any([parentSignal, timeout]) : timeout;
    if (server.webCredential) {
      const result = await api.request<{ rpc?: RpcResponse; session?: string }>('POST', '/mcp/request', {
        credential: server.webCredential, rpc, session: webSession, version: webVersion,
      }, { signal });
      webSession = result.session || webSession;
      return id === undefined ? undefined : unwrap(result.rpc, id);
    }
    let response: Response | undefined;
    try {
      response = await fetch(url, { method: 'POST', headers, credentials: 'omit', redirect: 'error', signal,
        body: JSON.stringify(rpc) });
      if (!response.ok) throw new Error(formatMcpHttpError(method, response.status));
      if (id === undefined) return undefined;
      const session = response.headers.get('Mcp-Session-Id');
      if (session) headers.set('Mcp-Session-Id', session);
      return unwrap(await readMcpResponse(response, id), id);
    } catch (error) {
      parentSignal?.throwIfAborted();
      if (timeout.aborted) throw new Error(`MCP ${method} 请求超时（10 秒）`);
      if (error instanceof TypeError && !response) {
        const hint = loopback ? '请确认本机服务正在监听，检查 CORS、浏览器的本地网络访问权限及请求是否发生重定向。'
          : '请检查服务是否可访问、CORS 配置及请求是否发生重定向。';
        throw new Error(`MCP ${method} 未收到浏览器可读取的 HTTP 响应。${hint}具体原因可查看浏览器控制台。`);
      }
      if (error instanceof SyntaxError) throw new Error(`MCP ${method} 返回了无效的 JSON 数据，请确认地址指向 Streamable HTTP 端点。`);
      if (error instanceof TypeError) throw new Error(`MCP ${method} 读取响应失败，请检查服务是否中途断开。`);
      if (response?.ok && error instanceof Error) throw new Error(`MCP ${method}：${error.message}`);
      throw error;
    }
  };
  const initialized = await (async () => {
    try {
      const result = await send('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'SenseMurmur', version: '1.0' } });
      if (typeof result?.protocolVersion !== 'string') throw new Error('MCP initialize 返回的协议版本无效');
      headers.set('MCP-Protocol-Version', result.protocolVersion);
      webVersion = result.protocolVersion;
      await send('notifications/initialized', {}, true);
      return result;
    } catch (error) {
      await close().catch(reportMcpCleanup);
      throw error;
    }
  })();
  return {
    async listTools() {
      if (!initialized.capabilities || typeof initialized.capabilities !== 'object' || !('tools' in initialized.capabilities)) return [];
      const tools: Array<{ name: string; description?: string; inputSchema?: object; readOnly?: boolean }> = [];
      const cursors = new Set<string>();
      let cursor: string | undefined;
      do {
        const result = await send('tools/list', cursor ? { cursor } : {});
        if (!Array.isArray(result?.tools)) throw new Error('MCP tools/list 返回的工具列表格式无效');
        for (const value of result.tools as unknown[]) {
          if (!value || typeof value !== 'object' || !('name' in value) || typeof value.name !== 'string') continue;
          tools.push({
            name: value.name,
            description: 'description' in value && typeof value.description === 'string' ? value.description : undefined,
            inputSchema: 'inputSchema' in value && value.inputSchema && typeof value.inputSchema === 'object' ? value.inputSchema : undefined,
            ...('annotations' in value && value.annotations && typeof value.annotations === 'object'
              && 'readOnlyHint' in value.annotations && value.annotations.readOnlyHint === true ? { readOnly: true } : {}),
          });
        }
        cursor = typeof result.nextCursor === 'string' ? result.nextCursor : undefined;
        if (!cursor) break;
        if (cursors.has(cursor) || cursors.size >= 9) throw new Error('MCP 工具列表分页超过上限或重复');
        cursors.add(cursor);
      } while (cursor);
      return tools;
    },
    async callTool(name: string, args: Record<string, unknown>) {
      return send('tools/call', { name, arguments: args });
    },
    close,
  };
}

function formatMcpHttpError(method: string, status: number) {
  const hints: Record<number, string> = {
    401: '请检查 API Key 或 Bearer Token。',
    403: '请检查服务端访问权限和允许的网页来源。',
    404: '请检查 MCP 端点路径。若初始化已成功，请确认服务端通过 CORS 暴露 Mcp-Session-Id。',
    405: '请检查该端点是否接受 Streamable HTTP 的 POST 请求。',
  };
  return `MCP ${method} 返回 HTTP ${status}。${hints[status] ?? ''}`;
}

async function readMcpResponse(response: Response, id: number): Promise<RpcResponse | undefined> {
  if (!response.headers.get('content-type')?.includes('text/event-stream')) {
    return await response.json() as RpcResponse;
  }
  const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
  if (!reader) return undefined;
  let pending = '';
  try {
    while (pending.length < 256_000) {
      const chunk = await reader.read();
      if (chunk.done) break;
      pending += chunk.value;
      const frames = pending.split(/\r?\n\r?\n/);
      pending = frames.pop() || '';
      for (const frame of frames) {
        const data = frame.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
        if (!data) continue;
        const message = JSON.parse(data) as RpcResponse;
        if (message?.id === id) return message;
      }
    }
    return undefined;
  } finally {
    await reader.cancel().catch(reportMcpCleanup);
  }
}

function reportMcpCleanup(error: unknown) {
  console.warn('MCP session cleanup failed', error instanceof Error ? error.name : 'Error');
}

export async function inspectAssistantMcp(server: AssistantMcpServer, owner?: string) {
  const connection = await connectAssistantMcp(server, undefined, owner);
  try {
    return (await connection.listTools()).map(({ name }) => name);
  } finally {
    await connection.close().catch(reportMcpCleanup);
  }
}
