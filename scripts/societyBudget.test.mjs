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

const claimed = { actorId: 'a', planId: 'personal', sourceAt: 1, claimed: true, claimStage: 'private' };

it('consumes a private approval and budget together across restarts, including missing receipts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'decision-charge-'));
  const file = join(dir, 'budget.sqlite');
  try {
    const first = openTrialLedger(file);
    const another = openTrialLedger(file);
    try {
      const grant = first.authorizeDecision('test', 'room', claimed);
      expect(() => another.authorizeDecision('test', 'room', claimed)).toThrow(/already/);
      grant.reserve();
      expect(() => grant.reserve()).toThrow(/spent/);
      expect(grant.settled()).toBe(false);
      expect(another.total()).toBe(2_106_752);
    } finally { first.close(); another.close(); }
    const restored = openTrialLedger(file);
    try {
      expect(() => restored.authorizeDecision('test', 'room', { ...claimed, notBefore: 9 })).toThrow(/already/);
      const follow = restored.authorizeDecision('test', 'room', { ...claimed, followUpId: 'later' });
      const id = follow.reserve();
      restored.settle(id, { prompt_tokens: 130, completion_tokens: 9 }, 'deepseek-flash');
      expect(follow.settled()).toBe(true);
      expect(() => follow.reserve()).toThrow(/spent/);
      expect(restored.total()).toBe(2_106_752 + 332);
    } finally { restored.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it('rejects invalid scopes, withdrawn and expired permits without leaking a budget reservation', async () => {
  const ledger = openTrialLedger(':memory:');
  try {
    expect(() => ledger.authorizeDecision('test', 'room', { ...claimed, claimStage: 'opening' })).toThrow(/scope/);
    const old = ledger.authorizeDecision('test', 'room', claimed, 5);
    await new Promise(resolve => setTimeout(resolve, 25));
    expect(old.active()).toBe(false);
    const fresh = ledger.authorizeDecision('test', 'room', claimed);
    old.revoke();
    expect(fresh.active()).toBe(true);
    expect(() => old.reserve()).toThrow(/expired/);
    fresh.revoke();
    expect(() => fresh.reserve()).toThrow(/revoked/);
    expect(() => ledger.authorizeDecision('test', 'room', claimed)).toThrow(/revoked/);
    expect(ledger.total()).toBe(0);
  } finally { ledger.close(); }
});

it('rolls back consumption if the experiment cap cannot cover a request', () => {
  const ledger = openTrialLedger(':memory:', 2_200_000);
  try {
    const pending = ledger.reserve('other');
    const grant = ledger.authorizeDecision('test', 'room', claimed);
    expect(() => grant.reserve()).toThrow(/budget/);
    ledger.settle(pending, { prompt_tokens: 10, completion_tokens: 1 }, 'deepseek-flash');
    grant.reserve();
    expect(ledger.total()).toBe(2_106_780);
  } finally { ledger.close(); }
});

it('allows just one of two fresh processes to charge for the same appointment', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'quiet-race-'));
  const file = join(dir, 'budget.sqlite');
  const ledger = openTrialLedger(file);
  try {
    const compete = async () => {
      const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
        import { openTrialLedger } from './societyBudget.mjs';
        const ledger = openTrialLedger(process.argv[1]);
        try {
          ledger.authorizeDecision('same', 'room', JSON.parse(process.argv[2])).reserve();
          console.log('reserved');
        } catch (error) {
          if (!error.message.includes('already authorized')) throw error;
          console.log('blocked');
        } finally { ledger.close(); }
      `, file, JSON.stringify(claimed)], { cwd: new URL('.', import.meta.url) });
      return stdout.trim();
    };
    expect((await Promise.all([compete(), compete()])).sort()).toEqual(['blocked', 'reserved']);
    expect(ledger.total()).toBe(2_106_752);
  } finally {
    ledger.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
