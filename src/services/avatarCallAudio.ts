import { beginSynthesis, markTiming } from './callTiming';
import { captureSpeechText } from './callSpeechDebug';
import { modelVoiceName } from './modelVoice';
import { characterVoiceStyle } from './characterVoiceStyle';
import type { AICharacter } from '../types/character';
import type { AIModelProfile } from '../types/settings';
import { synthesizeSpeechWithAdapter } from './aiGenerationAdapter';
import { usesCallSeedVoice, streamCallPcm, synthesizeSpeech, usesManagedSpeechProfile } from './speech';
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

// Apply the character's delivery once to the decoded clip, including on replay.
export function applyAvatarVoiceGain(mono: Float32Array, gain: number) {
  if (gain === 1) return;
  let appliedGain = gain;
  if (gain > 1) {
    const peak = mono.reduce((highest, sample) => Math.max(highest, Math.abs(sample)), 0);
    if (peak) appliedGain = Math.min(gain, 1 / peak);
  }
  for (let index = 0; index < mono.length; index++) mono[index] *= appliedGain;
}

export function encodeAvatarPcm(mono: Float32Array) {
  const bytes = new Uint8Array(mono.length * 2);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < mono.length; index++) {
    const value = Math.max(-1, Math.min(1, mono[index]));
    view.setInt16(index * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true);
  }
  const base64 = [];
  for (let offset = 0; offset < bytes.length; offset += 24_576) {
    base64.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + 24_576))));
  }
  return base64.join('');
}

export function playAvatarCallAudio(context: AudioContext, output: AudioNode, buffer: AudioBuffer, signal: AbortSignal, when = 0) {
  signal.throwIfAborted();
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
    source.start(when);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function decodeMonoPcm(source: ArrayBuffer, mimeType: string, context: OfflineAudioContext) {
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

export async function synthesizeAvatarAudio(
  profile: AIModelProfile, character: AICharacter, text: string, language: string, signal: AbortSignal,
  expression: Pick<AvatarCallPerformance, 'voiceStyle' | 'voiceDelivery'> & { speechTrace?: string; continuation?: boolean },
) {
  if (!expression.continuation) beginSynthesis(expression.speechTrace);
  const { options, request } = callSpeechRequest(profile, character, text, language, expression);
  let source: ArrayBuffer;
  let mimeType: string | undefined;
  if (usesManagedSpeechProfile(profile)) {
    const audio = await synthesizeSpeech(expression.speechTrace ? { ...request, inspectSpeech: true } : request, { signal });
    captureSpeechText(expression.speechTrace, audio.synthesisText);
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
  const buffer = await decodeCallAudio(source, profile, signal, expression, mimeType);
  if (!signal.aborted) markTiming(expression.speechTrace, 'ready');
  return buffer;
}

async function decodeCallAudio(source: ArrayBuffer, profile: AIModelProfile, signal: AbortSignal,
  expression: Pick<AvatarCallPerformance, 'voiceStyle' | 'voiceDelivery'>, mimeType?: string) {
  signal.throwIfAborted();
  const decoder = new OfflineAudioContext(1, 1, 24_000);
  const decoded = profile.provider === 'google' && mimeType && /^audio\/l16(?:;|$)/i.test(mimeType)
    ? decodeMonoPcm(source, mimeType, decoder)
    : await decoder.decodeAudioData(source);
  signal.throwIfAborted();
  if (decoded.duration > 60) throw new Error('这轮语音超过 60 秒，请缩短回复后重试');
  let buffer = decoded;
  if (decoded.numberOfChannels !== 1 || decoded.sampleRate !== 24_000) {
    const context = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * 24_000)), 24_000);
    const node = context.createBufferSource();
    node.buffer = decoded;
    node.connect(context.destination);
    node.start();
    buffer = await context.startRendering();
    signal.throwIfAborted();
  }
  applyAvatarVoiceGain(buffer.getChannelData(0), avatarCallVoiceGain(expression.voiceDelivery));
  return buffer;
}

function callSpeechRequest(profile: AIModelProfile, character: AICharacter, text: string, language: string,
  expression: Pick<AvatarCallPerformance, 'voiceStyle' | 'voiceDelivery'>) {
  const voice = character.voiceConfig;
  const { style, voiceTraits } = characterVoiceStyle(voice);
  const options = {
    language,
    voice: modelVoiceName(voice, profile) || undefined,
    voiceTraits,
    style: [style, expression.voiceStyle].filter(Boolean).join('；') || undefined,
    speed: avatarCallSpeechSpeed(profile.model.endsWith(':seed3') ? undefined : voice?.rate, expression.voiceDelivery?.pace),
  };
  return { options, request: {
    ...options, text, modelId: profile.model,
    providerCode: profile.provider.startsWith('managed:') ? profile.provider.slice('managed:'.length) : undefined,
    emotion: voice?.emotion || undefined,
  } };
}

