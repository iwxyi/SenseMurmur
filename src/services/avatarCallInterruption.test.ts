import { expect, it, vi } from 'vitest';
import { beginSpokenTurn, createCallVoiceDetector } from './avatarCallInterruption';

it('stops immediately and waits for both the old turn and remote stop before sending', async () => {
  let settle!: () => void;
  let confirm!: (ok: boolean) => void;
  const old = new Promise<void>(resolve => { settle = resolve; });
  const stop = vi.fn(() => new Promise<boolean>(resolve => { confirm = resolve; }));
  const send = vi.fn();
  const turn = beginSpokenTurn(old, stop, false, vi.fn())().then(ok => ok && send());
  expect(stop).toHaveBeenCalledOnce();
  settle();
  await Promise.resolve();
  expect(send).not.toHaveBeenCalled();
  confirm(true);
  await turn;
  expect(send).toHaveBeenCalledOnce();
});

it('does not interrupt silence or start another turn after a failed stop', async () => {
  const stop = vi.fn(async () => false);
  expect(await beginSpokenTurn(null, stop, false, vi.fn())()).toBe(true);
  expect(stop).not.toHaveBeenCalled();
  expect(await beginSpokenTurn(Promise.resolve(), stop, false, vi.fn())()).toBe(false);
});

it('ignores weak echo and isolated loud sounds, then keeps listening through a short pause', () => {
  const detect = createCallVoiceDetector();
  expect(detect(.018, 500, true)).toBe('waiting');
  expect(detect(.06, 90, true)).toBe('waiting');
  expect(detect(0, 180, true)).toBe('waiting');
  expect(detect(.04, 180, true)).toBe('waiting');
  expect(detect(.04, 90, true)).toBe('start');
  expect(detect(0, 600, false)).toBe('speaking');
  expect(detect(.015, 100, false)).toBe('speaking');
  expect(detect(0, 750, false)).toBe('end');
});

it('preserves normal sensitivity between replies and bounds continuous recording', () => {
  const detect = createCallVoiceDetector();
  expect(detect(.015, 160, false)).toBe('start');
  expect(detect(.015, 29840, false)).toBe('end');
});

it('waits for a stable endpoint and gives unfinished clauses more time', () => {
  for (const [text, pause] of [['好啊。', 320], ['我到家了', 400], ['然后。', 750], ['这个，', 750]] as const) {
    const detect = createCallVoiceDetector();
    expect(detect(.03, 170, false, text)).toBe('start');
    expect(detect(0, pause - 10, false, text)).toBe('speaking');
    expect(detect(0, 10, false, text)).toBe('end');
  }
  const detect = createCallVoiceDetector();
  detect(.03, 180, false);
  expect(detect(0, 400, false, '修正。')).toBe('speaking');
  expect(detect(.03, 80, false, '修正。')).toBe('speaking');
});

it('does not restart the entire pause for a late syllable, but waits on a correction', () => {
  for (const [text, expected] of [['今天的事', 'end'], ['昨天的事', 'speaking'], ['今天的，', 'speaking']] as const) {
    const detect = createCallVoiceDetector();
    detect(.03, 200, false, '今天的');
    detect(0, 360, false, '今天的');
    expect(detect(0, 40, false, text)).toBe(expected);
  }
});

it('keeps a thinking reply alive through noise and interrupts once on confirmed speech', async () => {
  const stop = vi.fn(async () => true);
  const confirm = beginSpokenTurn(Promise.resolve(), stop, true, vi.fn());
  expect(stop).not.toHaveBeenCalled();
  const first = confirm();
  expect(confirm()).toBe(first);
  expect(await first).toBe(true);
  expect(stop).toHaveBeenCalledOnce();
});

it('handles a rejected stop even if the utterance never produces a final transcript', async () => {
  const failed = vi.fn();
  const error = new DOMException('interrupted', 'AbortError');
  const confirm = beginSpokenTurn(Promise.resolve(), async () => { throw error; }, false, failed);
  await vi.waitFor(() => expect(failed).toHaveBeenCalledWith(error));
  expect(await confirm()).toBe(false);
});
