import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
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

it('preserves the previous balance and lets only one process claim the last request at 80 CNY', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'world-cap-'));
  const file = join(dir, 'budget.sqlite');
  try {
    expect(() => openTrialLedger(file, 80_000_001)).toThrow(/Invalid/);
    const old = openTrialLedger(file, 30_000_000);
    try {
      old.settle(old.reserve('settled'), { prompt_tokens: 1_025_088, completion_tokens: 0 }, 'deepseek-flash');
      old.reserve('lost-receipt');
    } finally { old.close(); }
    const ledger = openTrialLedger(file);
    try {
      expect(ledger.total()).toBe(4_156_928);
      for (let i = 0; i < 35; i++) ledger.reserve('pending');
      expect(ledger.total()).toBe(77_893_248);
      const compete = async () => {
        const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
          import { openTrialLedger } from './societyBudget.mjs';
          const ledger = openTrialLedger(process.argv[1]);
          try { ledger.reserve('concurrent'); console.log('reserved'); }
          catch (error) {
            if (!error.message.includes('Insufficient remaining')) throw error;
            console.log('blocked');
          } finally { ledger.close(); }
        `, file], { cwd: new URL('.', import.meta.url) });
        return stdout.trim();
      };
      expect((await Promise.all([compete(), compete()])).sort()).toEqual(['blocked', 'reserved']);
      expect(ledger.total()).toBe(80_000_000);
    } finally { ledger.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
