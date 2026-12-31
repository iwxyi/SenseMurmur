import { logDeveloperDiagnostic } from './developerDiagnostics';
import { api } from './api';
import type { APIConfig, AIModelProfile } from '../types/settings';
import { readAuthSnapshot } from './authSnapshot';
import { backendUrl, getBackendOrigin } from './backendUrl';
import { parseSSEStream } from './aiClient';

export function describeMicrophoneAccessError(error: unknown) {
  if (!(error instanceof DOMException)) return;
  switch (error.name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return '麦克风权限未开启。请在浏览器中允许访问，或先用键盘输入。';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return '浏览器没有找到麦克风。请检查系统输入设备，或先用键盘输入。';
    case 'NotReadableError':
    case 'TrackStartError':
      return '浏览器无法读取麦克风。请检查系统输入设备是否可用，或先用键盘输入。';
    case 'SecurityError':
      return '当前页面无法访问麦克风。请在浏览器中直接打开生息的 HTTPS 页面，或先用键盘输入。';
    case 'AbortError':
      return '麦克风启动中断。可以重试麦克风，或先用键盘输入。';
  }
}

function realtimeEnvironment() {
  const target = new URL(getBackendOrigin() || window.location.origin);
  return {
    protocol: target.protocol,
    host: target.host,
    token: readAuthSnapshot().token || '',
  };
}

export function usesManagedSpeechProfile(profile: Pick<APIConfig, 'provider' | 'baseUrl'> & Partial<Pick<AIModelProfile, 'type'>>) {
  const provider = String(profile.provider || '');
  const baseUrl = String(profile.baseUrl || '').replace(/\/+$/, '');
  const model = String((profile as Partial<APIConfig>).model || '').trim().toLowerCase();
  const legacyManagedModel = new Set(['tts-volcengine', 'stt-volcengine', 'speech-tts', 'speech-stt']);
  return provider === 'official'
    || provider.startsWith('managed:')
    || provider.startsWith('official-')
    || legacyManagedModel.has(model)
    || ((profile.type === 'tts' || profile.type === 'stt' || profile.type === 'audio') && (baseUrl === '/api' || baseUrl.endsWith('/api')));
}

/**
 * Keep audio data URLs compatible with managed STT adapters.
 * MediaRecorder commonly reports MIME parameters such as `codecs=opus`,
 * while the server-side adapters expect the canonical `data:<mime>;base64` form.
 */
export function normalizeAudioDataUrl(value: string) {
  const match = String(value || '').match(/^data:([^;,]+)(?:;[^,]*)?;base64,(.+)$/i);
  if (!match) return value;
  return `data:${match[1]};base64,${match[2]}`;
}

export function realtimeSpeechUrl(
  profile: Pick<APIConfig, 'provider' | 'model'>,
  environment = realtimeEnvironment(),
  prepareSeed = false,
) {
  const providerCode = managedSpeechProviderCode(profile.provider);
  const params = new URLSearchParams();
  if (prepareSeed) params.set('callTts', 'seed3');
  if (environment.token) params.set('token', environment.token);
  if (providerCode && providerCode !== 'official') params.set('providerCode', providerCode);
  if (profile.model.trim()) params.set('modelId', profile.model.trim());
  const scheme = environment.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${scheme}//${environment.host}/api/speech/stt/stream?${params.toString()}`;
}

export function managedSpeechProviderCode(provider: string) {
  if (provider.startsWith('managed:')) return provider.slice('managed:'.length);
  if (provider.startsWith('official-')) return provider.slice('official-'.length);
}

export function usesMiniMaxSpeechInput(profile: AIModelProfile) {
  return usesManagedSpeechProfile(profile) && (managedSpeechProviderCode(profile.provider) === 'minimax' || profile.model === 'stt-minimax');
}

export function speechTextFromMessage(content: string) {
  return String(content || '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/```[^\n]*\n?/g, '').replace(/```/g, ''))
    .replace(/<[^>]+>/g, '')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/[*_~`]+/g, '')
    .replace(/\s+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export type SpeechSynthesisRequest = Parameters<typeof api.synthesizeSpeech>[0];
export type SpeechTranscriptionRequest = Parameters<typeof api.transcribeSpeech>[0];

export async function synthesizeSpeech(request: SpeechSynthesisRequest, options: { signal?: AbortSignal } = {}) {
  return api.synthesizeSpeech(request, options);
}

export async function transcribeSpeech(request: SpeechTranscriptionRequest) {
  return api.transcribeSpeech(request);
}

export async function streamSpeechTranscription(request: SpeechTranscriptionRequest, onPartial: (text: string) => void, signal: AbortSignal) {
  const response = await api.fetchWithAuth(backendUrl('/api/speech/stt'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...request, stream: true }),
    signal,
  });
  let text: string | undefined;
  await parseSSEStream(response, (event) => {
    if (event.type === 'transcription_failed') throw new Error(String(event.message || '语音转写失败'));
    if (typeof event.text !== 'string') return;
    if (event.type === 'transcript') onPartial(event.text);
    if (event.type === 'final') text = event.text;
  }, 30_000);
  if (text === undefined) throw new Error('语音转写未返回最终结果');
  return { text };
}

export async function streamCallPcm(request: SpeechSynthesisRequest, signal: AbortSignal, receive: (bytes: Uint8Array) => void) {
  const startedAt = performance.now();
  const response = await api.fetchWithAuth(backendUrl('/api/speech/tts'), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...request, streamPcm: true }), signal,
  });
  let finished = false;
  let first = true;
  await parseSSEStream(response, event => {
    signal.throwIfAborted();
    if (event.type === 'final') finished = true;
    else if (!finished && event.type === 'pcm' && typeof event.data === 'string') {
      if (first) {
        first = false;
        logDeveloperDiagnostic('avatar-call:first-pcm', { elapsedMs: Math.round(performance.now() - startedAt) }, 'debug', 'avatar-call');
      }
      receive(Uint8Array.from(atob(event.data), char => char.charCodeAt(0)));
    } else throw new Error('通话语音合成中断，请重试');
  }, 32_000);
  if (!finished) throw new Error('通话语音未完整返回');
}

export function usesCallSeedVoice(profile?: AIModelProfile | null) {
  return Boolean(profile && usesManagedSpeechProfile(profile) &&
    (profile.model.endsWith(':seed3') || profile.model === 'tts-volcengine'));
}
