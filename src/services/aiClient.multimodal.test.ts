import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateImage, generateResponse, synthesizeSpeech } from './aiClient';
import { api } from './api';

const fetchMock = globalThis.fetch;

describe('aiClient multimodal requests', () => {
  it('keeps voice instructions separate from spoken text and skips them on older models', async () => {
    const bodies: Array<{ input: string; instructions?: string }> = [];
    globalThis.fetch = async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response('audio');
    };
    for (const model of ['gpt-4o-mini-tts', 'tts-1']) {
      const audio = await synthesizeSpeech({ provider: 'openai', model, apiKey: '', baseUrl: '/api' }, {
        input: '你好', style: '放慢', voiceTraits: '温和、微哑',
      });
      URL.revokeObjectURL(audio.objectUrl);
    }
    expect(bodies[0]).toMatchObject({ input: '你好', instructions: '放慢；温和、微哑' });
    expect(bodies[1].input).toBe('你好');
    expect(bodies[1]).not.toHaveProperty('instructions');
  });

  it.each([
    [new TypeError('Failed to fetch'), '无法连接参考图地址'],
    [new Response('private upstream details', { status: 403 }), '参考图读取失败（HTTP 403）'],
  ] as const)('explains reference failures before submitting an image request', async (failure, reason) => {
    const request = vi.fn(async () => {
      if (failure instanceof Error) throw failure;
      return failure;
    });
    globalThis.fetch = request;
    await expect(generateImage({ provider: 'google', model: 'gemini', apiKey: '', baseUrl: '/api' }, {
      prompt: 'tea', referenceImages: [{ url: 'https://example.test/reference.png' }],
    })).rejects.toThrow(reason + '，未发起生图请求');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each(['google', 'openai'] as const)('reads cloud character references through the content endpoint for %s', async provider => {
    const calls: string[] = [];
    globalThis.fetch = async (input, init) => {
      calls.push(String(input));
      if (init?.method !== 'POST') {
        return new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'image/png' } });
      }
      if (provider === 'google') {
        expect(JSON.parse(String(init.body)).contents[0].parts[1].inlineData.data).toBe('AQID');
      } else {
        expect((init.body as FormData).getAll('image[]')).toHaveLength(2);
      }
      return Response.json({ candidates: [], data: [] });
    };
    await generateImage({ provider, model: 'image', apiKey: '', baseUrl: '/api' }, {
      prompt: '自拍', referenceImages: [{ url: '/uploads/visual-identity/sheet.png?v=2' }, { url: '/uploads/avatars/avatar.png' }],
    });
    expect(calls.slice(0, 2)).toEqual(['/uploads/visual-identity/sheet.png?v=2&content=1', '/uploads/avatars/avatar.png?content=1']);
    expect(calls).toHaveLength(3);
  });

  it('explains oversized image requests without showing the gateway response', async () => {
    globalThis.fetch = async () => new Response('private gateway details', { status: 413 });
    await expect(generateImage({ provider: 'google', model: 'gemini', apiKey: '', baseUrl: '/api' },
      { prompt: 'tea' })).rejects.toThrow('请求内容过大（HTTP 413），请压缩参考图或减少输入内容后重试。');
  });

  it('routes a custom Ace-NanoBanana model ID through the Gemini image proxy', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'AQID' } }] } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    const images = await generateImage({ provider: 'official-ace-nanobanana', apiKey: '', baseUrl: '/api/ai', model: 'custom-image-id' }, { prompt: 'a tea cup' });
    expect(calls[0].url).toContain('generateContent');
    expect(JSON.parse(String(calls[0].init?.body))).toMatchObject({ provider: 'official-ace-nanobanana', contents: [{ parts: [{ text: 'a tea cup' }] }] });
    expect(images).toHaveLength(1);
  });
  it('sends a saved image reference as inline data to the official Nano Banana edit path', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      if (String(input).startsWith('/api/media-assets/content?')) return new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'image/png' } });
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'AQID' } }] } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    await generateImage({ provider: 'official-ace', apiKey: '', baseUrl: '/api/ai', model: 'nano-banana-2' }, {
      prompt: '保留森林背景，加入角色', referenceImages: [{ url: '/uploads/media/user/chat/scene.png', mimeType: 'image/png' }],
    });
    expect(calls.map((call) => call.url)).toEqual(['/api/media-assets/content?url=%2Fuploads%2Fmedia%2Fuser%2Fchat%2Fscene.png', '/api/ai/gemini/models/nano-banana-2/generateContent']);
    expect(JSON.parse(String(calls[1].init?.body)).contents[0].parts).toEqual([
      { text: '保留森林背景，加入角色' }, { inlineData: { mimeType: 'image/png', data: 'AQID' } },
    ]);
  });
  it('allows five minutes for a single Nano Banana generation without resubmitting', async () => {
    vi.useFakeTimers();
    try {
      const pending = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      }));
      globalThis.fetch = pending;
      const request = generateImage({ provider: 'official-ace', apiKey: '', baseUrl: '/api/ai', model: 'nano-banana-2.1' }, { prompt: 'tea' });
      const result = expect(request).rejects.toThrow('图片生成超时');
      await vi.advanceTimersByTimeAsync(299_999);
      expect(pending.mock.calls[0][1]?.signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await result;
      expect(pending).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  afterEach(() => {
    globalThis.fetch = fetchMock;
  });

  it('builds OpenAI-compatible image message content', async () => {
    const calls: RequestInit[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(init || {});
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    await generateResponse({ provider: 'openai', apiKey: 'k', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4.1' }, 'system', [{
      role: 'user',
      content: '看这张图',
      attachments: [{ url: 'data:image/png;base64,AAA', mimeType: 'image/png' }],
    }]);

    const body = JSON.parse(String(calls[0]?.body || '{}'));
    expect(body.messages[1].content).toEqual([
      { type: 'text', text: '看这张图' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } },
    ]);
  });

  it('preserves uploaded images when sending an ACE GPT model through the official proxy', async () => {
    const calls: RequestInit[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(init || {});
      return new Response(JSON.stringify({ choices: [{ message: { content: '收到图片' } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    await generateResponse({ provider: 'official-acedata', apiKey: '', baseUrl: '/api/ai', model: 'gpt-6.1-sol' }, 'system', [{
      role: 'user', content: '看这张图', attachments: [{ url: 'https://example.test/photo.png', mimeType: 'image/png' }],
    }]);

    const body = JSON.parse(String(calls[0]?.body || '{}'));
    expect(body).toMatchObject({ provider: 'official-acedata', model: 'gpt-6.1-sol' });
    expect(body.messages[1].content).toEqual([
      { type: 'text', text: '看这张图' },
      { type: 'image_url', image_url: { url: 'https://example.test/photo.png' } },
    ]);
  });

  it('loads local chat images through the authenticated media endpoint before sending them to a model', async () => {
    const mediaRead = vi.spyOn(api, 'fetchWithAuth').mockResolvedValueOnce(new Response(
      new Uint8Array([1, 2, 3]), { status: 200, headers: { 'Content-Type': 'image/png' } },
    ));
    const calls: RequestInit[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(init || {});
      return new Response(JSON.stringify({ choices: [{ message: { content: '看到了图片' } }] }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    await generateResponse({ provider: 'openai', apiKey: 'k', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4.1' }, 'system', [{
      role: 'user', content: '看这张图', attachments: [{ url: '/uploads/media/user/chat/eggs.png', mimeType: 'image/png' }],
    }]);

    expect(mediaRead).toHaveBeenCalledWith('/api/media-assets/content?url=%2Fuploads%2Fmedia%2Fuser%2Fchat%2Feggs.png', { signal: undefined });
    const body = JSON.parse(String(calls[0]?.body || '{}'));
    expect(body.messages[1].content[1]).toEqual({
      type: 'image_url', image_url: { url: 'data:image/png;base64,AQID' },
    });
    mediaRead.mockRestore();
  });

  it('fails clearly instead of silently dropping remote images unsupported by Anthropic image payloads', async () => {
    let called = false;
    globalThis.fetch = (async () => {
      called = true;
      return new Response(JSON.stringify({ content: [{ type: 'text', text: 'ok' }] }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const failure = await generateResponse({ provider: 'anthropic', apiKey: 'k', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-0' }, 'system', [{
      role: 'user', content: '看这张图', attachments: [{ url: 'https://example.test/image.png', mimeType: 'image/png' }],
    }]).catch((error: unknown) => error);
    expect(failure).toMatchObject({ message: expect.stringContaining('图片附件未能转换为 Anthropic 支持的图片数据'), requestNotDispatched: true });
    expect(called).toBe(false);
  });

  it('shows the member generation limit instead of a generic permission error', async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({
      error: '今日 AI 生成次数已达当前会员上限',
      code: 'VIP_LIMIT_EXCEEDED',
      detail: { limit: 3, current: 3 },
    }), { status: 403, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;

    await expect(generateImage(
      { provider: 'official-nanobanana', apiKey: '', baseUrl: '/api/ai', model: 'gemini-3-pro-image-preview' },
      { prompt: '一盏台灯' },
    )).rejects.toThrow('今日 AI 生成次数已达当前会员上限');
  });

  it('shows sanitized image provider diagnostics when the upstream rejects access', async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({
      error: '图片供应商认证或权限校验失败，请管理员检查服务配置',
      code: 'AI_IMAGE_UPSTREAM_AUTH_FAILED',
      detail: { upstreamStatus: 403, upstreamCode: 'permission_denied', upstreamMessage: 'Model access is disabled' },
    }), { status: 502, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;

    await expect(generateImage(
      { provider: 'official-ace-nanobanana', apiKey: '', baseUrl: '/api/ai', model: 'nano-banana-pro' },
      { prompt: 'a private prompt' },
    )).rejects.toThrow('供应商反馈：permission_denied：Model access is disabled');
  });

  it.each([
    ['AI_IMAGE_SERVICE_UNCONFIGURED', '图片服务的模型或价格配置不完整'],
    ['AI_IMAGE_UPSTREAM_AUTH_FAILED', '图片供应商认证或权限校验失败'],
    ['AI_IMAGE_UPSTREAM_BALANCE_INSUFFICIENT', '图片供应商账户余额不足'],
    ['AI_IMAGE_UPSTREAM_RATE_LIMITED', '图片供应商请求限流'],
    ['AI_IMAGE_UPSTREAM_TIMEOUT', '图片生成请求超时'],
    ['AI_IMAGE_EMPTY_RESPONSE', '图片供应商未返回图片'],
  ])('shows the safe image failure reason for %s', async (code, message) => {
    globalThis.fetch = (async () => new Response(JSON.stringify({
      code, error: 'secret-token private upstream error', detail: { prompt: 'private prompt' },
    }), { status: 502, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;

    const error = await generateImage(
      { provider: 'official-ace-nanobanana', apiKey: '', baseUrl: '/api/ai', model: 'nano-banana-pro' },
      { prompt: '一盏台灯' },
    ).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(message);
    expect((error as Error).message).not.toMatch(/secret-token|private|Gemini/);
  });

  it('builds Anthropic image content with base64 source', async () => {
    const calls: RequestInit[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(init || {});
      return new Response(JSON.stringify({ content: [{ type: 'text', text: 'ok' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    await generateResponse({ provider: 'anthropic', apiKey: 'k', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-0' }, 'system', [{
      role: 'user',
      content: '看图',
      attachments: [{ url: 'data:image/jpeg;base64,BBB', mimeType: 'image/jpeg' }],
    }]);

    const body = JSON.parse(String(calls[0]?.body || '{}'));
    expect(body.messages[0].content).toEqual([
      { type: 'text', text: '看图' },
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'BBB' } },
    ]);
  });

  it('builds Gemini image parts with inlineData', async () => {
    const calls: RequestInit[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(init || {});
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    await generateResponse({ provider: 'google', apiKey: 'k', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.5-flash' }, 'system', [{
      role: 'user',
      content: '图片里是什么',
      attachments: [{ url: 'data:image/webp;base64,CCC', mimeType: 'image/webp' }],
    }]);

    const body = JSON.parse(String(calls[0]?.body || '{}'));
    expect(body.contents[0].parts).toEqual([
      { text: '图片里是什么' },
      { inlineData: { mimeType: 'image/webp', data: 'CCC' } },
    ]);
  });

  it('rejects inline image data in text content before making a text request', async () => {
    let called = false;
    globalThis.fetch = (async () => {
      called = true;
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    await expect(generateResponse(
      { provider: 'openai', apiKey: 'k', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4.1' },
      'system',
      [{
        role: 'user',
        content: `参考图：data:image/png;base64,${'A'.repeat(2048)}`,
      }],
    )).rejects.toThrow(/inline image data/i);
    expect(called).toBe(false);
  });

  it('rejects oversized text payloads before making a request', async () => {
    let called = false;
    globalThis.fetch = (async () => {
      called = true;
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    await expect(generateResponse(
      { provider: 'openai', apiKey: 'k', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4.1' },
      'system',
      [{ role: 'user', content: 'x'.repeat(128) }],
      undefined,
      { maxInputChars: 32 },
    )).rejects.toThrow(/too large/i);
    expect(called).toBe(false);
  });

  it('adds a lowercase json instruction for json_object requests', async () => {
    const calls: RequestInit[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(init || {});
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    await generateResponse(
      { provider: 'openai', apiKey: 'k', baseUrl: 'https://api.openai.com/v1', model: 'gpt-5.4-mini' },
      '你是结构化规划器。',
      [{ role: 'user', content: '输出对象' }],
      undefined,
      { responseFormat: 'json' },
    );

    const body = JSON.parse(String(calls[0]?.body || '{}'));
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(String(body.messages[0]?.content || '')).toContain('json');
    expect(String(body.messages[1]?.content || '')).toContain('json');
  });

  it('sends DeepSeek V4 thinking disabled directly in official proxy requests', async () => {
    const calls: RequestInit[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(init || {});
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    await generateResponse(
      { provider: 'official-1', apiKey: '', baseUrl: '/api/ai', model: 'deepseek-v4-flash', advancedOptions: { reasoningMode: 'disabled' } },
      'system',
      [{ role: 'user', content: '今晚茶馆聊什么？' }],
    );

    const body = JSON.parse(String(calls[0]?.body || '{}'));
    expect(body.thinking).toEqual({ type: 'disabled' });
    expect(body.modelOptions).toBeUndefined();
  });

  it('sends native JSON format through official DeepSeek proxy without changing historical JSON examples', async () => {
    const calls: RequestInit[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(init || {});
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"messages":[{"content":"看看袖口。"}]}' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    const prior = JSON.stringify({ messages: [{ content: '先别扔。' }] });
    await generateResponse({ provider: 'official-1', apiKey: '', baseUrl: '/api/ai', model: 'deepseek-v4-flash' },
      'Return one JSON object.', [{ role: 'assistant', content: prior }, { role: 'user', content: '阿强: 袖口还能改。' }],
      undefined, { responseFormat: 'json' });
    const body = JSON.parse(String(calls[0]?.body));
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(body.messages.find((item: { role: string }) => item.role === 'assistant').content).toBe(prior);
    expect(body.thinking).toEqual({ type: 'disabled' });
  });

  it('defaults DeepSeek V4 thinking to disabled when advanced options are missing', async () => {
    const calls: RequestInit[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(init || {});
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    await generateResponse(
      { provider: 'official-1', apiKey: '', baseUrl: '/api/ai', model: 'deepseek-v4-flash' },
      'system',
      [{ role: 'user', content: '今晚茶馆聊什么？' }],
    );

    const body = JSON.parse(String(calls[0]?.body || '{}'));
    expect(body.thinking).toEqual({ type: 'disabled' });
    expect(body.modelOptions).toBeUndefined();
  });

  it('sends DeepSeek V4 thinking enabled directly in official proxy requests', async () => {
    const calls: RequestInit[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(init || {});
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    await generateResponse(
      { provider: 'official-1', apiKey: '', baseUrl: '/api/ai', model: 'deepseek-v4-pro', advancedOptions: { reasoningMode: 'enabled' } },
      'system',
      [{ role: 'user', content: '帮我分析一下。' }],
    );

    const body = JSON.parse(String(calls[0]?.body || '{}'));
    expect(body.thinking).toEqual({ type: 'enabled' });
    expect(body.modelOptions).toBeUndefined();
  });

  it('keeps json_object requests valid when the latest user message contains images', async () => {
    const calls: RequestInit[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(init || {});
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    await generateResponse(
      { provider: 'official-gpt', apiKey: '', baseUrl: '/api/ai', model: 'gpt-5.4-mini' },
      '你是结构化规划器。',
      [{
        role: 'user',
        content: '解释这张参考图',
        attachments: [{ url: 'data:image/png;base64,AAA', mimeType: 'image/png' }],
      }],
      undefined,
      { responseFormat: 'json' },
    );

    const body = JSON.parse(String(calls[0]?.body || '{}'));
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(body.messages[1].content).toEqual([
      { type: 'text', text: '解释这张参考图' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } },
      { type: 'text', text: 'Return exactly one valid json object.' },
    ]);
  });
});