// Missing the speculative prefix must not force a streaming voice to wait
// for a complete clip. Keep non-streaming engines on their single-request path.
export function prepareFinalCallStream(mode: 'voice' | 'video', ...args: Parameters<typeof synthesizeAvatarAudio>) {
  return usesCallSeedVoice(args[0]) ? prepareCallAudio(mode, ...args) : undefined;
}

// Keep the whole line in one Seed request. Web Audio can queue small blocks
// directly, while each video continuation costs a separate HTTP round trip.
export function prepareCallAudio(mode: 'voice' | 'video', ...args: Parameters<typeof synthesizeAvatarAudio>) {
  let requestVideoBlock: (() => void) | undefined;
  let consumed = 0;
  const [profile, character, text, language, signal, expression] = args;
  const seed = usesCallSeedVoice(profile);
  const parts: AudioBuffer[] = [];
  let samples = 0;
  const stream = new ReadableStream<AudioBuffer>({
    async start(controller) {
      const push = (buffer: AudioBuffer) => {
        signal.throwIfAborted();
        samples += buffer.length;
        if (samples > 60 * 24000) throw new Error('这轮语音超过 60 秒，请缩短回复后重试');
        if (!parts.length) markTiming(expression.speechTrace, 'ready');
        parts.push(buffer);
        controller.enqueue(buffer);
      };
      if (seed) {
        beginSynthesis(expression.speechTrace);
        const { request } = callSpeechRequest(profile, character, text, language, expression);
        const decoder = new OfflineAudioContext(1, 1, 24000);
        let pending: Uint8Array[] = [];
        let bytes = 0;
        const flush = () => {
          if (!bytes) return;
          const data = new Uint8Array(bytes);
          let offset = 0;
          for (const chunk of pending) { data.set(chunk, offset); offset += chunk.length; }
          const block = decodeMonoPcm(data.buffer, 'audio/pcm', decoder);
          applyAvatarVoiceGain(block.getChannelData(0), avatarCallVoiceGain(expression.voiceDelivery));
          push(block);
          bytes = 0;
          pending = [];
        };
        // While Vidu is sending a block, batch whatever arrives. As soon as
        // the sender is free, don't wait for a full batch if a packet is ready.
        let waiting = false;
        const emitReady = () => {
          const targetMs = !parts.length ? 350 : mode === 'voice' ? 80 : waiting ? 350 : 3000;
          if (bytes < targetMs * 48) return; // 24 kHz, mono, 16-bit PCM
          waiting = false;
          flush();
        };
        if (mode === 'video') requestVideoBlock = () => {
          waiting = true;
          emitReady();
        };
        try {
          const complete = await streamCallPcm(expression.speechTrace ? { ...request, inspectSpeech: true } : request, signal, chunk => {
            pending.push(chunk);
            bytes += chunk.length;
            emitReady();
          }, text => captureSpeechText(expression.speechTrace, text), expression.speechTrace);
          if (complete) {
            const source = await (await fetch(complete, { signal })).arrayBuffer();
            push(await decodeCallAudio(source, profile, signal, expression));
          } else flush();
        } finally {
          requestVideoBlock = undefined;
        }
      } else {
        // Preserve exact inline cues and avoid splitting short conversational turns.
        const split = text.length > 28 && !/[；;]/.test(expression.voiceStyle ?? '')
          ? /^.{6,40}?[。！？!?](?=.{8})/u.exec(text)?.[0] : undefined;
        push(await synthesizeAvatarAudio(...argsFor(split || text)));
        if (split) push(await synthesizeAvatarAudio(...argsFor(text.slice(split.length), true)));
      }
      if (!parts.length) throw new Error('没有收到通话语音');
      controller.close();
    },
  });
  function argsFor(line: string, continuation = false): typeof args {
    return [profile, character, line, language, signal, continuation ? { ...expression, continuation } : expression];
  }
  const reader = stream.getReader();
  return {
    async first() {
      const result = await reader.read();
      if (result.done) throw new Error('没有收到通话语音');
      consumed++;
      return result.value;
    },
    async *remaining() {
      for (;;) {
        signal.throwIfAborted();
        if (consumed === parts.length) requestVideoBlock?.();
        const result = await reader.read();
        signal.throwIfAborted();
        if (result.done) return;
        consumed++;
        yield result.value;
      }
    },
    complete() {
      if (parts.length === 1) return parts[0];
      const joined = new AudioBuffer({ length: samples, numberOfChannels: 1, sampleRate: 24000 });
      let offset = 0;
      for (const part of parts) {
        joined.getChannelData(0).set(part.getChannelData(0), offset);
        offset += part.length;
      }
      return joined;
    },
  };
}
