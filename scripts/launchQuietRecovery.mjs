// Trusted local laboratory host. Request one lease using the caller's session.
// Only the short-lived grant crosses the worker's stdin boundary.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

async function launch({ port, token, chatId }) {
  if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== 'string' || !token
    || typeof chatId !== 'string' || !/^[a-zA-Z0-9_-]{1,160}$/.test(chatId)) throw Error('input');
  const response = await fetch('http://127.0.0.1:' + port + '/api/chats/' + chatId + '/execution-lease', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'acquire-recovery' }),
  });
  const data = await response.json();
  if (response.status === 409 && data.code === 'CHAT_EXECUTION_OWNED') return 'busy';
  if (!response.ok || data.grant?.chatId !== chatId || data.grant.generation !== data.generation) throw Error('grant');
  const { userId, generation, token: capability } = data.grant;
  const worker = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/recoverQuietQueue.mjs'], {
    env: { TZ: Intl.DateTimeFormat().resolvedOptions().timeZone },
    input: JSON.stringify({ port, chatId, userId, generation, token: capability }),
    timeout: 30000, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'],
  });
  // If delivery is ambiguous, let this lease expire. Never replay automatically.
  const outcome = worker.stdout?.trim();
  if (worker.status !== 0 || !['advanced', 'idle'].includes(outcome)) throw Error('unconfirmed');
  return outcome;
}

try {
  console.log(await launch(JSON.parse(readFileSync(0, 'utf8'))));
} catch {
  console.error('无法确认预约恢复结果，请重新读取会话状态。');
  process.exitCode = 1;
}
