// Live laboratory only. Account in millionths of CNY, charging every input at peak miss price.
import { createHash } from 'node:crypto';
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
    ) STRICT;
    CREATE TABLE IF NOT EXISTS quiet_permits (
      job TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0,
      call_id INTEGER UNIQUE REFERENCES calls(id)
    ) STRICT;`);
  const total = () => db.prepare('SELECT coalesce(sum(reserved),0) AS amount FROM calls').get().amount;
  function reserve(trial) {
    const row = db.prepare(`INSERT INTO calls (trial,reserved)
      SELECT ?,? WHERE (SELECT coalesce(sum(reserved),0) FROM calls) + ? <= ?`)
      .run(trial, reservation, reservation, limit);
    if (!row.changes) throw Error('Insufficient remaining experiment budget for worst-case request');
    return row.lastInsertRowid;
  }
  // SQLite wall time is independent of the laboratory's simulated Date.
  const valid = "revoked=0 AND expires_at > unixepoch('subsec') * 1000";
  return {
    total, reserve,
    authorizeDecision(trial, roomId, wake, ttlMs = 75000) {
      if (![trial, roomId, wake?.actorId, wake?.planId].every(value => typeof value === 'string' && value)
        || !wake.claimed || wake.claimStage !== 'private' || !Number.isSafeInteger(wake.sourceAt)
        || !Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > 75000) throw Error('Invalid private decision scope');
      // Deferral, lease takeover and retries do not constitute a new decision.
      const job = createHash('sha256').update(JSON.stringify([trial, roomId, wake.actorId, wake.planId,
        wake.sourceAt, wake.followUpId ?? null])).digest('hex');
      const issued = db.prepare(`INSERT INTO quiet_permits(job,expires_at)
        VALUES (?, CAST(unixepoch('subsec') * 1000 AS INTEGER) + ?)
        ON CONFLICT(job) DO UPDATE SET expires_at=excluded.expires_at
        WHERE revoked=0 AND call_id IS NULL AND expires_at <= unixepoch('subsec') * 1000
        RETURNING expires_at`).get(job, ttlMs);
      if (!issued) throw Error('Private decision already authorized, revoked or charged');
      const args = [job, issued.expires_at];
      const where = 'job=? AND expires_at=? AND ' + valid;
      return {
        active: () => !!db.prepare('SELECT 1 FROM quiet_permits WHERE ' + where).get(...args),
        settled: () => !!db.prepare('SELECT 1 FROM quiet_permits JOIN calls ON calls.id=call_id WHERE input IS NOT NULL AND ' + where).get(...args),
        revoke: () => db.prepare('UPDATE quiet_permits SET revoked=1 WHERE job=? AND expires_at=?').run(...args),
        reserve() {
          db.exec('BEGIN IMMEDIATE');
          try {
            const id = reserve(trial);
            const result = db.prepare('UPDATE quiet_permits SET call_id=? WHERE call_id IS NULL AND ' + where).run(id, ...args);
            if (!result.changes) throw Error('Private decision permit expired, revoked or spent');
            db.exec('COMMIT');
            return id;
          } catch (error) {
            db.exec('ROLLBACK');
            throw error;
          }
        },
      };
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
