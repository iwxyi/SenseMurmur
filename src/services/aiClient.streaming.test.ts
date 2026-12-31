import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateJsonResponse, generateResponse, parseSSEStream } from './aiClient';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('AI streaming lifecycle', () => {
  function openStream(frame: string) {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode(frame)); },
      cancel,
    });
    return { response: new Response(stream), cancel };
  }
  it('observes usage without modifying the request or forwarding response content', async () => {
    const usage = { prompt_tokens: 42, completion_tokens: 7 };
    const data = { choices: [{ delta: { content: '好' } }], usage };
    const fetchMock = vi.fn<(url: unknown, init: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(new Response('data: ' + JSON.stringify(data) + '\n\ndata: [DONE]\n\n')));
    vi.stubGlobal('fetch', fetchMock);
    const config = { provider: 'openai', apiKey: 'test', model: 'test', baseUrl: 'https://example.test/v1' };
    const onUsage = vi.fn();
    await generateResponse(config, 'system', [], vi.fn());
    await generateResponse(config, 'system', [], vi.fn(), { onUsage });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][1].body).toBe(fetchMock.mock.calls[1][1].body);
    expect(onUsage.mock.calls).toEqual([[usage]]);
  });

  it('finishes at DONE even when the provider keeps its connection open', async () => {
    const { response, cancel } = openStream('data: {"choices":[]}\n\ndata: [DONE]\n\n');
    const onData = vi.fn();
    await parseSSEStream(response, onData);
    expect(onData).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledTimes(1);
  });
  it('propagates an interrupted read without cancelling the failed stream again', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const abort = new AbortController();
    const response = new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        abort.signal.addEventListener('abort', () => controller.error(abort.signal.reason), { once: true });
      },
    }));
    const cancel = vi.spyOn(ReadableStreamDefaultReader.prototype, 'cancel');
    const work = parseSSEStream(response, vi.fn());
    abort.abort();
    await expect(work).rejects.toBe(abort.signal.reason);
    expect(cancel).not.toHaveBeenCalled();
    expect(response.body?.locked).toBe(false);
    expect(log).not.toHaveBeenCalled();
  });
  it('propagates consumer errors including branch cancellation', async () => {
    const { response, cancel } = openStream('data: {"text":"reply"}\n\n');
    await expect(parseSSEStream(response, () => { throw new Error('branch switched'); })).rejects.toThrow('branch switched');
    expect(cancel).toHaveBeenCalledTimes(1);
  });
  it('accepts CRLF frames and stops at Anthropic message_stop', async () => {
    const { response, cancel } = openStream('data: {"type":"message_stop"}\r\n\r\n');
    await parseSSEStream(response, vi.fn());
    expect(cancel).toHaveBeenCalledTimes(1);
  });
  it('reports invalid frames and rejects instead of producing partial success', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { response } = openStream('data: {broken}\n\n');
    await expect(parseSSEStream(response, vi.fn())).rejects.toThrow('无效 JSON');
    expect(console.error).toHaveBeenCalledWith('[ai-stream:invalid-frame]', expect.any(Object));
  });
  it('rejects an idle stream and closes its reader', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { response, cancel } = openStream(': keepalive\n\n');
    const result = expect(parseSSEStream(response, vi.fn(), 100)).rejects.toThrow('长时间没有数据');
    await vi.advanceTimersByTimeAsync(100);
    await result;
    expect(cancel).toHaveBeenCalledTimes(1);
  });
  it.each([generateResponse, generateJsonResponse])('times out a request that never returns headers', async (generate) => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.stubGlobal('fetch', vi.fn((_url: unknown, options: RequestInit) => new Promise((_resolve, reject) => {
      options.signal?.addEventListener('abort', () => reject(options.signal?.reason), { once: true });
    })));
    const config = { provider: 'openai', apiKey: 'test', model: 'test', baseUrl: 'https://example.test/v1' };
    const request = generate === generateResponse
      ? generateResponse(config, 'system', [])
      : generateJsonResponse(config, 'system', []);
    const rejection = expect(request).rejects.toThrow('超过五分钟');
    await vi.advanceTimersByTimeAsync(300_000);
    await rejection;
    expect(console.error).toHaveBeenCalledWith('[ai-request:timeout]', expect.objectContaining({ timeoutMs: 300_000 }));
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('call transport negotiation', () => {
  const config = { provider: 'openai', apiKey: 'test', model: 'no-stream', baseUrl: 'https://example.test/v1' };
  const options = { callStreamFallback: true, responseFormat: 'json' } as const;
  const content = JSON.stringify({ text: '好呀', action: '抬手' });
  const full = () => Response.json({ choices: [{ message: { content } }], usage: { completion_tokens: 7 } });
  it.each(['reply', 'review'])('releases a stalled call %s even if fetch ignores cancellation', async stage => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let rejectLate!: (error: Error) => void;
    const send = vi.fn<(url: unknown, init: RequestInit) => Promise<Response>>(() =>
      new Promise<Response>((_, reject) => { rejectLate = reject; }));
    vi.stubGlobal('fetch', send);
    const request = stage === 'reply' ? generateResponse(config, 'role', [], vi.fn(), options)
      : generateJsonResponse(config, 'review', [], { callReview: true });
    const failed = expect(request).rejects.toThrow(stage === 'reply' ? '生成超过 30 秒' : '校验超过 30 秒');
    await vi.advanceTimersByTimeAsync(30_000);
    await failed;
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][1].signal?.aborted).toBe(true);
    rejectLate(new DOMException('cancelled', 'AbortError'));
    await vi.advanceTimersByTimeAsync(1);
  });

  it('releases an interrupted call before response headers and accepts the next utterance', async () => {
    const profile = { ...config, model: 'interrupted' };
    const controller = new AbortController();
    const send = vi.fn().mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
    })).mockResolvedValueOnce(full());
    vi.stubGlobal('fetch', send);
    const stream = vi.fn();
    const first = generateResponse(profile, 'role', [], stream, { ...options, signal: controller.signal });
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    controller.abort();
    await expect(first).rejects.toBe(controller.signal.reason);
    expect(stream).not.toHaveBeenCalled();
    expect(await generateResponse(profile, 'role', [], stream, options)).toBe(content);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('retries once on explicit refusal and remembers only that model', async () => {
    const send = vi.fn().mockResolvedValueOnce(Response.json({ error: { message: 'Model does not support streaming' } }, { status: 400 }))
      .mockResolvedValueOnce(full()).mockResolvedValueOnce(full()).mockResolvedValueOnce(full());
    vi.stubGlobal('fetch', send);
    for (const model of [config.model, config.model, 'different']) {
      expect(await generateResponse({ ...config, model }, 'role', [], vi.fn(), options)).toBe(content);
    }
    const bodies = send.mock.calls.map(call => JSON.parse(call[1].body));
    expect(bodies.map(body => body.stream)).toEqual([true, false, false, true]);
    expect(bodies[1]).toEqual({ ...bodies[0], stream: false });
  });
  it('uses complete JSON received on a streaming request without resending', async () => {
    const send = vi.fn().mockResolvedValueOnce(full());
    vi.stubGlobal('fetch', send);
    const onUsage = vi.fn();
    expect(await generateResponse({ ...config, model: 'silent' }, 'role', [], vi.fn(), { ...options, onUsage })).toBe(content);
    expect(onUsage).toHaveBeenCalledWith({ completion_tokens: 7 });
    expect(send).toHaveBeenCalledTimes(1);
  });
  it.each([401, 402, 429, 500, 400])('does not retry unrelated failure %i', async status => {
    const send = vi.fn().mockResolvedValueOnce(Response.json({ error: { message: status === 400 ? 'unsupported stream_options' : 'streaming not supported' } }, { status }));
    vi.stubGlobal('fetch', send);
    await expect(generateResponse({ ...config, model: 'errors' }, 'role', [], vi.fn(), options)).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
  });
});
