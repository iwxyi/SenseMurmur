// One-shot laboratory opt-in. Keep the session in the caller, never in the schedule.
import { readFileSync } from 'node:fs';

export async function authorizeQuietPreparation({ port, token, chatId, action, revision, planId, timeZone }) {
  if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== 'string' || !token
    || typeof chatId !== 'string' || !/^[a-zA-Z0-9_-]{1,160}$/.test(chatId)
    || !['prepare','revoke'].includes(action)) throw Error('input');
  const response = await fetch('http://127.0.0.1:' + port + '/api/chats/' + chatId + '/quiet-preparation', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify(action === 'revoke' ? { action } : { action, revision, planId,
      timeZone: timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone }),
  });
  const result = await response.json();
  if (!response.ok || (action === 'revoke' ? result.revoked !== true : result.scope !== 'prepare')) throw Error('grant');
  return action === 'revoke' ? 'revoked' : 'scheduled';
}

try {
  console.log(await authorizeQuietPreparation(JSON.parse(readFileSync(0, 'utf8'))));
} catch (error) {
  console.error('未能确认独处预检授权', error instanceof Error ? error.name : 'unknown');
  process.exitCode = 1;
}
