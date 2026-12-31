import { describe, expect, it, vi } from 'vitest';
import { api } from './api';
import { describeMicrophoneAccessError, normalizeAudioDataUrl, realtimeSpeechUrl, usesCallSeedVoice, streamSpeechTranscription } from './speech';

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
