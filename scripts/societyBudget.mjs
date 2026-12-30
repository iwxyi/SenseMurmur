// Live laboratory only. Account in millionths of CNY, charging every input at peak miss price.
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const model = 'deepseek-v4-flash';
export const outputLimit = 1200;
const contextLimit = 1048576;
const reservation = contextLimit * 2 + outputLimit * 8;
const ceiling = 80_000_000;

export function openTrialLedger(file, limit = ceiling) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > ceiling) throw Error('Invalid trial budget');
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS calls (
      id INTEGER PRIMARY KEY, trial TEXT NOT NULL, started TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      reserved INTEGER NOT NULL, input INTEGER, cached INTEGER, output INTEGER, served TEXT
    ) STRICT;`);
  const total = () => db.prepare('SELECT coalesce(sum(reserved),0) AS amount FROM calls').get().amount;
  return {
    total,
    reserve(trial) {
      const row = db.prepare(`INSERT INTO calls (trial,reserved)
        SELECT ?,? WHERE (SELECT coalesce(sum(reserved),0) FROM calls) + ? <= ?`)
        .run(trial, reservation, reservation, limit);
      if (!row.changes) throw Error('Insufficient remaining experiment budget for worst-case request');
      return row.lastInsertRowid;
    },
    settle(id, usage, served) {
      const input = usage?.prompt_tokens;
      const output = usage?.completion_tokens;
      const cached = usage?.prompt_cache_hit_tokens ?? 0;
      if (![input, output, cached].every(v => Number.isSafeInteger(v) && v >= 0)
        || input > contextLimit || output > outputLimit || cached > input
        || typeof served !== 'string' || !/^deepseek-(?:v4(?:\.1)?-)?flash(?:-\d+)?$/i.test(served)) {
        throw Error('Unverified usage or model, keeping full request reservation');
      }
      const result = db.prepare(`UPDATE calls SET reserved=?,input=?,cached=?,output=?,served=?
        WHERE id=? AND input IS NULL`).run(input * 2 + output * 8, input, cached, output, served, id);
      if (!result.changes) throw Error('Missing or already settled reservation');
    },
    close: () => db.close(),
  };
}

export function openWorldAcceptanceLedger() {
  const dir = join(homedir(), '.local', 'state', 'sensemurmur', 'world-acceptance');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return openTrialLedger(join(dir, 'budget.sqlite'));
}
