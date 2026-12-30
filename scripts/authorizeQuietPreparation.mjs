// One-shot laboratory opt-in. Keep the session in the caller, never in the schedule.
import { readFileSync, writeFileSync } from 'node:fs';

export async function authorizeQuietPreparation({ port, token, chatId, action, revision, planId, followUpId, timeZone }) {
  if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== 'string' || !token
    || typeof chatId !== 'string' || !/^[a-zA-Z0-9_-]{1,160}$/.test(chatId)
    || !['prepare','decide-once','decide-follow','revoke'].includes(action)) throw Error('input');
  const response = await fetch('http://127.0.0.1:' + port + '/api/chats/' + chatId + '/quiet-preparation', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify(action === 'revoke' ? { action } : { action, revision, planId, followUpId,
      timeZone: timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone }),
  });
  const result = await response.json();
  if (!response.ok || (action === 'revoke' ? result.revoked !== true : result.scope !== action)) throw Error('grant');
  if (action === 'decide-once' || action === 'decide-follow') {
    if (typeof result.grantId !== 'string' || !result.grantId) throw Error('ticket');
    // Pass the ticket only to the supervisor, never stdout or the worker.
    writeFileSync(3, JSON.stringify({ chatId, grantId: result.grantId, ...(action === 'decide-follow' && { allowFollow: true }) }));
  }
  return action === 'revoke' ? 'revoked' : 'scheduled';
}

try {
  console.log(await authorizeQuietPreparation(JSON.parse(readFileSync(0, 'utf8'))));
} catch (error) {
  console.error('未能确认独处预约授权', error instanceof Error ? error.name : 'unknown');
  process.exitCode = 1;
}
