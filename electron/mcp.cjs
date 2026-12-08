const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const readline = require('node:readline');

function openStdio(config) {
  const env = Object.fromEntries(['PATH', 'HOME', 'USERPROFILE', 'SystemRoot', 'TEMP', 'TMP', 'LANG']
    .filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]]));
  const child = spawn(config.command, config.args, {
    shell: false, cwd: config.cwd || undefined, windowsHide: true,
    env: { ...env, ...config.env }, stdio: ['pipe', 'pipe', 'ignore'],
  });
  const pending = new Map();
  let ended = false;
  const close = () => {
    if (ended) return;
    ended = true;
    for (const reject of pending.values()) reject(new Error('MCP 子进程已关闭'));
    pending.clear();
    child.kill();
    const force = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }, 1000);
    force.unref();
  };
  child.on('error', close);
  child.stdin.on('error', close);
  child.on('close', close);
  const lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  let bytes = 0;
  child.stdout.on('data', (chunk) => {
    bytes += chunk.length;
    if (bytes > 8_000_000) close();
  });
  return {
    close,
    send(rpc) {
      if (ended) throw new Error('MCP 子进程不可用');
      if (rpc.id === undefined) {
        child.stdin.write(JSON.stringify(rpc) + '\n');
        return null;
      }
      return new Promise((resolve, reject) => {
        const finish = (error, result) => {
          clearTimeout(timer);
          pending.delete(rpc.id);
          lines.off('line', onLine);
          if (error) reject(error);
          else resolve(result);
        };
        const onLine = (line) => {
          let value;
          try { value = JSON.parse(line); } catch { return; }
          if (value?.id === rpc.id) finish(null, value);
        };
        const timer = setTimeout(() => {
          finish(new Error('MCP 请求超时'));
          close();
        }, 10_000);
        pending.set(rpc.id, finish);
        lines.on('line', onLine);
        child.stdin.write(JSON.stringify(rpc) + '\n');
      });
    },
  };
}

function openHttp(config) {
  const headers = new Headers({ 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' });
  if (config.secret) headers.set(config.header || 'Authorization', config.header ? config.secret : 'Bearer ' + config.secret);
  const controller = new AbortController();
  return {
    async close() {
      controller.abort();
      if (headers.has('Mcp-Session-Id')) {
        const response = await fetch(config.url, { method: 'DELETE', headers, redirect: 'error', signal: AbortSignal.timeout(2000) });
        await response.body?.cancel();
      }
    },
    async send(rpc) {
      const response = await fetch(config.url, {
        method: 'POST', headers, redirect: 'error', body: JSON.stringify(rpc),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
      });
      if (!response.ok) throw new Error('MCP HTTP ' + response.status);
      const session = response.headers.get('Mcp-Session-Id');
      if (session) headers.set('Mcp-Session-Id', session);
      if (rpc.id === undefined) { await response.body?.cancel(); return null; }
      const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
      if (!reader) throw new Error('MCP empty response');
      const streaming = response.headers.get('Content-Type')?.includes('text/event-stream');
      let buffer = '';
      let size = 0;
      let result;
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          size += chunk.value.length;
          if (size > 1_000_000) throw new Error('MCP response too large');
          buffer += chunk.value;
          if (!streaming) continue;
          const frames = buffer.split(/\r?\n\r?\n/);
          buffer = frames.pop();
          for (const frame of frames) {
            const body = frame.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
            if (!body) continue;
            const value = JSON.parse(body);
            if (value?.id === rpc.id) { result = value; break; }
          }
          if (result) break;
        }
        if (!streaming) result = JSON.parse(buffer);
        if (rpc.method === 'initialize' && typeof result?.result?.protocolVersion === 'string') {
          headers.set('MCP-Protocol-Version', result.result.protocolVersion);
        }
        return result;
      } finally {
        await reader.cancel();
      }
    },
  };
}

