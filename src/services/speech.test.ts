import { describe, expect, it, vi } from 'vitest';
import { api } from './api';
import { chatVoiceWarmup, describeMicrophoneAccessError, normalizeAudioDataUrl, realtimeSpeechUrl, usesCallSeedVoice, streamCallPcm, streamSpeechTranscription } from './speech';

describe('describeMicrophoneAccessError', () => {
  it.each([
    ['NotAllowedError', '麦克风权限未开启'],
    ['NotFoundError', '浏览器没有找到麦克风'],
    ['NotReadableError', '浏览器无法读取麦克风'],
  ])('explains %s without displaying browser error details', (name, message) => {
    const description = describeMicrophoneAccessError(new DOMException('internal device name', name));
    expect(description).toContain(message);
    expect(description).not.toContain('internal device name');
  });
});

describe('normalizeAudioDataUrl', () => {
  it('removes MediaRecorder MIME parameters before managed STT upload', () => {
    expect(normalizeAudioDataUrl('data:audio/webm;codecs=opus;base64,AAAA')).toBe('data:audio/webm;base64,AAAA');
  });

  it('keeps canonical data URLs unchanged', () => {
    expect(normalizeAudioDataUrl('data:audio/wav;base64,AAAA')).toBe('data:audio/wav;base64,AAAA');
  });

  it('does not rewrite non-data URLs', () => {
    expect(normalizeAudioDataUrl('blob:https://example.test/audio')).toBe('blob:https://example.test/audio');
  });
});

describe('realtimeSpeechUrl', () => {
  it('targets the current origin and carries the selected managed STT profile', () => {
    const url = new URL(realtimeSpeechUrl(
      { provider: 'managed:volcengine', model: 'stt-volcengine' },
      { protocol: 'https:', host: 'app.example.test', token: 'token value' },
    ));
    expect(url.host).toBe('app.example.test');
    expect(url.protocol).toBe('wss:');
    expect(url.searchParams.get('token')).toBe('token value');
    expect(url.searchParams.get('providerCode')).toBe('volcengine');
    expect(url.searchParams.get('modelId')).toBe('stt-volcengine');
  });
});

it('shows MiniMax partial text while the final result is still pending', async () => {
  const encoder = new TextEncoder();
  const stream = new TransformStream<Uint8Array>();
  const writer = stream.writable.getWriter();
  const request = { providerCode: 'minimax', modelId: 'stt-minimax', audioDataUrl: 'data:audio/wav;base64,AAAA' };
  const fetch = vi.spyOn(api, 'fetchWithAuth').mockResolvedValue(new Response(stream.readable));
  try {
    let finalized = false;
    const pending = streamSpeechTranscription(request, (text) => {
      expect(finalized).toBe(false);
      expect(text).toBe('你好');
      void writer.write(encoder.encode('data: {"type":"final","text":"你好呀"}\n\n')).then(() => writer.close());
    }, new AbortController().signal).then((result) => { finalized = true; return result; });
    await writer.write(encoder.encode('data: {"type":"transcript","text":"你好"}\n\n'));
    await expect(pending).resolves.toEqual({ text: '你好呀' });
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ ...request, stream: true });
  } finally {
    fetch.mockRestore();
  }
});

it('requests TLS preparation only for managed Seed call playback', () => {
  const environment = { protocol: 'https:', host: 'app.example.test', token: '' };
  const stt = { provider: 'managed:volcengine', model: 'stt-volcengine' };
  expect(new URL(realtimeSpeechUrl(stt, environment)).searchParams.has('callTts')).toBe(false);
  expect(new URL(realtimeSpeechUrl(stt, environment, true)).searchParams.get('callTts')).toBe('seed3');
  expect(usesCallSeedVoice(undefined)).toBe(false);
  expect(usesCallSeedVoice({ provider: 'official', model: 'tts-volcengine:seed3' } as import('../types/settings').AIModelProfile)).toBe(true);
  expect(usesCallSeedVoice({ provider: 'official', model: 'tts-minimax' } as import('../types/settings').AIModelProfile)).toBe(false);
});

