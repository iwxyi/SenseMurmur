import { v4 as uuidv4 } from 'uuid';
import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref, type RefObject } from 'react';
import type { IAgoraRTCClient, IAgoraRTCRemoteUser, IRemoteAudioTrack, IRemoteTrack, IRemoteVideoTrack } from 'agora-rtc-sdk-ng';
import { Alert, Box, Button, CircularProgress, Dialog, FormControlLabel, IconButton, Stack, Switch, TextField, Tooltip, Typography } from '@mui/material';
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
import { describeMicrophoneAccessError, speechTextFromMessage } from '../../services/speech';
import { isDeveloperDiagnosticScopeEnabled, logDeveloperDiagnostic } from '../../services/developerDiagnostics';
import { api, ApiError } from '../../services/api';
import type { PublicAiRequestError } from '../../services/aiClient';
import { avatarCallBackgroundKey, avatarCallCamera, avatarCallPreview, avatarCallProfile, avatarCallVoiceGain, type AvatarCallPerformance, type AvatarCallReplyDelivery, type AvatarCallVisualEffect } from '../../services/avatarCall';
import type { AvatarCallReaction, AvatarSceneAsset } from '../../services/avatarCallScene';
import { captureAvatarScene, coverAvatarPoseRestoration, observeAvatarScenePlayback } from '../../services/avatarCallScenePlayback';
import { AVATAR_FIRST_AUDIO_PROBE_MS, AVATAR_PLAYING_PROBE_MS, AVATAR_CALL_OUTPUT_STOP_GRACE_MS, AVATAR_CALL_PLAYBACK_GRACE_MS, avatarCallAudioNeedsReplay, avatarCallPcmDurationMs, avatarCallPlayoutMetrics, avatarCallReplyPlayout, monitorInterruptedAudioTail, type AvatarCallPlayoutSample } from '../../services/avatarCallPlayout';
import { AVATAR_CALL_REPLY_VIDEO_WAIT_MS, observeAvatarCallVideoLag, observeAvatarCallVideoProgress } from '../../services/avatarCallVideoHealth';
import type { Message } from '../../types/message';
import type { GroupChat } from '../../types/chat';
import type { AICharacter } from '../../types/character';
import { useCharacterStore } from '../../stores/useCharacterStore';
import { useChatStore } from '../../stores/useChatStore';
import { useMessageStore } from '../../stores/useMessageStore';
import type { AIModelProfile } from '../../types/settings';

type Session = Awaited<ReturnType<typeof api.startAvatarCall>>;
type ReactionValidity = (ownSpeechClientKey?: string) => boolean;
type Phase = 'preview' | 'connecting' | 'connected' | 'ended';
const providerEndPending = '已退出网页通话，平台结束状态待核对';
const audioTrackInterruptedNotice = '这一轮播放时音轨中断。声音恢复后可以重试播放。';
const audioOutputStoppedNotice = '数字人声音播放已中断。可以重试播放上一轮回复。';
const networkInterruptedNotice = '网络中断，上一轮语音可能没有播完。连接恢复后可以重试播放。';
const videoRecoveryNotice = '数字人画面暂未恢复，仍可听当前回复。';
const idlePoseResetDelayMs = 1_200;
const openingActionSceneWaitMs = 1_600;
type AudioSource = 'mic' | 'avatar';
// A confirmed location can outlive a reply. Its relevance is checked against the branch and scene.
type SceneRequest = { key: string; description?: string; epoch: number | undefined; stillRelevant?: () => boolean };
type ReplayableAudio = Pick<AvatarCallPerformance, 'voiceStyle' | 'voiceDelivery'> & {
  sessionId: string;
  branchName: string;
  text: string;
  pcm?: string;
  delivery?: AvatarCallReplyDelivery;
  voiceStillCurrent?: () => boolean;
};
const emptyAudioLevels = Array<number>(21).fill(0);
type CallAudioMeterHandle = {
  record(source: AudioSource, level: number): void;
  clear(): void;
};
const effectColors: Record<AvatarCallVisualEffect['tone'], string> = {
  warm: '#ffcda4',
  cool: '#a8e4fa',
  soft: '#ead8ff',
};

function CallAudioMeter({ label, source, ref }: { label: string; source?: AudioSource; ref: Ref<CallAudioMeterHandle> }) {
  const [reading, setReading] = useState<{ source: AudioSource; samples: number[] }>();
  useImperativeHandle(ref, () => ({
    record(nextSource, level) {
      const strength = Math.max(0, Math.min(1, (20 * Math.log10(Math.max(level, 0.001)) + 52) / 38));
      setReading((current) => {
        const samples = current?.source === nextSource ? current.samples : emptyAudioLevels;
        if (!strength && current?.source === nextSource && samples.every((sample) => sample === 0)) return current;
        return { source: nextSource, samples: [...samples.slice(1), strength] };
      });
    },
    clear() {
      setReading(undefined);
    },
  }), []);
  const samples = reading && reading.source === source ? reading.samples : emptyAudioLevels;
  return (
    <Box role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100}
      aria-valuenow={Math.round((samples.at(-1) || 0) * 100)}
      sx={{ display: 'flex', alignItems: 'center', gap: '3px', height: 24, color: callColors.accent }}>
      {samples.map((level, index) => (
        <Box component="span" key={index} aria-hidden="true"
          style={{ transform: `scaleY(${(1 + Math.round(level * 6)) / 7})`, opacity: level > 0 ? 0.5 + level * 0.5 : 0.28 }}
          sx={{ width: 3, height: 21, borderRadius: 1, bgcolor: 'currentColor',
            transition: 'transform 90ms ease-out, opacity 120ms ease-out',
            '@media (prefers-reduced-motion: reduce)': { transition: 'none' } }} />
      ))}
    </Box>
  );
}

function CallVisualEffect({ effect, hostRef }: { effect: AvatarCallVisualEffect; hostRef: RefObject<HTMLDivElement | null> }) {
  const [frame, setFrame] = useState<{ width: number; height: number }>();
  useEffect(() => {
    const host = hostRef.current;
    const video = host?.querySelector('video');
    if (!host || !video) return;
    const alignToVideo = () => {
      if (!video.videoWidth || !video.videoHeight) return;
      const scale = Math.min(host.clientWidth / video.videoWidth, host.clientHeight / video.videoHeight);
      setFrame({ width: video.videoWidth * scale, height: video.videoHeight * scale });
    };
    const resize = new ResizeObserver(alignToVideo);
    resize.observe(host);
    video.addEventListener('resize', alignToVideo);
    alignToVideo();
    return () => {
      resize.disconnect();
      video.removeEventListener('resize', alignToVideo);
    };
  }, [hostRef]);
  if (!frame) return null;
  const color = effectColors[effect.tone];
  return <Box aria-hidden data-call-effect={effect.shape}
    style={frame}
    sx={{ position: 'absolute', left: '50%', top: '50%', transform: 'translate(-50%, -50%)',
      pointerEvents: 'none', opacity: 0.82,
      ...(effect.shape === 'glow' ? {
        background: `radial-gradient(ellipse at top left, ${color}60, transparent 50%), radial-gradient(ellipse at top right, ${color}40, transparent 45%)`,
      } : {}) }}>
    {effect.shape === 'frame' ? (['left', 'right'] as const).map((side) => (
      <Box key={side} sx={{ position: 'absolute', top: { xs: 14, sm: 22 }, [side]: { xs: 14, sm: 22 },
        width: { xs: 22, sm: 32 }, height: { xs: 22, sm: 32 },
        borderTop: `2px solid ${color}`, [side === 'left' ? 'borderLeft' : 'borderRight']: `2px solid ${color}`,
        filter: 'drop-shadow(0 1px 3px rgba(0,0,0,.8))' }} />
    )) : null}
    {effect.shape === 'sparks' ? [
      [5, 11, 7], [12, 17, 4], [8, 28, 3], [15, 8, 3], [87, 12, 3], [93, 18, 7], [89, 26, 4], [95, 34, 3],
    ].map(([left, top, size]) => <Box key={left}
      sx={{ position: 'absolute', left: `${left}%`, top: `${top}%`, width: size, height: size,
        transform: 'rotate(45deg)', borderRadius: '1px', bgcolor: color,
        filter: 'drop-shadow(0 1px 3px rgba(0,0,0,.8))' }} />) : null}
  </Box>;
}

async function inboundAvatarTrackStats(track: IRemoteTrack | undefined) {
  if (!track) return;
  const receiver = track.getRTCRtpTransceiver()?.receiver;
  if (!receiver) return;
  const report = await receiver.getStats();
  const stats = [...report.values()].find((entry): entry is RTCInboundRtpStreamStats =>
    entry.type === 'inbound-rtp' && entry.kind === track.trackMediaType);
  if (!stats) return;
  const codec: { mimeType: string; clockRate: number } | undefined = stats.codecId ? report.get(stats.codecId) : undefined;
  const opusClockRate = codec?.mimeType.toLowerCase() === 'audio/opus' ? codec.clockRate : undefined;
  return { ...stats, opusClockRate };
}

function callTransportAvailable(client: IAgoraRTCClient | null | undefined) {
  return navigator.onLine && client?.connectionState !== 'RECONNECTING';
}

