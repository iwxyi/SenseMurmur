// Single-room laboratory worker. Its only write can advance an interrupted
// private queue. Input is supplied on stdin, never through arguments or logs.
import { readFileSync } from 'node:fs';
import { canResumeQuietQueue, currentQuietWake, nextQuietReview } from '../src/services/quietReviewSchedule.ts';
import { selectSocialSchedule } from '../src/services/worldSocialScheduler.ts';

async function recover({ port, token, chatId, userId, generation }) {
  if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== 'string' || !/^qr_[A-Za-z0-9_-]{43}$/.test(token)
    || typeof userId !== 'string' || !userId || !Number.isSafeInteger(generation) || generation < 1
    || typeof chatId !== 'string' || !/^[a-zA-Z0-9_-]{1,160}$/.test(chatId)) throw Error('input');
  const post = async body => {
    const response = await fetch('http://127.0.0.1:' + port + '/api/chats/' + chatId + '/quiet-worker', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, userId, generation }),
    });
    const data = await response.json();
    if (!response.ok) throw Error('rejected');
    return data;
  };
  try {
    const { snapshot } = await post({ action: 'inspect' });
    if (snapshot === null) return 'idle';
    const wake = currentQuietWake(snapshot);
    if (snapshot.id !== chatId || !wake || !canResumeQuietQueue(wake)
      || selectSocialSchedule(snapshot, Date.now(), true)?.mode !== 'personal') throw Error('snapshot');
    const nextWake = nextQuietReview(snapshot, wake)?.scenarioState?.quietPlanWake;
    if (!nextWake) throw Error('tail');
    const result = await post({ action: 'advance', expected: snapshot, nextWake });
    if (result.advanced !== true) throw Error('unconfirmed');
    return 'advanced';
  } finally {
    const released = await post({ action: 'release' });
    if (released.released !== true) throw Error('release');
  }
}

try {
  console.log(await recover(JSON.parse(readFileSync(0, 'utf8'))));
} catch {
  console.error('无法确认预约恢复结果，请重新读取会话状态。');
  process.exitCode = 1;
}