describe('call PCM negotiation', () => {
  it('keeps the provider transcript separate from PCM and subtitles', async () => {
    const inspect = vi.fn();
    const receive = vi.fn();
    const fetch = vi.spyOn(api, 'fetchWithAuth').mockResolvedValueOnce(new Response(
      'data: {"type":"pcm","data":"AAE="}\n\ndata: {"type":"final","synthesisText":"嗯，[laughs]真的？"}\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } }));
    try {
      await streamCallPcm({ text: '嗯，真的？', inspectSpeech: true }, new AbortController().signal, receive, inspect);
      expect(inspect).toHaveBeenCalledWith('嗯，[laughs]真的？');
      expect(receive).toHaveBeenCalledWith(new Uint8Array([0, 1]));
    } finally { fetch.mockRestore(); }
  });
  const audioDataUrl = 'data:audio/wav;base64,AAAA';
  it('uses complete audio directly and skips streaming on subsequent requests', async () => {
    const fetch = vi.spyOn(api, 'fetchWithAuth').mockResolvedValueOnce(Response.json({ audioDataUrl }));
    const plain = vi.spyOn(api, 'synthesizeSpeech').mockResolvedValue({ provider: 'test', mimeType: 'audio/wav', audioDataUrl });
    const request = { modelId: 'complete', text: '好呀' };
    try {
      const run = () => streamCallPcm(request, new AbortController().signal, vi.fn());
      expect(await run()).toBe(audioDataUrl);
      expect(plain).not.toHaveBeenCalled();
      expect(await run()).toBe(audioDataUrl);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(plain).toHaveBeenCalledTimes(1);
    } finally { vi.restoreAllMocks(); }
  });
  it('falls back only before audio, never after an interrupted PCM stream', async () => {
    vi.spyOn(api, 'fetchWithAuth').mockResolvedValueOnce(Response.json({ code: 'stream_not_supported' }, { status: 422 }))
      .mockResolvedValueOnce(new Response('data: {"type":"pcm","data":"AAAA"}\n\n'));
    const plain = vi.spyOn(api, 'synthesizeSpeech').mockResolvedValue({ provider: 'test', mimeType: 'audio/wav', audioDataUrl });
    const receive = vi.fn();
    const run = (modelId: string) => streamCallPcm({ modelId, text: '好' }, new AbortController().signal, receive);
    try {
      expect(await run('rejected')).toBe(audioDataUrl);
      await expect(run('partial')).rejects.toThrow('未完整返回');
      expect(receive).toHaveBeenCalledOnce();
      expect(plain).toHaveBeenCalledOnce();
    } finally { vi.restoreAllMocks(); }
  });
});

it('accepts final-only transcription and cancels before retrying a rejected stream', async () => {
  const controller = new AbortController();
  const request = { modelId: 'final-only', audioDataUrl: 'data:audio/wav;base64,AAAA' };
  const plain = vi.spyOn(api, 'transcribeSpeech');
  vi.spyOn(api, 'fetchWithAuth').mockResolvedValueOnce(Response.json({ text: '你好' }))
    .mockImplementationOnce(async () => {
      controller.abort();
      return Response.json({ code: 'stream_not_supported' }, { status: 400 });
    });
  try {
    expect(await streamSpeechTranscription(request, vi.fn(), controller.signal)).toEqual({ text: '你好' });
    await expect(streamSpeechTranscription({ ...request, modelId: 'reject' }, vi.fn(), controller.signal))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(plain).not.toHaveBeenCalled();
  } finally { vi.restoreAllMocks(); }
});

describe('chat speech during cloud save', () => {
  const data = { chatId: 'test-chat', messageId: 'test-message', attachmentId: 'test-audio', text: '我在' };
  const audioDataUrl = 'data:audio/mpeg;base64,AAAA';
  const preview = 'data: ' + JSON.stringify({ type: 'audio', audioDataUrl, synthesisText: '我在' }) + '\n\n';
  const asset = { id: 'asset', url: '/uploads/media/test/clip', sizeBytes: 3 };
  it.each(['saved', 'save_failed', 'interrupted', 'legacy'])('handles %s without a second synthesis', async mode => {
    const end = mode === 'interrupted' ? '' : 'data: ' + JSON.stringify({ type: mode, asset }) + '\n\n';
    const response = mode === 'legacy' ? Response.json({ audioDataUrl, asset })
      : new Response(preview + end, { headers: { 'Content-Type': 'text/event-stream' } });
    const fetch = vi.spyOn(api, 'fetchWithAuth').mockResolvedValueOnce(response);
    const onAudio = vi.fn();
    try {
      const job = api.synthesizeSpeech(data, { onAudio });
      if (mode === 'saved' || mode === 'legacy') await expect(job).resolves.toMatchObject({ audioDataUrl, asset });
      else await expect(job).rejects.toThrow(/云端保存失败|未收到语音保存确认/);
      expect(fetch).toHaveBeenCalledOnce();
      if (mode !== 'legacy') expect(onAudio).toHaveBeenCalledWith(audioDataUrl);
      else expect(onAudio).not.toHaveBeenCalled();
    } finally { fetch.mockRestore(); }
  });
});

it('preconnects once for structured voice delivery, never for text or quoted protocol', () => {
  const preconnect = vi.spyOn(api, 'preconnectSeedSpeech').mockResolvedValue({ ok: true });
  const warm = chatVoiceWarmup();
  warm(JSON.stringify({ messages: [{ content: '{"sendAs":"voice"}', sendAs: 'text' }] }));
  warm('{"messages":[{"content":"我在","sendAs":"requested_voice"');
  expect(preconnect).not.toHaveBeenCalled();
  warm('{"messages":[{"content":"我在","sendAs":"requested_voice",');
  warm('{"messages":[{"content":"我在","sendAs":"requested_voice","tone":"轻声"}]}');
  expect(preconnect.mock.calls).toEqual([[]]);
  chatVoiceWarmup()('{"messages":[{"content":"好","sendAs": "voice"}]}');
  expect(preconnect).toHaveBeenCalledTimes(2);
  preconnect.mockRestore();
});

describe('progressive chat voice', () => {
  it.each(['ok', 'truncated', 'failed'] as const)('plays the prefix and validates completion (%s)', async mode => {
    const source = new TransformStream<Uint8Array, Uint8Array>();
    const writer = source.writable.getWriter();
    const event = (value: object) => writer.write(new TextEncoder().encode('data: ' + JSON.stringify(value) + '\n\n'));
    const { readChatSpeech } = await import('./speech');
    const chunk = vi.fn();
    const audio = vi.fn();
    const result = readChatSpeech(new Response(source.readable), audio, chunk);
    const check = mode === 'ok'
      ? expect(result).resolves.toMatchObject({ audioDataUrl: 'data:audio/mpeg;base64,AQIDBA==', synthesisText: '慢慢说' })
      : expect(result).rejects.toThrow(/中断|不完整/);
    await event({ type: 'mp3', data: 'AQ==' });
    await vi.waitFor(() => expect(chunk).toHaveBeenCalledWith(new Uint8Array([1])));
    expect(audio).not.toHaveBeenCalled();
    if (mode === 'ok') await event({ type: 'mp3', data: 'AgME' });
    await event(mode === 'failed' ? { type: 'synthesis_failed' }
      : { type: 'audio', sentBytes: 4, mimeType: 'audio/mpeg', synthesisText: '慢慢说' });
    if (mode === 'ok') {
      await event({ type: 'saved', asset: { id: 'x', url: '/uploads/media/test/voice', sizeBytes: 4 } });
      await writer.close();
    }
    await check;
    expect(audio).toHaveBeenCalledTimes(mode === 'ok' ? 1 : 0);
  });
});
