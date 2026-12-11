import { useCallback, useEffect, useRef, useState } from 'react';
import type { IAgoraRTCClient, IRemoteAudioTrack } from 'agora-rtc-sdk-ng';
import { Alert, Box, Button, CircularProgress, Dialog, IconButton, Stack, TextField, Tooltip, Typography } from '@mui/material';
import KeyboardRounded from '@mui/icons-material/KeyboardRounded';
import SendRounded from '@mui/icons-material/SendRounded';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import CallEndRounded from '@mui/icons-material/CallEndRounded';
import MicRounded from '@mui/icons-material/MicRounded';
import MicOffRounded from '@mui/icons-material/MicOffRounded';
import VolumeUpRounded from '@mui/icons-material/VolumeUpRounded';
import VolumeOffRounded from '@mui/icons-material/VolumeOffRounded';
import VideocamRounded from '@mui/icons-material/VideocamRounded';
import { useSpeechInput } from '../../hooks/useSpeechInput';
import { speechTextFromMessage } from '../../services/speech';
import { logDeveloperDiagnostic } from '../../services/developerDiagnostics';
import { api } from '../../services/api';
import { avatarCallPreview, avatarCallProfile } from '../../services/avatarCall';
import type { AICharacter } from '../../types/character';
import { useCharacterStore } from '../../stores/useCharacterStore';
import { useChatStore } from '../../stores/useChatStore';
import type { AIModelProfile } from '../../types/settings';

type Session = Awaited<ReturnType<typeof api.startAvatarCall>>;
type Phase = 'preview' | 'connecting' | 'connected' | 'ending' | 'ended';
type AudioSource = 'mic' | 'avatar';
const emptyAudioLevels = Array<number>(21).fill(0);

interface Props {
  chatId: string;
  character: AICharacter;
  profiles: AIModelProfile[];
  language: string;
  onSend: (text: string, signal: AbortSignal) => Promise<string>;
  onClose: () => void;
  onContinueChat: () => void;
}

const callColors = {
  background: '#17121d',
  text: '#fbf4fa',
  muted: '#cec0d2',
  accent: '#ead8ff',
  accentInk: '#271633',
  danger: '#e04e60',
  control: '#2b2131',
  line: 'rgba(239, 215, 250, 0.18)',
};

const iconButtonSx = {
  width: 50,
  height: 50,
  bgcolor: callColors.control,
  color: callColors.text,
  border: `1px solid ${callColors.line}`,
  '&:hover': { bgcolor: '#493852' },
  '&.Mui-focusVisible': { outline: `2px solid ${callColors.accent}`, outlineOffset: 3 },
  '&.Mui-disabled': { color: '#ae9db4', opacity: 0.6 },
};

const primaryButtonSx = {
  bgcolor: callColors.accent,
  color: callColors.accentInk,
  minHeight: 50,
  px: 3,
  borderRadius: '14px',
  fontWeight: 800,
  '&:hover': { bgcolor: '#f4eaff' },
  '&.Mui-focusVisible': { outline: `2px solid ${callColors.accent}`, outlineOffset: 3 },
  '&.Mui-disabled': { bgcolor: '#382d3d', color: '#c1adc9' },
};

function agoraJoinMessage(error: unknown) {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  switch (code) {
    case 'NETWORK_ERROR':
    case 'NETWORK_TIMEOUT':
    case 'CAN_NOT_GET_GATEWAY_SERVER':
    case 'CAN_NOT_GET_PROXY_SERVER':
    case 'ICE_FAILED':
      return '无法连接 Agora 音视频服务。请检查网络或代理，或换一个网络后重试。';
    case 'TOKEN_EXPIRE':
      return 'Agora 房间凭证已过期，请重新开始通话。';
    case 'WEB_SECURITY_RESTRICT':
      return '浏览器的安全设置阻止了实时音视频。请在 Chrome 或 Edge 中直接打开生息的 HTTPS 页面。';
    default:
      return '数字人房间已创建，但 Agora 音视频连接失败。请重新开始通话。';
  }
}

