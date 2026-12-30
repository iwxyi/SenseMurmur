import { expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openTrialLedger } from './societyBudget.mjs';

it('reserves across processes and keeps missing receipts across restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'world-budget-'));
  const file = join(dir, 'budget.sqlite');
  const first = openTrialLedger(file, 3_000_000);
  const other = openTrialLedger(file, 3_000_000);
  try {
    const id = first.reserve('one');
    expect(() => other.reserve('two')).toThrow(/budget/);
    first.settle(id, { prompt_tokens: 100, completion_tokens: 10 }, 'deepseek-flash');
    expect(other.total()).toBe(280);
    expect(() => first.settle(id, { prompt_tokens: 1, completion_tokens: 1 }, 'deepseek-flash')).toThrow(/settled/);
    const lost = other.reserve('lost');
    expect(() => other.settle(lost, {}, 'deepseek-flash')).toThrow(/Unverified/);
    const restored = openTrialLedger(file, 3_000_000);
    try { expect(() => restored.reserve('restart')).toThrow(/budget/); }
    finally { restored.close(); }
  } finally {
    first.close();
    other.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