interface Props {
  chat: GroupChat;
  character: AICharacter;
  profiles: AIModelProfile[];
  messages: Message[];
  language: string;
  onSend: (text: string, signal: AbortSignal, call: { id: string; startedAt: number }, sceneContext: string) =>
    Promise<{ text: string; sceneStillCurrent?: () => boolean; delivery?: AvatarCallReplyDelivery } & AvatarCallPerformance>;
  onCharacterSpeech: (text: string, signal: AbortSignal, call: { id: string; startedAt: number },
    clientKey: string, stillCurrent: () => boolean) => Promise<AvatarCallReplyDelivery | undefined>;
  onRecordStarted: (call: { id: string; startedAt: number }) => Promise<void>;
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

export default function AvatarCallPage({ chat, character, profiles, messages, language, onSend, onCharacterSpeech, onRecordStarted, onClose, onContinueChat }: Props) {
  const chatId = chat.id;
  const [phase, setPhase] = useState<Phase>('preview');
  const [quote, setQuote] = useState<Awaited<ReturnType<typeof api.quoteAvatarCall>>>();
  const [error, setError] = useState('');
  const [preflightError, setPreflightError] = useState('');
  const [quoteRetry, setQuoteRetry] = useState(0);
  const [pendingSettlement, setPendingSettlement] = useState<string>();
  const [settlement, setSettlement] = useState('');
  const [muted, setMuted] = useState(false);
  const [soundBlocked, setSoundBlocked] = useState(false);
  const [hasAudioTrack, setHasAudioTrack] = useState(false);
  const [micEnabled, setMicEnabled] = useState(true);
  const [micPermissionPending, setMicPermissionPending] = useState(false);
  const [micIssue, setMicIssue] = useState('');
  const [speechNotice, setSpeechNotice] = useState('');
  const [liveTranscript, setLiveTranscript] = useState('');
  const [online, setOnline] = useState(() => navigator.onLine);
  const [reconnecting, setReconnecting] = useState(false);
  const [videoStalled, setVideoStalled] = useState(false);
  const videoStalledRef = useRef(false);
  const updateVideoStalled = useCallback((stalled: boolean) => {
    videoStalledRef.current = stalled;
    setVideoStalled(stalled);
  }, []);
  const transportPaused = !online || reconnecting || videoStalled;
  const audioMeter = useRef<CallAudioMeterHandle>(null);
  const [videoReady, setVideoReady] = useState(false);
  const currentVideoReady = useRef(false);
  const updateVideoReady = useCallback((ready: boolean) => {
    currentVideoReady.current = ready;
    setVideoReady(ready);
  }, []);
  const [visualEffect, setVisualEffect] = useState<AvatarCallVisualEffect>();
  const [loadedPreview, setLoadedPreview] = useState<string>();
  const [replyStage, setReplyStage] = useState<'thinking' | 'synthesizing' | 'waiting-video' | 'sending' | 'waiting-audio' | 'playing' | null>(null);
  const [interrupting, setInterrupting] = useState(false);
  const [sendingText, setSendingText] = useState(false);
  const busy = replyStage !== null || interrupting || sendingText;
  const [input, setInput] = useState('');
  const hasTextDraft = useRef(false);
  hasTextDraft.current = Boolean(input.trim());
  const [textInputOpen, setTextInputOpen] = useState(false);
  const [subtitle, setSubtitle] = useState('');
  const [userSubtitle, setUserSubtitle] = useState('');
  const [allowSceneGeneration, setAllowSceneGeneration] = useState(false);
  const [sceneNotice, setSceneNotice] = useState('');
  const [remaining, setRemaining] = useState(0);
  const [replayableAudio, setReplayableAudio] = useState<ReplayableAudio | null>(null);
  const mounted = useRef(true);
  const videoHost = useRef<HTMLDivElement>(null);
  const heldVideoFrame = useRef<HTMLCanvasElement>(null);
  const initialScene = useRef<Uint8ClampedArray | undefined>(undefined);
  const poseRestoration = useRef<{ session: Session; cancel: () => void } | null>(null);
  const firstFrameTimer = useRef<number | undefined>(undefined);
  const removeVideoListener = useRef<(() => void) | undefined>(undefined);
  const replyAudioProbe = useRef<number | undefined>(undefined);
  const replayAudio = useRef<ReplayableAudio | null>(null);
  const saveReplayAudio = useCallback((value: ReplayableAudio | null) => {
    replayAudio.current = value;
    if (mounted.current) setReplayableAudio(value);
  }, []);
  const rtc = useRef<IAgoraRTCClient | null>(null);
  const callVideoAvailable = useCallback(() =>
    currentVideoReady.current && !videoStalledRef.current && callTransportAvailable(rtc.current), []);
  const audioEnabled = useRef(true);
  const autoplayBlocked = useRef(false);
  const playbackSuppressed = useRef(false);
  const audio = useRef<IRemoteAudioTrack | null>(null);
  const audioPublisher = useRef<string | number | undefined>(undefined);
  const videoTrack = useRef<IRemoteVideoTrack | null>(null);
  const preparedMicrophone = useRef<MediaStream | null>(null);
  const session = useRef<Session | null>(null);
  const connectedAt = useRef<number | null>(null);
  const sceneController = useRef<AbortController | null>(null);
  const currentMessages = useRef(messages);
  currentMessages.current = messages;
  const sceneRequest = useRef<SceneRequest | null>(null);
  const pendingBackground = useRef<(SceneRequest & (
    { image: string; kind?: 'garment' | 'object' } | { kind: 'appearance'; assetId: string; transitionAssetId?: string }
  )) | null>(null);
  const appearanceInFlight = useRef<Session | null>(null);
  const transitionCompleted = useRef(false);
  const appliedReferences = useRef<Partial<Record<'garment' | 'object' | 'appearance', { key: string; description?: string }>>>({});
  const readAppliedReferences = useCallback(() => {
    const references = { ...appliedReferences.current };
    const stillCurrent = () => references.appearance === appliedReferences.current.appearance &&
      references.garment === appliedReferences.current.garment && references.object === appliedReferences.current.object;
    return { references, stillCurrent };
  }, []);
  const shownScene = useRef('');
  const shownSceneKey = useRef('');
  const presentedSceneKey = useRef('');
  const backgroundApplied = useRef(false);
  const visualReferenceIsReady = useCallback((key?: string) => Boolean(key && (
    presentedSceneKey.current === key || Object.values(appliedReferences.current).some((reference) => reference?.key === key)
  )), []);
  const readPresentedBackground = useCallback(() => {
    const key = presentedSceneKey.current;
    return !changingBackground.current && !poseRestoration.current && key && key === shownSceneKey.current
      ? { key, description: shownScene.current }
      : undefined;
  }, []);
  const priorSpeech = useRef<Pick<ReplayableAudio, 'sessionId' | 'branchName' | 'voiceStyle' | 'voiceDelivery'> | null>(null);
  const recentAction = useRef<{ text: string; at: number } | null>(null);
  const activeAction = useRef<{
    id: string; sessionId: string; text: string; activityKey: string | null; branchName: string;
    stillRelevant?: () => boolean; submitted?: boolean; finished?: boolean;
  } | null>(null);
  const deferredPose = useRef<{ id: string; sessionId: string; branchName: string; sceneKey: string } | null>(null);
  const actionResetTimer = useRef<number | undefined>(undefined);
  const actionCancellation = useRef<{ sessionId: string; actionId: string } | null>(null);
  const openingAction = useRef<{ text?: string; backgroundKey?: string; reaction?: AvatarCallReaction;
    effect?: AvatarCallVisualEffect; appearanceKey?: string; stillRelevant: ReactionValidity;
    independentOfBackground: boolean; actionStillRelevant?: ReactionValidity }>(undefined);
  const playReaction = useRef<(reaction: AvatarCallReaction, options: {
    backgroundKey?: string; stillRelevant: ReactionValidity; actionStillRelevant?: ReactionValidity;
    referencePreparation?: Promise<boolean>; opening?: boolean;
  }) => Promise<{ action?: string; actionStillRelevant: ReactionValidity } | undefined>>(undefined);
  const pendingReaction = useRef<AbortController | null>(null);
  const speechSequence = useRef(0);
  const userInputPending = useRef(false);
  const preparingOpeningReference = useRef(false);
  const openingPlanning = useRef<AbortController | null>(null);
  const hasSpoken = useRef(false);
  const activityKey = useRef<string | null>(null);
  const ambientPlanning = useRef<symbol | null>(null);
  const lastUserReplyAt = useRef(0);
  const checkedPauseEpoch = useRef<number | undefined>(undefined);
  const retriedPauseEpoch = useRef<number | undefined>(undefined);
  const lastVoiceSignal = useRef(0);
  const interactionEpoch = useRef(0);
  const changingBackground = useRef<{ background: NonNullable<typeof pendingBackground.current>; completed: Promise<void> } | null>(null);
  const saveRecordStart = useRef(onRecordStarted);
  saveRecordStart.current = onRecordStarted;
  const controller = useRef<AbortController | null>(null);
  const replySettled = useRef<Promise<void> | null>(null);
  const textSubmission = useRef(false);
  const playbackRequest = useRef<{
    controller: AbortController; turnId: string; text: string; blocked: boolean; trackLost: boolean;
    audibleTrack?: IRemoteAudioTrack;
  } | null>(null);
  const pendingInterrupt = useRef(false);
  const unconfirmedStop = useRef<{ sessionId: string; turnId: string; recoveryNotice?: string; waitingForNetwork: boolean } | null>(null);
  const [stopNeedsRetry, setStopNeedsRetry] = useState(false);
  const phaseRef = useRef<Phase>('preview');
  const removeAutoplayListener = useRef<(() => void) | undefined>(undefined);
  const callProfile = avatarCallProfile(character, profiles);
  const provider = callProfile?.provider;
  const model = callProfile?.model;
  const stt = avatarCallProfile(character, profiles, 'stt');
  const tts = avatarCallProfile(character, profiles, 'tts');
  const markAutoplayBlocked = () => {
    autoplayBlocked.current = true;
    setSoundBlocked(true);
    const playback = playbackRequest.current;
    if (playback) {
      playback.blocked = true;
      setSubtitle(playback.text);
    }
  };
  const playRemoteAudio = () => {
    if (!audioEnabled.current || autoplayBlocked.current || playbackSuppressed.current) return;
    try {
      audio.current?.play();
    } catch (failure) {
      markAutoplayBlocked();
      logDeveloperDiagnostic('avatar-call:audio-play-failed', { errorType: failure instanceof Error ? failure.name : 'unknown' });
    }
  };
  const recordAudioLevel = useCallback((source: AudioSource, level: number) => {
    audioMeter.current?.record(source, level);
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
    sceneController.current?.abort();
    poseRestoration.current?.cancel();
    poseRestoration.current = null;
    deferredPose.current = null;
    initialScene.current = undefined;
    saveReplayAudio(null);
    releasePreparedMicrophone();
    window.clearTimeout(firstFrameTimer.current);
    window.clearTimeout(actionResetTimer.current);
    window.clearInterval(replyAudioProbe.current);
    removeVideoListener.current?.();
    removeVideoListener.current = undefined;
    if (heldVideoFrame.current) heldVideoFrame.current.hidden = true;
    if (mounted.current) {
      updateVideoReady(false);
      updateVideoStalled(false);
      setVisualEffect(undefined);
    }
    removeAutoplayListener.current?.();
    removeAutoplayListener.current = undefined;
    audio.current?.stop();
    audio.current = null;
    audioPublisher.current = undefined;
    videoTrack.current?.stop();
    videoTrack.current = null;
    playbackSuppressed.current = false;
    unconfirmedStop.current = null;
    if (mounted.current) setStopNeedsRetry(false);
    const client = rtc.current;
    rtc.current = null;
    client?.removeAllListeners();
    const active = session.current;
    session.current = null;
    connectedAt.current = null;
    void client?.leave().catch((failure: unknown) => {
      logDeveloperDiagnostic('avatar-call:rtc-leave-failed', { errorType: failure instanceof Error ? failure.name : 'unknown' });
    });
    return active ? api.endAvatarCall(active.id).catch((failure: unknown) => {
      logDeveloperDiagnostic('avatar-call:end-failed', { errorType: failure instanceof Error ? failure.name : 'unknown' });
      return undefined;
    }) : undefined;
  }, [releasePreparedMicrophone, saveReplayAudio, updateVideoReady, updateVideoStalled]);

  useEffect(() => {
    if (!visualEffect || !videoReady) return;
    const timer = window.setTimeout(() => setVisualEffect(undefined), 4_000);
    return () => window.clearTimeout(timer);
  }, [videoReady, visualEffect]);

  const finish = useCallback(async (reason?: string) => {
    if (phaseRef.current !== 'connected' && phaseRef.current !== 'connecting') return;
    if (reason) setError(reason);
    const activeId = session.current?.id;
    setSettlement(activeId ? providerEndPending : '通话已结束');
    setPendingSettlement(activeId);
    changePhase('ended');
    const result = await closeTransport();
    if (!mounted.current || !result?.confirmed) return;
    const points = result.chargedPoints;
    if (points == null) {
      setSettlement((current) => current === providerEndPending ? '通话已结束，账单待核对' : current);
    } else {
      setSettlement(`通话已结束 · ${points} P`);
      setPendingSettlement(undefined);
    }
  }, [changePhase, closeTransport]);

  useEffect(() => {
    mounted.current = true;
    const leavePage = (event: PageTransitionEvent) => {
      // The browser may restore this component with its existing React state.
      if (event.persisted) void finish();
      else void closeTransport();
    };
    window.addEventListener('pagehide', leavePage);
    return () => {
      mounted.current = false;
      window.removeEventListener('pagehide', leavePage);
      void closeTransport();
    };
  }, [closeTransport, finish]);

  const showPendingBackground = useCallback(async (): Promise<void> => {
    const background = pendingBackground.current;
    if (!background) return;
    while (changingBackground.current) {
      const inFlight = changingBackground.current;
      if (inFlight.background === background) return inFlight.completed;
      if (pendingBackground.current !== background) return;
      await inFlight.completed;
    }
    if (pendingBackground.current !== background) return;
    const active = session.current;
    const signal = sceneController.current?.signal;
    if (!active || !signal || signal.aborted || !callVideoAvailable() || poseRestoration.current ||
      controller.current || pendingInterrupt.current || unconfirmedStop.current || textSubmission.current ||
      phaseRef.current !== 'connected' || connectedAt.current == null) return;
    pendingBackground.current = null;
    const stillRelevant = () => (background.epoch === undefined || background.epoch === interactionEpoch.current) &&
      background.stillRelevant?.() !== false;
    if (!stillRelevant()) {
      if (sceneRequest.current?.key === background.key && sceneRequest.current.epoch === background.epoch) sceneRequest.current = null;
      logDeveloperDiagnostic('avatar-call:visual-discarded', { stage: 'before-submit' }, 'debug', 'avatar-call');
      return;
    }
    let complete!: () => void;
    const completed = new Promise<void>((resolve) => { complete = resolve; });
    changingBackground.current = { background, completed };
    try {
      if (background.kind === 'appearance') {
        appearanceInFlight.current = active;
        const result = await api.switchAvatarCallAppearance(active.id, background.assetId, signal, background.transitionAssetId);
        if (!signal.aborted && session.current === active) {
          transitionCompleted.current = result.playedTransition;
          logDeveloperDiagnostic('avatar-call:visual-acknowledged', { kind: 'appearance', playedTransition: result.playedTransition }, 'debug', 'avatar-call');
          appliedReferences.current = { appearance: { key: background.key, description: background.description } };
          backgroundApplied.current = false;
          shownScene.current = '';
          shownSceneKey.current = '';
          presentedSceneKey.current = '';
        }
        return;
      }
      const video = videoHost.current?.querySelector('video') ?? null;
      if (video && !background.kind && !initialScene.current && !shownSceneKey.current && !Object.keys(appliedReferences.current).length) {
        initialScene.current = captureAvatarScene(video);
      }
      const waitForPresentation = background.kind ? undefined : observeAvatarScenePlayback(video);
      const reference = background.kind ? { kind: background.kind, description: background.description } : undefined;
      try {
        await api.setAvatarCallBackground(active.id, background.image, signal, reference);
      } catch (failure) {
        if (!(failure instanceof ApiError && failure.code === 'VIDU_BACKGROUND_FAILED' && failure.reason === 'render_failed') ||
          signal.aborted || session.current !== active || !stillRelevant() || !callVideoAvailable() ||
          sceneRequest.current?.key !== background.key || pendingBackground.current || controller.current ||
          userInputPending.current || Date.now() - lastVoiceSignal.current < 1_200) throw failure;
        logDeveloperDiagnostic('avatar-call:background-retry', { reason: 'render_failed' }, 'debug', 'avatar-call');
        await api.setAvatarCallBackground(active.id, background.image, signal, reference);
      }
      if (!signal.aborted && session.current === active) {
        logDeveloperDiagnostic('avatar-call:visual-acknowledged', { kind: background.kind ?? 'background' }, 'debug', 'avatar-call');
        if (background.kind) {
          appliedReferences.current[background.kind] = { key: background.key, description: background.description };
          return;
        }
        backgroundApplied.current = true;
        shownScene.current = background.description || '';
        shownSceneKey.current = background.key;
        presentedSceneKey.current = '';
        const submittedAt = performance.now();
        const presented = await waitForPresentation?.(signal, () => session.current === active &&
          stillRelevant() && videoHost.current?.querySelector('video') === video);
        if (presented && session.current === active) presentedSceneKey.current = background.key;
        if (!signal.aborted && session.current === active) {
          logDeveloperDiagnostic('avatar-call:background-presentation', {
            result: presented ? 'observed' : waitForPresentation ? 'unconfirmed' : 'unavailable',
            elapsedMs: Math.round(performance.now() - submittedAt),
          }, 'debug', 'avatar-call');
        }
      }
    } catch (failure) {
      if (!signal.aborted) {
        if (sceneRequest.current?.key === background.key) sceneRequest.current = null;
        logDeveloperDiagnostic('avatar-call:background-failed', { errorType: failure instanceof Error ? failure.name : 'unknown' });
      }
    } finally {
      if (appearanceInFlight.current === active) appearanceInFlight.current = null;
      changingBackground.current = null;
      complete();
      if (pendingBackground.current) void showPendingBackground();
    }
  }, [callVideoAvailable]);

  const readBranchName = useCallback(() => {
    const current = useChatStore.getState().getChat(chatId);
    return current?.messageBranchState?.activeBranchName ?? 'main';
  }, [chatId]);
  const cancelCurrentAction = useCallback((active: Session, keepRecentAction = false, finishPose = false) => {
    const action = activeAction.current;
    const deferred = finishPose && !action ? deferredPose.current : null;
    const sceneKey = shownSceneKey.current;
    const actionId = action?.sessionId === active.id ? action.id :
      deferred?.sessionId === active.id && deferred.branchName === readBranchName() && deferred.sceneKey === sceneKey ? deferred.id : undefined;
    if (!actionId) {
      return actionCancellation.current?.sessionId === active.id ? actionCancellation.current.actionId : undefined;
    }
    activeAction.current = null;
    window.clearTimeout(actionResetTimer.current);
    if (action && !keepRecentAction && recentAction.current?.text === action.text) recentAction.current = null;
    const host = videoHost.current;
    const video = host?.querySelector('video');
    const initial = initialScene.current;
    let cover: ReturnType<typeof coverAvatarPoseRestoration>;
    if (finishPose && video && !document.hidden && !changingBackground.current && !pendingBackground.current && !Object.keys(appliedReferences.current).length) {
      if (host && initial && sceneKey && presentedSceneKey.current === sceneKey) {
        cover = coverAvatarPoseRestoration(video, host, initial);
      }
    } else {
      finishPose = false;
    }
    // Losing the video track clears the displayed scene, but does not undo Vidu's background change.
    finishPose = finishPose && (!backgroundApplied.current || Boolean(cover));
    if (deferred && !finishPose) return;
    deferredPose.current = action?.finished && !finishPose
      ? { id: actionId, sessionId: active.id, branchName: action.branchName, sceneKey }
      : null;
    const cancellation = { sessionId: active.id, actionId };
    actionCancellation.current = cancellation;
    const restoration = finishPose ? { session: active, cancel: () => cover?.cancel() } : null;
    if (restoration) poseRestoration.current = restoration;
    const callSignal = sceneController.current?.signal;
    const sendCancellation = async (canRetry: boolean) => {
      if (callSignal?.aborted || session.current !== active || actionCancellation.current !== cancellation) return;
      try {
        const timeout = AbortSignal.timeout(finishPose ? 9_000 : 6_000);
        const { resetSent, sceneRestored } = await api.cancelAvatarCallAction(active.id, actionId,
          callSignal ? AbortSignal.any([timeout, callSignal]) : timeout, finishPose || undefined);
        if (callSignal?.aborted || session.current !== active) return;
        if (actionCancellation.current === cancellation) actionCancellation.current = null;
        logDeveloperDiagnostic('avatar-call:action-reset', { sent: resetSent }, 'debug', 'avatar-call');
        if (sceneRestored && cover) {
          cover.confirm();
          await cover.done;
        } else if (sceneRestored === false && sceneKey && session.current === active && shownSceneKey.current === sceneKey) {
          // A successful reset can clear the background even if its reapplication fails.
          presentedSceneKey.current = '';
          shownSceneKey.current = '';
          if (sceneRequest.current?.key === sceneKey) sceneRequest.current = null;
        }
      } catch (failure) {
        if (callSignal?.aborted || session.current !== active) return;
        logDeveloperDiagnostic('avatar-call:action-interrupt-failed',
          { errorType: failure instanceof Error ? failure.name : 'unknown' }, 'debug', 'avatar-call');
        const transientFailure = (failure instanceof ApiError && (failure.status ?? 0) >= 500)
          || failure instanceof TypeError || (failure instanceof DOMException && failure.name === 'TimeoutError');
        if (canRetry && transientFailure && navigator.onLine && !finishPose) {
          await new Promise<void>((resolve) => window.setTimeout(resolve, 400));
          await sendCancellation(false);
        }
      }
    };
    void sendCancellation(true).finally(() => {
      cover?.cancel();
      if (restoration && poseRestoration.current === restoration) {
        poseRestoration.current = null;
        void showPendingBackground();
      }
    });
    return actionId;
  }, [readBranchName, showPendingBackground]);

  const sendQuietAction = useCallback(async (active: Session, text: string, signal: AbortSignal, trigger: string, stillRelevant: () => boolean, id: string = uuidv4()) => {
    if (signal.aborted || session.current !== active || poseRestoration.current || !callVideoAvailable() || !stillRelevant()) return;
    const previousActionId = cancelCurrentAction(active, true);
    const action: NonNullable<typeof activeAction.current> = {
      id, sessionId: active.id, text, activityKey: activityKey.current, branchName: readBranchName(), stillRelevant,
    };
    deferredPose.current = null;
    activeAction.current = action;
    const { actionSent } = await api.sendAvatarCallAction(active.id, text, signal, action.id, previousActionId);
    const cancellation = actionCancellation.current;
    if (cancellation?.sessionId === active.id && cancellation.actionId === previousActionId) actionCancellation.current = null;
    if (activeAction.current !== action || session.current !== active || signal.aborted) return;
    if (actionSent === false && playbackRequest.current?.turnId !== action.id) activeAction.current = null;
    if (actionSent !== true || action.submitted) return;
    action.submitted = true;
    recentAction.current = { text, at: Date.now() };
    logDeveloperDiagnostic('avatar-call:action-submitted', { trigger }, 'debug', 'avatar-call');
  }, [callVideoAvailable, cancelCurrentAction, readBranchName]);

  const recheckActiveAction = useCallback(() => {
    const active = session.current;
    const action = activeAction.current;
    if (active && action?.sessionId === active.id && action.stillRelevant?.() === false) {
      cancelCurrentAction(active);
    }
  }, [cancelCurrentAction]);

  useEffect(() => {
    if (phase === 'connected') recheckActiveAction();
  }, [messages, phase, recheckActiveAction]);

  useEffect(() => {
    if (phase !== 'connected') return;
    let scheduled = false;
    let disposed = false;
    const scheduleActionCheck = () => {
      if (scheduled || !activeAction.current?.stillRelevant) return;
      scheduled = true;
      queueMicrotask(() => {
        scheduled = false;
        if (disposed) return;
        recheckActiveAction();
      });
    };
    const stopWatching = [
      useChatStore.subscribe((state, previous) => {
        if (state.chats !== previous.chats) scheduleActionCheck();
      }),
      useCharacterStore.subscribe((state, previous) => {
        if (state.characters !== previous.characters) scheduleActionCheck();
      }),
      useMessageStore.subscribe((state, previous) => {
        if (state.messages !== previous.messages || state.messageWindowsByChatId !== previous.messageWindowsByChatId) {
          scheduleActionCheck();
        }
      }),
    ];
    return () => {
      disposed = true;
      stopWatching.forEach((unsubscribe) => unsubscribe());
    };
  }, [phase, recheckActiveAction]);

  const showOpeningAction = useCallback(async function submitOpeningAction(): Promise<void> {
    const active = session.current;
    const signal = sceneController.current?.signal;
    const action = openingAction.current;
    const startedAt = connectedAt.current;
    if (!active || !signal || signal.aborted || !action || hasSpoken.current || phaseRef.current !== 'connected' ||
      startedAt == null || !callVideoAvailable()) return;
    const now = Date.now();
    const stillOpening: ReactionValidity = (ownSpeechClientKey) => Date.now() - startedAt <= 15_000 && action.stillRelevant(ownSpeechClientKey);
    if (!stillOpening()) {
      openingAction.current = undefined;
      return;
    }
    if (controller.current || pendingInterrupt.current || userInputPending.current || now - lastVoiceSignal.current < 1_200) return;
    const canOverlapBackground = action.independentOfBackground && !pendingBackground.current?.kind && !changingBackground.current?.background.kind;
    const referenceInFlight = !canOverlapBackground && Boolean(preparingOpeningReference.current || pendingBackground.current || changingBackground.current);
    const requiredReference = action.appearanceKey ?? (action.reaction?.utterance || action.independentOfBackground ? undefined : action.backgroundKey);
    if (requiredReference) {
      if (referenceInFlight) return;
      if (!visualReferenceIsReady(requiredReference)) {
        openingAction.current = undefined;
        return;
      }
    }
    if (action.reaction && !pendingReaction.current && now - startedAt >= 1_500) {
      openingAction.current = undefined;
      const outcome = await playReaction.current?.(action.reaction, {
        backgroundKey: action.appearanceKey ?? action.backgroundKey, stillRelevant: stillOpening, actionStillRelevant: action.stillRelevant,
        opening: true,
      });
      const approvedAction = action.text && outcome?.action;
      if (outcome && (approvedAction || action.effect) && !signal.aborted && session.current === active &&
        !hasSpoken.current && !openingAction.current && stillOpening()) {
        openingAction.current = { ...action, text: approvedAction, reaction: undefined, actionStillRelevant: outcome.actionStillRelevant };
        await submitOpeningAction();
      }
      return;
    }
    if (action.reaction || referenceInFlight) return;
    openingAction.current = undefined;
    if (action.actionStillRelevant?.() === false) return;
    if (action.effect) setVisualEffect(action.effect);
    if (!action.text) return;
    try {
      await sendQuietAction(active, action.text, signal, 'opening', action.actionStillRelevant ?? action.stillRelevant);
    } catch (failure) {
      if (!signal.aborted) logDeveloperDiagnostic('avatar-call:opening-action-failed', { errorType: failure instanceof Error ? failure.name : 'unknown' });
    }
  }, [callVideoAvailable, sendQuietAction, visualReferenceIsReady]);

  useEffect(() => {
    if (phase === 'connected' && videoReady && !transportPaused) {
      void showPendingBackground().then(showOpeningAction);
    }
  }, [phase, videoReady, transportPaused, showPendingBackground, showOpeningAction]);

  const prepareBackground = useCallback(async (
    plan: AvatarCallPerformance, epoch: number | undefined, assets: AvatarSceneAsset[], stillRelevant?: () => boolean, referenceSelected = false,
  ): Promise<boolean> => {
    const signal = sceneController.current?.signal;
    const asset = plan.asset ? assets[plan.asset - 1] : undefined;
    const kind = plan.referenceKind === 'background' ? undefined : plan.referenceKind;
    const description = asset?.description ?? (kind ? undefined : plan.scene);
    const key = avatarCallBackgroundKey(plan, assets);
    if (!signal || signal.aborted || !key || stillRelevant?.() === false) return false;
    if (visualReferenceIsReady(key)) return true;
    if (key === shownSceneKey.current) return false;
    if (key === sceneRequest.current?.key && epoch === sceneRequest.current.epoch &&
      sceneRequest.current.stillRelevant?.() !== false) return false;
    const request = { key, description, epoch, stillRelevant };
    sceneRequest.current = request;
    pendingBackground.current = null;
    const isCurrent = () => sceneRequest.current === request && !signal.aborted &&
      (epoch === undefined || epoch === interactionEpoch.current) && stillRelevant?.() !== false;
    const imageProfile = !asset && !kind && allowSceneGeneration ? avatarCallProfile(character, profiles, 'image') ?? undefined : undefined;
    try {
      const transition = kind === 'appearance' && plan.transition ? assets[plan.transition - 1] : undefined;
      let transitionAssetId = referenceSelected ? transition?.transitionAssetId : undefined;
      const { prepareAvatarCallBackground, reviewAvatarCallReference } = await import('../../services/avatarCallScene');
      if (!isCurrent()) return false;
      if (kind && description && !referenceSelected) {
        const textProfile = avatarCallProfile(character, profiles, 'text');
        if (!textProfile) return false;
        const { buildAvatarCallSituation } = await import('../../services/avatarCallSituation');
        const knownConversations = useChatStore.getState().chats;
        const current = knownConversations.find((item) => item.id === chatId) || chat;
        const characters = useCharacterStore.getState().characters;
        const speaker = characters.find((item) => item.id === character.id) || character;
        const situation = buildAvatarCallSituation({ chat: current, character: speaker, messages: currentMessages.current, characters, knownConversations,
          knownMessageWindows: useMessageStore.getState().messageWindowsByChatId });
        const decision = await reviewAvatarCallReference({
          profile: textProfile, situation, kind, description, signal,
          transition: transition?.transitionAssetId ? transition.description : undefined,
        });
        if (!decision.apply) return false;
        if (decision.applyTransition) transitionAssetId = transition?.transitionAssetId;
        if (!isCurrent()) return false;
      }
      if (kind === 'appearance') {
        if (!asset?.appearanceAssetId || epoch !== interactionEpoch.current) return false;
        pendingBackground.current = { ...request, kind, assetId: asset.appearanceAssetId, transitionAssetId };
        await showPendingBackground();
        return isCurrent() && visualReferenceIsReady(key);
      }
      const image = await prepareAvatarCallBackground({ chatId, plan, assets, signal, imageProfile, isCurrent });
      if (!isCurrent()) {
        if (!signal.aborted) logDeveloperDiagnostic('avatar-call:visual-discarded', { stage: 'after-preparation' }, 'debug', 'avatar-call');
        return false;
      }
      if (!image) return false;
      pendingBackground.current = { ...request, image, kind };
      setSceneNotice('');
      await showPendingBackground();
      return isCurrent() && visualReferenceIsReady(key);
    } catch (failure) {
      if (!signal.aborted && sceneRequest.current === request) {
        const current = isCurrent();
        sceneRequest.current = null;
        const code = failure instanceof Error ? (failure as PublicAiRequestError).diagnostic?.code : undefined;
        if (imageProfile && current) {
          setSceneNotice(code === 'AI_IMAGE_UPSTREAM_BALANCE_INSUFFICIENT'
            ? '图片供应商额度不足，继续使用当前背景。' : '新背景暂时无法生成，继续使用当前背景。');
        }
        logDeveloperDiagnostic('avatar-call:background-preparation-failed', { errorType: failure instanceof Error ? failure.name : 'unknown', code });
      }
      return false;
    } finally {
      if (sceneRequest.current === request && !isCurrent()) sceneRequest.current = null;
    }
  }, [allowSceneGeneration, character, chat, chatId, profiles, showPendingBackground, visualReferenceIsReady]);

  const selectedBranchName = chat.messageBranchState?.activeBranchName ?? 'main';
  const confirmReplyStopped = useCallback(async (active: Session) => {
    const stop = unconfirmedStop.current;
    if (!stop) return true;
    if (stop.sessionId !== active.id || pendingInterrupt.current) return false;
    stop.waitingForNetwork = false;
    pendingInterrupt.current = true;
    setInterrupting(true);
    try {
      await api.interruptAvatarCallReply(active.id, AbortSignal.timeout(6_000), stop.turnId);
      if (session.current !== active || unconfirmedStop.current !== stop) return false;
      unconfirmedStop.current = null;
      setStopNeedsRetry(false);
      setError(stop.recoveryNotice || '');
      return true;
    } catch (failure) {
      if (session.current === active) {
        const detail = failure instanceof Error ? failure.message : '未能停止播放';
        setError(`上一轮回复可能仍在播放。请重试停止后继续通话。${detail}`);
      }
      return false;
    } finally {
      pendingInterrupt.current = false;
      if (mounted.current) setInterrupting(false);
    }
  }, []);
  const speak = async (prompt: string, existingReply?: ReplayableAudio, planned?: {
    reaction: AvatarCallReaction; pcm: string; backgroundKey?: string; stillRelevant?: ReactionValidity; actionStillRelevant?: ReactionValidity; actionId?: string;
  }) => {
    const active = session.current;
    const startedAt = connectedAt.current;
    if (!active || startedAt == null || phaseRef.current !== 'connected' || controller.current ||
      pendingInterrupt.current || unconfirmedStop.current || !tts || !prompt.trim() || !callVideoAvailable()) return;
    const branchName = readBranchName();
    if (existingReply && (existingReply.sessionId !== active.id || existingReply.branchName !== branchName || replayAudio.current !== existingReply)) return;
    if (!existingReply) saveReplayAudio(null);
    const abort = new AbortController();
    controller.current = abort;
    let completeReply: (() => void) | undefined;
    replySettled.current = new Promise<void>((resolve) => { completeReply = resolve; });
    if (existingReply || planned) {
      releasePreparedMicrophone();
      cancelRecording();
      setLiveTranscript('');
    }
    setReplyStage(existingReply || planned ? 'synthesizing' : 'thinking');
    setError('');
    audioMeter.current?.clear();
    if (!existingReply && !planned) {
      interactionEpoch.current++;
      setVisualEffect(undefined);
      if (!changingBackground.current) {
        if (sceneRequest.current?.epoch !== undefined) sceneRequest.current = null;
        if (pendingBackground.current?.epoch !== undefined) pendingBackground.current = null;
      }
      hasSpoken.current = true;
      openingAction.current = undefined;
      setUserSubtitle(prompt.trim());
      setSubtitle('');
    }
    const pendingAction = activeAction.current;
    const preparedAction = pendingAction?.id === planned?.actionId && pendingAction?.sessionId === active.id ? pendingAction : null;
    const isUserReply = !planned && !existingReply;
    let previousActionId = preparedAction || isUserReply ? undefined : cancelCurrentAction(active, Boolean(planned));
    if (planned) {
      setSubtitle('');
    }
    let response = existingReply?.text ?? (planned ? prompt : '');
    let persisted = !planned;
    const turnId = planned?.actionId ?? uuidv4();
    let interruptedAudio: ReturnType<typeof monitorInterruptedAudioTail> | undefined;
    let earlyAction = Boolean(preparedAction);
    let replyAccepted = false;
    let takeReviewedAction: AvatarCallPerformance['takeReviewedAction'];
    let delivery = existingReply?.delivery;
    const cancelStaleSpeech = async (delivery: AvatarCallReplyDelivery) => {
      saveReplayAudio(null);
      response = '';
      persisted = false;
      if (existingReply) return '这条回复所依据的处境已更新，无法重播。请重新提问。';
      try {
        await delivery.withdrawUnplayedReply();
      } catch (failure) {
        logDeveloperDiagnostic('avatar-call:unplayed-reply-withdraw-failed', { errorType: failure instanceof Error ? failure.name : 'unknown' });
        return '通话处境已更新，已取消本轮播报。未能同步撤回旧回复，请稍后刷新。';
      }
      return planned ? '' : '通话处境已更新，已取消本轮播报。请重新提问。';
    };
    try {
      const replyStartedAt = performance.now();
      // Load code in parallel with the model. Never synthesize an unreviewed draft.
      const audioModule = isUserReply ? import('../../services/avatarCallAudio').catch((failure: unknown) => {
        logDeveloperDiagnostic('avatar-call:audio-preload-failed', { errorType: failure instanceof Error ? failure.name : 'unknown' });
        return undefined;
      }) : undefined;
      let expression: AvatarCallPerformance = planned?.reaction ?? {
        voiceStyle: existingReply?.voiceStyle,
        voiceDelivery: existingReply?.voiceDelivery,
      };
      let actionBackgroundKey = planned?.backgroundKey;
      let ownSpeechClientKey: string | undefined;
      let visualStillCurrent = planned ? () => planned.stillRelevant?.(ownSpeechClientKey) !== false : undefined;
      if (preparedAction && planned) {
        preparedAction.stillRelevant = () => (planned.actionStillRelevant ?? planned.stillRelevant)?.(ownSpeechClientKey) !== false;
      }
      let replyVisualStillCurrent: (() => boolean) | undefined;
      if (isUserReply) {
        const { collectAvatarSceneAssets, selectAvatarCallReplyReference } = await import('../../services/avatarCallScene');
        const epoch = interactionEpoch.current;
        const { references: observedReferences, stillCurrent: referencesStillCurrent } = readAppliedReferences();
        const camera = avatarCallCamera(character, observedReferences.appearance);
        const observedBackground = readPresentedBackground();
        replyVisualStillCurrent = () => observedBackground?.key === readPresentedBackground()?.key && referencesStillCurrent();
        const prior = priorSpeech.current;
        const previousTone = prior?.sessionId === active.id && prior.branchName === branchName
          ? [prior.voiceStyle?.replace(/在「[^」]*」前/g, '句中').replace(/[^一-龥，。；、： ]/g, '').slice(0, 80), prior.voiceDelivery?.pace, prior.voiceDelivery?.loudness].filter(Boolean).join('，') : '';
        const context = [
          previousTone ? '上一轮已播语气，仅供衔接，根据新对话自然变化。' + previousTone : '',
          observedBackground?.description ? `播放画面已确认的背景：${observedBackground.description}`
            : '当前背景尚未从播放画面确认，取景候选和渲染服务回执不能证明画面里有什么。',
          '即使建议更换背景，回复时的动作仍应适合当前画面，避免操作尚未出现在画面中的物件。',
          observedReferences.appearance && camera ? `渲染服务最近确认的角色造型，作为当前取景资料：${camera}`
            : `角色参考图取景资料只供判断画面可见范围：${camera || '未知'}`,
          '输出前按取景逐字复核动作，只写一次可见动作。只拍脸或取景未知时，限用脸部表情、头部小动作，或留空。把手抬到脸旁也属于手部动作。',
          recentAction.current ? `最近发给画面的动作提示（执行结果未确认，请避免重复）：${recentAction.current.text}` : '',
          observedReferences.garment?.description ? `渲染服务最近确认的服装参考：${observedReferences.garment.description}` : '',
          observedReferences.object?.description ? `渲染服务最近确认的手持物参考：${observedReferences.object.description}` : '',
        ].filter(Boolean).join('\n');
        // Keep the confirmed scene as context before restoration temporarily hides it from readers.
        previousActionId = cancelCurrentAction(active, false, true);
        const result = await onSend(prompt.trim(), abort.signal, { id: active.id, startedAt }, context);
        abort.signal.throwIfAborted();
        visualStillCurrent = result.sceneStillCurrent;
        expression = result;
        takeReviewedAction = result.takeReviewedAction;
        response = result.text;
        delivery = result.delivery;
        const sceneSignal = sceneController.current?.signal;
        const textProfile = avatarCallProfile(character, profiles, 'text');
        if (result.scene && sceneSignal && textProfile) {
          const selectionSignal = AbortSignal.any([sceneSignal, abort.signal]);
          const canSelect = () => !selectionSignal.aborted && epoch === interactionEpoch.current && readBranchName() === branchName &&
            delivery?.stillCurrent() !== false;
          void (async () => {
            try {
              const { buildAvatarCallSituation } = await import('../../services/avatarCallSituation');
              if (!canSelect()) return;
              const readSituation = () => {
                const knownConversations = useChatStore.getState().chats;
                const current = knownConversations.find((item) => item.id === chatId) || chat;
                const characters = useCharacterStore.getState().characters;
                const speaker = characters.find((item) => item.id === character.id) || character;
                return buildAvatarCallSituation({ chat: current, character: speaker, messages: currentMessages.current, characters, knownConversations,
                  knownMessageWindows: useMessageStore.getState().messageWindowsByChatId });
              };
              const situation = readSituation();
              const speaker = situation.generationInputs.speaker;
              const assets = collectAvatarSceneAssets(situation.sceneMessages, speaker.visualIdentity);
              const assetsKey = JSON.stringify(assets);
              // The draft is only a suggestion. Select using fresh evidence even
              // if committing the reply changed the role's reaction state.
              const isCurrent = () => {
                if (!canSelect()) return false;
                const current = readSituation();
                return current.activityKey === situation.activityKey && current.dialogueKey === situation.dialogueKey &&
                  current.callerRelationshipNote === situation.callerRelationshipNote &&
                  JSON.stringify(collectAvatarSceneAssets(current.sceneMessages, current.generationInputs.speaker.visualIdentity)) === assetsKey;
              };
              const canGenerate = allowSceneGeneration && Boolean(avatarCallProfile(speaker, profiles, 'image'));
              const selected = await selectAvatarCallReplyReference({ intent: result, profile: textProfile, assets, situation,
                callerLine: prompt.trim(), allowBackgroundGeneration: canGenerate, signal: selectionSignal });
              if (!selected || !isCurrent()) return;
              actionBackgroundKey = avatarCallBackgroundKey(selected, assets);
              await prepareBackground(selected, epoch, assets, isCurrent, true);
            } catch (failure) {
              if (canSelect()) logDeveloperDiagnostic('avatar-call:reply-reference-selection-failed', {
                errorType: failure instanceof Error ? failure.name : 'unknown',
              }, 'debug', 'avatar-call');
            }
          })();
        }
      }
      response = speechTextFromMessage(response).slice(0, 1600);
      abort.signal.throwIfAborted();
      if (!response.trim()) throw new Error('角色没有生成可朗读的回复');
      if (readBranchName() !== branchName) return;
      if (delivery?.stillCurrent() === false) throw new Error(await cancelStaleSpeech(delivery));
      const recording: ReplayableAudio = {
        sessionId: active.id, branchName, text: response,
        voiceStyle: expression.voiceStyle, voiceDelivery: expression.voiceDelivery, delivery,
        voiceStillCurrent: existingReply ? existingReply.voiceStillCurrent : delivery?.voiceStillCurrent,
      };
      const discardStaleVoice = () => {
        const { voiceStyle, voiceDelivery } = recording;
        const hasDirection = voiceStyle || (voiceDelivery?.pace && voiceDelivery.pace !== 'normal') ||
          (voiceDelivery?.loudness && voiceDelivery.loudness !== 'normal');
        if (planned || !hasDirection || recording.voiceStillCurrent?.() !== false) return false;
        recording.voiceStillCurrent = undefined;
        recording.voiceStyle = expression.voiceStyle = undefined;
        recording.voiceDelivery = expression.voiceDelivery = undefined;
        return true;
      };
      const staleVoice = discardStaleVoice();
      if (persisted && (!existingReply || staleVoice)) saveReplayAudio({ ...recording });
      const textReadyMs = performance.now() - replyStartedAt;
      const synthesize = async () => {
        setReplyStage('synthesizing');
        const { synthesizeAvatarPcm } = await audioModule ?? await import('../../services/avatarCallAudio');
        abort.signal.throwIfAborted();
        return synthesizeAvatarPcm(tts, character, response, language, abort.signal, recording);
      };
      if (playbackSuppressed.current && audio.current && audioEnabled.current) {
        interruptedAudio = monitorInterruptedAudioTail(() => audio.current?.getVolumeLevel() ?? 0);
      }
      const pcmSource = planned?.pcm ?? (staleVoice ? undefined : existingReply?.pcm) ?? synthesize();
      const actionStillCurrent = () => readBranchName() === branchName && callVideoAvailable() &&
        delivery?.stillCurrent() !== false && visualStillCurrent?.() !== false && replyVisualStillCurrent?.() !== false &&
        planned?.actionStillRelevant?.(ownSpeechClientKey) !== false;
      const isRepeatingAction = () => {
        const lastAction = recentAction.current;
        return Boolean(lastAction && lastAction.text === expression.action && Date.now() - lastAction.at < 5_000);
      };
      if (!playbackSuppressed.current && !planned && !existingReply && !takeReviewedAction && expression.action && !expression.actionRequiresScene &&
        !expression.scene && !isRepeatingAction() && !appearanceInFlight.current && !changingBackground.current &&
        !pendingBackground.current && !poseRestoration.current && audioEnabled.current && !autoplayBlocked.current && audio.current && actionStillCurrent()) {
        earlyAction = true;
        const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(2_000)]);
        void sendQuietAction(active, expression.action, signal, 'user-reply', actionStillCurrent, turnId).catch((failure: unknown) => {
          if (session.current !== active || abort.signal.aborted) return;
          logDeveloperDiagnostic('avatar-call:reply-action-send-failed', { errorType: failure instanceof Error ? failure.name : 'unknown' });
        });
      }
      let pcm = await pcmSource;
      let pcmReadyMs = performance.now() - replyStartedAt;
      abort.signal.throwIfAborted();
      if (readBranchName() !== branchName) return;
      const waitForPresentation = async () => {
        const deadline = performance.now() + AVATAR_CALL_REPLY_VIDEO_WAIT_MS;
        while (session.current === active && !abort.signal.aborted && readBranchName() === branchName &&
          (appearanceInFlight.current === active || poseRestoration.current?.session === active || !callVideoAvailable())) {
          setReplyStage('waiting-video');
          if (performance.now() >= deadline) {
            throw new Error(persisted ? '画面暂未恢复。已保留回复，恢复后可重试播放。' : '画面暂未恢复，已取消这次主动发言。');
          }
          await new Promise<void>((resolve) => window.setTimeout(resolve, 100));
        }
        abort.signal.throwIfAborted();
        return session.current === active && readBranchName() === branchName;
      };
      if (planned) {
        if (!await waitForPresentation()) return;
        ownSpeechClientKey = `call-speech-${active.id}-${++speechSequence.current}`;
        const stillCurrent = () => session.current === active && readBranchName() === branchName &&
          planned.stillRelevant?.(ownSpeechClientKey) !== false;
        if (!stillCurrent()) return;
        delivery = await onCharacterSpeech(response, abort.signal, { id: active.id, startedAt }, ownSpeechClientKey, stillCurrent);
        if (!delivery) return;
        persisted = true;
        abort.signal.throwIfAborted();
      }
      const replayDelivery = planned?.actionStillRelevant && delivery
        ? { ...delivery, stillCurrent: () => session.current === active && readBranchName() === branchName &&
          planned.actionStillRelevant?.(ownSpeechClientKey) !== false }
        : delivery;
      const waitForCurrentSpeech = async () => {
        if (earlyAction && activeAction.current?.id === turnId && !actionStillCurrent()) cancelCurrentAction(active);
        if (!await waitForPresentation() || session.current !== active || readBranchName() !== branchName) {
          if (planned && delivery) await cancelStaleSpeech(delivery);
          return false;
        }
        if (!delivery || delivery.stillCurrent()) return true;
        const message = await cancelStaleSpeech(delivery);
        if (message && session.current === active) setError(message);
        return false;
      };
      saveReplayAudio({ ...recording, pcm, delivery: replayDelivery });
      if (!await waitForCurrentSpeech()) return;
      if (discardStaleVoice()) {
        saveReplayAudio({ ...recording, delivery: replayDelivery });
        pcm = await synthesize();
        pcmReadyMs = performance.now() - replyStartedAt;
        abort.signal.throwIfAborted();
        saveReplayAudio({ ...recording, pcm, delivery: replayDelivery });
        if (!await waitForCurrentSpeech()) return;
      }
      if (interruptedAudio) {
        await interruptedAudio.wait(abort.signal);
        if (!await waitForCurrentSpeech()) return;
      }
      setReplyStage('sending');
      let firstAudibleAt: number | undefined;
      let lastAudibleAt: number | undefined;
      let outputStoppedAt: number | undefined;
      let effectShown = false;
      const actionReferenceReady = () => visualReferenceIsReady(actionBackgroundKey);
      const showReplyEffect = () => {
        if (effectShown || existingReply || !expression.visualEffect || abort.signal.aborted ||
          session.current !== active || visualStillCurrent?.() === false || replyVisualStillCurrent?.() === false ||
          planned?.actionStillRelevant?.(ownSpeechClientKey) === false) return;
        if (expression.actionRequiresScene && !actionReferenceReady()) return;
        effectShown = true;
        setVisualEffect(expression.visualEffect);
      };
      const collectPlayout = isDeveloperDiagnosticScopeEnabled('avatar-call');
      const watchedVideo = collectPlayout ? videoHost.current?.querySelector('video') : undefined;
      const watchedStream = watchedVideo?.srcObject;
      const samplePlayout = async (): Promise<AvatarCallPlayoutSample | undefined> => {
        const player = watchedVideo && videoHost.current?.querySelector('video') === watchedVideo &&
          watchedVideo.srcObject === watchedStream ? watchedVideo.getVideoPlaybackQuality?.() : undefined;
        const publisher = rtc.current?.remoteUsers.find((user) => user.audioTrack && user.audioTrack === audio.current);
        if (!publisher?.videoTrack || publisher.videoTrack !== videoTrack.current) return player ? { player } : undefined;
        try {
          const [audioStats, videoStats] = await Promise.all([
            inboundAvatarTrackStats(publisher.audioTrack), inboundAvatarTrackStats(publisher.videoTrack),
          ]);
          if (audioStats || videoStats || player) return { audio: audioStats, video: videoStats, player };
        } catch (failure) {
          if (session.current === active && !abort.signal.aborted) {
            logDeveloperDiagnostic('avatar-call:rtp-stats-unavailable', { errorType: failure instanceof Error ? failure.name : 'unknown' }, 'debug', 'avatar-call');
          }
          if (player) return { player };
        }
      };
      const playoutBefore = collectPlayout ? samplePlayout() : undefined;
      const playoutSamples: AvatarCallPlayoutSample[] = [];
      let nextPlayoutSampleAt = 0;
      let playoutSamplePending = false;
      const tracePlayout = async (stage: 'first-audio' | 'reply-ended') => {
        if (!playoutBefore) return;
        const [before, after] = await Promise.all([playoutBefore, samplePlayout()]);
        if (session.current !== active || abort.signal.aborted || !after) return;
        logDeveloperDiagnostic('avatar-call:rtp-playout', {
          stage,
          ...avatarCallPlayoutMetrics(before, after, stage === 'reply-ended' ? playoutSamples : undefined),
        }, 'debug', 'avatar-call');
      };
      const audibleThreshold = 0.012 * Math.min(1, avatarCallVoiceGain(expression.voiceDelivery));
      const readAudioConcealment = (track: IRemoteAudioTrack) => inboundAvatarTrackStats(track).catch((failure: unknown) => {
        logDeveloperDiagnostic('avatar-call:rtp-stats-unavailable', { errorType: failure instanceof Error ? failure.name : 'unknown' }, 'debug', 'avatar-call');
        return undefined;
      });
      let audioAtSpeechStart: ReturnType<typeof readAudioConcealment> | undefined;
      window.clearInterval(replyAudioProbe.current);
      const probeAudio = () => {
        if (abort.signal.aborted) return;
        const now = performance.now();
        const track = audio.current;
        const listen = audioEnabled.current && !autoplayBlocked.current && !playbackSuppressed.current;
        // The SDK can still report incoming audio while its player is stopped.
        const outputStopped = listen && track?.isPlaying === false;
        outputStoppedAt = outputStopped ? outputStoppedAt ?? now : undefined;
        const level = listen && !outputStopped ? track?.getVolumeLevel() || 0 : 0;
        recordAudioLevel('avatar', level);
        if (outputStoppedAt !== undefined && now - outputStoppedAt >= AVATAR_CALL_OUTPUT_STOP_GRACE_MS &&
          playbackRequest.current?.controller === abort) {
          setSubtitle(response);
          void interruptReply(audioOutputStoppedNotice);
          return;
        }
        if (collectPlayout && firstAudibleAt !== undefined && now >= nextPlayoutSampleAt &&
          !playoutSamplePending && playoutSamples.length < 80) {
          nextPlayoutSampleAt = now + 750;
          playoutSamplePending = true;
          void samplePlayout().then(sample => {
            if (sample && !abort.signal.aborted && session.current === active) playoutSamples.push(sample);
          }).finally(() => { playoutSamplePending = false; });
        }
        if (level <= audibleThreshold) return;
        if (firstAudibleAt === undefined) {
          const currentPlayback = playbackRequest.current;
          if (currentPlayback?.controller === abort) currentPlayback.audibleTrack = track ?? undefined;
          if (track) audioAtSpeechStart = readAudioConcealment(track);
          firstAudibleAt = now;
          window.clearInterval(replyAudioProbe.current);
          replyAudioProbe.current = window.setInterval(probeAudio, AVATAR_PLAYING_PROBE_MS);
          setReplyStage('playing');
          setSubtitle(response);
          showReplyEffect();
          logDeveloperDiagnostic('avatar-call:reply-audio', { textReadyMs: Math.round(textReadyMs), pcmReadyMs: Math.round(pcmReadyMs), submittedMs: Math.round(submittedMs), audibleMs: Math.round(now - replyStartedAt) });
          void tracePlayout('first-audio');
        }
        lastAudibleAt = now;
      };
      replyAudioProbe.current = window.setInterval(probeAudio, AVATAR_FIRST_AUDIO_PROBE_MS);
      const repeatingAction = isRepeatingAction();
      const awaitingScene = expression.actionRequiresScene && !actionReferenceReady();
      const staleVisual = Boolean(expression.action && !actionStillCurrent());
      const approvedAction = takeReviewedAction?.() ?? true;
      const actionAlreadySubmitted = activeAction.current?.id === turnId && activeAction.current.submitted;
      // The reply can carry the same action ID while the early request is still uncertain.
      const action = actionAlreadySubmitted || existingReply || repeatingAction || awaitingScene || staleVisual || !approvedAction ? undefined : expression.action;
      if (!actionAlreadySubmitted && expression.action && !action) {
        logDeveloperDiagnostic('avatar-call:action-skipped', {
          reason: existingReply ? 'replay' : staleVisual ? 'situation-changed' : repeatingAction ? 'repeated'
            : awaitingScene ? 'scene-unconfirmed' : 'action-review-incomplete',
        }, 'debug', 'avatar-call');
      }
      if (!audioEnabled.current || autoplayBlocked.current || !audio.current) setSubtitle(response);
      if (action && activeAction.current?.id !== turnId) activeAction.current = {
        id: turnId, sessionId: active.id, text: action, branchName,
        activityKey: planned ? activityKey.current : null,
        stillRelevant: planned ? () => (planned.actionStillRelevant ?? planned.stillRelevant)?.(ownSpeechClientKey) !== false : visualStillCurrent,
      };
      const playback: NonNullable<typeof playbackRequest.current> = {
        controller: abort, turnId, text: response, blocked: autoplayBlocked.current, trackLost: false,
      };
      // Once submitted, replay reproduces the same audio the caller heard.
      if (recording.voiceStillCurrent) saveReplayAudio({ ...recording, pcm, delivery: replayDelivery, voiceStillCurrent: undefined });
      playbackRequest.current = playback;
      if (playbackSuppressed.current) {
        playbackSuppressed.current = false;
        playRemoteAudio();
      }
      // Start sampling before the reply is sent so a missing opening can count as loss.
      const submittedAudioTrack = audioEnabled.current ? audio.current : null;
      let audioBeforeReply: Awaited<ReturnType<typeof readAudioConcealment>>;
      if (submittedAudioTrack) {
        void readAudioConcealment(submittedAudioTrack).then((stats) => { audioBeforeReply = stats; });
      }
      const submittedMs = performance.now() - replyStartedAt;
      const transport = await api.sendAvatarCallReply(
        active.id, response, pcm, abort.signal, action, collectPlayout || undefined, turnId, previousActionId,
      );
      replyAccepted = true;
      const cancellation = actionCancellation.current;
      if (cancellation?.sessionId === active.id && cancellation.actionId === previousActionId) actionCancellation.current = null;
      const acknowledgedAt = performance.now();
      abort.signal.throwIfAborted();
      if (!audioEnabled.current || autoplayBlocked.current || !audio.current) showReplyEffect();
      if (transport.timing && !abort.signal.aborted && session.current === active) {
        logDeveloperDiagnostic('avatar-call:reply-send-timing', transport.timing, 'debug', 'avatar-call');
      }
      const currentAction = activeAction.current;
      if ((action || earlyAction) && currentAction?.id === turnId) {
        if (transport.actionSent === false) activeAction.current = null;
        if (transport.actionSent === true && !currentAction.submitted) {
          currentAction.submitted = true;
          const { text } = currentAction;
          recentAction.current = { text, at: Date.now() };
          logDeveloperDiagnostic('avatar-call:action-submitted', { trigger: planned ? 'proactive-reply' : 'user-reply' }, 'debug', 'avatar-call');
        }
      }
      if (firstAudibleAt === undefined) setReplyStage('waiting-audio');
      const duration = avatarCallPcmDurationMs(pcm);
      let playout: ReturnType<typeof avatarCallReplyPlayout> = 'pending';
      while (audioEnabled.current && !playback.blocked && !playback.trackLost && !abort.signal.aborted) {
        playout = avatarCallReplyPlayout(performance.now(), acknowledgedAt, duration, firstAudibleAt, lastAudibleAt, outputStoppedAt);
        if (playout !== 'pending') break;
        await new Promise<void>((resolve) => window.setTimeout(resolve, 100));
      }
      abort.signal.throwIfAborted();
      void tracePlayout('reply-ended');
      if (playout === 'finished' && activeAction.current?.id === turnId) activeAction.current.finished = true;
      setSubtitle(response);
      const audibleTrack = playback.audibleTrack;
      if (playout === 'finished' && audioEnabled.current && audibleTrack && audibleTrack === audio.current && audioAtSpeechStart) {
        const samples = await Promise.race([
          Promise.all([audioAtSpeechStart, readAudioConcealment(audibleTrack)]),
          new Promise<undefined>((resolve) => window.setTimeout(resolve, 250)),
        ]);
        abort.signal.throwIfAborted();
        if (samples && audioEnabled.current && audibleTrack === audio.current) {
          const [atSpeechStart, afterReply] = samples;
          const beforeReply = audibleTrack === submittedAudioTrack ? audioBeforeReply : undefined;
          if (avatarCallAudioNeedsReplay(atSpeechStart, afterReply, duration, beforeReply)) {
            await interruptReply('上一轮语音可能缺了一段。可以重试播放。');
            return;
          }
        }
      }
      if (audioEnabled.current) {
        const recoveryNotice = playback.blocked ? '声音被浏览器阻止。开启声音后可以重试播放。'
          : playback.trackLost ? audioTrackInterruptedNotice
          : !audio.current ? '未收到数字人音轨。音轨接通后可以重试播放。'
          : playout === 'output-stopped' ? audioOutputStoppedNotice
          : playout === 'no-sound' ? '已收到数字人音轨，但没有检测到声音。可以重试播放上一轮回复。'
          : playout === 'overrun' ? '这一轮语音长时间未结束，已停止播放。可以重试播放上一轮回复。'
          : undefined;
        if (recoveryNotice) {
          await interruptReply(recoveryNotice);
          return;
        }
      }
      if (session.current === active) {
        const finishedAction = activeAction.current?.id === turnId;
        if (playout === 'finished' && (finishedAction || deferredPose.current)) {
          // Leave time for the user to take the next turn before a full scene reset.
          window.clearTimeout(actionResetTimer.current);
          actionResetTimer.current = window.setTimeout(() => {
            if (session.current !== active || (activeAction.current && activeAction.current.id !== turnId)) return;
            const userTakingTurn = textSubmission.current || hasTextDraft.current ||
              Date.now() - lastVoiceSignal.current < idlePoseResetDelayMs;
            cancelCurrentAction(active, true, !userTakingTurn && readBranchName() === branchName);
          }, idlePoseResetDelayMs);
        } else if (finishedAction && !audioEnabled.current) {
          // Local mute hides the audio tail even though the avatar is still rendering this reply.
          const expectedEnd = firstAudibleAt === undefined ? acknowledgedAt : firstAudibleAt + duration;
          const expiresAt = Math.max(acknowledgedAt, expectedEnd) + AVATAR_CALL_PLAYBACK_GRACE_MS;
          window.clearTimeout(actionResetTimer.current);
          actionResetTimer.current = window.setTimeout(() => {
            if (session.current === active && activeAction.current?.id === turnId) cancelCurrentAction(active, true);
          }, Math.max(0, expiresAt - performance.now()));
        }
      }
      if (playout === 'finished') {
        priorSpeech.current = { sessionId: active.id, branchName, voiceStyle: recording.voiceStyle, voiceDelivery: recording.voiceDelivery };
        saveReplayAudio(null);
      }
      if (!planned && !existingReply) lastUserReplyAt.current = Date.now();
    } catch (failure) {
      const closedDuringUserReply = isUserReply && abort.signal.aborted && session.current !== active;
      if (persisted && playbackRequest.current?.controller !== abort && delivery &&
        (closedDuringUserReply || (planned && (abort.signal.aborted || !delivery.stillCurrent())))) {
        const message = await cancelStaleSpeech(delivery);
        if (message && !abort.signal.aborted && session.current === active) setError(message);
        return;
      }
      if (!abort.signal.aborted) {
        if (persisted && playbackRequest.current?.controller !== abort && delivery?.stillCurrent() === false) {
          const message = await cancelStaleSpeech(delivery);
          if (session.current === active) setError(message);
          return;
        }
        if (response && persisted) setSubtitle(response);
        const message = failure instanceof Error ? failure.message : '这一轮通话失败';
        // A failed upload can still have delivered part of its audio. Stop that
        // turn before allowing another reply to start on the same remote track.
        if (playbackRequest.current?.controller === abort) await interruptReply(message);
        else setError(message);
      }
    } finally {
      interruptedAudio?.stop();
      if (earlyAction && !replyAccepted && session.current === active && activeAction.current?.id === turnId) cancelCurrentAction(active);
      takeReviewedAction?.();
      window.clearInterval(replyAudioProbe.current);
      if (playbackRequest.current?.controller === abort) playbackRequest.current = null;
      controller.current = null;
      replySettled.current = null;
      completeReply?.();
      if (mounted.current) setReplyStage(null);
      void showPendingBackground();
    }
  };
  const interruptReply = useCallback(async (recoveryNotice?: string, waitingForNetwork = false) => {
    const reply = controller.current;
    const active = session.current;
    if (!reply || !active || pendingInterrupt.current) return false;
    const playback = playbackRequest.current;
    const startedPlayback = playback?.controller === reply;
    interactionEpoch.current++;
    setVisualEffect(undefined);
    openingAction.current = undefined;
    if (pendingBackground.current?.epoch !== undefined) pendingBackground.current = null;
    if (sceneRequest.current?.epoch !== undefined) sceneRequest.current = null;
    lastUserReplyAt.current = 0;
    if (!recoveryNotice) {
      saveReplayAudio(null);
    }
    if (startedPlayback) {
      window.clearInterval(replyAudioProbe.current);
      playbackSuppressed.current = true;
      audio.current?.stop();
      const action = activeAction.current;
      if (action?.sessionId === active.id && action.id === playback.turnId) {
        activeAction.current = null;
        if (recentAction.current?.text === action.text) recentAction.current = null;
        deferredPose.current = { id: action.id, sessionId: active.id, branchName: action.branchName, sceneKey: shownSceneKey.current };
      }
      unconfirmedStop.current = { sessionId: active.id, turnId: playback.turnId, recoveryNotice, waitingForNetwork };
      setStopNeedsRetry(true);
    }
    reply.abort();
    if (!startedPlayback) {
      cancelCurrentAction(active);
      return true;
    }
    if (waitingForNetwork) {
      setError(recoveryNotice || '');
      return true;
    }
    return confirmReplyStopped(active);
  }, [cancelCurrentAction, confirmReplyStopped, saveReplayAudio]);

  const updatePlaybackConnectivity = useCallback((available: boolean) => {
    const active = session.current;
    if (!active || phaseRef.current !== 'connected') return;
    if (available) {
      if (unconfirmedStop.current?.waitingForNetwork) void confirmReplyStopped(active);
      return;
    }
    const playback = playbackRequest.current;
    if (!playback || playback.controller !== controller.current || playback.controller.signal.aborted) return;
    setSubtitle(playback.text);
    void interruptReply(networkInterruptedNotice, true);
  }, [confirmReplyStopped, interruptReply]);

  useEffect(() => {
    const updateConnectivity = () => {
      setOnline(navigator.onLine);
      updatePlaybackConnectivity(callTransportAvailable(rtc.current));
    };
    window.addEventListener('online', updateConnectivity);
    window.addEventListener('offline', updateConnectivity);
    updateConnectivity();
    return () => {
      window.removeEventListener('online', updateConnectivity);
      window.removeEventListener('offline', updateConnectivity);
    };
  }, [updatePlaybackConnectivity]);
  const handleAudioTrackLoss = (track: IRemoteAudioTrack, unpublished: boolean) => {
    const playback = playbackRequest.current;
    if (!playback || !audioEnabled.current || playback.controller.signal.aborted) return;
    const interruptedPlayback = playback.audibleTrack === track;
    if (!interruptedPlayback && !unpublished) return;
    playback.trackLost = true;
    setSubtitle(playback.text);
    if (interruptedPlayback) void interruptReply(audioTrackInterruptedNotice);
  };
  playReaction.current = async (reaction, { backgroundKey, stillRelevant, actionStillRelevant, referencePreparation, opening }) => {
    const sceneSignal = sceneController.current?.signal;
    if (!sceneSignal || pendingReaction.current) return;
    const active = session.current;
    if (!active) return;
    const preparation = new AbortController();
    const signal = AbortSignal.any([sceneSignal, preparation.signal]);
    const epoch = interactionEpoch.current;
    const voiceAt = lastVoiceSignal.current;
    const valid = () => !signal.aborted && session.current === active && !controller.current && !pendingInterrupt.current &&
      !unconfirmedStop.current && !userInputPending.current &&
      phaseRef.current === 'connected' && callVideoAvailable() && voiceAt === lastVoiceSignal.current &&
      epoch === interactionEpoch.current && stillRelevant?.() !== false;
    if (!valid()) return;
    pendingReaction.current = preparation;
    let approvedAction: string | undefined;
    let actionId: string | undefined;
    let handedOff = false;
    const { references, stillCurrent: referencesStillCurrent } = readAppliedReferences();
    const pendingReference = referencePreparation ?? changingBackground.current?.completed;
    let referencePending = Boolean(pendingReference);
    const referenceReady = pendingReference?.then(() => { referencePending = false; });
    const independentAction = !reaction.actionRequiresScene &&
      (!reaction.referenceKind || reaction.referenceKind === 'background');
    const canOverlapBackground = () => independentAction && !changingBackground.current?.background.kind && !pendingBackground.current?.kind;
    const reviewedActionStillRelevant: ReactionValidity = (ownSpeechClientKey) =>
      (!referencePending || canOverlapBackground()) &&
      referencesStillCurrent() && (!reaction.actionRequiresScene || visualReferenceIsReady(backgroundKey)) &&
      (actionStillRelevant ?? stillRelevant)?.(ownSpeechClientKey) !== false;
    try {
      const review = await reaction.reviewPerformance?.(signal, {
        background: readPresentedBackground()?.description,
        appearance: references.appearance?.description,
        garment: references.garment?.description,
        object: references.object?.description,
        camera: avatarCallCamera(character, references.appearance),
        transitionCompleted: transitionCompleted.current,
      }, valid);
      if (!valid()) return;
      approvedAction = review?.action ? reaction.action : undefined;
      const response = speechTextFromMessage(review?.line ?? reaction.utterance ?? '');
      const awaitingReplay = () => replayAudio.current?.branchName === readBranchName();
      if (!review?.speech || !tts || !response || awaitingReplay() || (reaction.transition && !transitionCompleted.current)) {
        return { action: approvedAction, actionStillRelevant: reviewedActionStillRelevant };
      }
      const { synthesizeAvatarPcm } = await import('../../services/avatarCallAudio');
      if (!valid()) return;
      const pcmSource = synthesizeAvatarPcm(tts, character, response, language, signal, reaction);
      let voiceReady = false;
      const actionReady = () => valid() && reviewedActionStillRelevant() && !poseRestoration.current && (
        canOverlapBackground() || (!changingBackground.current && !pendingBackground.current && (!backgroundKey || visualReferenceIsReady(backgroundKey)))
      );
      const prepareAction = () => {
        const lastAction = recentAction.current;
        if (actionId || voiceReady || pendingReaction.current !== preparation || !approvedAction || !actionReady() ||
          !audioEnabled.current || autoplayBlocked.current || !audio.current ||
          (lastAction?.text === approvedAction && Date.now() - lastAction.at < 5_000)) return;
        const id = uuidv4();
        actionId = id;
        const actionSignal = AbortSignal.any([signal, AbortSignal.timeout(2_000)]);
        void sendQuietAction(active, approvedAction, actionSignal, 'proactive-reply', actionReady, id).catch((failure: unknown) => {
          if (session.current !== active || signal.aborted) return;
          logDeveloperDiagnostic('avatar-call:proactive-action-send-failed', { errorType: failure instanceof Error ? failure.name : 'unknown' });
        });
      };
      // An independent gesture can start while an ordinary background renders.
      prepareAction();
      // A scene-dependent gesture can still become eligible during synthesis.
      if (referenceReady) void referenceReady.then(prepareAction);
      const pcm = await pcmSource;
      voiceReady = true;
      // The approved opening gesture can share the audio when its requested background is nearly ready.
      if (opening && approvedAction && reaction.actionRequiresScene && referencePending && referenceReady &&
        changingBackground.current?.background.key === backgroundKey && valid()) {
        let timer: number | undefined;
        try {
          await Promise.race([
            referenceReady,
            new Promise<void>((resolve) => { timer = window.setTimeout(resolve, openingActionSceneWaitMs); }),
          ]);
        } finally {
          window.clearTimeout(timer);
        }
      }
      if (valid() && !awaitingReplay()) {
        handedOff = true;
        await speak(response, undefined, {
          reaction: { ...reaction, action: approvedAction }, pcm, backgroundKey, stillRelevant,
          actionStillRelevant: reviewedActionStillRelevant, actionId,
        });
      }
    } catch (failure) {
      if (!signal.aborted) logDeveloperDiagnostic('avatar-call:character-speech-failed', { errorType: failure instanceof Error ? failure.name : 'unknown' });
      return valid() ? { action: actionId ? undefined : approvedAction, actionStillRelevant: reviewedActionStillRelevant } : undefined;
    } finally {
      if (!handedOff && actionId && session.current === active && activeAction.current?.id === actionId) cancelCurrentAction(active);
      if (pendingReaction.current === preparation) pendingReaction.current = null;
    }
  };

  const speech = useSpeechInput({
    profile: stt ?? undefined, disabled: phase !== 'connected' || !videoReady || transportPaused || busy || stopNeedsRetry || !micEnabled || textInputOpen, autoStop: true, language,
    takePreparedStream,
    getBaseText: () => '',
    onTranscript: setLiveTranscript,
    onUtteranceStart: () => {
      pendingReaction.current?.abort();
      if (session.current) cancelCurrentAction(session.current);
    },
    onLevel: (level) => {
      if (level >= .012) lastVoiceSignal.current = Date.now();
      recordAudioLevel('mic', level);
    },
    onFinalized: (text) => {
      setLiveTranscript('');
      if (text.trim()) void speak(text);
    },
    onError: setError,
    onFallbackNotice: setSpeechNotice,
    onStartError: (message) => {
      releasePreparedMicrophone();
      setLiveTranscript('');
      setMicIssue(message);
      setMicEnabled(false);
    },
  });
  const { cancelRecording, startRecording, isRecording, isStarting, isTranscribing } = speech;
  userInputPending.current = textSubmission.current || textInputOpen || (!stt && Boolean(input.trim())) || isTranscribing || Boolean(liveTranscript.trim());
  useEffect(() => {
    if (phase === 'connected' && videoReady && !transportPaused && micEnabled && stt && !textInputOpen && !stopNeedsRetry &&
      !busy && !isRecording && !isStarting && !isTranscribing) {
      void startRecording();
    }
  }, [phase, videoReady, transportPaused, micEnabled, stt, textInputOpen, stopNeedsRetry, busy, isRecording, isStarting, isTranscribing, startRecording]);
  useEffect(() => {
    if (phase === 'connecting' || (phase === 'connected' && !videoReady && connectedAt.current == null && !transportPaused)) return;
    if (phase !== 'connected' || !videoReady || transportPaused) {
      cancelRecording();
      if (transportPaused) setLiveTranscript('');
    }
  }, [phase, videoReady, transportPaused, cancelRecording]);

  useEffect(() => {
    const signal = sceneController.current?.signal;
    if (phase !== 'connected' || !videoReady || transportPaused || !signal) return;
    const reconsider = async () => {
      const active = session.current;
      const quiet = () => Boolean(active && active === session.current && !signal.aborted && !openingPlanning.current && !controller.current && !pendingInterrupt.current && !unconfirmedStop.current &&
        callVideoAvailable() && Date.now() - lastVoiceSignal.current > 1_200);
      if (!active || !quiet() || ambientPlanning.current) return;
      const planning = Symbol();
      ambientPlanning.current = planning;
      let attemptedKey: string | undefined;
      try {
        const [{ buildAvatarCallSituation }, { collectAvatarSceneAssets, planAvatarScene }] = await Promise.all([
          import('../../services/avatarCallSituation'), import('../../services/avatarCallScene'),
        ]);
        if (!quiet()) return;
        const readSituation = (ownSpeechClientKey?: string) => {
          const knownConversations = useChatStore.getState().chats;
          const currentChat = knownConversations.find(({ id }) => id === chatId) || chat;
          const characters = useCharacterStore.getState().characters;
          const speaker = characters.find(({ id }) => id === character.id) || character;
          return buildAvatarCallSituation({ chat: currentChat, character: speaker, characters, messages: currentMessages.current, knownConversations,
            ownSpeechClientKey,
            knownMessageWindows: useMessageStore.getState().messageWindowsByChatId });
        };
        const situation = readSituation();
        const key = situation.activityKey;
        const branch = readBranchName();
        const currentAction = activeAction.current;
        if (currentAction?.sessionId === active.id && (currentAction.branchName !== branch ||
          (currentAction.activityKey !== null && currentAction.activityKey !== key) ||
          currentAction.stillRelevant?.() === false)) {
          cancelCurrentAction(active);
        }
        const previous = activityKey.current;
        const epoch = interactionEpoch.current;
        const pauseDue = key === previous && lastUserReplyAt.current > 0 &&
          Date.now() - Math.max(lastUserReplyAt.current, lastVoiceSignal.current) > 20_000 &&
          checkedPauseEpoch.current !== epoch && !userInputPending.current;
        if (key === previous && !pauseDue) return;
        const profile = avatarCallProfile(situation.generationInputs.speaker, profiles, 'text');
        if (previous === null || !profile) {
          activityKey.current = key;
          return;
        }
        const assets = collectAvatarSceneAssets(situation.sceneMessages, situation.generationInputs.speaker.visualIdentity);
        const stillRelevant: ReactionValidity = (ownSpeechClientKey) => {
          if (interactionEpoch.current !== epoch || readBranchName() !== branch) return false;
          const current = readSituation(ownSpeechClientKey);
          return current.activityKey === key && current.reactionKey === situation.reactionKey &&
            current.dialogueKey === situation.dialogueKey;
        };
        if (pauseDue) checkedPauseEpoch.current = epoch;
        else attemptedKey = key;
        const trigger = pauseDue ? 'pause' : 'world-change';
        const plan = await planAvatarScene({ situation, profile, assets, signal, trigger,
          previousScene: readPresentedBackground()?.description, camera: avatarCallCamera(character, appliedReferences.current.appearance) });
        if (!quiet() || (pauseDue && userInputPending.current)) return;
        if (!stillRelevant()) {
          if (pauseDue && retriedPauseEpoch.current !== epoch && interactionEpoch.current === epoch &&
            readBranchName() === branch && readSituation().activityKey === key) {
            retriedPauseEpoch.current = epoch;
            checkedPauseEpoch.current = undefined;
            logDeveloperDiagnostic('avatar-call:pause-plan-context-changed', {}, 'debug', 'avatar-call');
          }
          return;
        }
        activityKey.current = key;
        // The plan is handled even if its media is still pending. A different
        // activity may start planning while the old image is being generated.
        ambientPlanning.current = null;
        const isBackground = !plan.referenceKind || plan.referenceKind === 'background';
        const followLocation = !pauseDue && isBackground &&
          Boolean(situation.scene.latestRecordedActivity?.location || situation.scene.currentPresence.location);
        const sceneStillRelevant = followLocation ? () => {
          const current = readSituation();
          return readBranchName() === branch && current.sceneKey === situation.sceneKey &&
            current.callerRelationshipNote === situation.callerRelationshipNote;
        } : stillRelevant;
        const prepareScene = () => prepareBackground(plan, followLocation ? undefined : epoch, assets, sceneStillRelevant);
        const appearance = plan.referenceKind === 'appearance';
        const reviewAfterReference = appearance || (plan.actionRequiresScene && !plan.utterance);
        let background = reviewAfterReference ? prepareScene() : undefined;
        if (background && (!(await background) || !quiet() || !stillRelevant())) return;
        const waitForScene = !appearance && (plan.actionRequiresScene || (isBackground && Boolean(plan.asset && assets[plan.asset - 1])));
        let approvedAction: string | undefined;
        let actionStillRelevant: ReactionValidity | undefined;
        if ((plan.utterance || plan.action) && !userInputPending.current) {
          background ??= prepareScene();
          const outcome = await playReaction.current?.(plan, {
            backgroundKey: appearance || waitForScene ? avatarCallBackgroundKey(plan, assets) : undefined,
            stillRelevant,
            referencePreparation: background,
          });
          if (!outcome) return;
          approvedAction = outcome.action;
          actionStillRelevant = outcome.actionStillRelevant;
        }
        const actionIsCurrent = () => stillRelevant() && actionStillRelevant?.() !== false;
        const sendApprovedAction = async () => {
          if (!approvedAction || approvedAction === recentAction.current?.text || userInputPending.current ||
            !quiet() || !actionIsCurrent()) return;
          await sendQuietAction(active, approvedAction, signal, trigger, actionIsCurrent);
          approvedAction = undefined;
        };
        if (waitForScene && isBackground && !plan.actionRequiresScene) await sendApprovedAction();
        if (waitForScene && !(await (background ?? prepareScene()))) return;
        if (!quiet() || !stillRelevant()) return;
        if (!userInputPending.current && actionIsCurrent()) {
          if (plan.visualEffect) setVisualEffect(plan.visualEffect);
          await sendApprovedAction();
        }
        if (!background && !waitForScene && quiet() && stillRelevant()) {
          await prepareScene();
        }
      } catch (failure) {
        if (!signal.aborted) {
          if (ambientPlanning.current === planning && attemptedKey !== undefined) activityKey.current = attemptedKey;
          logDeveloperDiagnostic('avatar-call:world-reaction-failed', { errorType: failure instanceof Error ? failure.name : 'unknown' });
        }
      } finally {
        if (ambientPlanning.current === planning) ambientPlanning.current = null;
      }
    };
    void reconsider();
    const timer = window.setInterval(() => { void reconsider(); }, 5_000);
    return () => window.clearInterval(timer);
  }, [callVideoAvailable, cancelCurrentAction, character, chat, chatId, phase, prepareBackground, profiles, readBranchName, readPresentedBackground, sendQuietAction, transportPaused, tts, videoReady]);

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
      void showOpeningAction();
    };
    tick();
    const clock = window.setInterval(tick, 1000);
    let lastHeartbeat = Date.now();
    const heartbeat = window.setInterval(() => {
      void api.keepAvatarCallAlive(active.id, connectedAt.current != null).then(() => { lastHeartbeat = Date.now(); }).catch(() => {
        if (Date.now() - lastHeartbeat < 15_000) return;
        cancelRecording();
        void finish('与服务器的连接已断开');
      });
    }, 8000);
    return () => { window.clearInterval(clock); window.clearInterval(heartbeat); };
  }, [phase, cancelRecording, finish, showOpeningAction]);

  const insufficientPoints = Boolean(quote && quote.availablePoints < quote.reservedPoints);
  const start = async () => {
    if (!provider || !model || !tts || !quote || browserIssue || insufficientPoints || phase !== 'preview' || !navigator.onLine) return;
    const startedAt = performance.now();
    setError('');
    setSceneNotice('');
    setSpeechNotice('');
    setMicIssue('');
    autoplayBlocked.current = false;
    setSoundBlocked(false);
    setHasAudioTrack(false);
    setReconnecting(false);
    changePhase('connecting');
    sceneController.current?.abort();
    const backgroundController = new AbortController();
    sceneController.current = backgroundController;
    sceneRequest.current = null;
    pendingBackground.current = null;
    shownScene.current = '';
    backgroundApplied.current = false;
    appliedReferences.current = {};
    transitionCompleted.current = false;
    shownSceneKey.current = '';
    presentedSceneKey.current = '';
    recentAction.current = null;
    activeAction.current = null;
    deferredPose.current = null;
    actionCancellation.current = null;
    openingAction.current = undefined;
    speechSequence.current = 0;
    lastUserReplyAt.current = 0;
    checkedPauseEpoch.current = undefined;
    retriedPauseEpoch.current = undefined;
    preparingOpeningReference.current = false;
    hasSpoken.current = false;
    activityKey.current = null;
    lastVoiceSignal.current = 0;
    const openingEpoch = interactionEpoch.current;
    const prepareOpening = () => Promise.all([
      import('../../services/avatarCallScene'),
      import('../../services/avatarCallSituation'),
      useChatStore.getState().loadWorldRuntime(),
    ]).then(async ([
      { collectAvatarSceneAssets, planAvatarScene }, { buildAvatarCallSituation },
    ]) => {
      if (backgroundController.signal.aborted) return;
      const textProfile = avatarCallProfile(character, profiles, 'text');
      if (!textProfile) return;
      const readSituation = (ownSpeechClientKey?: string) => {
        const knownConversations = useChatStore.getState().chats;
        const current = knownConversations.find((item) => item.id === chatId) || chat;
        const characters = useCharacterStore.getState().characters;
        const speaker = characters.find((item) => item.id === character.id) || character;
        return buildAvatarCallSituation({ chat: current, character: speaker, messages: currentMessages.current, characters, knownConversations,
          ownSpeechClientKey,
          knownMessageWindows: useMessageStore.getState().messageWindowsByChatId });
      };
      const branchRef = () => useChatStore.getState().chats.find((item) => item.id === chatId)?.messageBranchState?.activeBranchName ?? 'main';
      const branch = branchRef();
      const stillOpening = () => !backgroundController.signal.aborted && !hasSpoken.current && !userInputPending.current &&
        interactionEpoch.current === openingEpoch && branchRef() === branch &&
        (connectedAt.current == null || Date.now() - connectedAt.current <= 15_000);
      if (!stillOpening()) return;
      let situation = readSituation();
      const collectOpeningAssets = (current: typeof situation) =>
        collectAvatarSceneAssets(current.sceneMessages, current.generationInputs.speaker.visualIdentity);
      let assets = collectOpeningAssets(situation);
      let assetsKey = JSON.stringify(assets);
      const matchesOpening = (current: typeof situation) =>
        current.activityKey === situation.activityKey && current.reactionKey === situation.reactionKey &&
        current.dialogueKey === situation.dialogueKey && JSON.stringify(collectOpeningAssets(current)) === assetsKey;
      activityKey.current = situation.activityKey;
      const planOpening = () => planAvatarScene({ profile: textProfile, situation, assets,
        signal: backgroundController.signal, trigger: 'opening', camera: avatarCallCamera(situation.generationInputs.speaker) });
      let plan: Awaited<ReturnType<typeof planAvatarScene>>;
      openingPlanning.current = backgroundController;
      try {
        plan = await planOpening();
        if (stillOpening()) {
          const current = readSituation();
          if (!matchesOpening(current)) {
            situation = current;
            assets = collectOpeningAssets(current);
            assetsKey = JSON.stringify(assets);
            plan = await planOpening();
          }
        }
      } finally {
        if (openingPlanning.current === backgroundController) openingPlanning.current = null;
      }
      if (backgroundController.signal.aborted || hasSpoken.current || branchRef() !== branch || !matchesOpening(readSituation())) return;
      activityKey.current = situation.activityKey;
      const stillRelevant: ReactionValidity = (ownSpeechClientKey) => {
        if (activityKey.current !== situation.activityKey || branchRef() !== branch) return false;
        return matchesOpening(readSituation(ownSpeechClientKey));
      };
      if (!backgroundController.signal.aborted && !hasSpoken.current && stillRelevant()) {
        const isBackground = !plan.referenceKind || plan.referenceKind === 'background';
        const candidate = isBackground && plan.asset ? assets[plan.asset - 1] : undefined;
        const matchedAsset = candidate?.transitionAssetId ? undefined : candidate;
        const appearance = plan.referenceKind === 'appearance';
        const appearanceKey = appearance ? avatarCallBackgroundKey(plan, assets) : undefined;
        const backgroundKey = matchedAsset?.url || (!appearance && plan.actionRequiresScene ? avatarCallBackgroundKey(plan, assets) : undefined);
        const action = plan.action && (!plan.actionRequiresScene || backgroundKey || appearanceKey) ? plan.action : undefined;
        const reaction = (plan.utterance && tts) || action ? plan : undefined;
        const effect = !plan.actionRequiresScene || backgroundKey || appearanceKey ? plan.visualEffect : undefined;
        openingAction.current = action || reaction || effect
          ? { text: action, backgroundKey, reaction, effect, appearanceKey, stillRelevant, independentOfBackground: isBackground && !plan.actionRequiresScene }
          : undefined;
        preparingOpeningReference.current = Boolean(backgroundKey || appearanceKey);
        if (!preparingOpeningReference.current) void showOpeningAction();
        try {
          const followLocation = isBackground &&
            Boolean(situation.scene.latestRecordedActivity?.location || situation.scene.currentPresence.location);
          await prepareBackground(plan, followLocation ? undefined : openingEpoch, assets, followLocation
            ? () => {
              const current = readSituation();
              return branchRef() === branch && current.sceneKey === situation.sceneKey &&
                current.callerRelationshipNote === situation.callerRelationshipNote &&
                JSON.stringify(collectOpeningAssets(current)) === assetsKey;
            }
            : stillRelevant);
        } finally {
          if (sceneController.current === backgroundController) {
            preparingOpeningReference.current = false;
            void showOpeningAction();
          }
        }
      }
    }).catch((failure: unknown) => {
      if (!backgroundController.signal.aborted) logDeveloperDiagnostic('avatar-call:opening-scene-failed', { errorType: failure instanceof Error ? failure.name : 'unknown' });
    });
    try {
      if (stt) speech.prepareAudioFromGesture();
      const { default: AgoraRTC } = await import('agora-rtc-sdk-ng').catch(() => {
        throw new Error('Agora 音视频组件加载失败。请刷新生息后重试。');
      });
      if (!mounted.current || phaseRef.current !== 'connecting') return;
      AgoraRTC.setLogLevel(3);
      if (!AgoraRTC.checkSystemRequirements()) {
        throw new Error('当前浏览器未通过 Agora 音视频兼容性检查。请在新版 Chrome 或 Edge 中直接打开生息，避免使用应用内置浏览器。');
      }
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
        } catch (failure) {
          cancelRecording();
          if (mounted.current) {
            setMicEnabled(false);
            setMicIssue(describeMicrophoneAccessError(failure) ?? '无法启动麦克风。请检查浏览器和系统输入设备，或先用键盘输入。');
          }
        } finally {
          if (mounted.current) setMicPermissionPending(false);
        }
      }
      if (!mounted.current || phaseRef.current !== 'connecting') return;
      const active = await api.startAvatarCall(chatId, provider, model, backgroundController.signal);
      if (!mounted.current || phaseRef.current !== 'connecting') {
        await api.endAvatarCall(active.id);
        return;
      }
      session.current = active;
      if (active.rtc.provider !== 'agora') throw new Error('当前通话返回了不受支持的音视频通道');
      const client = AgoraRTC.createClient({ mode: 'rtc', codec: 'vp8' });
      rtc.current = client;
      const holdCurrentFrame = () => {
        const canvas = heldVideoFrame.current;
        const video = videoHost.current?.querySelector('video');
        if (!canvas?.hidden || !video?.videoWidth || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
        const context = canvas.getContext('2d');
        if (!context) return;
        const scale = Math.min(1, 480 / Math.max(video.videoWidth, video.videoHeight));
        canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
        canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
        try {
          context.drawImage(video, 0, 0, canvas.width, canvas.height);
          canvas.hidden = false;
        } catch (failure) {
          logDeveloperDiagnostic('avatar-call:frame-hold-unavailable', { errorType: failure instanceof Error ? failure.name : 'unknown' });
        }
      };
      const watchForVideo = (recovering = false) => {
        window.clearTimeout(firstFrameTimer.current);
        firstFrameTimer.current = window.setTimeout(() => {
          if (rtc.current !== client) return;
          if (heldVideoFrame.current) heldVideoFrame.current.hidden = true;
          const previouslyConnected = connectedAt.current != null;
          logDeveloperDiagnostic('avatar-call:video-frame-timeout', { previouslyConnected, recovering, hasAudio: Boolean(audio.current) });
          if (previouslyConnected && audio.current) {
            setError(videoRecoveryNotice);
            return;
          }
          cancelRecording();
          void finish(previouslyConnected
            ? '数字人音视频长时间未恢复，已结束通话。系统会核对本次费用。'
            : '等不到数字人画面，已结束通话。系统会核对本次费用。');
        }, 18_000);
      };
      watchForVideo();
      const autoplayFailed = () => { if (mounted.current && rtc.current === client && audioEnabled.current) markAutoplayBlocked(); };
      AgoraRTC.on('autoplay-failed', autoplayFailed);
      removeAutoplayListener.current = () => AgoraRTC.off('autoplay-failed', autoplayFailed);
      let audioPublication = 0;
      let pendingAudioPublisher: string | number | undefined;
      let videoPublication = 0;
      let pendingVideoPublisher: string | number | undefined;
      let videoPublisher: string | number | undefined;
      const videoRecovery = { armed: true };
      const subscribePublished = async (user: IAgoraRTCRemoteUser, media: 'audio' | 'video' | 'datachannel', recovering = false) => {
        if (media !== 'audio' && media !== 'video') return;
        const publication = media === 'audio' ? ++audioPublication : ++videoPublication;
        if (media === 'audio') pendingAudioPublisher = user.uid;
        else pendingVideoPublisher = user.uid;
        const latest = () => publication === (media === 'audio' ? audioPublication : videoPublication);
        const stillCurrent = () => rtc.current === client && mounted.current && latest();
        let videoUnsubscribed = false;
        try {
          if (recovering) {
            holdCurrentFrame();
            await client.unsubscribe(user, 'video');
            videoUnsubscribed = true;
            if (!stillCurrent()) return;
          }
          try {
            await client.subscribe(user, media);
          } catch (failure) {
            const code = failure && typeof failure === 'object' && 'code' in failure ? failure.code : undefined;
            if (!videoUnsubscribed || !stillCurrent() ||
              (code !== 'OPERATION_ABORTED' && code !== 'UNEXPECTED_RESPONSE' && code !== 'NETWORK_TIMEOUT')) throw failure;
            await new Promise<void>((resolve) => window.setTimeout(resolve, 500));
            if (!stillCurrent()) return;
            if (!user.hasVideo || client.connectionState !== 'CONNECTED') throw failure;
            await client.subscribe(user, 'video');
          }
          if (!stillCurrent()) return;
          if (media === 'video' && videoHost.current && user.videoTrack) {
            const host = videoHost.current;
            const track = user.videoTrack;
            pendingVideoPublisher = undefined;
            if (!recovering && videoTrack.current === track) return;
            if (videoTrack.current) holdCurrentFrame();
            poseRestoration.current?.cancel();
            removeVideoListener.current?.();
            videoTrack.current?.stop();
            videoTrack.current = track;
            // Renewing a subscription to the same publisher does not change its scene.
            if (!recovering || videoPublisher !== user.uid) {
              initialScene.current = undefined;
              presentedSceneKey.current = '';
              shownSceneKey.current = '';
            }
            videoPublisher = user.uid;
            updateVideoReady(false);
            updateVideoStalled(false);
            watchForVideo(recovering);
            let stopWatching: (() => void) | undefined;
            let stopWatchingLag: (() => void) | undefined;
            let video: HTMLVideoElement | null = null;
            let playerObserver: MutationObserver | undefined;
            const showFrame = () => {
              if (rtc.current !== client || videoTrack.current !== track || !mounted.current) return;
              if (video && heldVideoFrame.current) heldVideoFrame.current.hidden = true;
              if (!currentVideoReady.current) {
                window.clearTimeout(firstFrameTimer.current);
                if (connectedAt.current == null) {
                  connectedAt.current = Date.now();
                  void api.keepAvatarCallAlive(active.id, true).catch((failure: unknown) => {
                    logDeveloperDiagnostic('avatar-call:connected-heartbeat-failed', { errorType: failure instanceof Error ? failure.name : 'unknown' });
                  });
                  void saveRecordStart.current({ id: active.id, startedAt: connectedAt.current }).catch((failure: unknown) => {
                    logDeveloperDiagnostic('avatar-call:record-start-failed', { errorType: failure instanceof Error ? failure.name : 'unknown' });
                  });
                }
                updateVideoReady(true);
                setError((message) => message === videoRecoveryNotice ? '' : message);
                logDeveloperDiagnostic('avatar-call:video-ready', { elapsedMs: Math.round(performance.now() - startedAt) });
              }
              if (video && !stopWatching) {
                const currentVideo = () => rtc.current === client && pendingVideoPublisher === undefined && videoTrack.current === track;
                stopWatching = observeAvatarCallVideoProgress(video, updateVideoStalled, () => {
                  if (!currentVideo()) return;
                  if (audio.current && audioPublisher.current === user.uid) {
                    updateVideoReady(false);
                    void subscribePublished(user, 'video', true);
                    return;
                  }
                  cancelRecording();
                  void finish('数字人画面长时间停止更新，已结束通话。系统会核对本次费用。');
                });
                const canRecover = () => currentVideo() && callVideoAvailable() && !changingBackground.current && !poseRestoration.current;
                stopWatchingLag = observeAvatarCallVideoLag(async () => {
                  const source = audio.current;
                  if (!source || !canRecover() || audioPublisher.current !== user.uid) return;
                  try {
                    const [audioStats, videoStats] = await Promise.all([inboundAvatarTrackStats(source), inboundAvatarTrackStats(track)]);
                    if (canRecover() && audio.current === source) return { audio: audioStats, video: videoStats };
                  } catch (failure) {
                    if (currentVideo()) logDeveloperDiagnostic('avatar-call:rtp-stats-unavailable', { errorType: failure instanceof Error ? failure.name : 'unknown' });
                  }
                }, () => {
                  if (canRecover()) {
                    updateVideoStalled(true);
                    void subscribePublished(user, 'video', true);
                  }
                }, videoRecovery);
              }
            };
            const onDecoded = () => { if (!video && heldVideoFrame.current?.hidden !== false) showFrame(); };
            const attachPlayer = () => {
              video = host.querySelector('video');
              if (!video) return false;
              playerObserver?.disconnect();
              if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) showFrame();
              else video.addEventListener('loadeddata', showFrame, { once: true });
              return true;
            };
            track.play(host, { fit: 'contain' });
            const hasPlayer = attachPlayer();
            if (!hasPlayer) {
              // The track can decode before Agora has added the video element to the host.
              track.on('first-frame-decoded', onDecoded);
              playerObserver = new MutationObserver(attachPlayer);
              playerObserver.observe(host, { childList: true, subtree: true });
            }
            removeVideoListener.current = () => {
              playerObserver?.disconnect();
              if (!hasPlayer) track.off('first-frame-decoded', onDecoded);
              video?.removeEventListener('loadeddata', showFrame);
              stopWatching?.();
              stopWatchingLag?.();
            };
          }
          if (media === 'audio' && user.audioTrack) {
            pendingAudioPublisher = undefined;
            if (audio.current && audio.current !== user.audioTrack) {
              handleAudioTrackLoss(audio.current, false);
              audio.current.stop();
            }
            audio.current = user.audioTrack;
            audioPublisher.current = user.uid;
            setHasAudioTrack(true);
            playRemoteAudio();
          }
        } catch {
          if (mounted.current && rtc.current === client && latest()) {
            if (recovering) {
              pendingVideoPublisher = undefined;
              if (!videoUnsubscribed && currentVideoReady.current && videoPublisher === user.uid && user.videoTrack === videoTrack.current) {
                // The old track is still attached. Keep its progress watcher and let it detect any subsequent freeze.
                if (heldVideoFrame.current) heldVideoFrame.current.hidden = true;
                updateVideoStalled(false);
                setError('数字人画面仍可能延迟，可以继续通话。');
              } else {
                removeVideoListener.current?.();
                updateVideoReady(false);
                watchForVideo(true);
                setError(videoRecoveryNotice);
              }
            } else setError(media === 'audio' ? '未能接通数字人音轨，可以继续看字幕。' : '数字人画面播放失败');
          }
        }
      };
      client.on('user-published', (user, media) => void subscribePublished(user, media));
      client.on('user-unpublished', (user, media) => {
        if (media === 'audio' && pendingAudioPublisher === user.uid) {
          audioPublication++;
          pendingAudioPublisher = undefined;
        }
        if (media === 'audio' && audioPublisher.current === user.uid && audio.current) {
          handleAudioTrackLoss(audio.current, true);
          audio.current.stop();
          audio.current = null;
          audioPublisher.current = undefined;
          setHasAudioTrack(false);
          if (connectedAt.current != null && !currentVideoReady.current) watchForVideo();
        }
        if (media === 'video' && pendingVideoPublisher === user.uid) {
          videoPublication++;
          pendingVideoPublisher = undefined;
        }
        if (media === 'video' && videoPublisher === user.uid) {
          logDeveloperDiagnostic('avatar-call:video-unpublished', { hasAudio: Boolean(audio.current) });
          holdCurrentFrame();
          removeVideoListener.current?.();
          removeVideoListener.current = undefined;
          videoTrack.current?.stop();
          videoTrack.current = null;
          poseRestoration.current?.cancel();
          videoPublisher = undefined;
          initialScene.current = undefined;
          presentedSceneKey.current = '';
          shownSceneKey.current = '';
          updateVideoReady(false);
          updateVideoStalled(false);
          cancelRecording();
          watchForVideo();
        }
      });
      client.on('connection-state-change', (state, _previous, reason) => {
        if (rtc.current !== client) return;
        setReconnecting(state === 'RECONNECTING');
        if (state === 'RECONNECTING') updatePlaybackConnectivity(false);
        if (state === 'CONNECTED' && navigator.onLine) updatePlaybackConnectivity(true);
        if (state === 'DISCONNECTED' && reason !== 'LEAVE' && phaseRef.current === 'connected') {
          cancelRecording();
          void finish('数字人音视频已断开');
        }
      });
      void prepareOpening();
      await client.join(active.rtc.appId, active.rtc.channelId, active.rtc.token, active.rtc.userId).catch((failure: unknown) => {
        throw new Error(agoraJoinMessage(failure));
      });
      if (!mounted.current || rtc.current !== client) return;
      setRemaining(Math.max(0, Math.ceil((active.expiresAt - Date.now()) / 1000)));
      changePhase('connected');
    } catch (failure) {
      if (sceneController.current !== backgroundController || backgroundController.signal.aborted) return;
      void closeTransport();
      if (!mounted.current || phaseRef.current !== 'connecting') return;
      setError(failure instanceof Error ? failure.message : '数字人通话连接失败');
      changePhase('preview');
    }
  };

  const close = () => {
    if (phaseRef.current === 'connected' || phaseRef.current === 'connecting') {
      cancelRecording();
      void finish();
    } else onClose();
  };
  const toggleSound = () => {
    const enable = muted || soundBlocked;
    audioEnabled.current = enable;
    setMuted(!enable);
    if (enable) {
      autoplayBlocked.current = false;
      setSoundBlocked(false);
      playRemoteAudio();
    } else {
      audio.current?.stop();
    }
  };
  const connected = phase === 'connected';
  const preview = avatarCallPreview(character);
  const phaseLabel = phase === 'preview' ? '' : phase === 'connecting' ? micPermissionPending ? '等待麦克风授权' : '正在接通'
    : phase === 'ended' ? '' : !online ? '网络已断开' : reconnecting ? '音视频正在重连' : videoStalled ? '角色画面暂停更新' : videoReady ? '已接通' : '等待角色画面';
  const replyStatus = interrupting ? '正在停止回复' : sendingText && !replyStage ? '正在提交文字'
    : replyStage === 'thinking' ? '角色正在回应' : replyStage === 'synthesizing' ? '正在合成语音'
    : replyStage === 'waiting-video' ? '等待画面恢复'
    : replyStage === 'playing' ? '角色正在说话' : replyStage === 'waiting-audio' ? '等待角色声音' : '正在发送语音';
  const clock = `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`;
  const soundNotice = soundBlocked && !muted ? '浏览器未能自动播放声音。请点击「开启声音」，再重试播放。' : '';
  const offlineNotice = phase === 'preview' && !online ? '网络已断开。恢复网络后可以拨打通话。' : '';
  const notice = [offlineNotice || browserIssue || error || preflightError, micIssue, ...(connected ? [speechNotice, sceneNotice, soundNotice] : [])].filter(Boolean).join(' ');
  const showTextInput = textInputOpen || !stt;
  const micStatus = busy ? replyStatus : !videoReady ? '等待画面' : stopNeedsRetry ? '等待停止上一轮回复' : speech.isTranscribing ? '正在转写'
    : !stt ? '未配置语音识别' : !micEnabled ? '麦克风已关' : textInputOpen ? '语音已暂停'
      : speech.isRecording ? speech.signalMissing ? '未检测到输入信号' : '正在聆听' : '正在开启麦克风';
  const canSendText = videoReady && !transportPaused && !interrupting && !sendingText && Boolean(input.trim()) && Boolean(tts);
  const sendText = async () => {
    const active = session.current;
    if (!active || !canSendText || textSubmission.current || pendingInterrupt.current || !callTransportAvailable(rtc.current)) return;
    const draft = input;
    const branch = readBranchName();
    const previousReply = replySettled.current;
    textSubmission.current = true;
    pendingReaction.current?.abort();
    setSendingText(true);
    cancelRecording();
    setLiveTranscript('');
    setSpeechNotice('');
    try {
      if (previousReply) {
        if (!await interruptReply()) return;
        await previousReply;
      }
      if (!await confirmReplyStopped(active)) return;
      if (!mounted.current || session.current !== active || phaseRef.current !== 'connected' ||
        !callVideoAvailable() || readBranchName() !== branch) return;
      setInput((value) => value === draft ? '' : value);
      void speak(draft);
    } finally {
      textSubmission.current = false;
      if (mounted.current) setSendingText(false);
    }
  };
  const meterActive = busy ? replyStage === 'sending' || replyStage === 'waiting-audio' || replyStage === 'playing' : micEnabled && isRecording;
  const meterLabel = busy ? '角色声音' : '麦克风输入';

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
            <span><IconButton aria-label="返回单聊" onClick={close} sx={iconButtonSx}><ArrowBackIcon /></IconButton></span>
          </Tooltip> : null}
          {connected ? (
            <Stack sx={{ flex: 1, minWidth: 0, gap: 0.125 }}>
              <Typography id="avatar-call-name" variant="body1" noWrap sx={{ fontWeight: 800 }}>{character.name}</Typography>
              <Stack direction="row" sx={{ alignItems: 'center', gap: 0.75 }}>
                {videoReady && !transportPaused ? <Box aria-hidden sx={{ width: 7, height: 7, borderRadius: '50%', bgcolor: '#b8e5cd' }} /> : null}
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
            <Box component="canvas" ref={heldVideoFrame} aria-hidden hidden sx={{ position: 'absolute', inset: 0,
              width: '100%', height: '100%', objectFit: 'contain', pointerEvents: 'none' }} />
            {videoReady && visualEffect ? <CallVisualEffect effect={visualEffect} hostRef={videoHost} /> : null}
            {connected && (subtitle || liveTranscript || userSubtitle) ? (
              <Stack sx={{ position: 'absolute', bottom: { xs: 12, sm: 20 }, insetInline: 12, mx: 'auto',
                maxWidth: 720, maxHeight: '36%', gap: .75, overflowY: 'auto' }}>
                {[{ text: liveTranscript || userSubtitle, own: true }, { text: liveTranscript ? '' : subtitle, own: false }].filter(({ text }) => text).map(({ text, own }) => (
                  <Typography key={String(own)} aria-live="polite" aria-label={own ? '我的字幕' : '角色字幕'} variant="body2"
                    sx={{ alignSelf: own ? 'flex-end' : 'flex-start', maxWidth: { xs: '88%', sm: '76%' },
                      color: callColors.text, bgcolor: own ? '#43334e' : '#211926', px: 1.5, py: .75,
                      borderRadius: '10px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{text}</Typography>
                ))}
              </Stack>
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
                  {avatarCallProfile(character, profiles, 'image') ? <FormControlLabel sx={{ color: callColors.muted, m: 0 }}
                    control={<Switch size="small" checked={allowSceneGeneration} onChange={(_, checked) => setAllowSceneGeneration(checked)} />}
                    label="允许生成新背景（使用图片模型额度）" /> : null}
                  <Stack sx={{ width: { xs: '100%', sm: 'auto' }, gap: 1, mt: { xs: 2, md: 2.5 } }}>
                    <Button variant="contained" startIcon={<VideocamRounded />} onClick={() => void start()} sx={primaryButtonSx}
                      disabled={!online || Boolean(browserIssue) || insufficientPoints || !quote || !tts}>开始视频通话</Button>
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
              <CallAudioMeter ref={audioMeter} label={meterLabel} source={meterActive ? busy ? 'avatar' : 'mic' : undefined} />
              {replyStage || interrupting || stopNeedsRetry ? <Button sx={{ color: callColors.accent, py: 0 }} size="small"
                disabled={interrupting || (replyStage !== 'waiting-video' && (!online || reconnecting))}
                onClick={() => {
                  if (stopNeedsRetry && session.current) void confirmReplyStopped(session.current);
                  else void interruptReply();
                }}>{interrupting ? '正在停止回复' : stopNeedsRetry ? '重试停止回复' : '停止回复'}</Button> : null}
            </Stack>
            {showTextInput ? (
              <Box component="form" sx={{ display: 'flex', width: '100%', maxWidth: 465, gap: 1, alignItems: 'center' }}
                onSubmit={(event) => {
                  event.preventDefault();
                  void sendText();
                }}>
                <TextField size="small" fullWidth autoFocus={textInputOpen} aria-label="通话文字输入"
                  placeholder="也可以输入文字" value={input} onChange={(event) => setInput(event.target.value)}
                  sx={{ '& .MuiOutlinedInput-root': { bgcolor: callColors.control, color: callColors.text, borderRadius: '12px',
                    minHeight: 44, '& fieldset': { borderColor: callColors.line }, '&:hover fieldset': { borderColor: callColors.muted },
                    '&.Mui-focused fieldset': { borderColor: callColors.accent },
                  }, '& input::placeholder': { color: callColors.muted, opacity: 1 } }} />
                <IconButton type="submit" aria-label={replyStage && !interrupting ? '打断并发送' : '发送'}
                  title={replyStage && !interrupting ? '打断并发送' : undefined} sx={{ ...iconButtonSx, width: 44, height: 44 }}
                  disabled={!canSendText}><SendRounded fontSize="small" /></IconButton>
              </Box>
            ) : null}
            {replayableAudio?.branchName === selectedBranchName && !busy ? <Button sx={{ color: callColors.accent }}
              disabled={!videoReady || transportPaused || muted || soundBlocked || !hasAudioTrack || stopNeedsRetry}
              onClick={() => void speak(replayableAudio.text, replayableAudio)}>重试播放上一轮回复</Button> : null}
            <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', width: '100%', maxWidth: 366,
              alignItems: 'start', textAlign: 'center', gap: { xs: 0.75, sm: 1.25 } }}>
              <Stack sx={{ alignItems: 'center', gap: 0.625 }}>
                <IconButton aria-label={muted || soundBlocked ? '开启声音' : '关闭声音'} aria-pressed={muted} onClick={toggleSound} sx={iconButtonSx}>
                  {muted || soundBlocked ? <VolumeOffRounded /> : <VolumeUpRounded />}
                </IconButton>
                <Typography variant="caption" sx={{ color: callColors.muted }}>{muted ? '已静音' : soundBlocked ? '待开启' : hasAudioTrack ? '声音' : '等待音轨'}</Typography>
              </Stack>
              <Stack sx={{ alignItems: 'center', gap: 0.625 }}>
                <IconButton aria-label={micEnabled && !textInputOpen ? '关闭麦克风' : '开启麦克风'}
                  aria-pressed={micEnabled && !textInputOpen} disabled={!videoReady || !stt}
                  onClick={() => {
                    if (textInputOpen || !micEnabled) speech.prepareAudioFromGesture();
                    if (textInputOpen) {
                      setTextInputOpen(false);
                      setMicIssue('');
                      setMicEnabled(true);
                      return;
                    }
                    if (micEnabled && !isTranscribing) {
                      releasePreparedMicrophone();
                      cancelRecording();
                      setLiveTranscript('');
                    }
                    if (!busy) audioMeter.current?.clear();
                    if (!micEnabled) setMicIssue('');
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
                      pendingReaction.current?.abort();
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
