import { createCallVoiceDetector, createCallSpeechBandDetector } from '../services/avatarCallInterruption';
import { useCallback, useEffect, useRef, useState } from 'react';
import { transcribeAudioWithAdapter } from '../services/aiGenerationAdapter';
import { ApiError, api } from '../services/api';
import { logDeveloperDiagnostic } from '../services/developerDiagnostics';
import { describeMicrophoneAccessError, managedSpeechProviderCode, normalizeAudioDataUrl, realtimeSpeechUrl, streamSpeechTranscription, transcribeSpeech, usesManagedSpeechProfile, usesMiniMaxSpeechInput } from '../services/speech';
import type { AIModelProfile } from '../types/settings';

type SpeechInputOptions = {
  profile?: AIModelProfile;
  disabled?: boolean;
  autoStop?: boolean;
  prepareSeed?: boolean;
  outputPlaying?: boolean;
  language?: string;
  getBaseText: () => string;
  onTranscript: (text: string) => void;
  onFinalized?: (text: string) => void;
  onError: (message: string) => void;
  onFallbackNotice?: (message: string) => void;
  onStartError?: (message: string) => void;
  onLevel?: (level: number) => void;
  onVoiceLevel?: (level: number) => void;
  onVoiceEmotion?: (emotion: string) => void;
  onVoiceSamples?: (samples: Float32Array, rate: number, end: boolean) => void;
  onUtteranceStart?: () => void;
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

interface SpeechRecorder {
  context: AudioContext;
  source: MediaStreamAudioSourceNode;
  processor: ScriptProcessorNode;
  analyser: AnalyserNode | null;
  muted: GainNode;
  stream: MediaStream;
  chunks: Float32Array[];
  onTrackEnded: () => void;
}

const microphoneEndedNotice = '麦克风已断开。请重新连接设备后开启麦克风，或先用键盘输入。';

export function useSpeechInput({ profile, disabled, autoStop = false, prepareSeed = false, outputPlaying = false, language = 'zh', getBaseText, onTranscript, onFinalized, onError, onFallbackNotice, onStartError, onLevel, onVoiceLevel, onUtteranceStart, onVoiceEmotion, onVoiceSamples, takePreparedStream }: SpeechInputOptions) {
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [isStarting, setIsStarting] = useState(false);
  const [signalMissing, setSignalMissing] = useState(false);
  const signalTimer = useRef<number | undefined>(undefined);
  const recordingEpoch = useRef(0);
  const startingRef = useRef(false);
  const preparedAudioContext = useRef<AudioContext | null>(null);
  const recorderRef = useRef<SpeechRecorder | null>(null);
  const realtimeRef = useRef<RealtimeSession | null>(null);
  const transcriptionRef = useRef<AbortController | null>(null);
  const stopRecordingRef = useRef<() => void>(() => undefined);
  const baseTextRef = useRef('');
  const optionsRef = useRef({ outputPlaying, getBaseText, onTranscript, onFinalized, onError, onFallbackNotice, onStartError, onLevel, onVoiceLevel, onUtteranceStart, onVoiceEmotion, onVoiceSamples, takePreparedStream });
  optionsRef.current = { outputPlaying, getBaseText, onTranscript, onFinalized, onError, onFallbackNotice, onStartError, onLevel, onVoiceLevel, onUtteranceStart, onVoiceEmotion, onVoiceSamples, takePreparedStream };
  const present = useCallback((speech: string) => {
    const text = speech.trim();
    const base = baseTextRef.current.trim();
    return base && text ? `${base} ${text}` : base || text;
  }, []);
  const closeAudioContext = useCallback((context: AudioContext | null) => {
    if (!context || context.state === 'closed') return;
    void context.close().catch((failure: unknown) => {
      logDeveloperDiagnostic('speech-input:audio-context-close-failed', { errorType: failure instanceof Error ? failure.name : 'unknown' });
    });
  }, []);
  const releaseRecorder = useCallback((recorder: SpeechRecorder) => {
    recorder.processor.onaudioprocess = null;
    recorder.processor.disconnect();
    recorder.analyser?.disconnect();
    recorder.source.disconnect();
    recorder.muted.disconnect();
    recorder.stream.getTracks().forEach((track) => {
      track.removeEventListener('ended', recorder.onTrackEnded);
      track.stop();
    });
    closeAudioContext(recorder.context);
  }, [closeAudioContext]);
  const prepareAudioFromGesture = useCallback(() => {
    if (!window.AudioContext || preparedAudioContext.current || recorderRef.current) return;
    try {
      const context = new AudioContext();
      preparedAudioContext.current = context;
      void context.resume().catch((failure: unknown) => {
        if (preparedAudioContext.current === context) {
          logDeveloperDiagnostic('speech-input:audio-context-resume-failed', { errorType: failure instanceof Error ? failure.name : 'unknown' });
        }
      });
    } catch (failure) {
      logDeveloperDiagnostic('speech-input:audio-context-unavailable', { errorType: failure instanceof Error ? failure.name : 'unknown' });
    }
  }, []);
  const cleanup = useCallback(() => {
    window.clearTimeout(signalTimer.current);
    const recorder = recorderRef.current; recorderRef.current = null;
    if (recorder) releaseRecorder(recorder);
    closeAudioContext(preparedAudioContext.current);
    preparedAudioContext.current = null;
    const realtime = realtimeRef.current; realtimeRef.current = null;
    window.clearTimeout(realtime?.readyTimer);
    window.clearTimeout(realtime?.finishTimer);
    realtime?.socket.close();
    transcriptionRef.current?.abort();
    transcriptionRef.current = null;
  }, [closeAudioContext, releaseRecorder]);
  const startRecording = useCallback(async () => {
    if (isRecording || startingRef.current || disabled || isTranscribing) return;
    if (!profile) { optionsRef.current.onError('请先在模型页面配置语音（STT）模型'); return; }
    const reportStartError = (message: string) => (optionsRef.current.onStartError ?? optionsRef.current.onError)(message);
    if (!navigator.mediaDevices?.getUserMedia) { reportStartError(microphoneError()); return; }
    startingRef.current = true;
    setIsStarting(true);
    const epoch = ++recordingEpoch.current;
    let acquiredStream: MediaStream | undefined;
    let acquiredContext: AudioContext | null = null;
    try {
      // WebSocket cannot reuse the HTTP client's Authorization header. Verify the
      // browser's current login state before opening the microphone, so a rejected
      // realtime handshake never degrades into a misleading post-recording error.
      await api.getMe();
      if (epoch !== recordingEpoch.current) return;
      const stream = optionsRef.current.takePreparedStream?.() || await navigator.mediaDevices.getUserMedia({
        audio: autoStop ? { echoCancellation: true, noiseSuppression: true, autoGainControl: true } : true,
      });
      acquiredStream = stream;
      if (epoch !== recordingEpoch.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      const audioTracks = stream.getAudioTracks().filter((track) => track.readyState === 'live');
      if (!audioTracks.length) throw new Error(microphoneEndedNotice);
      audioTracks.forEach((track) => { track.enabled = false; });
      if (!window.AudioContext) throw new Error('当前浏览器不支持 WAV 语音输入，请使用新版 Chrome、Edge 或 Safari');
      const context = preparedAudioContext.current ?? new AudioContext();
      preparedAudioContext.current = null;
      acquiredContext = context;
      if (context.state !== 'running') {
        let deadline: number | undefined;
        try {
          await Promise.race([context.resume(), new Promise<void>((_, reject) => {
            deadline = window.setTimeout(() => reject(new Error('浏览器暂停了麦克风音频处理。请点击「开启麦克风」，或先用键盘输入。')), 1_500);
          })]);
        } finally {
          window.clearTimeout(deadline);
        }
        if (epoch !== recordingEpoch.current) {
          closeAudioContext(context);
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
      }
      if (audioTracks.some((track) => track.readyState !== 'live')) throw new Error(microphoneEndedNotice);
      audioTracks.forEach((track) => { track.enabled = true; });
      baseTextRef.current = optionsRef.current.getBaseText();
      const source = context.createMediaStreamSource(stream); const processor = context.createScriptProcessor(autoStop ? 2048 : 4096, 1, 1); const muted = context.createGain(); muted.gain.value = 0;
      const connectRealtime = () => {
        optionsRef.current.onFallbackNotice?.('');
        if (usesMiniMaxSpeechInput(profile)) return null;
        if (!usesManagedSpeechProfile(profile)) {
          (optionsRef.current.onFallbackNotice ?? optionsRef.current.onError)('当前 STT 配置不支持服务端实时转写，将在录音结束后进行整段转写。');
          return null;
        }
        const socket = new WebSocket(realtimeSpeechUrl(profile, undefined, autoStop && prepareSeed, autoStop && !!optionsRef.current.onVoiceEmotion));
        const next: RealtimeSession = { socket, ready: false, failed: false, final: false, transcript: '', pending: [], failureReason: '', failureReported: false };
        const fail = (reason: string) => {
          next.failed = true;
          next.failureReason = reason;
          window.clearTimeout(next.readyTimer);
          next.pending = [];
          if (next.failureReported) return;
          next.failureReported = true;
          (optionsRef.current.onFallbackNotice ?? optionsRef.current.onError)(`实时语音输入失败，已切换为录音结束后转写。原因：${reason}`);
          next.onUpdate?.();
        };
        next.readyTimer = window.setTimeout(() => {
          if (!next.ready) fail('实时服务在 10 秒内未完成初始化');
        }, 10_000);
        socket.onmessage = (event) => {
          if (realtimeRef.current !== next || next.failed) return;
          try {
            const message = JSON.parse(String(event.data || '')) as { type?: string; text?: string; error?: string; final?: boolean; emotion?: string };
            if (message.type === 'ready') {
              next.ready = true;
              window.clearTimeout(next.readyTimer);
              next.pending.forEach((chunk) => socket.send(chunk));
              next.pending = [];
            }
            if (message.type === 'transcript' && typeof message.text === 'string') {
              if (typeof message.emotion === 'string') optionsRef.current.onVoiceEmotion?.(message.emotion);
              next.final = message.final === true;
              if (message.text.trim() || next.final) {
                const previous = next.transcript;
                next.transcript = message.text.trim();
                if (next.transcript !== previous) optionsRef.current.onTranscript(present(next.transcript));
              }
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
      const analyser = autoStop ? context.createAnalyser() : null;
      if (analyser) {
        analyser.fftSize = 2048;
        analyser.smoothingTimeConstant = 0;
      }
      const bins = analyser && new Float32Array(analyser.frequencyBinCount);
      const detectBand = createCallSpeechBandDetector(context.sampleRate);
      let voiceLevel = 0;
      const detectVoice = createCallVoiceDetector(level => { voiceLevel = level; });
      let session = autoStop ? null : connectRealtime();
      realtimeRef.current = session;
      const chunks: Float32Array[] = [];
      let signalDetected = false;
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
        if (!autoStop) {
          optionsRef.current.onLevel?.(rms);
          return;
        }
        if (!signalDetected && rms >= 0.0025) {
          signalDetected = true;
          window.clearTimeout(signalTimer.current);
          setSignalMissing(false);
        }
        const durationMs = chunk.length / context.sampleRate * 1_000;
        const spectrum = rms >= 0.0025 ? bins : null;
        if (spectrum) analyser?.getFloatFrequencyData(spectrum);
        voiceLevel = 0;
        const state = detectVoice(rms, durationMs, optionsRef.current.outputPlaying, session?.transcript, detectBand(spectrum, durationMs));
        optionsRef.current.onLevel?.(voiceLevel);
        if (voiceLevel) optionsRef.current.onVoiceLevel?.(voiceLevel);
        if (state === 'waiting') {
          if (chunks.length > Math.ceil(550 / durationMs)) chunks.shift();
          return;
        }
        if (state === 'start') {
          optionsRef.current.onUtteranceStart?.();
          for (const buffered of chunks) optionsRef.current.onVoiceSamples?.(buffered, context.sampleRate, false);
          session = connectRealtime();
          realtimeRef.current = session;
          if (session) for (const buffered of chunks) sendPcm(session, buffered);
        }
        if (state !== 'start') optionsRef.current.onVoiceSamples?.(chunk, context.sampleRate, state === 'end');
        if (state === 'end') stopRecordingRef.current();
      };
      const onTrackEnded = () => {
        if (epoch !== recordingEpoch.current || recorderRef.current?.stream !== stream) return;
        recordingEpoch.current++;
        cleanup();
        setIsRecording(false);
        setSignalMissing(false);
        reportStartError(microphoneEndedNotice);
      };
      if (analyser) source.connect(analyser).connect(processor);
      else source.connect(processor);
      processor.connect(muted);
      muted.connect(context.destination);
      recorderRef.current = { context, source, processor, analyser, muted, stream, chunks, onTrackEnded };
      audioTracks.forEach((track) => track.addEventListener('ended', onTrackEnded));
      acquiredContext = null;
      if (autoStop) {
        setSignalMissing(false);
        signalTimer.current = window.setTimeout(() => setSignalMissing(true), 6_000);
      }
      setIsRecording(true);
    } catch (error) {
      closeAudioContext(acquiredContext);
      acquiredStream?.getTracks().forEach((track) => track.stop());
      if (epoch !== recordingEpoch.current) return;
      cleanup();
      if (error instanceof ApiError && error.status === 401) reportStartError('当前登录状态未被服务器接受，请重新登录后再使用语音输入');
      else reportStartError(describeMicrophoneAccessError(error) ?? (error instanceof Error ? error.message : '无法访问麦克风'));
    } finally {
      startingRef.current = false;
      setIsStarting(false);
    }
  }, [autoStop, prepareSeed, cleanup, closeAudioContext, disabled, isRecording, isTranscribing, present, profile]);
  const stopRecording = useCallback(() => {
    const recorder = recorderRef.current;
    if (!recorder) return;
    const realtime = realtimeRef.current;
    recorderRef.current = null;
    releaseRecorder(recorder);
    setIsRecording(false);
    window.clearTimeout(signalTimer.current);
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
        const miniMax = usesMiniMaxSpeechInput(profile);
        const controller = miniMax ? new AbortController() : undefined;
        if (controller) transcriptionRef.current = controller;
        try {
          const wav = encodeWav(recorder.chunks, recorder.context.sampleRate);
          let result: { text: string };
          if (usesManagedSpeechProfile(profile)) {
            const request = {
              providerCode: miniMax ? 'minimax' : profile.provider.startsWith('managed:') ? managedSpeechProviderCode(profile.provider) : undefined,
              modelId: profile.model,
              audioDataUrl: normalizeAudioDataUrl(await dataUrl(wav)),
              fileName: 'voice-input.wav',
              language,
            };
            if (epoch !== recordingEpoch.current) return;
            result = controller ? await streamSpeechTranscription(request, (text) => {
              if (epoch === recordingEpoch.current) optionsRef.current.onTranscript(present(text));
            }, controller.signal) : await transcribeSpeech(request);
          } else {
            result = await transcribeAudioWithAdapter({ profile, file: wav, fileName: 'voice-input.wav', language, intent: 'audio-transcription' });
          }
          if (epoch !== recordingEpoch.current) return;
          const speech = result.text.trim();
          const text = speech ? present(speech) : '';
          if (speech || miniMax || realtime?.transcript) optionsRef.current.onTranscript(present(speech));
          optionsRef.current.onFinalized?.(text);
        } catch (error) {
          if (epoch === recordingEpoch.current) {
            if (miniMax || realtime?.transcript) optionsRef.current.onTranscript(present(''));
            optionsRef.current.onError(`${miniMax ? 'MiniMax 转写失败' : '录音结束后的语音转文字失败'}。原因：${error instanceof Error ? error.message : '未知错误'}`);
          }
        } finally {
          if (transcriptionRef.current === controller) transcriptionRef.current = null;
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
        optionsRef.current.onFinalized?.(realtime.transcript ? present(realtime.transcript) : '');
        return;
      }
      if (!realtime.ready || stopSent) return;
      stopSent = true;
      realtime.socket.send(JSON.stringify({ type: 'stop' }));
      realtime.finishTimer = window.setTimeout(() => {
        if (realtimeRef.current !== realtime || epoch !== recordingEpoch.current) return;
        (optionsRef.current.onFallbackNotice ?? optionsRef.current.onError)('实时语音输入未及时返回最终结果，已切换为录音结束后转写。');
        fallback();
      }, 4_000);
    };
    realtime.onUpdate();
  }, [language, present, profile, releaseRecorder]);
  stopRecordingRef.current = stopRecording;
  useEffect(() => () => { recordingEpoch.current++; cleanup(); }, [cleanup]);
  const cancelRecording = useCallback(() => {
    recordingEpoch.current++;
    cleanup();
    setIsRecording(false);
    setIsTranscribing(false);
  }, [cleanup]);
  return { isRecording, isTranscribing, isStarting, signalMissing, prepareAudioFromGesture, startRecording, stopRecording, cancelRecording };
}
