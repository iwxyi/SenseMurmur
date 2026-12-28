import { modelVoiceName } from './modelVoice';
import { characterVoiceStyle } from './characterVoiceStyle';
import type { AICharacter } from '../types/character';
import type { AIModelProfile } from '../types/settings';
import { synthesizeSpeechWithAdapter } from './aiGenerationAdapter';
import { synthesizeSpeech, usesManagedSpeechProfile } from './speech';
import { avatarCallVoiceGain, type AvatarCallPerformance } from './avatarCall';

export function avatarCallSpeechSpeed(rate?: string, pace?: NonNullable<AvatarCallPerformance['voiceDelivery']>['pace']) {
  const value = rate?.trim() || '';
  const signedPercent = /^[+-]\d+(?:\.\d+)?%$/.test(value);
  const percent = /^\d+(?:\.\d+)?%$/.test(value);
  const ratio = /^\d+(?:\.\d+)?$/.test(value);
  const input = Number.parseFloat(value);
  const base = signedPercent ? 1 + input / 100 : percent ? input / 100 : ratio ? input : undefined;
  const configuredSpeed = base !== undefined && Number.isFinite(base) && base > 0 ? base : undefined;
  if (!configuredSpeed && (!pace || pace === 'normal')) return undefined;
  const multiplier = pace === 'slow' ? 0.85 : pace === 'fast' ? 1.15 : 1;
  return Math.max(0.65, Math.min(1.45, (configuredSpeed ?? 1) * multiplier));
}

export function encodeAvatarPcm(mono: Float32Array, gain: number) {
  let appliedGain = gain;
  if (gain > 1) {
    const peak = mono.reduce((highest, sample) => Math.max(highest, Math.abs(sample)), 0);
    if (peak) appliedGain = Math.min(gain, 1 / peak);
  }
  const bytes = new Uint8Array(mono.length * 2);
  const view = new DataView(bytes.buffer);
  mono.forEach((sample, index) => {
    const value = Math.max(-1, Math.min(1, sample * appliedGain));
    view.setInt16(index * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true);
  });
  const base64 = [];
  for (let offset = 0; offset < bytes.length; offset += 24_576) {
    base64.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + 24_576))));
  }
  return base64.join('');
}

export function playAvatarCallPcm(context: AudioContext, output: AudioNode, pcm: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const bytes = atob(pcm);
  const buffer = context.createBuffer(1, bytes.length / 2, 24_000);
  const samples = buffer.getChannelData(0);
  for (let index = 0; index < samples.length; index++) {
    const value = bytes.charCodeAt(index * 2) | (bytes.charCodeAt(index * 2 + 1) << 8);
    samples[index] = (value << 16 >> 16) / 32768;
  }
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.connect(output);
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      source.stop();
      reject(signal.reason);
    };
    source.onended = () => {
      signal.removeEventListener('abort', onAbort);
      source.disconnect();
      resolve();
    };
    source.start();
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function decodeGeminiPcm(source: ArrayBuffer, mimeType: string, context: OfflineAudioContext) {
  const parameters = new Map(mimeType.toLowerCase().split(';').slice(1)
    .map((parameter) => parameter.trim().split('=', 2) as [string, string]));
  const rate = Number(parameters.get('rate') ?? 24_000);
  const samples = source.byteLength / 2;
  if (!Number.isInteger(rate) || rate < 8_000 || rate > 96_000 ||
    Number(parameters.get('channels') ?? 1) !== 1 || !samples || !Number.isInteger(samples)) {
    throw new Error('语音平台返回的原始音频格式无效');
  }
  if (samples / rate > 60) throw new Error('这轮语音超过 60 秒，请缩短回复后重试');
  const buffer = context.createBuffer(1, samples, rate);
  const mono = buffer.getChannelData(0);
  const view = new DataView(source);
  for (let index = 0; index < samples; index++) {
    const value = view.getInt16(index * 2, true);
    mono[index] = value / (value < 0 ? 32768 : 32767);
  }
  return buffer;
}

export async function synthesizeAvatarPcm(
  profile: AIModelProfile, character: AICharacter, text: string, language: string, signal: AbortSignal,
  expression: Pick<AvatarCallPerformance, 'voiceStyle' | 'voiceDelivery'>,
) {
  const voice = character.voiceConfig;
  const options = {
    language,
    voice: modelVoiceName(voice, profile) || undefined,
    style: [characterVoiceStyle(voice), expression.voiceStyle].filter(Boolean).join('；') || undefined,
    speed: avatarCallSpeechSpeed(profile.model.endsWith(':seed3') ? undefined : voice?.rate, expression.voiceDelivery?.pace),
  };
  let source: ArrayBuffer;
  let mimeType: string | undefined;
  if (usesManagedSpeechProfile(profile)) {
    const audio = await synthesizeSpeech({
      ...options, text, modelId: profile.model,
      providerCode: profile.provider.startsWith('managed:') ? profile.provider.slice('managed:'.length) : undefined,
      emotion: voice?.emotion || undefined,
    }, { signal });
    source = await (await fetch(audio.audioDataUrl, { signal })).arrayBuffer();
  } else {
    const audio = await synthesizeSpeechWithAdapter({ ...options, profile, input: text, format: 'wav', intent: 'chat-audio', signal });
    try {
      source = await audio.blob.arrayBuffer();
      mimeType = audio.mimeType;
    } finally {
      URL.revokeObjectURL(audio.objectUrl);
    }
  }
  signal.throwIfAborted();
  const decoder = new OfflineAudioContext(1, 1, 24_000);
  const decoded = profile.provider === 'google' && mimeType && /^audio\/l16(?:;|$)/i.test(mimeType)
    ? decodeGeminiPcm(source, mimeType, decoder)
    : await decoder.decodeAudioData(source);
  signal.throwIfAborted();
  if (decoded.duration > 60) throw new Error('这轮语音超过 60 秒，请缩短回复后重试');
  const gain = avatarCallVoiceGain(expression.voiceDelivery);
  if (decoded.numberOfChannels === 1 && decoded.sampleRate === 24_000) {
    return encodeAvatarPcm(decoded.getChannelData(0), gain);
  }
  const context = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * 24_000)), 24_000);
  const node = context.createBufferSource();
  node.buffer = decoded;
  node.connect(context.destination);
  node.start();
  const mono = (await context.startRendering()).getChannelData(0);
  signal.throwIfAborted();
  return encodeAvatarPcm(mono, gain);
}
