import { useCallback, useEffect, useRef, useState } from 'react';
import { transcribeAudioWithAdapter } from '../services/aiGenerationAdapter';
import { ApiError, api } from '../services/api';
import { normalizeAudioDataUrl, realtimeSpeechUrl, transcribeSpeech, usesManagedSpeechProfile } from '../services/speech';
import type { AIModelProfile } from '../types/settings';

type SpeechInputOptions = {
  profile?: AIModelProfile;
  disabled?: boolean;
  autoStop?: boolean;
  language?: string;
  getBaseText: () => string;
  onTranscript: (text: string) => void;
  onFinalized?: (text: string) => void;
  onError: (message: string) => void;
  onStartError?: () => void;
  onLevel?: (level: number) => void;
  takePreparedStream?: () => MediaStream | null;
};

function microphoneError() {
  if (window.location.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)) return '语音输入需要 HTTPS 页面，请使用安全连接打开';
  if (!window.isSecureContext) return '语音输入需要 HTTPS 或 localhost 页面';
  return '当前浏览器不支持麦克风输入，请检查浏览器权限或更换浏览器';
}

function encodeWav(chunks: Float32Array[], sourceRate: number) {
  const sourceLength = chunks.reduce((total, chunk) => total + chunk.length, 0);
  const source = new Float32Array(sourceLength);
  let offset = 0;
  chunks.forEach((chunk) => { source.set(chunk, offset); offset += chunk.length; });
  const sampleRate = 16_000;
  const samples = new Float32Array(Math.max(1, Math.round(source.length * sampleRate / sourceRate)));
  samples.forEach((_sample, index) => {
    const position = index * sourceRate / sampleRate;
    const left = Math.floor(position);
    const right = Math.min(left + 1, source.length - 1);
    samples[index] = (source[left] || 0) * (1 - (position - left)) + (source[right] || 0) * (position - left);
  });
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const write = (at: number, value: string) => Array.from(value).forEach((char, index) => view.setUint8(at + index, char.charCodeAt(0)));
  write(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); write(8, 'WAVE'); write(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); write(36, 'data'); view.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, index) => view.setInt16(44 + index * 2, Math.max(-1, Math.min(1, sample)) * (sample < 0 ? 0x8000 : 0x7fff), true));
  return new Blob([buffer], { type: 'audio/wav' });
}

function dataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result || '')); reader.onerror = () => reject(reader.error || new Error('读取录音失败')); reader.readAsDataURL(blob); });
}

interface RealtimeSession {
  socket: WebSocket;
  ready: boolean;
  failed: boolean;
  final: boolean;
  transcript: string;
  pending: ArrayBuffer[];
  failureReason: string;
  failureReported: boolean;
  readyTimer?: number;
  finishTimer?: number;
  onUpdate?: () => void;
}