export default function AvatarCallPage({ chatId, character, profiles, language, onSend, onClose, onContinueChat }: Props) {
  const [phase, setPhase] = useState<Phase>('preview');
  const [quote, setQuote] = useState<Awaited<ReturnType<typeof api.quoteAvatarCall>>>();
  const [error, setError] = useState('');
  const [preflightError, setPreflightError] = useState('');
  const [quoteRetry, setQuoteRetry] = useState(0);
  const [pendingSettlement, setPendingSettlement] = useState<string>();
  const [settlement, setSettlement] = useState('');
  const [muted, setMuted] = useState(false);
  const [micEnabled, setMicEnabled] = useState(true);
  const [micPermissionPending, setMicPermissionPending] = useState(false);
  const [liveTranscript, setLiveTranscript] = useState('');
  const [audioLevels, setAudioLevels] = useState<{ source: AudioSource; samples: number[] }>();
  const [videoReady, setVideoReady] = useState(false);
  const [loadedPreview, setLoadedPreview] = useState<string>();
  const [replyStage, setReplyStage] = useState<'thinking' | 'synthesizing' | 'sending' | 'playing' | null>(null);
  const busy = replyStage !== null;
  const [input, setInput] = useState('');
  const [textInputOpen, setTextInputOpen] = useState(false);
  const [subtitle, setSubtitle] = useState('');
  const [remaining, setRemaining] = useState(0);
  const [retryReply, setRetryReply] = useState('');
  const mounted = useRef(true);
  const videoHost = useRef<HTMLDivElement>(null);
  const firstFrameTimer = useRef<number | undefined>(undefined);
  const removeVideoListener = useRef<(() => void) | undefined>(undefined);
  const replyAudioProbe = useRef<number | undefined>(undefined);
  const retryPcm = useRef<{ text: string; pcm: string } | null>(null);
  const rtc = useRef<IAgoraRTCClient | null>(null);
  const audioEnabled = useRef(true);
  const audio = useRef<IRemoteAudioTrack | null>(null);
  const preparedMicrophone = useRef<MediaStream | null>(null);
  const session = useRef<Session | null>(null);
  const controller = useRef<AbortController | null>(null);
  const phaseRef = useRef<Phase>('preview');
  const removeAutoplayListener = useRef<(() => void) | undefined>(undefined);
  const callProfile = avatarCallProfile(character, profiles);
  const provider = callProfile?.provider;
  const model = callProfile?.model;
  const stt = avatarCallProfile(character, profiles, 'stt');
  const tts = avatarCallProfile(character, profiles, 'tts');
  const recordAudioLevel = useCallback((source: AudioSource, level: number) => {
    const strength = Math.max(0, Math.min(1, (20 * Math.log10(Math.max(level, 0.001)) + 52) / 38));
    setAudioLevels((current) => {
      const samples = current?.source === source ? current.samples : emptyAudioLevels;
      if (!strength && current?.source === source && samples.every((sample) => sample === 0)) return current;
      return { source, samples: [...samples.slice(1), strength] };
    });
  }, []);

  let browserIssue = '';
  if (!window.isSecureContext) {
    browserIssue = window.location.protocol === 'http:'
      ? '当前通过普通 HTTP 访问，浏览器会阻止视频通话。请打开生息的 HTTPS 地址。本机开发时，可以用 localhost 或 127.0.0.1 访问同一端口。'
      : '视频通话需要安全的浏览器环境。请退出嵌入页面，在 Chrome 或 Edge 中直接打开生息的 HTTPS 地址。';
  } else if (typeof window.RTCPeerConnection !== 'function') {
    browserIssue = '当前浏览器没有启用 WebRTC。请在新版 Chrome 或 Edge 中直接打开生息。';
  }

  const changePhase = useCallback((next: Phase) => {
    phaseRef.current = next;
    if (mounted.current) setPhase(next);
  }, []);

  const takePreparedStream = () => {
    const stream = preparedMicrophone.current;
    preparedMicrophone.current = null;
    return stream;
  };
  const releasePreparedMicrophone = useCallback(() => {
    preparedMicrophone.current?.getTracks().forEach((track) => track.stop());
    preparedMicrophone.current = null;
  }, []);

  useEffect(() => {
    if (!provider || !model || browserIssue) return undefined;
    const abort = new AbortController();
    setQuote(undefined);
    setPreflightError('');
    void Promise.all([
      useCharacterStore.getState().flushPendingOperations(),
      useChatStore.getState().flushPendingOperations(),
    ]).then(() => {
      abort.signal.throwIfAborted();
      return api.quoteAvatarCall(chatId, provider, model, abort.signal);
    }).then(setQuote).catch((failure: unknown) => {
      if (!abort.signal.aborted) setPreflightError(failure instanceof Error ? failure.message : '通话费用读取失败');
    });
    return () => abort.abort();
  }, [chatId, provider, model, browserIssue, quoteRetry]);

  useEffect(() => {
    if (!pendingSettlement) return undefined;
    const abort = new AbortController();
    const interval = window.setInterval(() => {
      void api.getAvatarCallSettlement(pendingSettlement, abort.signal).then(({ chargedPoints }) => {
        if (chargedPoints != null && !abort.signal.aborted) {
          setSettlement(`通话已结束 · ${chargedPoints} P`);
          setPendingSettlement(undefined);
        }
      }).catch((failure: unknown) => {
        if (!abort.signal.aborted) logDeveloperDiagnostic('avatar-call:settlement-poll-failed', { errorType: failure instanceof Error ? failure.name : 'unknown' });
      });
    }, 10_000);
    return () => { abort.abort(); window.clearInterval(interval); };
  }, [pendingSettlement]);

  const closeTransport = useCallback(async () => {
    controller.current?.abort();
    releasePreparedMicrophone();
    window.clearTimeout(firstFrameTimer.current);
    window.clearInterval(replyAudioProbe.current);
    removeVideoListener.current?.();
    removeVideoListener.current = undefined;
    if (mounted.current) setVideoReady(false);
    removeAutoplayListener.current?.();
    removeAutoplayListener.current = undefined;
    audio.current?.stop();
    audio.current = null;
    const client = rtc.current;
    rtc.current = null;
    client?.removeAllListeners();
    const active = session.current;
    session.current = null;
    const [result] = await Promise.allSettled([
      active ? api.endAvatarCall(active.id) : Promise.resolve(undefined),
      client?.leave(),
    ]);
    return result;
  }, [releasePreparedMicrophone]);

  useEffect(() => {
    mounted.current = true;
    const leavePage = () => { void closeTransport(); };
    window.addEventListener('pagehide', leavePage);
    return () => {
      mounted.current = false;
      window.removeEventListener('pagehide', leavePage);
      leavePage();
    };
  }, [closeTransport]);

  const finish = useCallback(async (reason?: string) => {
    if (phaseRef.current !== 'connected' && phaseRef.current !== 'connecting') return;
    changePhase('ending');
    if (reason) setError(reason);
    const activeId = session.current?.id;
    const result = await closeTransport();
    if (!mounted.current) return;
    if (result.status === 'rejected' || result.value?.chargedPoints == null) setPendingSettlement(activeId);
    if (result.status === 'rejected' || !result.value?.confirmed) {
      setSettlement('已退出网页通话，平台结束状态待核对');
    } else {
      const points = result.value.chargedPoints;
      setSettlement(points == null ? '通话已结束，账单待核对' : `通话已结束 · ${points} P`);
    }
    changePhase('ended');
  }, [changePhase, closeTransport]);

  const speak = async (prompt: string, existingReply?: string) => {
    const active = session.current;
    if (!active || phaseRef.current !== 'connected' || controller.current || !tts || !prompt.trim()) return;
    const abort = new AbortController();
    controller.current = abort;
    setReplyStage(existingReply ? 'synthesizing' : 'thinking');
    setError('');
    setRetryReply('');
    setAudioLevels(undefined);
    if (!existingReply) retryPcm.current = null;
    try {
      const startedAt = performance.now();
      const response = speechTextFromMessage(existingReply || await onSend(prompt.trim(), abort.signal)).slice(0, 1600);
      abort.signal.throwIfAborted();
      if (!response.trim()) throw new Error('角色没有生成可朗读的回复');
      setSubtitle(response);
      setRetryReply(response);
      const textReadyMs = performance.now() - startedAt;
      setReplyStage('synthesizing');
      const cached = retryPcm.current;
      const pcm = cached?.text === response ? cached.pcm : await (await import('../../services/avatarCallAudio'))
        .synthesizeAvatarPcm(tts, character, response, language, abort.signal);
      abort.signal.throwIfAborted();
      retryPcm.current = { text: response, pcm };
      setReplyStage('sending');
      const pcmReadyMs = performance.now() - startedAt;
      let lastAudibleAt: number | undefined;
      window.clearInterval(replyAudioProbe.current);
      replyAudioProbe.current = window.setInterval(() => {
        const level = audio.current?.getVolumeLevel() || 0;
        recordAudioLevel('avatar', level);
        if (level <= 0.012) return;
        const now = performance.now();
        if (lastAudibleAt === undefined) {
          logDeveloperDiagnostic('avatar-call:reply-audio', { textReadyMs: Math.round(textReadyMs), pcmReadyMs: Math.round(pcmReadyMs), audibleMs: Math.round(now - startedAt) });
        }
        lastAudibleAt = now;
      }, 100);
      await api.sendAvatarCallReply(active.id, response, pcm, abort.signal);
      setReplyStage('playing');
      const playbackDeadline = performance.now() + 5_000;
      while (audioEnabled.current && !abort.signal.aborted && performance.now() < playbackDeadline) {
        if (lastAudibleAt !== undefined && performance.now() - lastAudibleAt >= 750) break;
        await new Promise<void>((resolve) => window.setTimeout(resolve, 100));
      }
      abort.signal.throwIfAborted();
      if (audioEnabled.current && !audio.current) throw new Error('角色回复已生成，但浏览器没有收到角色音轨。可以重试播放上一轮回复。');
      retryPcm.current = null;
      setRetryReply('');
    } catch (failure) {
      if (!abort.signal.aborted) setError(failure instanceof Error ? failure.message : '这一轮通话失败');
    } finally {
      window.clearInterval(replyAudioProbe.current);
      controller.current = null;
      if (mounted.current) setReplyStage(null);
    }
  };

  const speech = useSpeechInput({
    profile: stt ?? undefined, disabled: phase !== 'connected' || !videoReady || busy || !micEnabled || textInputOpen, autoStop: true, language,
    takePreparedStream,
    getBaseText: () => '',
    onTranscript: setLiveTranscript,
    onLevel: (level) => recordAudioLevel('mic', level),
    onFinalized: (text) => {
      setLiveTranscript('');
      if (text.trim()) void speak(text);
    },
    onError: setError,
    onStartError: () => setMicEnabled(false),
  });
  const { cancelRecording, startRecording, isRecording, isTranscribing } = speech;
  useEffect(() => {
    if (phase === 'connected' && videoReady && micEnabled && stt && !textInputOpen && !busy && !isRecording && !isTranscribing) {
      void startRecording();
    }
  }, [phase, videoReady, micEnabled, stt, textInputOpen, busy, isRecording, isTranscribing, startRecording]);
  useEffect(() => {
    if (phase !== 'connected' || !videoReady) cancelRecording();
  }, [phase, videoReady, cancelRecording]);

  useEffect(() => {
    if (phase !== 'connected') return undefined;
    const active = session.current;
    if (!active) return undefined;
    const tick = () => {
      const seconds = Math.max(0, Math.ceil((active.expiresAt - Date.now()) / 1000));
      setRemaining(seconds);
      if (!seconds) {
        cancelRecording();
        void finish('本次通话已达到时长上限');
      }
    };
    tick();
    const clock = window.setInterval(tick, 1000);
    let lastHeartbeat = Date.now();
    const heartbeat = window.setInterval(() => {
      void api.keepAvatarCallAlive(active.id).then(() => { lastHeartbeat = Date.now(); }).catch(() => {
        if (Date.now() - lastHeartbeat < 15_000) return;
        cancelRecording();
        void finish('与服务器的连接已断开');
      });
    }, 8000);
    return () => { window.clearInterval(clock); window.clearInterval(heartbeat); };
  }, [phase, cancelRecording, finish]);

  const insufficientPoints = Boolean(quote && quote.availablePoints < quote.reservedPoints);
  const start = async () => {
    if (!provider || !model || !tts || !quote || browserIssue || insufficientPoints || phase !== 'preview') return;
    const startedAt = performance.now();
    setError('');
    changePhase('connecting');
    try {
      if (stt) {
        setMicPermissionPending(true);
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          if (!mounted.current || phaseRef.current !== 'connecting') {
            stream.getTracks().forEach((track) => track.stop());
            return;
          }
          stream.getAudioTracks().forEach((track) => { track.enabled = false; });
          preparedMicrophone.current = stream;
          setMicEnabled(true);
        } catch {
          if (mounted.current) {
            setMicEnabled(false);
            setError('麦克风未开启。你可以使用键盘，也可以通过麦克风按钮重试授权。');
          }
        } finally {
          if (mounted.current) setMicPermissionPending(false);
        }
      }
      if (!mounted.current || phaseRef.current !== 'connecting') return;
      const { default: AgoraRTC } = await import('agora-rtc-sdk-ng').catch(() => {
        throw new Error('Agora 音视频组件加载失败。请刷新生息后重试。');
      });
      AgoraRTC.setLogLevel(3);
      if (!AgoraRTC.checkSystemRequirements()) {
        throw new Error('当前浏览器未通过 Agora 音视频兼容性检查。请在新版 Chrome 或 Edge 中直接打开生息，避免使用应用内置浏览器。');
      }
      if (!mounted.current || phaseRef.current !== 'connecting') return;
      const active = await api.startAvatarCall(chatId, provider, model);
      if (!mounted.current || phaseRef.current !== 'connecting') {
        await api.endAvatarCall(active.id);
        return;
      }
      session.current = active;
      if (active.rtc.provider !== 'agora') throw new Error('当前通话返回了不受支持的音视频通道');
      const client = AgoraRTC.createClient({ mode: 'rtc', codec: 'vp8' });
      rtc.current = client;
      const watchForVideo = () => {
        window.clearTimeout(firstFrameTimer.current);
        firstFrameTimer.current = window.setTimeout(() => {
          if (rtc.current !== client) return;
          cancelRecording();
          void finish('等不到数字人画面，已结束通话。系统会核对本次费用。');
        }, 18_000);
      };
      watchForVideo();
      const autoplayFailed = () => { if (mounted.current && rtc.current === client) { audioEnabled.current = false; setMuted(true); } };
      AgoraRTC.on('autoplay-failed', autoplayFailed);
      removeAutoplayListener.current = () => AgoraRTC.off('autoplay-failed', autoplayFailed);
      client.on('user-published', async (user, media) => {
        if (media !== 'audio' && media !== 'video') return;
        try {
          await client.subscribe(user, media);
          if (rtc.current !== client || !mounted.current) return;
          if (media === 'video' && videoHost.current && user.videoTrack) {
            const host = videoHost.current;
            const track = user.videoTrack;
            removeVideoListener.current?.();
            const showFrame = () => {
              if (rtc.current !== client || !mounted.current) return;
              window.clearTimeout(firstFrameTimer.current);
              setVideoReady(true);
              logDeveloperDiagnostic('avatar-call:video-ready', { elapsedMs: Math.round(performance.now() - startedAt) });
            };
            track.play(host, { fit: 'contain' });
            const video = host.querySelector('video');
            if (video) {
              if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) showFrame();
              else {
                video.addEventListener('loadeddata', showFrame, { once: true });
                removeVideoListener.current = () => video.removeEventListener('loadeddata', showFrame);
              }
            } else {
              track.on('first-frame-decoded', showFrame);
              removeVideoListener.current = () => track.off('first-frame-decoded', showFrame);
            }
          }
          if (media === 'audio' && user.audioTrack) {
            audio.current = user.audioTrack;
            if (audioEnabled.current) user.audioTrack.play();
          }
        } catch {
          if (mounted.current && rtc.current === client) setError('数字人音视频播放失败');
        }
      });
      client.on('user-unpublished', (_user, media) => {
        if (media === 'video') {
          removeVideoListener.current?.();
          setVideoReady(false);
          cancelRecording();
          watchForVideo();
        }
      });
      client.on('connection-state-change', (state, _previous, reason) => {
        if (state === 'DISCONNECTED' && reason !== 'LEAVE' && rtc.current === client && phaseRef.current === 'connected') {
          cancelRecording();
          void finish('数字人音视频已断开');
        }
      });
      await client.join(active.rtc.appId, active.rtc.channelId, active.rtc.token, active.rtc.userId).catch((failure: unknown) => {
        throw new Error(agoraJoinMessage(failure));
      });
      if (!mounted.current || rtc.current !== client) return;
      setRemaining(Math.max(0, Math.ceil((active.expiresAt - Date.now()) / 1000)));
      changePhase('connected');
    } catch (failure) {
      await closeTransport();
      if (!mounted.current || phaseRef.current !== 'connecting') return;
      setError(failure instanceof Error ? failure.message : '数字人通话连接失败');
      changePhase('preview');
    }
  };

  const close = () => {
    if (phaseRef.current === 'connected' || phaseRef.current === 'connecting') {
      cancelRecording();
      void finish();
    } else if (phaseRef.current !== 'ending') onClose();
  };
  const toggleSound = () => {
    audioEnabled.current = muted;
    if (muted) audio.current?.play();
    else audio.current?.stop();
    setMuted(!muted);
  };
  const connected = phase === 'connected';
  const preview = avatarCallPreview(character);
  const phaseLabel = phase === 'preview' ? '' : phase === 'connecting' ? micPermissionPending ? '等待麦克风授权' : '正在接通' : phase === 'ending' ? '正在挂断'
    : phase === 'ended' ? '' : videoReady ? '已接通' : '等待角色画面';
  const replyStatus = replyStage === 'thinking' ? '角色正在回应' : replyStage === 'synthesizing' ? '正在合成语音' : replyStage === 'playing' ? '角色正在说话' : '正在发送语音';
  const clock = `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`;
  const notice = browserIssue || error || preflightError;
  const showTextInput = textInputOpen || !stt;
  const micStatus = !videoReady ? '等待画面' : busy ? replyStatus : speech.isTranscribing ? '正在转写'
    : !stt ? '未配置语音识别' : !micEnabled ? '麦克风已关' : textInputOpen ? '语音已暂停'
      : speech.isRecording ? '正在聆听' : '正在开启麦克风';
  const canSendText = !busy && Boolean(input.trim()) && Boolean(tts);
  const meterActive = busy ? replyStage === 'sending' || replyStage === 'playing' : micEnabled && isRecording;
  const meterLabel = busy ? '角色声音' : '麦克风输入';
  const meterSamples = meterActive && audioLevels?.source === (busy ? 'avatar' : 'mic') ? audioLevels.samples : emptyAudioLevels;

  return (
    <Dialog open fullScreen onClose={close} aria-labelledby="avatar-call-name"
      slotProps={{ paper: { sx: { bgcolor: callColors.background, color: callColors.text, backgroundImage: 'none',
        colorScheme: 'dark', borderRadius: 0, '& ::selection': { bgcolor: callColors.accent, color: callColors.accentInk } } } }}>
      <Stack sx={{ position: 'relative', flex: 1, minHeight: '100dvh', isolation: 'isolate', overflow: 'hidden' }}>
        <Box aria-hidden sx={{ position: 'absolute', inset: 0, overflow: 'hidden', zIndex: -1, pointerEvents: 'none',
          bgcolor: '#211826' }}>
          {preview ? <Box component="img" src={preview} alt="" sx={{ width: '100%', height: '100%', objectFit: 'cover',
            objectPosition: 'center 35%', filter: 'blur(64px)', opacity: 0.36, transform: 'scale(1.16)' }} /> : null}
          <Box sx={{ position: 'absolute', inset: 0, background: 'linear-gradient(110deg, rgba(23,18,29,.66), rgba(23,18,29,.9) 85%)' }} />
        </Box>

        <Stack component="header" direction="row" sx={{ position: 'relative', zIndex: 1, alignItems: 'center', gap: 1.5,
          px: { xs: 2, sm: 3, lg: 5 }, pt: 'max(16px, env(safe-area-inset-top))', pb: { xs: 1, sm: 2 } }}>
          {phase !== 'ended' ? <Tooltip title="返回单聊">
            <span><IconButton aria-label="返回单聊" onClick={close} disabled={phase === 'ending'} sx={iconButtonSx}><ArrowBackIcon /></IconButton></span>
          </Tooltip> : null}
          {connected ? (
            <Stack sx={{ flex: 1, minWidth: 0, gap: 0.125 }}>
              <Typography id="avatar-call-name" variant="body1" noWrap sx={{ fontWeight: 800 }}>{character.name}</Typography>
              <Stack direction="row" sx={{ alignItems: 'center', gap: 0.75 }}>
                {videoReady ? <Box aria-hidden sx={{ width: 7, height: 7, borderRadius: '50%', bgcolor: '#b8e5cd' }} /> : null}
                <Typography variant="caption" aria-live="polite" sx={{ color: callColors.muted }}>{phaseLabel}</Typography>
              </Stack>
            </Stack>
          ) : null}
          {connected ? <Typography aria-label="剩余通话时间" sx={{ px: 1.5, py: 0.75, borderRadius: 2, bgcolor: callColors.control,
            color: callColors.text, fontSize: '0.875rem', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{clock}</Typography> : null}
        </Stack>

        <Box component="main" sx={{ width: '100%', flex: 1, mx: 'auto', display: 'grid', alignItems: 'center',
          alignContent: connected ? 'stretch' : 'center',
          minHeight: connected ? { xs: 250, sm: 320 } : 0, maxWidth: connected ? 1440 : 1060,
          gridTemplateColumns: connected ? 'minmax(0, 1fr)' : { xs: 'minmax(0, 1fr)', md: 'minmax(0, 1.15fr) minmax(0, 0.85fr)' },
          gap: connected ? 0 : { xs: 2.5, md: 7 }, px: connected ? { xs: 1.5, sm: 3, lg: 5 } : { xs: 2.5, sm: 5, lg: 3 },
          pb: connected ? 0 : 'max(24px, env(safe-area-inset-bottom))' }}>
          <Box sx={{ position: 'relative', overflow: 'hidden', width: '100%', mx: 'auto', display: 'grid', placeItems: 'center',
            borderRadius: { xs: '16px', md: '22px' }, bgcolor: videoReady ? 'transparent' : '#261d2c',
            alignSelf: connected ? 'stretch' : 'center',
            aspectRatio: connected ? 'auto' : { xs: '1 / 1', md: '4 / 5' },
            maxWidth: connected ? 1260 : { xs: 'min(100%, 41dvh)', md: 'min(100%, 62dvh)' },
            border: videoReady ? 'none' : `1px solid ${callColors.line}`,
          }}>
            {!videoReady && (!preview || loadedPreview !== preview) ? <VideocamRounded sx={{ fontSize: 52, color: callColors.muted }} /> : null}
            {preview && !videoReady ? <Box component="img" src={preview} alt="" onLoad={() => setLoadedPreview(preview)}
              sx={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain',
                objectPosition: 'center', opacity: loadedPreview === preview ? 1 : 0 }} /> : null}
            <Box ref={videoHost} sx={{ position: 'absolute', inset: 0, opacity: videoReady ? 1 : 0,
              '& > div': { backgroundColor: 'transparent !important' } }} />
            {videoReady && (liveTranscript || subtitle) ? (
              <Typography aria-live="polite" variant="body2" sx={{ position: 'absolute', bottom: { xs: 12, sm: 20 },
                width: 'max-content', maxWidth: 'min(92%, 580px)', bgcolor: 'rgba(23,18,29,.95)', px: 1.75, py: 0.875,
                borderRadius: '10px', textAlign: 'center', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
                maxHeight: '35%', overflowY: 'auto' }}>{liveTranscript || subtitle}</Typography>
            ) : null}
          </Box>

          {!connected ? (
            <Stack sx={{ alignItems: 'center', textAlign: 'center',
              maxWidth: { xs: 450, md: '100%' }, width: '100%', justifySelf: 'center', gap: { xs: 1.5, md: 2.5 } }}>
              <Box>
                <Typography id="avatar-call-name" component="h1" sx={{ fontFamily: '"Noto Serif SC", "Songti SC", Georgia, serif',
                  fontWeight: 600, fontSize: { xs: '2rem', md: '3.5rem' }, lineHeight: 1.14, letterSpacing: '-0.025em',
                  overflowWrap: 'anywhere' }}>{character.name}</Typography>
                {phaseLabel ? <Typography variant="body2" aria-live="polite" sx={{ color: callColors.muted, mt: 1 }}>{phaseLabel}</Typography> : null}
              </Box>
              {notice ? <Alert severity="warning" variant="filled" sx={{ width: '100%', textAlign: 'left' }}>{notice}</Alert> : null}
              {phase === 'preview' ? (
                <>
                  {!quote && !notice ? <Typography variant="body2" role="status" sx={{ color: callColors.muted }}>正在检查通话条件</Typography> : null}
                  {insufficientPoints && quote ? <Alert severity="warning" sx={{ width: '100%', textAlign: 'left' }}>
                    还差 {Number((quote.reservedPoints - quote.availablePoints).toFixed(6))} P，暂时无法开始通话。
                  </Alert> : null}
                  {!tts && !browserIssue ? <Typography variant="body2" sx={{ color: callColors.muted }}>请先配置语音合成模型</Typography> : null}
                  <Stack sx={{ width: { xs: '100%', sm: 'auto' }, gap: 1, mt: { xs: 2, md: 2.5 } }}>
                    <Button variant="contained" startIcon={<VideocamRounded />} onClick={() => void start()} sx={primaryButtonSx}
                      disabled={Boolean(browserIssue) || insufficientPoints || !quote || !tts}>开始视频通话</Button>
                    {preflightError || insufficientPoints ? <Button sx={{ color: callColors.accent }}
                      onClick={() => setQuoteRetry((count) => count + 1)}>重新检查</Button> : null}
                  </Stack>
                </>
              ) : phase === 'ended' ? (
                <Stack sx={{ gap: 2, alignItems: 'center' }}>
                  <Typography sx={{ color: callColors.muted }}>{settlement}</Typography>
                  <Stack direction="row" spacing={1}>
                    <Button variant="contained" sx={primaryButtonSx} onClick={onContinueChat}>继续聊天</Button>
                    <Button onClick={onClose} sx={{ color: callColors.muted }}>返回单聊</Button>
                  </Stack>
                </Stack>
              ) : (
                <Stack direction="row" sx={{ alignItems: 'center', gap: 1.5 }}>
                  <CircularProgress size={20} sx={{ color: callColors.accent }} aria-label={phaseLabel} />
                  {phase === 'connecting' ? <Button sx={{ color: callColors.accent }} onClick={close}>取消连接</Button> : null}
                </Stack>
              )}
            </Stack>
          ) : null}
        </Box>

        {connected ? (
          <Stack component="footer" sx={{ position: 'relative', zIndex: 1, gap: 1.25, px: 2,
            pt: { xs: 1.25, sm: 2 }, pb: 'max(15px, env(safe-area-inset-bottom))', alignItems: 'center' }}>
            {notice ? <Alert severity="warning" variant="filled" sx={{ width: '100%', maxWidth: 540 }}>{notice}</Alert> : null}
            <Stack direction="row" spacing={1.5} sx={{ color: callColors.muted, alignItems: 'center' }}>
              <Typography variant="caption">{meterLabel}</Typography>
              <Box role="meter" aria-label={meterLabel} aria-valuemin={0} aria-valuemax={100}
                aria-valuenow={Math.round((meterSamples.at(-1) || 0) * 100)}
                sx={{ display: 'flex', alignItems: 'center', gap: '3px', height: 24, color: callColors.accent }}>
                {meterSamples.map((level, index) => (
                  <Box component="span" key={index} aria-hidden="true" sx={{ width: 3, borderRadius: 1, bgcolor: 'currentColor',
                    height: 3 + Math.round(level * 6) * 3, opacity: level > 0 ? 0.5 + level * 0.5 : 0.28,
                    transition: 'height 90ms ease-out, opacity 120ms ease-out',
                    '@media (prefers-reduced-motion: reduce)': { transition: 'none' } }} />
                ))}
              </Box>
            </Stack>
            {showTextInput ? (
              <Box component="form" sx={{ display: 'flex', width: '100%', maxWidth: 465, gap: 1, alignItems: 'center' }}
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!canSendText || controller.current) return;
                  cancelRecording();
                  setLiveTranscript('');
                  setInput('');
                  void speak(input);
                }}>
                <TextField size="small" fullWidth autoFocus={textInputOpen} aria-label="通话文字输入"
                  placeholder="也可以输入文字" value={input} onChange={(event) => setInput(event.target.value)}
                  sx={{ '& .MuiOutlinedInput-root': { bgcolor: callColors.control, color: callColors.text, borderRadius: '12px',
                    minHeight: 44, '& fieldset': { borderColor: callColors.line }, '&:hover fieldset': { borderColor: callColors.muted },
                    '&.Mui-focused fieldset': { borderColor: callColors.accent },
                  }, '& input::placeholder': { color: callColors.muted, opacity: 1 } }} />
                <IconButton type="submit" aria-label="发送" sx={{ ...iconButtonSx, width: 44, height: 44 }}
                  disabled={!canSendText}><SendRounded fontSize="small" /></IconButton>
              </Box>
            ) : null}
            {retryReply && !busy && videoReady ? <Button sx={{ color: callColors.accent }}
              onClick={() => void speak(retryReply, retryReply)}>重试播放上一轮回复</Button> : null}
            <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', width: '100%', maxWidth: 366,
              alignItems: 'start', textAlign: 'center', gap: { xs: 0.75, sm: 1.25 } }}>
              <Stack sx={{ alignItems: 'center', gap: 0.625 }}>
                <IconButton aria-label={muted ? '开启声音' : '关闭声音'} aria-pressed={muted} onClick={toggleSound} sx={iconButtonSx}>
                  {muted ? <VolumeOffRounded /> : <VolumeUpRounded />}
                </IconButton>
                <Typography variant="caption" sx={{ color: callColors.muted }}>{muted ? '已静音' : '声音'}</Typography>
              </Stack>
              <Stack sx={{ alignItems: 'center', gap: 0.625 }}>
                <IconButton aria-label={micEnabled && !textInputOpen ? '关闭麦克风' : '开启麦克风'}
                  aria-pressed={micEnabled && !textInputOpen} disabled={!videoReady || !stt}
                  onClick={() => {
                    if (textInputOpen) {
                      setTextInputOpen(false);
                      setMicEnabled(true);
                      return;
                    }
                    if (micEnabled && !isTranscribing) {
                      releasePreparedMicrophone();
                      cancelRecording();
                      setLiveTranscript('');
                    }
                    if (!busy) setAudioLevels(undefined);
                    setMicEnabled(!micEnabled);
                  }}
                  sx={micEnabled && !textInputOpen ? { ...iconButtonSx, color: callColors.accentInk, bgcolor: callColors.accent, '&:hover': { bgcolor: '#f4eaff' } } : iconButtonSx}>
                  {micEnabled && !textInputOpen ? <MicRounded /> : <MicOffRounded />}
                </IconButton>
                <Typography variant="caption" aria-live="polite" sx={{ color: callColors.text, lineHeight: 1.25 }}>{micStatus}</Typography>
              </Stack>
              <Stack sx={{ alignItems: 'center', gap: 0.625 }}>
                <IconButton aria-label={showTextInput ? '收起文字输入' : '展开文字输入'} aria-expanded={showTextInput}
                  disabled={!stt} onClick={() => {
                    if (!textInputOpen) {
                      releasePreparedMicrophone();
                      cancelRecording();
                      setLiveTranscript('');
                    }
                    setTextInputOpen(!textInputOpen);
                  }} sx={iconButtonSx}><KeyboardRounded /></IconButton>
                <Typography variant="caption" sx={{ color: callColors.muted }}>键盘</Typography>
              </Stack>
              <Stack sx={{ alignItems: 'center', gap: 0.625 }}>
                <IconButton aria-label="挂断" onClick={close} sx={{ ...iconButtonSx, bgcolor: callColors.danger,
                  borderColor: 'transparent', color: '#23101a', '&:hover': { bgcolor: '#fb8491' } }}><CallEndRounded /></IconButton>
                <Typography variant="caption" sx={{ color: callColors.muted }}>挂断</Typography>
              </Stack>
            </Box>
          </Stack>
        ) : null}
      </Stack>
    </Dialog>
  );
}