function registerMcpIpc({ ipcMain, app, safeStorage, dialog, BrowserWindow, isTrusted }) {
  const sessions = new Map();
  const configs = path.join(app.getPath('userData'), 'mcp-connections');
  const checkId = (id) => {
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid MCP connection');
    return path.join(configs, id);
  };
  const register = (name, handler) => ipcMain.handle('pneumata:mcp-' + name, (event, request) => {
    if (!isTrusted(event)) throw new Error('Untrusted MCP caller');
    return handler(event, request);
  });
  register('save', async (event, config) => {
    if (!safeStorage.isEncryptionAvailable() || safeStorage.getSelectedStorageBackend?.() === 'basic_text') {
      throw new Error('System credential storage is unavailable');
    }
    if (config?.transport === 'stdio') {
      if (!path.isAbsolute(config.command) || !(await fs.stat(config.command)).isFile() ||
          (config.cwd && (!path.isAbsolute(config.cwd) || !(await fs.stat(config.cwd)).isDirectory())) ||
          !Array.isArray(config.args) || config.args.length > 64 ||
          config.args.some((arg) => typeof arg !== 'string' || arg.length > 4096 || arg.includes('\0')) ||
          !config.env || Array.isArray(config.env) || typeof config.env !== 'object' ||
          Object.entries(config.env).some(([key, value]) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || typeof value !== 'string' || value.includes('\0'))) {
        throw new Error('Invalid MCP executable, arguments, directory or environment');
      }
    } else if (config?.transport === 'http') {
      const url = new URL(config.url);
      const loopback = url.hostname === 'localhost' || url.hostname === '[::1]' ||
        (/^127\./.test(url.hostname) && /^\d+(?:\.\d+){3}$/.test(url.hostname));
      if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) || url.username || url.password || url.search || url.hash ||
          typeof config.secret !== 'string' || !config.secret || /[\r\n]/.test(config.secret) ||
          (config.header && !/^(?:x-[a-z0-9-]+|api-key)$/i.test(config.header))) throw new Error('Invalid MCP endpoint or credentials');
    } else throw new Error('Invalid MCP transport');
    const serialized = JSON.stringify(config);
    if (serialized.length > 32_000) throw new Error('MCP configuration too large');
    const result = await dialog.showMessageBox(BrowserWindow.fromWebContents(event.sender), {
      type: 'question', buttons: ['取消', '允许'], defaultId: 0, cancelId: 0,
      message: config.transport === 'stdio' ? '允许启动此本机 MCP 程序？' : '允许为此 MCP 服务器保存凭据？',
      detail: config.transport === 'stdio' ? [config.command, JSON.stringify(config.args)].join('\n') : config.url,
    });
    if (result.response !== 1) return null;
    const id = randomUUID();
    await fs.mkdir(configs, { recursive: true, mode: 0o700 });
    await fs.writeFile(checkId(id), safeStorage.encryptString(serialized), { flag: 'wx', mode: 0o600 });
    return id;
  });
  register('remove', async (_event, id) => {
    await fs.rm(checkId(id), { force: true });
    await Promise.all([...sessions.values()].filter((session) => session.id === id).map((session) => session.close()));
  });
  register('open', async (event, id) => {
    if (sessions.size >= 16) throw new Error('Too many MCP sessions');
    const config = JSON.parse(safeStorage.decryptString(await fs.readFile(checkId(id))));
    const transport = config.transport === 'stdio' ? openStdio(config) : openHttp(config);
    const token = randomUUID();
    const close = async () => {
      if (!sessions.delete(token)) return;
      clearTimeout(timer);
      event.sender.removeListener('destroyed', onDestroyed);
      await transport.close();
    };
    const onDestroyed = () => void close().catch(() => console.warn('MCP session cleanup failed'));
    const timer = setTimeout(onDestroyed, 240_000);
    event.sender.once('destroyed', onDestroyed);
    sessions.set(token, { id, sender: event.sender, transport, close });
    return token;
  });
  register('send', (event, { token, rpc }) => {
    const session = sessions.get(token);
    if (session?.sender !== event.sender || !['initialize', 'notifications/initialized', 'tools/list', 'tools/call'].includes(rpc?.method) ||
        JSON.stringify(rpc).length > 24_000) throw new Error('Invalid MCP request');
    return session.transport.send(rpc);
  });
  register('close', (event, token) => {
    const session = sessions.get(token);
    if (session?.sender === event.sender) return session.close();
  });
}

module.exports = { registerMcpIpc, openStdio, openHttp };