export function useSpeechInput({ profile, disabled, autoStop = false, language = 'zh', getBaseText, onTranscript, onFinalized, onError, onStartError, onLevel, takePreparedStream }: SpeechInputOptions) {
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const recordingEpoch = useRef(0);
  const startingRef = useRef(false);
  const recorderRef = useRef<{ context: AudioContext; source: MediaStreamAudioSourceNode; processor: ScriptProcessorNode; muted: GainNode; stream: MediaStream; chunks: Float32Array[] } | null>(null);
  const realtimeRef = useRef<RealtimeSession | null>(null);
  const stopRecordingRef = useRef<() => void>(() => undefined);
  const baseTextRef = useRef('');
  const optionsRef = useRef({ getBaseText, onTranscript, onFinalized, onError, onStartError, onLevel, takePreparedStream });
  optionsRef.current = { getBaseText, onTranscript, onFinalized, onError, onStartError, onLevel, takePreparedStream };
  const present = useCallback((speech: string) => {
    const text = speech.trim();
    const base = baseTextRef.current.trim();
    return base && text ? `${base} ${text}` : base || text;
  }, []);
  const cleanup = useCallback(() => {
    const recorder = recorderRef.current; recorderRef.current = null;
    if (recorder) { recorder.processor.disconnect(); recorder.source.disconnect(); recorder.muted.disconnect(); recorder.stream.getTracks().forEach((track) => track.stop()); void recorder.context.close(); }
    const realtime = realtimeRef.current; realtimeRef.current = null;
    window.clearTimeout(realtime?.readyTimer);
    window.clearTimeout(realtime?.finishTimer);
    realtime?.socket.close();
  }, []);
  const startRecording = useCallback(async () => {
    if (isRecording || startingRef.current || disabled || isTranscribing) return;
    if (!profile) { optionsRef.current.onError('请先在模型页面配置语音（STT）模型'); return; }
    if (!navigator.mediaDevices?.getUserMedia) { optionsRef.current.onError(microphoneError()); optionsRef.current.onStartError?.(); return; }
    startingRef.current = true;
    const epoch = ++recordingEpoch.current;
    let acquiredStream: MediaStream | undefined;
    try {
      // WebSocket cannot reuse the HTTP client's Authorization header. Verify the
      // browser's current login state before opening the microphone, so a rejected
      // realtime handshake never degrades into a misleading post-recording error.
      await api.getMe();
      if (epoch !== recordingEpoch.current) return;
      const stream = optionsRef.current.takePreparedStream?.() || await navigator.mediaDevices.getUserMedia({ audio: true });
      acquiredStream = stream;
      if (epoch !== recordingEpoch.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      stream.getAudioTracks().forEach((track) => { track.enabled = true; });
      if (!window.AudioContext) throw new Error('当前浏览器不支持 WAV 语音输入，请使用新版 Chrome、Edge 或 Safari');
      baseTextRef.current = optionsRef.current.getBaseText();
      const context = new AudioContext(); const source = context.createMediaStreamSource(stream); const processor = context.createScriptProcessor(4096, 1, 1); const muted = context.createGain(); muted.gain.value = 0;
      const connectRealtime = () => {
        if (!usesManagedSpeechProfile(profile)) {
          optionsRef.current.onError('当前 STT 配置不支持服务端实时转写，将在录音结束后进行整段转写。');
          return null;
        }
        const socket = new WebSocket(realtimeSpeechUrl(profile));
        const next: RealtimeSession = { socket, ready: false, failed: false, final: false, transcript: '', pending: [], failureReason: '', failureReported: false };
        const fail = (reason: string) => {
          next.failed = true;
          next.failureReason = reason;
          window.clearTimeout(next.readyTimer);
          next.pending = [];
          if (next.failureReported) return;
          next.failureReported = true;
          optionsRef.current.onError(`实时语音输入失败，已切换为录音结束后转写。原因：${reason}`);
          next.onUpdate?.();
        };
        next.readyTimer = window.setTimeout(() => {
          if (!next.ready) fail('实时服务在 10 秒内未完成初始化');
        }, 10_000);
        socket.onmessage = (event) => {
          if (realtimeRef.current !== next || next.failed) return;
          try {
            const message = JSON.parse(String(event.data || '')) as { type?: string; text?: string; error?: string; final?: boolean };
            if (message.type === 'ready') {
              next.ready = true;
              window.clearTimeout(next.readyTimer);
              next.pending.forEach((chunk) => socket.send(chunk));
              next.pending = [];
            }
            if (message.type === 'transcript' && typeof message.text === 'string') {
              if (message.text.trim()) next.transcript = message.text;
              next.final = message.final === true;
              if (next.transcript) optionsRef.current.onTranscript(present(next.transcript));
            }
            if (message.type === 'error') {
              fail(message.error || '服务端拒绝实时转写');
              return;
            }
          } catch (error) {
            fail(error instanceof Error ? `服务端消息无法解析：${error.message}` : '服务端消息无法解析');
            return;
          }
          next.onUpdate?.();
        };
        socket.onerror = () => {
          if (realtimeRef.current === next) fail('无法连接实时语音服务');
        };
        socket.onclose = (event) => {
          if (epoch !== recordingEpoch.current || next.final || realtimeRef.current !== next) return;
          const detail = event.reason.trim() || next.failureReason || `连接被关闭（code=${event.code || 1006}）`;
          fail(detail);
        };
        return next;
      };
      let realtimeStarted = !autoStop;
      let session = autoStop ? null : connectRealtime();
      realtimeRef.current = session;
      const chunks: Float32Array[] = [];
      let voicedMs = 0;
      let silenceMs = 0;
      let utteranceMs = 0;
      const sendPcm = (target: RealtimeSession, chunk: Float32Array) => {
        if (target.failed || target.socket.readyState > WebSocket.OPEN) return;
        const ratio = context.sampleRate / 16_000;
        const pcm = new Int16Array(Math.max(1, Math.round(chunk.length / ratio)));
        pcm.forEach((_item, index) => {
          const sample = chunk[Math.min(chunk.length - 1, Math.floor(index * ratio))] || 0;
          pcm[index] = Math.max(-1, Math.min(1, sample)) * (sample < 0 ? 0x8000 : 0x7fff);
        });
        if (target.ready && target.socket.readyState === WebSocket.OPEN) target.socket.send(pcm.buffer);
        else target.pending.push(pcm.buffer);
      };
      processor.onaudioprocess = (event) => {
        const chunk = new Float32Array(event.inputBuffer.getChannelData(0));
        chunks.push(chunk);
        if (session) sendPcm(session, chunk);
        if (!autoStop && !optionsRef.current.onLevel) return;
        const rms = Math.sqrt(chunk.reduce((sum, sample) => sum + sample * sample, 0) / chunk.length);
        optionsRef.current.onLevel?.(rms);
        if (!autoStop) return;
        const durationMs = chunk.length / context.sampleRate * 1_000;
        if (rms >= 0.012) {
          voicedMs += durationMs;
          silenceMs = 0;
        } else {
          silenceMs += durationMs;
        }
        if (voicedMs < 160) {
          if (silenceMs >= 300) voicedMs = 0;
          if (!realtimeStarted && chunks.length > 6) chunks.shift();
          return;
        }
        if (!realtimeStarted) {
          realtimeStarted = true;
          session = connectRealtime();
          realtimeRef.current = session;
          if (session) for (const buffered of chunks) sendPcm(session, buffered);
        }
        utteranceMs += durationMs;
        if (silenceMs >= 1_000 || utteranceMs >= 30_000) stopRecordingRef.current();
      };
      source.connect(processor); processor.connect(muted); muted.connect(context.destination); recorderRef.current = { context, source, processor, muted, stream, chunks }; setIsRecording(true);
    } catch (error) {
      acquiredStream?.getTracks().forEach((track) => track.stop());
      if (epoch !== recordingEpoch.current) return;
      cleanup();
      if (error instanceof ApiError && error.status === 401) optionsRef.current.onError('当前登录状态未被服务器接受，请重新登录后再使用语音输入');
      else if (error instanceof DOMException && error.name === 'NotAllowedError') optionsRef.current.onError('麦克风权限未开启。请在浏览器中允许访问后重试，也可以先用键盘输入。');
      else optionsRef.current.onError(error instanceof Error ? error.message : '无法访问麦克风');
      optionsRef.current.onStartError?.();
    } finally { startingRef.current = false; }
  }, [autoStop, cleanup, disabled, isRecording, isTranscribing, present, profile]);
  const stopRecording = useCallback(() => {
    const recorder = recorderRef.current; if (!recorder) return; const realtime = realtimeRef.current; recorderRef.current = null; recorder.processor.disconnect(); recorder.source.disconnect(); recorder.muted.disconnect(); recorder.stream.getTracks().forEach((track) => track.stop()); void recorder.context.close(); setIsRecording(false);
    const epoch = recordingEpoch.current;
    setIsTranscribing(true);
    const closeRealtime = () => {
      realtimeRef.current = null;
      window.clearTimeout(realtime?.readyTimer);
      window.clearTimeout(realtime?.finishTimer);
      realtime?.socket.close();
    };
    const fallback = () => {
      if (epoch !== recordingEpoch.current || !profile) return;
      closeRealtime();
      void (async () => {
        try {
          const wav = encodeWav(recorder.chunks, recorder.context.sampleRate);
          const result = usesManagedSpeechProfile(profile)
            ? await transcribeSpeech({
              providerCode: profile.provider.startsWith('managed:') ? profile.provider.slice('managed:'.length) : undefined,
              modelId: profile.model,
              audioDataUrl: normalizeAudioDataUrl(await dataUrl(wav)),
              fileName: 'voice-input.wav',
              language,
            })
            : await transcribeAudioWithAdapter({ profile, file: wav, fileName: 'voice-input.wav', language, intent: 'audio-transcription' });
          if (epoch !== recordingEpoch.current) return;
          const text = present(result.text);
          if (result.text.trim()) optionsRef.current.onTranscript(text);
          optionsRef.current.onFinalized?.(text);
        } catch (error) {
          if (epoch === recordingEpoch.current) optionsRef.current.onError(`录音结束后的语音转文字也失败了。原因：${error instanceof Error ? error.message : '未知错误'}`);
        } finally {
          if (epoch === recordingEpoch.current) setIsTranscribing(false);
        }
      })();
    };
    if (!realtime || realtime.failed || realtime.socket.readyState > WebSocket.OPEN) { fallback(); return; }
    let stopSent = false;
    realtime.onUpdate = () => {
      if (epoch !== recordingEpoch.current || realtimeRef.current !== realtime) return;
      if (realtime.failed) { fallback(); return; }
      if (realtime.final) {
        closeRealtime();
        setIsTranscribing(false);
        optionsRef.current.onFinalized?.(present(realtime.transcript));
        return;
      }
      if (!realtime.ready || stopSent) return;
      stopSent = true;
      realtime.socket.send(JSON.stringify({ type: 'stop' }));
      realtime.finishTimer = window.setTimeout(() => {
        if (realtimeRef.current !== realtime || epoch !== recordingEpoch.current) return;
        optionsRef.current.onError('未及时收到最终转写，正在用完整录音转写。');
        fallback();
      }, 4_000);
    };
    realtime.onUpdate();
  }, [language, present, profile]);
  stopRecordingRef.current = stopRecording;
  useEffect(() => () => { recordingEpoch.current++; cleanup(); }, [cleanup]);
  const cancelRecording = useCallback(() => {
    recordingEpoch.current++;
    cleanup();
    setIsRecording(false);
    setIsTranscribing(false);
  }, [cleanup]);
  return { isRecording, isTranscribing, startRecording, stopRecording, cancelRecording };
}
