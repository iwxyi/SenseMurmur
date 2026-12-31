import { expect, it, vi } from 'vitest';
import { CallCandidate } from './avatarCallInference';
import type { generateResponse } from './aiClient';

const config = { model: 'test' } as Parameters<typeof generateResponse>[0];
it('hands the latest private prefix to the verified stream and consumes the request only once', async () => {
  const call = new CallCandidate('你好。');
  const stream = vi.fn();
  let finish!: () => void;
  const generate = vi.fn<typeof generateResponse>(async (_config, _system, _messages, send) => {
    send?.('a');
    send?.('ab');
    await new Promise<void>(resolve => { finish = resolve; });
    send?.('abc');
    return 'abc';
  });
  await expect(call.request('preview', generate, config, 'prompt', [], stream)).rejects.toMatchObject({ name: 'GenerationCancelledError' });
  expect(stream).not.toHaveBeenCalled();
  const reply = call.request('confirm', generate, config, 'prompt', [], stream);
  expect(stream).toHaveBeenCalledExactlyOnceWith('ab');
  finish();
  expect(await reply).toBe('abc');
  expect(stream).toHaveBeenLastCalledWith('abc');
  expect(generate).toHaveBeenCalledOnce();
});

it.each(['context', 'speech', 'failure'])('discards an unused candidate after %s', async reason => {
  const call = new CallCandidate('你好。');
  const generate = vi.fn<typeof generateResponse>().mockResolvedValue('new');
  if (reason === 'failure') generate.mockRejectedValueOnce(new Error('provider'));
  else generate.mockResolvedValueOnce('old');
  await expect(call.request('preview', generate, config, 'prompt', [])).rejects.toMatchObject({ name: 'GenerationCancelledError' });
  if (reason === 'speech') call.cancel();
  expect(await call.request('confirm', generate, config, reason === 'context' ? 'changed' : 'prompt', [])).toBe('new');
  expect(call.signal.aborted).toBe(true);
});

it('aborts the provider on interruption and ignores late streaming chunks', async () => {
  const call = new CallCandidate('先听我说。');
  const abort = new AbortController();
  const stream = vi.fn();
  let late!: () => void;
  const generate = vi.fn<typeof generateResponse>(async (_config, _system, _messages, send, options) => {
    late = () => send?.('old');
    return new Promise<string>((_, reject) => options?.signal?.addEventListener('abort', () => reject(options.signal?.reason)));
  });
  await expect(call.request('preview', generate, config, 'prompt', [])).rejects.toMatchObject({ name: 'GenerationCancelledError' });
  const work = call.request('confirm', generate, config, 'prompt', [], stream, { signal: abort.signal });
  abort.abort();
  late();
  await expect(work).rejects.toMatchObject({ name: 'AbortError' });
  expect(stream).not.toHaveBeenCalled();
  expect(generate).toHaveBeenCalledOnce();
});
