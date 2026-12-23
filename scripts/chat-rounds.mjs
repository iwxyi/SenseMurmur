// Opt-in, serial paid replay. No trial transcripts are written by this runner.
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { roundSummary } from './chat-regression.mjs';

const vitest = createRequire(import.meta.url).resolve('vitest/vitest.mjs');
const count = Number(process.argv[2]);
const folder = process.argv[3];
if (!Number.isSafeInteger(count) || count < 1 || !folder || process.env.CHAT_SYSTEM_LIVE !== '1'
    || !process.env.ROLE_OWNER || !process.env.DEEPSEEK_API_KEY) {
  throw Error('Set CHAT_SYSTEM_LIVE=1, ROLE_OWNER and DEEPSEEK_API_KEY. Supply a run count and a new output directory.');
}
mkdirSync(folder, { mode: 0o700 });
const rounds = [];
for (let i = 1; i <= count; i++) {
  const file = resolve(folder, 'round-' + i + '.json');
  const result = spawnSync(process.execPath, [vitest, 'run', 'scripts/chat-continuity.test.mjs', '--maxWorkers=1', '--minWorkers=1'], {
    stdio: 'inherit', env: { ...process.env, TZ: 'Asia/Shanghai', CHAT_REPORT: file },
  });
  if (result.error) throw result.error;
  const report = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
  rounds.push({ passed: result.status === 0, report });
  const summary = roundSummary(rounds);
  writeFileSync(resolve(folder, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  if (summary.passed < rounds.length) process.exitCode = 1;
  // Stop on interruption or a missing report instead of repeating a broken setup.
  if (!report || result.signal) break;
}
