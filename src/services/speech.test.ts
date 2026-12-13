import { describe, expect, it } from 'vitest';
import { describeMicrophoneAccessError, normalizeAudioDataUrl, realtimeSpeechUrl } from './speech';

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
