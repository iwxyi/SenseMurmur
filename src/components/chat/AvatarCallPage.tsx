import { foregroundWork } from '../../services/resourcePolicy';
import { consumeVoiceCallRequest, hasVoiceCallRequest } from '../../services/avatarCallDial';
import { isGenerationCancelledError } from '../../services/generationCancellation';
import { useAvatarCallCaption } from '../../hooks/useAvatarCallCaption';
import { captionLines } from '../../services/avatarCallCaptions';
import { v4 as uuidv4 } from 'uuid';
import { memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref, type RefObject } from 'react';
import type { IAgoraRTCClient, IAgoraRTCRemoteUser, IRemoteAudioTrack, IRemoteTrack, IRemoteVideoTrack } from 'agora-rtc-sdk-ng';
import { Alert, Box, Button, ButtonBase, Checkbox, CircularProgress, Dialog, IconButton, Menu, MenuItem, Popover, Stack, TextField, Tooltip, Typography, useEventCallback } from '@mui/material';
import {
  ChartLineIcon,
  KeyboardIcon as KeyboardRounded,
  SendIcon as SendRounded,
  ArrowLeftIcon as ArrowBackIcon,
  ImagesIcon as CollectionsRounded,
  CircleCheckIcon as CheckCircleRounded,
  PhoneOffIcon as CallEndRounded,
  PhoneIcon as CallRounded,
  MicIcon as MicRounded,
  MicOffIcon as MicOffRounded,
  EllipsisVerticalIcon as MoreVertRounded,
  Volume2Icon as VolumeUpRounded,
  VolumeXIcon as VolumeOffRounded,
  VideoIcon as VideocamRounded,
  VideoOffIcon as VideocamOffRounded,
} from '../../icons';
import { useSpeechInput } from '../../hooks/useSpeechInput';
import { callVoiceKey } from '../../services/avatarCallSpeechPrefix';
import { speechTextFromMessage, usesCallSeedVoice } from '../../services/speech';
import { isDeveloperDiagnosticScopeEnabled, logDeveloperDiagnostic } from '../../services/developerDiagnostics';
import { api, ApiError } from '../../services/api';
import type { PublicAiRequestError } from '../../services/aiClient';
import { describePortrait, portraitVisionProfile } from '../../services/characterImageVision';
import { avatarActingContext, speakingActivityPrompt, avatarCallBackgroundKey, activeCallCamera, avatarCallImageIssue, avatarCallImages, avatarCallPreview, avatarCallProfile, avatarCallVoiceGain, describeCallDelivery, type AvatarCallPerformance, type AvatarCallReplyDelivery, type AvatarCallVisualEffect } from '../../services/avatarCall';
import type { avatarCallReactionScene, AvatarCallReaction, AvatarSceneAsset } from '../../services/avatarCallScene';
import { captureAvatarScene, coverAvatarPoseRestoration, observeAvatarScenePlayback } from '../../services/avatarCallScenePlayback';
import { beginSpokenTurn } from '../../services/avatarCallInterruption';
import { carryIntoListening, type ListeningActivity, scheduleGestureEnd, type QuietSequence, gestureResetDelay, canContinuePresence, type PresenceMode, createActivityHistory, createAvatarPresence, createVoiceDynamics, followsListeningTurn } from '../../services/avatarCallPresence';
import { AVATAR_FIRST_AUDIO_PROBE_MS, AVATAR_PLAYING_PROBE_MS, AVATAR_CALL_OUTPUT_STOP_GRACE_MS, AVATAR_CALL_PLAYBACK_GRACE_MS, avatarCallAudioNeedsReplay, avatarCallListeningCueDue, avatarCallPlayoutMetrics, avatarCallReplyPlayout, monitorInterruptedAudioTail, type AvatarCallPlayoutSample } from '../../services/avatarCallPlayout';
import { AVATAR_CALL_REPLY_VIDEO_WAIT_MS, observeAvatarCallVideoLag, observeAvatarCallVideoProgress } from '../../services/avatarCallVideoHealth';
import type { Message } from '../../types/message';
import type { GroupChat } from '../../types/chat';
import type { AICharacter, CharacterVisualReferenceImage } from '../../types/character';
import { useCharacterStore } from '../../stores/useCharacterStore';
import { useChatStore } from '../../stores/useChatStore';
import { useMessageStore } from '../../stores/useMessageStore';
import type { AIModelProfile } from '../../types/settings';

type Session = Awaited<ReturnType<typeof api.startAvatarCall>>;
import { useSettingsStore } from '../../stores/useSettingsStore';
import { CallTimingDialog } from './CallTimingDialog';
import AppSnackbar from '../common/AppSnackbar';
import { CopyTextDialog } from '../common/CopyTextDialog';
import { copyTextToClipboard } from '../../utils/clipboard';
import { resourceTiming, callDebugReport, recordCallLine, finishTiming, markTiming, serverTiming, startTiming, type SpeechEnd } from '../../services/callTiming';
import { newSpeechTrace } from '../../services/callSpeechDebug';
type CallExpression = import('../../services/callExpression').CallExpression;
type CallRecord = NonNullable<NonNullable<Message['metadata']>['avatarCall']>;
type ReactionValidity = (ownSpeechClientKey?: string) => boolean;
type ReactionScene = ReturnType<typeof avatarCallReactionScene>;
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
type SceneFrame = import('../../services/avatarCallSearch').SceneFrame;
type SceneRequest = { timingKey?: string; frame?: SceneFrame; acknowledged?: AvatarSceneAsset['acknowledged']; replySignal?: AbortSignal; key: string; description?: string; epoch: number | undefined; stillRelevant?: () => boolean };
type AppliedReference = Pick<SceneRequest, 'key' | 'description'>;
type ReplayableAudio = Pick<AvatarCallPerformance, 'voiceStyle' | 'voiceDelivery' | 'speechTrace'> & {
  sessionId: string;
  branchName: string;
  text: string;
  buffer?: AudioBuffer;
  delivery?: AvatarCallReplyDelivery;
  voiceStillCurrent?: () => boolean;
};
function hasStaleVoice({ voiceStyle, voiceDelivery, voiceStillCurrent }: ReplayableAudio) {
  const directed = voiceStyle || (voiceDelivery?.pace && voiceDelivery.pace !== 'normal') ||
    (voiceDelivery?.loudness && voiceDelivery.loudness !== 'normal');
  return Boolean(directed && voiceStillCurrent?.() === false);
}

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

function formatCallTime(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function CallTimer({ startedAt }: { startedAt: number }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setSeconds(Math.floor((Date.now() - startedAt) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);
  return <Typography aria-label="通话时长" sx={{ px: 1.5, py: 0.75, borderRadius: 2, bgcolor: callColors.control,
    color: callColors.text, fontSize: '0.875rem', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{formatCallTime(seconds)}</Typography>;
}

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
  dialRequest?: string;
  chat: GroupChat;
  character: AICharacter;
  profiles: AIModelProfile[];
  messages: Message[];
  language: string;
  onSend: (text: string, signal: AbortSignal, call: CallRecord, sceneContext?: string, previousTone?: string,
    prepareVoice?: (text: string, expression: AvatarCallPerformance) => void, callExpression?: CallExpression) =>
    Promise<{ text: string; sceneStillCurrent?: () => boolean; delivery?: AvatarCallReplyDelivery } & AvatarCallPerformance>;
  onCharacterSpeech: (text: string, signal: AbortSignal, call: CallRecord,
    clientKey: string, stillCurrent: () => boolean, expression?: AvatarCallPerformance) => Promise<AvatarCallReplyDelivery | undefined>;
  onRecord: (call: CallRecord) => Promise<void>;
  onClose: () => void;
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

function CallPortrait({ images, reference, preview, connecting, onChoose }: {
  images: CharacterVisualReferenceImage[];
  reference?: CharacterVisualReferenceImage;
  preview?: string;
  connecting: boolean;
  onChoose?: (image: CharacterVisualReferenceImage) => void;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [loaded, setLoaded] = useState<string>();
  const portrait = (
    <Box sx={{ position: connecting ? 'absolute' : 'relative', inset: 0, display: 'grid', placeItems: 'center',
      overflow: 'hidden', bgcolor: callColors.control, width: connecting ? '100%' : { xs: 104, sm: 132 },
      aspectRatio: connecting ? undefined : '1', borderRadius: connecting ? 0 : '50%' }}>
      {!preview || loaded !== preview ? <CallRounded aria-hidden sx={{ fontSize: 36, color: callColors.muted }} /> : null}
      {preview ? <Box component="img" alt="" src={preview} decoding="async" onLoad={() => setLoaded(preview)}
        sx={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: connecting ? 'contain' : 'cover',
          objectPosition: connecting ? 'center' : 'center 30%', opacity: loaded === preview ? 1 : 0 }} /> : null}
    </Box>
  );
  if (!onChoose || images.length < 2) return portrait;
  return (
    <>
      <ButtonBase aria-label="选择本次通话形象" aria-haspopup="dialog" aria-expanded={Boolean(anchor)}
        onClick={event => setAnchor(event.currentTarget)} sx={{ borderRadius: '50%',
          '&.Mui-focusVisible': { outline: `2px solid ${callColors.accent}`, outlineOffset: 4 } }}>
        {portrait}
        <Box sx={{ position: 'absolute', bottom: 0, right: 0, borderRadius: '50%', width: 34, height: 34, display: 'grid',
          placeItems: 'center', bgcolor: callColors.accent, color: callColors.accentInk, border: `3px solid ${callColors.background}` }}>
          <CollectionsRounded sx={{ fontSize: 17 }} />
        </Box>
      </ButtonBase>
      <Popover open={Boolean(anchor)} anchorEl={anchor} onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'top', horizontal: 'center' }} transformOrigin={{ vertical: 'bottom', horizontal: 'center' }}
        slotProps={{ paper: { role: 'dialog', 'aria-label': '本次通话形象', sx: { p: 1.5, mt: -1, borderRadius: 3,
          bgcolor: callColors.control, color: callColors.text, maxHeight: 'min(54dvh, 430px)' } } }}>
        <Typography variant="subtitle2" sx={{ mb: 1 }}>本次通话形象</Typography>
        <Box sx={{ display: 'grid', gridTemplateColumns: `repeat(${Math.min(images.length, 3)}, min(24vw, 100px))`, gap: 1 }}>
          {images.map((image, index) => {
            const selected = reference?.id === image.id;
            return <ButtonBase key={image.id} aria-pressed={selected} aria-label={index === 0 ? '主形象' : `形象 ${index + 1}`}
              onClick={() => { onChoose(image); setAnchor(null); }} sx={{ aspectRatio: '4 / 5', borderRadius: 2, overflow: 'hidden',
                border: `2px solid ${selected ? callColors.accent : callColors.line}`,
                '&.Mui-focusVisible': { outline: `2px solid ${callColors.text}`, outlineOffset: 2 } }}>
              <Box component="img" alt="" src={image.url} loading="lazy" decoding="async"
                sx={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: 'center 30%' }} />
              {selected ? <CheckCircleRounded sx={{ position: 'absolute', bottom: 5, right: 5, bgcolor: callColors.control,
                borderRadius: '50%', fontSize: 21, color: callColors.accent }} /> : null}
            </ButtonBase>;
          })}
        </Box>
      </Popover>
    </>
  );
}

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

const callNoticeSx = {
  width: '100%', maxWidth: 540, textAlign: 'left', color: callColors.text,
  bgcolor: callColors.control, borderColor: callColors.line, '& .MuiAlert-icon': { color: callColors.accent },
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

// The chat page updates during persistence and sync. Only redraw the call for new data,
// while always sending and recording against the latest chat handlers.
export default function AvatarCallPage(props: Props) {
  useEffect(foregroundWork, []);
  const onSend = useEventCallback(props.onSend);
  const onCharacterSpeech = useEventCallback(props.onCharacterSpeech);
  const onRecord = useEventCallback(props.onRecord);
  const onClose = useEventCallback(props.onClose);
  return <CallSession {...props} onSend={onSend} onCharacterSpeech={onCharacterSpeech}
    onRecord={onRecord} onClose={onClose} />;
}

const CallSession = memo(function CallSession({ dialRequest, chat, character, profiles, messages, language, onSend, onCharacterSpeech, onRecord, onClose }: Props) {
  const chatId = chat.id;
  const [phase, setPhase] = useState<Phase>('preview');
  const [error, setError] = useState('');
  const [videoMode, setVideoMode] = useState(false);
  const closingVideo = useRef(false);
  const [videoClosing, setVideoClosing] = useState(false);
  const [videoStarting, setVideoStarting] = useState(false);
  const callRecord = useRef<CallRecord | null>(null);
  const voiceOutput = useRef<{ context: AudioContext; gain: GainNode } | null>(null);
  const [pendingSettlement, setPendingSettlement] = useState<string>();
  const [settlement, setSettlement] = useState('');
  const [muted, setMuted] = useState(false);
  const [soundBlocked, setSoundBlocked] = useState(false);
  const [hasAudioTrack, setHasAudioTrack] = useState(false);
  const [micEnabled, setMicEnabled] = useState(true);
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
  const audioMeter = useRef<CallAudioMeterHandle>(null);
  const [videoReady, setVideoReady] = useState(false);
  const currentVideoReady = useRef(false);
  const updateVideoReady = useCallback((ready: boolean) => {
    currentVideoReady.current = ready;
    setVideoReady(ready);
  }, []);
  const [visualEffect, setVisualEffect] = useState<AvatarCallVisualEffect>();
  const [chosenImage, setChosenImage] = useState<CharacterVisualReferenceImage>();
  const images = useMemo(() => avatarCallImages(character), [character]);
  const reference = chosenImage ?? images[0];
  const referenceAssetId = reference?.assetId || reference?.id;
  const chooseImage = (image: CharacterVisualReferenceImage) => {
    if (image.id !== reference?.id) setError('');
    setChosenImage(image);
  };
  const [replyStage, setReplyStage] = useState<'thinking' | 'synthesizing' | 'waiting-video' | 'sending' | 'waiting-audio' | 'playing' | null>(null);
  const [interrupting, setInterrupting] = useState(false);
  const [sendingText, setSendingText] = useState(false);
  const busy = replyStage !== null || interrupting || sendingText;
  const [input, setInput] = useState('');
  const hasTextDraft = useRef(false);
  hasTextDraft.current = Boolean(input.trim());
  const [textInputOpen, setTextInputOpen] = useState(false);
  const composingText = useRef(false);
  const keyboardToggle = useRef<HTMLButtonElement>(null);
  const developerMode = useSettingsStore(state => state.developerMode);
  const [timingOpen, setTimingOpen] = useState(false);
  const voiceTiming = useRef<{ end: number; stop?: number }>({ end: 0 });
  const [debugCopy, setDebugCopy] = useState<{ count: number; fallback?: string } | null>(null);
  const [videoMenu, setVideoMenu] = useState<HTMLElement | null>(null);
  const { caption, clearCaption, showCaption } = useAvatarCallCaption();
  const [allowSceneGeneration, setAllowSceneGeneration] = useState(false);
  const [sceneNotice, setSceneNotice] = useState('');
  const [videoCountdown, setVideoCountdown] = useState(0);
  const [callStartedAt, setCallStartedAt] = useState(0);
  const [voiceSeconds, setVoiceSeconds] = useState(0);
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
  const situationInput = useCallback((ownSpeechClientKey?: string) => {
    const { chats, getChat } = useChatStore.getState();
    const { characters } = useCharacterStore.getState();
    return {
      chat: getChat(chat.id) ?? chat,
      character: characters.find((item) => item.id === character.id) ?? character,
      characters, messages: currentMessages.current, ownSpeechClientKey,
      knownConversations: chats, knownMessageWindows: useMessageStore.getState().messageWindowsByChatId,
    };
  }, [character, chat]);
  const sceneRequest = useRef<SceneRequest | null>(null);
  const pendingBackground = useRef<(SceneRequest & (
    { image: string; kind?: 'garment' | 'object' } | { kind: 'appearance'; assetId: string; transitionAssetId?: string }
  )) | null>(null);
  const changingBackground = useRef<{ background: NonNullable<typeof pendingBackground.current>; completed: Promise<void> } | null>(null);
  const canOverlapBackground = useCallback((scene?: ReactionScene) =>
    scene?.independent === true && !pendingBackground.current?.kind && !changingBackground.current?.background.kind, []);
  // Replace the snapshot on a reference or track change. Ordinary backgrounds can change during a gesture.
  const appliedReferences = useRef<{
    garment?: AppliedReference;
    object?: AppliedReference;
    appearance?: AppliedReference & { assetId: string; transitionAssetId?: string };
  }>({});
  // A replaced track can lose the visible scene while the room still has a custom background.
  const appliedBackground = useRef<{ key?: string; description?: string; presented: boolean; frame?: SceneFrame } | null>(null);
  const visualReferenceIsReady = useCallback((key?: string) => Boolean(key && (
    (appliedBackground.current?.presented && appliedBackground.current.key === key) ||
    Object.values(appliedReferences.current).some((reference) => reference.key === key)
  )), []);
  const readPresentedBackground = useCallback(() => {
    const scene = appliedBackground.current;
    if (scene?.presented && !changingBackground.current && !poseRestoration.current) return scene;
  }, []);
  const priorSpeech = useRef<Pick<ReplayableAudio, 'branchName' | 'voiceStyle' | 'voiceDelivery'> | null>(null);
  const previousTone = useCallback((branchName: string) => {
    const prior = priorSpeech.current;
    if (prior?.branchName === branchName) return describeCallDelivery(prior);
  }, []);
  const shownGarments = useRef<string[]>([]);
  const [activityHistory] = useState(createActivityHistory);
  const [voiceDynamics] = useState(createVoiceDynamics);
  const recentAction = useRef<{ text: string; at: number; branchName: string } | null>(null);
  const lostScene = useRef(false);
  const inspecting = useRef(new Map<string, AbortSignal>());
  const latestCharacter = () => useCharacterStore.getState().characters.find(item => item.id === character.id);
  const findPortrait = (id?: string) => avatarCallImages(latestCharacter() ?? character)
    .find(item => (item.assetId || item.id) === id);
  const cameraFor = (appearance?: AppliedReference & { assetId: string }) => activeCallCamera(
    findPortrait(appearance?.assetId ?? referenceAssetId) ?? (appearance ? undefined : reference),
    Boolean(lostScene.current || appliedBackground.current || appliedReferences.current.object || appliedReferences.current.garment), appearance);
  const inspectScene = async (id: string | undefined, signal: AbortSignal) => {
    if (!id || signal.aborted || inspecting.current.get(id) === signal) return;
    const image = findPortrait(id);
    if (!image || image.visionDescription?.trim()) return;
    inspecting.current.set(id, signal);
    try {
      const profile = portraitVisionProfile(profiles, avatarCallProfile(character, profiles, 'text'));
      const visionDescription = await describePortrait(profile, image, signal);
      if (!visionDescription || signal.aborted || findPortrait(id)?.visionDescription) return;
      const result = await api.updateCharacterVisualAsset(character.id, id, { visionDescription, onlyIfMissing: true });
      const current = latestCharacter();
      if (!current || !result.success || findPortrait(id)?.visionDescription) return;
      const assets = current.visualIdentity?.referenceImages?.length ? current.visualIdentity.referenceImages : current.visualReferenceImages;
      if (!assets?.some(item => (item.assetId || item.id) === id)) return;
      useCharacterStore.getState().applyLocalCharacterVisualAssets(character.id,
        assets.map(item => (item.assetId || item.id) === id ? { ...item, visionDescription } : item),
        current.visualIdentity?.primaryReferenceImageId ?? assets.find(item => item.isPrimary)?.id ?? null);
    } catch (error) {
      if (!signal.aborted) console.warn('[call-scene]', error instanceof Error ? error.name : 'unavailable');
    } finally {
      if (inspecting.current.get(id) === signal) inspecting.current.delete(id);
    }
  };
  const activeAction = useRef<{
    id: string; sessionId: string; text: string; activityKey: string | null; branchName: string;
    stillRelevant?: () => boolean; submitted?: boolean; finished?: boolean; listening?: boolean; presence?: PresenceMode; remaining?: string[]; carried?: ListeningActivity; nextBeatAt?: number; intervalsMs?: number[];
  } | null>(null);
  const deferredPose = useRef<{ id: string; sessionId: string; branchName: string; sceneKey?: string; settled?: boolean } | null>(null);
  const actionResetTimer = useRef<number | undefined>(undefined);
  const actionCancellation = useRef<{ sessionId: string; actionId: string } | null>(null);
  const openingAction = useRef<{ text?: string; durationMs?: number; scene: ReactionScene; reaction?: AvatarCallReaction;
    effect?: AvatarCallVisualEffect; stillRelevant: ReactionValidity; actionStillRelevant?: ReactionValidity }>(undefined);
  const playReaction = useRef<(reaction: AvatarCallReaction, options: {
    scene?: ReactionScene; stillRelevant: ReactionValidity; actionStillRelevant?: ReactionValidity;
    referencePreparation?: Promise<boolean>; opening?: boolean;
  }) => Promise<{ action?: string; actionStillRelevant: ReactionValidity } | undefined>>(undefined);
  const pendingReaction = useRef<AbortController | null>(null);
  const speechSequence = useRef(0);
  const userInputPending = useRef(false);
  const preparingOpeningReference = useRef(false);
  const openingPlanning = useRef<AbortController | null>(null);
  const hasSpoken = useRef(false);
  const openingGreetingAvailable = useRef(true);
  const voiceOpeningBranch = useRef<string | null>(null);
  const activityKey = useRef<string | null>(null);
  const ambientPlanning = useRef<symbol | null>(null);
  const lastUserReply = useRef<{ at: number; branch: string; checked?: boolean; retried?: boolean }>(undefined);
  const lastVoiceSignal = useRef(0);
  const interactionEpoch = useRef(0);
  const saveRecord = useRef(onRecord);
  saveRecord.current = onRecord;
  const controller = useRef<AbortController | null>(null);
  const voiceReply = useRef(false);
  const connected = phase === 'connected';
  const inCall = connected || phase === 'connecting';
  const cameraPending = phase === 'connecting' || (videoMode && (connectedAt.current == null || voiceReply.current));
  const showVideo = videoMode && !cameraPending;
  const visibleFrame = showVideo && videoReady;
  const readyForInput = !showVideo || videoReady;
  const transportPaused = !online || (showVideo && (reconnecting || videoStalled));
  const replySettled = useRef<Promise<void> | null>(null);
  const textSubmission = useRef(false);
  const playbackRequest = useRef<{
    controller: AbortController; turnId: string; blocked: boolean; trackLost: boolean;
    audibleTrack?: IRemoteAudioTrack;
  } | null>(null);
  const pendingInterrupt = useRef(false);
  const unconfirmedStop = useRef<{ sessionId: string; turnId: string; recoveryNotice?: string; waitingForNetwork: boolean } | null>(null);
  const [stopNeedsRetry, setStopNeedsRetry] = useState(false);
  const phaseRef = useRef<Phase>('preview');
  const removeAutoplayListener = useRef<(() => void) | undefined>(undefined);
  const { callProfile, stt, tts } = useMemo(() => ({
    callProfile: avatarCallProfile(character, profiles),
    stt: avatarCallProfile(character, profiles, 'stt'),
    tts: avatarCallProfile(character, profiles, 'tts'),
  }), [character, profiles]);
  const provider = callProfile?.provider;
  const model = callProfile?.model;
  const markAutoplayBlocked = () => {
    autoplayBlocked.current = true;
    setSoundBlocked(true);
    const playback = playbackRequest.current;
    if (playback) {
      playback.blocked = true;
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

  const closeTransport = useCallback(async (videoOnly = false) => {
    if (!videoOnly || !voiceReply.current) controller.current?.abort();
    sceneController.current?.abort();
    changingBackground.current = null;
    poseRestoration.current?.cancel();
    poseRestoration.current = null;
    deferredPose.current = null;
    initialScene.current = undefined;
    if (!videoOnly || replayAudio.current?.sessionId !== callRecord.current?.id) saveReplayAudio(null);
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

  const saveCallEnd = useCallback(() => {
    const record = callRecord.current;
    callRecord.current = null;
    setDebugCopy(null);
    if (record) void saveRecord.current({ ...record, endedAt: Date.now() }).catch((failure: unknown) => {
      logDeveloperDiagnostic('avatar-call:record-end-failed', { errorType: failure instanceof Error ? failure.name : 'unknown' });
      if (mounted.current) setError('通话记录保存失败');
    });
    const output = voiceOutput.current;
    voiceOutput.current = null;
    if (output) void output.context.close().catch((failure: unknown) => {
      logDeveloperDiagnostic('avatar-call:voice-output-close-failed', { errorType: failure instanceof Error ? failure.name : 'unknown' });
    });
  }, []);

  const stopVideo = useCallback(async (reason?: string) => {
    if (closingVideo.current) return;
    closingVideo.current = true;
    setVideoClosing(true);
    const result = closeTransport(true);
    setVideoMode(false);
    setVideoCountdown(0);
    setVideoMenu(null);
    setReconnecting(false);
    if (!voiceReply.current && !replayAudio.current) setSoundBlocked(false);
    setError(reason || '');
    if (callRecord.current && phaseRef.current !== 'ended') {
      sceneController.current = new AbortController();
      lastUserReply.current = undefined;
      changePhase('connected');
    }
    await result;
    closingVideo.current = false;
    if (mounted.current) setVideoClosing(false);
  }, [changePhase, closeTransport]);

  useEffect(() => {
    if (!visualEffect || !videoReady) return;
    const timer = window.setTimeout(() => setVisualEffect(undefined), 4_000);
    return () => window.clearTimeout(timer);
  }, [videoReady, visualEffect]);

  const finish = useCallback(async (reason?: string) => {
    if (phaseRef.current !== 'connected' && phaseRef.current !== 'connecting') return;
    if (reason) setError(reason);
    const activeId = session.current?.id;
    if (callRecord.current) setVoiceSeconds(Math.floor((Date.now() - callRecord.current.startedAt) / 1000));
    setSettlement(activeId ? providerEndPending : '通话已结束');
    setPendingSettlement(activeId);
    changePhase('ended');
    const ending = closeTransport();
    saveCallEnd();
    const result = await ending;
    if (!mounted.current || !result?.confirmed) return;
    const points = result.chargedPoints;
    if (points == null) {
      setSettlement((current) => current === providerEndPending ? '通话已结束，账单待核对' : current);
    } else {
      setSettlement(`通话已结束 · ${points} P`);
      setPendingSettlement(undefined);
    }
  }, [changePhase, closeTransport, saveCallEnd]);

  useEffect(() => {
    mounted.current = true;
    const leavePage = (event: PageTransitionEvent) => {
      // The browser may restore this component with its existing React state.
      if (event.persisted) void finish();
      else { void closeTransport(); saveCallEnd(); }
    };
    window.addEventListener('pagehide', leavePage);
    return () => {
      mounted.current = false;
      window.removeEventListener('pagehide', leavePage);
      void closeTransport();
      saveCallEnd();
    };
  }, [closeTransport, finish, saveCallEnd]);

  const showPendingBackground = useCallback(async (): Promise<void> => {
    const background = pendingBackground.current;
    if (!background) return;
    // Each prepared request waits for its predecessor. A newer one replaces the pending slot.
    if (changingBackground.current) await changingBackground.current.completed;
    if (pendingBackground.current !== background) return;
    const active = session.current;
    const signal = sceneController.current?.signal;
    // A reference selected for this reply can render alongside its audio. Full avatar swaps still wait.
    const sameReply = background.kind !== 'appearance' && background.replySignal === controller.current?.signal;
    if (!active || !signal || signal.aborted || !callVideoAvailable() || poseRestoration.current ||
      (controller.current && !sameReply) || pendingInterrupt.current || unconfirmedStop.current || textSubmission.current ||
      phaseRef.current !== 'connected' || connectedAt.current == null) return;
    pendingBackground.current = null;
    const references = appliedReferences.current;
    const sameVideoScene = () => references === appliedReferences.current;
    const stillRelevant = () => (background.epoch === undefined || background.epoch === interactionEpoch.current) &&
      background.stillRelevant?.() !== false;
    if (!stillRelevant()) {
      if (sceneRequest.current?.key === background.key && sceneRequest.current.epoch === background.epoch) sceneRequest.current = null;
      logDeveloperDiagnostic('avatar-call:visual-discarded', { stage: 'before-submit' }, 'debug', 'avatar-call');
      return;
    }
    let complete!: () => void;
    const completed = new Promise<void>((resolve) => { complete = resolve; });
    const change = { background, completed };
    changingBackground.current = change;
    const { key, description } = background;
    try {
      if (background.kind === 'appearance') {
        const result = await api.switchAvatarCallAppearance(active.id, background.assetId, signal, background.transitionAssetId);
        if (!signal.aborted && session.current === active && sameVideoScene()) {
          const accepted = stillRelevant();
          const transitionAssetId = result.playedTransition ? background.transitionAssetId : undefined;
          appliedReferences.current = accepted ? { appearance: { key, description, assetId: background.assetId, transitionAssetId } } : {};
          lostScene.current = !accepted;
          appliedBackground.current = null;
          activityHistory.clear();
          recentAction.current = null;
          if (accepted) {
            void inspectScene(background.assetId, signal);
            logDeveloperDiagnostic('avatar-call:visual-acknowledged', { kind: 'appearance', playedTransition: result.playedTransition }, 'debug', 'avatar-call');
          } else {
            logDeveloperDiagnostic('avatar-call:visual-discarded', { stage: 'after-acknowledgement', kind: 'appearance' }, 'debug', 'avatar-call');
          }
        }
        return;
      }
      const video = videoHost.current?.querySelector('video') ?? null;
      if (video && !background.kind && !initialScene.current && !appliedBackground.current?.key && !Object.keys(references).length) {
        initialScene.current = captureAvatarScene(video);
      }
      const waitForPresentation = background.kind ? undefined : observeAvatarScenePlayback(video);
      const visualStart = performance.now();
      const reference = background.kind ? { kind: background.kind, description } : undefined;
      try {
        await api.setAvatarCallBackground(active.id, background.image, signal, reference);
      } catch (failure) {
        if (!(failure instanceof ApiError && failure.code === 'VIDU_BACKGROUND_FAILED' && failure.reason === 'render_failed') ||
          signal.aborted || session.current !== active || !sameVideoScene() || !stillRelevant() || !callVideoAvailable() ||
          sceneRequest.current?.key !== background.key || pendingBackground.current || controller.current ||
          userInputPending.current || Date.now() - lastVoiceSignal.current < 1_200) throw failure;
        logDeveloperDiagnostic('avatar-call:background-retry', { reason: 'render_failed' }, 'debug', 'avatar-call');
        await api.setAvatarCallBackground(active.id, background.image, signal, reference);
      }
      resourceTiming(background.timingKey, '画面请求至确认', performance.now() - visualStart);
      if (!signal.aborted && session.current === active && sameVideoScene()) {
        if (background.kind) {
          const next = { ...references };
          appliedReferences.current = next;
          activityHistory.clear();
          recentAction.current = null;
          if (!stillRelevant()) {
            lostScene.current = true;
            delete next[background.kind];
            logDeveloperDiagnostic('avatar-call:visual-discarded', { stage: 'after-acknowledgement', kind: background.kind }, 'debug', 'avatar-call');
            return;
          }
          next[background.kind] = { key, description };
          if (background.kind === 'garment' && description) {
            shownGarments.current = [...shownGarments.current.filter(item => item !== description), description].slice(-8);
          }
        }
        const callId = callRecord.current?.id;
        if (callId && background.acknowledged && stillRelevant()) {
          void background.acknowledged(callId).catch((error: unknown) =>
            logDeveloperDiagnostic('avatar-call:reference-history-failed', { errorType: error instanceof Error ? error.name : 'unknown' }));
        }
        logDeveloperDiagnostic('avatar-call:visual-acknowledged', { kind: background.kind ?? 'background' }, 'debug', 'avatar-call');
        if (background.kind) return;
        const scene = { key, description, frame: background.frame, presented: false };
        appliedBackground.current = scene;
        activityHistory.clear();
        recentAction.current = null;
        const submittedAt = performance.now();
        const presented = await waitForPresentation?.(signal, () => session.current === active &&
          sameVideoScene() && stillRelevant() && videoHost.current?.querySelector('video') === video);
        if (presented && session.current === active && sameVideoScene()) {
          scene.presented = true;
          resourceTiming(background.timingKey, '确认至观察到换景', performance.now() - submittedAt);
        }
        if (!signal.aborted && session.current === active) {
          logDeveloperDiagnostic('avatar-call:background-presentation', {
            result: presented ? 'observed' : waitForPresentation ? 'unconfirmed' : 'unavailable',
            elapsedMs: Math.round(performance.now() - submittedAt),
          }, 'debug', 'avatar-call');
        }
      }
    } catch (failure) {
      if (!signal.aborted && sameVideoScene()) {
        if (sceneRequest.current?.key === background.key) sceneRequest.current = null;
        logDeveloperDiagnostic('avatar-call:background-failed', { errorType: failure instanceof Error ? failure.name : 'unknown' });
      }
    } finally {
      if (changingBackground.current === change) changingBackground.current = null;
      complete();
    }
  }, [callVideoAvailable]);

  const readBranchName = useCallback(() => {
    const current = useChatStore.getState().getChat(chatId);
    return current?.messageBranchState?.activeBranchName ?? 'main';
  }, [chatId]);
  const cancelCurrentAction = useCallback((active: Session, keepRecentAction = false, finishPose = false) => {
    const action = activeAction.current;
    const deferred = finishPose && !action ? deferredPose.current : null;
    const scene = appliedBackground.current;
    const sceneKey = scene?.key;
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
      if (host && initial && scene?.presented) {
        cover = coverAvatarPoseRestoration(video, host, initial);
      }
    } else {
      finishPose = false;
    }
    finishPose = finishPose && (!scene || Boolean(cover));
    if (deferred && !finishPose) return;
    deferredPose.current = action?.finished && !action.presence && !finishPose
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
        } else if (sceneRestored === false && sceneKey && appliedBackground.current === scene) {
          // A successful reset can clear the background even if its reapplication fails.
          appliedBackground.current = { presented: false };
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

  const sendQuietAction = useCallback(async function submitCue(active: Session, text: string, signal: AbortSignal,
    trigger: string, stillRelevant: () => boolean, turnId?: string, durationMs = 3500, presence?: PresenceMode,
    sequence?: QuietSequence,
  ): Promise<void> {
    if (signal.aborted || session.current !== active || poseRestoration.current || !callVideoAvailable() || !stillRelevant()) return;
    // A confirmed listening gesture can flow directly into the reply. Only
    // late joins need the predecessor ID to prove which gesture they replace.
    const cue = activeAction.current;
    const handoff = turnId && cue?.presence && canContinuePresence(cue.presence,
      cue.submitted === true && cue.stillRelevant?.() !== false, Boolean(audioEnabled.current && !autoplayBlocked.current && audio.current));
    if (sequence?.previousId && cue?.id !== sequence.previousId) return;
    // A new type 9 cue supersedes its predecessor. Cancelling first inserts a resting pose.
    const previousActionId = sequence?.previousId ? undefined : handoff ? (trigger === 'pending-reply' ? cue.id : undefined) : cancelCurrentAction(active, true);
    const action: NonNullable<typeof activeAction.current> = {
      id: turnId ?? uuidv4(), sessionId: active.id, text, activityKey: activityKey.current, branchName: readBranchName(), stillRelevant,
      listening: trigger === 'listening' || trigger === 'presence', presence, remaining: sequence?.remaining,
      intervalsMs: sequence?.intervalsMs, nextBeatAt: sequence?.remaining.length ? performance.now() + sequence.intervalsMs[0] : undefined,
    };
    deferredPose.current = null;
    activeAction.current = action;
    // A standalone gesture has no playback end. Don't extend it for a late acknowledgement.
    if (!turnId) {
      window.clearTimeout(actionResetTimer.current);
      actionResetTimer.current = scheduleGestureEnd(durationMs, sequence,
        () => session.current === active && activeAction.current === action,
        () => action.submitted === true && stillRelevant(), () => cancelCurrentAction(active, true),
        (next, rest) => {
          const nextSignal = AbortSignal.any([rest.scope, AbortSignal.timeout(3000)]);
          void submitCue(active, next, nextSignal, trigger, stillRelevant, undefined, durationMs, presence,
            { ...rest, previousId: action.id }).catch(failure => {
            if (!rest.scope.aborted) logDeveloperDiagnostic('avatar-call:sequence-failed',
              { errorType: failure instanceof Error ? failure.name : 'unknown' }, 'debug', 'avatar-call');
          });
        });
    }
    let actionSent: boolean | undefined;
    try {
      ({ actionSent } = await api.sendAvatarCallAction(active.id, text, signal, action.id, previousActionId, trigger === 'pending-reply' || undefined));
    } finally {
      if ((handoff || sequence?.previousId) && !actionSent && activeAction.current === action && session.current === active) {
        activeAction.current = cue;
        cancelCurrentAction(active, true);
      }
    }
    const cancellation = actionCancellation.current;
    if (cancellation?.sessionId === active.id && cancellation.actionId === previousActionId) actionCancellation.current = null;
    if (activeAction.current !== action || session.current !== active || signal.aborted) return;
    if (actionSent === false && (trigger === 'pending-reply' || playbackRequest.current?.turnId !== action.id)) activeAction.current = null;
    if (actionSent !== true || action.submitted) return;
    action.submitted = true;
    activityHistory.remember(text, action.branchName);
    recentAction.current = { text, at: performance.now(), branchName: action.branchName };
    logDeveloperDiagnostic('avatar-call:action-submitted', { trigger }, 'debug', 'avatar-call');
  }, [activityHistory, callVideoAvailable, cancelCurrentAction, readBranchName]);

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
    const { scene } = action;
    const referenceInFlight = !canOverlapBackground(scene) && Boolean(preparingOpeningReference.current || pendingBackground.current || changingBackground.current);
    if (scene.kind === 'appearance' || (scene.key && !action.reaction?.utterance)) {
      if (referenceInFlight) return;
      if (!visualReferenceIsReady(scene.key)) {
        openingAction.current = undefined;
        return;
      }
    }
    if (action.reaction && !pendingReaction.current && now - startedAt >= 1_500) {
      openingAction.current = undefined;
      const outcome = await playReaction.current?.(action.reaction, {
        scene, stillRelevant: stillOpening, actionStillRelevant: action.stillRelevant, opening: true,
      });
      const approvedAction = action.text && outcome?.action;
      if (outcome && (approvedAction || action.effect) && !signal.aborted && session.current === active &&
        !hasSpoken.current && !openingAction.current && stillOpening()) {
        openingAction.current = { ...action, text: approvedAction, durationMs: action.reaction.durationMs, reaction: undefined, actionStillRelevant: outcome.actionStillRelevant };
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
      await sendQuietAction(active, action.text, signal, 'opening', action.actionStillRelevant ?? action.stillRelevant, undefined, action.durationMs);
    } catch (failure) {
      if (!signal.aborted) logDeveloperDiagnostic('avatar-call:opening-action-failed', { errorType: failure instanceof Error ? failure.name : 'unknown' });
    }
  }, [callVideoAvailable, canOverlapBackground, sendQuietAction, visualReferenceIsReady]);

  useEffect(() => {
    if (phase === 'connected' && videoReady && !transportPaused) {
      void showPendingBackground().then(showOpeningAction);
    }
  }, [phase, videoReady, transportPaused, showPendingBackground, showOpeningAction]);

  const prepareBackground = useCallback(async (
    plan: AvatarCallPerformance, epoch: number | undefined, assets: AvatarSceneAsset[], stillRelevant?: () => boolean, referenceSelected = false, replySignal?: AbortSignal, timingKey?: string,
  ): Promise<boolean> => {
    const signal = sceneController.current?.signal;
    let asset = plan.asset ? assets[plan.asset - 1] : undefined;
    const kind = plan.referenceKind === 'background' ? undefined : plan.referenceKind;
    const description = asset?.description ?? (kind ? undefined : plan.scene);
    const key = avatarCallBackgroundKey(plan, assets);
    if (!signal || signal.aborted || !key || stillRelevant?.() === false) return false;
    if (visualReferenceIsReady(key)) return true;
    if (key === appliedBackground.current?.key) return false;
    if (key === sceneRequest.current?.key && epoch === sceneRequest.current.epoch &&
      sceneRequest.current.stillRelevant?.() !== false) return false;
    const frame = asset?.locator?.kind === 'clip' && asset.sourceKey
      ? { sourceKey: asset.sourceKey, frame: asset.locator.frame } : undefined;
    const request = { key, description, epoch, stillRelevant, replySignal, timingKey, frame };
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
        if (!isCurrent()) return false;
        const decision = await reviewAvatarCallReference({
          profile: textProfile, situation: buildAvatarCallSituation(situationInput()), kind, description, signal,
          transition: transition?.transitionAssetId ? transition.description : undefined,
        });
        if (!decision.apply || !isCurrent()) return false;
        if (decision.applyTransition) transitionAssetId = transition?.transitionAssetId;
      }
      if (kind === 'appearance') {
        if (!asset?.appearanceAssetId || epoch !== interactionEpoch.current) return false;
        pendingBackground.current = { ...request, kind, assetId: asset.appearanceAssetId, transitionAssetId };
      } else {
        const start = performance.now();
        if (asset?.url.startsWith('resource:') && plan.asset) {
          const { resolveCallImage } = await import('../../services/avatarCallSearch');
          asset = await resolveCallImage(asset, signal, chatId, character.id);
          assets = assets.slice();
          assets[plan.asset - 1] = asset;
        }
        const image = await prepareAvatarCallBackground({ chatId, plan, assets, signal, imageProfile, isCurrent });
        resourceTiming(timingKey, '画面准备', performance.now() - start);
        if (!isCurrent()) {
          if (!signal.aborted) logDeveloperDiagnostic('avatar-call:visual-discarded', { stage: 'after-preparation' }, 'debug', 'avatar-call');
          return false;
        }
        if (!image) return false;
        pendingBackground.current = { ...request, image, kind, acknowledged: asset?.acknowledged };
      }
      setSceneNotice('');
      await showPendingBackground();
      return isCurrent() && visualReferenceIsReady(key);
    } catch (failure) {
      if (!signal.aborted && sceneRequest.current === request) {
        const current = isCurrent();
        sceneRequest.current = null;
        const code = failure instanceof Error ? (failure as PublicAiRequestError).diagnostic?.code : undefined;
        if (asset && current) {
          setSceneNotice('参考图暂时无法读取，继续使用当前画面。');
        } else if (imageProfile && current) {
          setSceneNotice(code === 'AI_IMAGE_UPSTREAM_BALANCE_INSUFFICIENT'
            ? '图片供应商额度不足，继续使用当前背景。' : '新背景暂时无法生成，继续使用当前背景。');
        }
        logDeveloperDiagnostic('avatar-call:background-preparation-failed', { errorType: failure instanceof Error ? failure.name : 'unknown', code });
      }
      return false;
    } finally {
      if (sceneRequest.current === request && !isCurrent()) sceneRequest.current = null;
    }
  }, [allowSceneGeneration, character, chatId, profiles, showPendingBackground, situationInput, visualReferenceIsReady]);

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
  // Only prepare audio here. Caption, playback and action submission wait for the
  // final reviewed message, and require an exact match of line and delivery.
  type PreparedVoice = ReturnType<typeof import('../../services/avatarCallAudio').prepareCallAudio>;
  const replySceneContext = (branchName: string) => {
    const recent = activityHistory.recent(branchName);
    const observedReferences = appliedReferences.current;
    const observedBackground = readPresentedBackground();
    const camera = cameraFor(observedReferences.appearance);
    return [
      observedBackground?.description ? `播放画面已确认的背景：${observedBackground.description}`
        : '当前背景尚未从播放画面确认，取景候选和渲染服务回执不能证明画面里有什么。',
      '即使建议更换背景，回复时的动作仍应适合当前画面，避免操作尚未出现在画面中的物件。',
      avatarActingContext(latestCharacter() ?? character),
      observedReferences.appearance && camera ? `渲染服务最近确认的角色造型，作为当前取景资料：${camera}`
        : `角色取景资料：${camera || '未知'}`,
      '输出前按取景逐字复核动作，同一意图下可让多个入镜部位先后启动、同时配合，再自然收住。只拍脸或取景未知时，限用脸部表情、头部小动作，或留空。把手抬到脸旁也属于手部动作。',
      activeAction.current?.submitted && activeAction.current.presence === 'listening' ? speakingActivityPrompt : '',
      recent.length ? `近期动作提示（执行结果未确认，顺着可能的落点自然衔接，不必先回正，避免重复）：${recent.join('、')}` : '',
      shownGarments.current.length ? `本次通话已提交并收到确认的试衣参考，按先后排列：${shownGarments.current.join('、')}。结合来电者评价决定是否再换一套，除非要求回看，否则避免重复。` : '',
      '请自己决定这一轮最能传达角色态度的可见动作，放入 avatarPerformance.action，不需要来电者点名动作。回应问候、分享见闻或表达意外时也能主动用身体语言交流。动作应符合取景，可自然收尾。',
      '自主判断是否要展示画面。视频可用素材虚拟换景、试穿和展示手持物，不要求现实中拥有。愿意当场展示时，在 avatarPerformance 中填写 referenceKind 和 scene，不能只口头答应。scene 写明检索特征、历史指代或可自由挑选，系统依次查当前对话、历史、资源库。指代不清可自然追问，未确认不说已换好。如果正在移动，可按实际进展描写周边视角的变化。试穿时每轮只展示一套，以 garment 表达换装意图并给出 scene，留出对方评价的时间。',
      observedReferences.garment?.description ? `渲染服务最近确认的服装参考：${observedReferences.garment.description}` : '',
      observedReferences.object?.description ? `渲染服务最近确认的手持物参考：${observedReferences.object.description}` : '',
    ].filter(Boolean).join('\n');
  };
  const requestReply = async (prompt: string, signal: AbortSignal, record: CallRecord, branch: string, speechTrace?: string, scene?: string, heard?: CallExpression) => {
    const startedAt = performance.now();
    let prepared: { key: string; abort: AbortController; takeAudio: () => Promise<PreparedVoice> } | undefined;
    recordCallLine(speechTrace, 'userLine', prompt);
    const result = await onSend(prompt, signal, speechTrace ? { ...record, speechTrace } : record, scene, previousTone(branch), (line, expression) => {
      const text = speechTextFromMessage(line).slice(0, 1600);
      if (!tts || !text || signal.aborted || readBranchName() !== branch) return;
      const key = callVoiceKey(text, expression);
      if (prepared?.key === key) return;
      prepared?.abort.abort();
      const abort = new AbortController();
      const synthesisSignal = AbortSignal.any([signal, abort.signal]);
      const audio = import('../../services/avatarCallAudio').then(({ prepareCallAudio }) => {
        synthesisSignal.throwIfAborted();
        logDeveloperDiagnostic('avatar-call:synthesis-start', {
          elapsedMs: Math.round(performance.now() - startedAt), mode: record.mode === 'voice' ? 'voice' : 'video',
        }, 'debug', 'avatar-call');
        return prepareCallAudio(record.mode === 'voice' ? 'voice' : 'video', tts, character, text, language, synthesisSignal, { ...expression, speechTrace });
      });
      const settled = Promise.allSettled([audio]);
      prepared = { key, abort, takeAudio: async () => {
        const [outcome] = await settled;
        if (outcome.status === 'rejected') throw outcome.reason;
        return outcome.value;
      } };
    }, heard).catch((error: unknown) => {
      prepared?.abort.abort();
      throw error;
    });
    markTiming(speechTrace, 'committed');
    const text = speechTextFromMessage(result.text).slice(0, 1600);
    recordCallLine(speechTrace, 'roleLine', text);
    if (prepared && prepared.key !== callVoiceKey(text, result)) {
      prepared.abort.abort();
      prepared = undefined;
    }
    return { ...result, speechTrace, takeAudio: prepared?.takeAudio };
  };
  const speak = async (prompt: string, existingReply?: ReplayableAudio, planned?: {
    reaction: AvatarCallReaction; buffer: AudioBuffer; backgroundKey?: string; stillRelevant?: ReactionValidity; actionStillRelevant?: ReactionValidity; actionId?: string;
    opening?: boolean;
  }, voiceEnd?: SpeechEnd) => {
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
      lastUserReply.current = undefined;
      setVisualEffect(undefined);
      if (!changingBackground.current) {
        if (sceneRequest.current?.epoch !== undefined) sceneRequest.current = null;
        if (pendingBackground.current?.epoch !== undefined) pendingBackground.current = null;
      }
      hasSpoken.current = true;
      openingGreetingAvailable.current = false;
      openingAction.current = undefined;
    }
    const pendingAction = activeAction.current;
    const preparedAction = pendingAction?.id === planned?.actionId && pendingAction?.sessionId === active.id ? pendingAction : null;
    const isUserReply = !planned && !existingReply;
    const timingKey = isUserReply ? newSpeechTrace() : planned?.reaction.speechTrace;
    if (isUserReply) startTiming(timingKey, callRecord.current?.id ?? active.id, 'video', voiceEnd);
    let previousActionId = preparedAction || isUserReply ? undefined : cancelCurrentAction(active, Boolean(planned));
    if (planned) clearCaption();
    let response = existingReply?.text ?? (planned ? prompt : '');
    let persisted = !planned;
    const turnId = planned?.actionId ?? uuidv4();
    let interruptedAudio: ReturnType<typeof monitorInterruptedAudioTail> | undefined;
    let earlyAction = Boolean(preparedAction);
    let replyAccepted = false;
    let takeAudio: (() => Promise<PreparedVoice>) | undefined;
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
        const epoch = interactionEpoch.current;
        const observedReferences = appliedReferences.current;
        const observedBackground = readPresentedBackground();
        replyVisualStillCurrent = () => observedBackground === readPresentedBackground() && observedReferences === appliedReferences.current;
        const context = replySceneContext(branchName);
        // Keep the confirmed scene as context before restoration temporarily hides it from readers.
        // A reviewed attention shift may finish while the response is being prepared.
        if (!activeAction.current?.presence) previousActionId = cancelCurrentAction(active, true, !activeAction.current?.listening && !deferredPose.current?.settled);
        const result = await requestReply(prompt.trim(), abort.signal, callRecord.current ?? { id: active.id, startedAt }, branchName, timingKey, context, voiceEnd ? cues.current : undefined);
        takeAudio = result.takeAudio;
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
              const [{ buildAvatarCallSituation }, { collectAvatarSceneAssets, searchCallReference }] = await Promise.all([
                import('../../services/avatarCallSituation'), import('../../services/avatarCallScene'),
              ]);
              if (!canSelect()) return;
              const readSituation = () => buildAvatarCallSituation(situationInput());
              const situation = readSituation();
              const speaker = situation.generationInputs.speaker;
              const currentAssetId = appliedReferences.current.appearance?.assetId ?? referenceAssetId;
              const assets = collectAvatarSceneAssets(situation.sceneMessages, speaker.visualIdentity, currentAssetId);
              const assetsKey = JSON.stringify(assets);
              // The draft is only a suggestion. Select using fresh evidence even
              // if committing the reply changed the role's reaction state.
              const isCurrent = () => {
                if (!canSelect() || (appliedReferences.current.appearance?.assetId ?? referenceAssetId) !== currentAssetId) return false;
                const current = readSituation();
                return current.activityKey === situation.activityKey && current.dialogueKey === situation.dialogueKey &&
                  current.callerRelationshipNote === situation.callerRelationshipNote &&
                  JSON.stringify(collectAvatarSceneAssets(current.sceneMessages, current.generationInputs.speaker.visualIdentity, currentAssetId)) === assetsKey;
              };
              const canGenerate = allowSceneGeneration && Boolean(avatarCallProfile(speaker, profiles, 'image'));
              const selected = await searchCallReference({ intent: result, timingKey, profile: textProfile, assets, situation,
                callerLine: prompt.trim(), shownGarments: shownGarments.current, previousScene: observedBackground?.description, allowBackgroundGeneration: canGenerate, signal: selectionSignal });
              if (!selected || !isCurrent()) return;
              actionBackgroundKey = avatarCallBackgroundKey(selected.plan, selected.assets);
              await prepareBackground(selected.plan, epoch, selected.assets, isCurrent, true, abort.signal, timingKey);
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
        speechTrace: expression.speechTrace, voiceStyle: expression.voiceStyle, voiceDelivery: expression.voiceDelivery, delivery,
        voiceStillCurrent: existingReply ? existingReply.voiceStillCurrent : delivery?.voiceStillCurrent,
      };
      const discardStaleVoice = () => {
        if (planned || !hasStaleVoice(recording)) return false;
        recording.voiceStillCurrent = undefined;
        recording.voiceStyle = expression.voiceStyle = undefined;
        recording.voiceDelivery = expression.voiceDelivery = undefined;
        return true;
      };
      const staleVoice = discardStaleVoice();
      if (persisted && (!existingReply || staleVoice)) saveReplayAudio({ ...recording });
      const textReadyMs = performance.now() - replyStartedAt;
      const { synthesizeAvatarAudio, encodeAvatarPcm, prepareFinalCallStream } = await audioModule ?? await import('../../services/avatarCallAudio');
      const synthesize = () => {
        setReplyStage('synthesizing');
        abort.signal.throwIfAborted();
        return synthesizeAvatarAudio(tts, character, response, language, abort.signal, recording);
      };
      if (playbackSuppressed.current && audio.current && audioEnabled.current) {
        interruptedAudio = monitorInterruptedAudioTail(() => audio.current?.getVolumeLevel() ?? 0);
      }
      const finalStream = () => prepareFinalCallStream('video', tts, character, response, language, abort.signal, recording);
      if (isUserReply) setReplyStage('synthesizing');
      let stream = isUserReply ? (staleVoice ? undefined : await takeAudio?.()) ?? finalStream() : undefined;
      const bufferSource = planned?.buffer ?? (staleVoice ? undefined : existingReply?.buffer ?? stream?.first()) ?? synthesize();
      const actionStillCurrent = () => readBranchName() === branchName && callVideoAvailable() &&
        delivery?.stillCurrent() !== false && visualStillCurrent?.() !== false && replyVisualStillCurrent?.() !== false &&
        planned?.actionStillRelevant?.(ownSpeechClientKey) !== false;
      const isRepeatingAction = () => {
        const lastAction = recentAction.current;
        // Waiting for the model and audio must not age out a gesture between adjacent turns.
        return Boolean(lastAction?.branchName === branchName && lastAction.text === expression.action && replyStartedAt - lastAction.at < 5_000);
      };
      const listening = isUserReply && expression.actionTiming === 'listening';
      const readyToStartAction = () => {
        if (takeReviewedAction?.('if-ready') === false) return false;
        takeReviewedAction = undefined;
        return true;
      };
      if (isUserReply && !playbackSuppressed.current && !listening && expression.action && !expression.actionRequiresScene &&
        !expression.scene && !isRepeatingAction() && !changingBackground.current &&
        !pendingBackground.current && !poseRestoration.current && audioEnabled.current && !autoplayBlocked.current && audio.current &&
        actionStillCurrent() && readyToStartAction()) {
        earlyAction = true;
        const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(2_000)]);
        void sendQuietAction(active, expression.action, signal, 'user-reply', actionStillCurrent, turnId).catch((failure: unknown) => {
          if (session.current !== active || abort.signal.aborted) return;
          logDeveloperDiagnostic('avatar-call:reply-action-send-failed', { errorType: failure instanceof Error ? failure.name : 'unknown' });
        });
      }
      let buffer = await bufferSource;
      let pcmReadyMs = performance.now() - replyStartedAt;
      abort.signal.throwIfAborted();
      if (readBranchName() !== branchName) return;
      const waitForPresentation = async () => {
        const deadline = performance.now() + AVATAR_CALL_REPLY_VIDEO_WAIT_MS;
        while (session.current === active && !abort.signal.aborted && readBranchName() === branchName &&
          (changingBackground.current?.background.kind === 'appearance' || poseRestoration.current?.session === active || !callVideoAvailable())) {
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
        delivery = await onCharacterSpeech(response, abort.signal, callRecord.current ?? { id: active.id, startedAt }, ownSpeechClientKey, stillCurrent, expression);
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
      if (!stream) saveReplayAudio({ ...recording, buffer, delivery: replayDelivery });
      if (!await waitForCurrentSpeech()) return;
      if (discardStaleVoice()) {
        saveReplayAudio({ ...recording, delivery: replayDelivery });
        stream = isUserReply ? finalStream() : undefined;
        buffer = await (stream?.first() ?? synthesize());
        pcmReadyMs = performance.now() - replyStartedAt;
        abort.signal.throwIfAborted();
        if (!stream) saveReplayAudio({ ...recording, buffer, delivery: replayDelivery });
        if (!await waitForCurrentSpeech()) return;
      }
      if (interruptedAudio) {
        await interruptedAudio.wait(abort.signal);
        if (!await waitForCurrentSpeech()) return;
      }
      // Only the video provider needs signed PCM on the wire.
      const pcm = encodeAvatarPcm(buffer.getChannelData(0));
      let duration = stream ? Math.max(buffer.duration * 1000, response.length * 200) : buffer.duration * 1000;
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
      let gesturePending = false;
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
        // A faster voice must not cancel a gesture still being checked. Use the
        // renderer's lead time, but never introduce a reply gesture after its opening.
        if (level <= audibleThreshold && gesturePending && firstAudibleAt === undefined && readyToStartAction()) {
          gesturePending = false;
          const gesture = selectAction();
          if (gesture && session.current === active && (!activeAction.current || activeAction.current.presence) && !changingBackground.current) {
            earlyAction = true;
            void sendQuietAction(active, gesture, abort.signal, 'pending-reply', actionStillCurrent, turnId)
              .catch((error: unknown) => {
                if (!abort.signal.aborted) logDeveloperDiagnostic('avatar-call:reply-action-send-failed', {
                  errorType: error instanceof Error ? error.name : 'unknown',
                });
              });
          }
        }
        if (level <= audibleThreshold) return;
        if (firstAudibleAt === undefined) {
          const currentPlayback = playbackRequest.current;
          if (currentPlayback?.controller === abort) currentPlayback.audibleTrack = track ?? undefined;
          if (track) audioAtSpeechStart = readAudioConcealment(track);
          firstAudibleAt = now;
          markTiming(timingKey, 'play');
          // A carried cue retains its own reset timer across the first audible frame.
          window.clearInterval(replyAudioProbe.current);
          replyAudioProbe.current = window.setInterval(probeAudio, AVATAR_PLAYING_PROBE_MS);
          setReplyStage('playing');
          showCaption(response, duration);
          showReplyEffect();
          logDeveloperDiagnostic('avatar-call:reply-audio', { textReadyMs: Math.round(textReadyMs), pcmReadyMs: Math.round(pcmReadyMs), submittedMs: Math.round(submittedMs), returnAudioMs: Math.round(now - replyStartedAt - submittedMs), audibleMs: Math.round(now - replyStartedAt), fromVoiceEndMs: voiceEnd && Math.round(performance.now() - voiceEnd.end) });
          void tracePlayout('first-audio');
        }
        lastAudibleAt = now;
      };
      replyAudioProbe.current = window.setInterval(probeAudio, AVATAR_FIRST_AUDIO_PROBE_MS);
      // Consume the one-shot review only when this gesture is due.
      const selectAction = () => {
        if (!expression.action || (activeAction.current?.id === turnId && activeAction.current.submitted)) return;
        const reason = existingReply ? 'replay' : !actionStillCurrent() ? 'situation-changed' : isRepeatingAction() ? 'repeated'
          : expression.actionRequiresScene && !actionReferenceReady() ? 'scene-unconfirmed'
            : takeReviewedAction?.() === false ? 'action-review-incomplete' : undefined;
        if (!reason) return expression.action;
        logDeveloperDiagnostic('avatar-call:action-skipped', { reason }, 'debug', 'avatar-call');
      };
      gesturePending = !listening && Boolean(expression.action && takeReviewedAction) && !readyToStartAction();
      const action = listening || gesturePending ? undefined : selectAction();
      const cue = activeAction.current;
      if (cue?.presence && !canContinuePresence(cue.presence, cue.submitted === true && cue.stillRelevant?.() !== false,
        Boolean(audioEnabled.current && !autoplayBlocked.current && audio.current))) {
        previousActionId = cancelCurrentAction(active, true);
      }
      if (!audioEnabled.current || autoplayBlocked.current || !audio.current) showCaption(response, duration);
      if (action && activeAction.current?.id !== turnId) activeAction.current = {
        id: turnId, sessionId: active.id, text: action, branchName,
        activityKey: planned ? activityKey.current : null,
        stillRelevant: planned ? () => (planned.actionStillRelevant ?? planned.stillRelevant)?.(ownSpeechClientKey) !== false : visualStillCurrent,
      };
      const playback: NonNullable<typeof playbackRequest.current> = {
        controller: abort, turnId, blocked: autoplayBlocked.current, trackLost: false,
      };
      // Once submitted, replay reproduces the same audio the caller heard.
      if (!stream && recording.voiceStillCurrent) saveReplayAudio({ ...recording, buffer, delivery: replayDelivery, voiceStillCurrent: undefined });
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
      markTiming(timingKey, 'submit');
      const transport = await api.sendAvatarCallReply(
        active.id, response, pcm, abort.signal, action, collectPlayout || Boolean(timingKey) || undefined, turnId, previousActionId,
      );
      markTiming(timingKey, 'ack');
      serverTiming(timingKey, 'sendMs', transport.timing?.sendDurationMs);
      if (stream) {
        for await (const part of stream.remaining()) {
          if (session.current !== active || readBranchName() !== branchName) throw new Error('通话已切换，已停止语音');
          await api.sendAvatarCallReply(active.id, response, encodeAvatarPcm(part.getChannelData(0)),
            abort.signal, undefined, undefined, turnId, undefined, true);
        }
        abort.signal.throwIfAborted();
        buffer = stream.complete();
        duration = buffer.duration * 1000;
        saveReplayAudio({ ...recording, buffer, delivery: replayDelivery, voiceStillCurrent: undefined });
        if (firstAudibleAt !== undefined) showCaption(response, duration, false, firstAudibleAt);
      }
      replyAccepted = true;
      if (planned?.opening) openingGreetingAvailable.current = false;
      const cancellation = actionCancellation.current;
      if (cancellation?.sessionId === active.id && cancellation.actionId === previousActionId) actionCancellation.current = null;
      const acknowledgedAt = performance.now();
      abort.signal.throwIfAborted();
      if (!audioEnabled.current || autoplayBlocked.current || !audio.current) showReplyEffect();
      if (transport.timing && !abort.signal.aborted && session.current === active) {
        logDeveloperDiagnostic('avatar-call:reply-send-timing', transport.timing, 'debug', 'avatar-call');
      }
      const currentAction = activeAction.current;
      if (action && currentAction?.id === turnId) {
        if (transport.actionSent === false) activeAction.current = null;
        if (transport.actionSent === true && !currentAction.submitted) {
          currentAction.submitted = true;
          const { text } = currentAction;
          activityHistory.remember(text, branchName);
          recentAction.current = { text, at: performance.now(), branchName };
          logDeveloperDiagnostic('avatar-call:action-submitted', { trigger: planned ? 'proactive-reply' : 'user-reply' }, 'debug', 'avatar-call');
        }
      }
      if (firstAudibleAt === undefined) setReplyStage('waiting-audio');

      // A listening gesture takes time to render. Only lead the handoff over speech we can hear.
      let listeningPending = listening && Boolean(expression.action);
      const startListening = () => {
        listeningPending = false;
        const signal = sceneController.current?.signal;
        const selectedAction = selectAction();
        if (!selectedAction || !signal) return;
        void sendQuietAction(active, selectedAction, signal, 'listening', actionStillCurrent).catch((failure: unknown) => {
          if (!signal.aborted) logDeveloperDiagnostic('avatar-call:listening-action-failed', { errorType: failure instanceof Error ? failure.name : 'unknown' });
        });
      };
      let playout: ReturnType<typeof avatarCallReplyPlayout> = 'pending';
      while (audioEnabled.current && !playback.blocked && !playback.trackLost && !abort.signal.aborted) {
        const now = performance.now();
        playout = avatarCallReplyPlayout(now, acknowledgedAt, duration, firstAudibleAt, lastAudibleAt, outputStoppedAt);
        if (playout !== 'pending') break;
        if (listeningPending && !expression.actionRequiresScene && !poseRestoration.current && !changingBackground.current &&
          avatarCallListeningCueDue(now, duration, firstAudibleAt, lastAudibleAt, outputStoppedAt) && readyToStartAction()) {
          startListening();
        }
        await new Promise<void>((resolve) => window.setTimeout(resolve, AVATAR_PLAYING_PROBE_MS));
      }
      abort.signal.throwIfAborted();
      void tracePlayout('reply-ended');
      if (playout === 'finished' && activeAction.current?.id === turnId) activeAction.current.finished = true;
      if (playout === 'finished') clearCaption();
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
        if (!audioEnabled.current && activeAction.current?.listening) cancelCurrentAction(active, true);
        const finishedAction = activeAction.current?.id === turnId;
        if (playout === 'finished' && (finishedAction || deferredPose.current)) {
          window.clearTimeout(actionResetTimer.current);
          // Short lines can finish before the remote gesture becomes visible.
          const settleDelay = finishedAction && recentAction.current
            ? gestureResetDelay(idlePoseResetDelayMs, performance.now() - recentAction.current.at) : idlePoseResetDelayMs;
          actionResetTimer.current = window.setTimeout(() => {
            if (session.current !== active || (activeAction.current && activeAction.current.id !== turnId)) return;
            const userTakingTurn = textSubmission.current || hasTextDraft.current ||
              Date.now() - lastVoiceSignal.current < idlePoseResetDelayMs;
            // Let the next turn inherit the relaxed pose. A full scene reset is
            // reserved for a quiet gap, never the start of a new utterance.
            if (!finishedAction) {
              cancelCurrentAction(active, true, !userTakingTurn && readBranchName() === branchName);
              return;
            }
            cancelCurrentAction(active, true);
            const settled = deferredPose.current;
            if (!settled || settled.id !== turnId) return;
            settled.settled = true;
            actionResetTimer.current = window.setTimeout(() => {
              if (session.current === active && deferredPose.current === settled && !activeAction.current &&
                !controller.current && !playbackRequest.current && !textSubmission.current && !hasTextDraft.current &&
                Date.now() - lastVoiceSignal.current > 12000 && readBranchName() === branchName) {
                cancelCurrentAction(active, true, true);
              }
            }, 12000);
          }, settleDelay);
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
        finishTiming(timingKey, firstAudibleAt === undefined ? '未播放' : '已完成');
        priorSpeech.current = { branchName, voiceStyle: recording.voiceStyle, voiceDelivery: recording.voiceDelivery };
        saveReplayAudio(null);
      }
      if (isUserReply && playout === 'finished') {
        // An explicit invitation to keep talking already settles what to do in the next pause.
        if (!listening) lastUserReply.current = { at: Date.now(), branch: branchName };
        if (listeningPending) startListening();
      }
      if (planned) lastUserReply.current = undefined;
    } catch (failure) {
      finishTiming(timingKey, abort.signal.aborted ? '已中断' : '失败');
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
        const message = failure instanceof Error ? failure.message : '这一轮通话失败';
        // A failed upload can still have delivered part of its audio. Stop that
        // turn before allowing another reply to start on the same remote track.
        if (playbackRequest.current?.controller === abort) await interruptReply(message);
        else setError(message);
      }
    } finally {
      finishTiming(timingKey, abort.signal.aborted ? '已中断' : '未播放');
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
  const speakVoice = async (prompt: string, replay?: ReplayableAudio, voiceEnd?: SpeechEnd) => {
    const record = callRecord.current;
    const output = voiceOutput.current;
    if (!record || !output || !tts || controller.current || !prompt.trim()) return;
    const timingKey = replay ? replay.speechTrace : newSpeechTrace();
    if (!replay) startTiming(timingKey, record.id, 'voice', voiceEnd);
    voiceReply.current = true;
    const abort = new AbortController();
    controller.current = abort;
    let completeReply!: () => void;
    replySettled.current = new Promise((resolve) => { completeReply = resolve; });
    const branchName = readBranchName();
    let playbackStarted = false;
    let delivery = replay?.delivery;
    try {
      setError('');
      setSoundBlocked(false);
      if (!replay) {
        hasSpoken.current = true;
        interactionEpoch.current++;
        lastUserReply.current = undefined;
        openingGreetingAvailable.current = false;
        saveReplayAudio(null);
        setReplyStage('thinking');
      }
      const result = replay ?? await requestReply(prompt, abort.signal, { ...record, mode: 'voice' }, branchName, timingKey, undefined, voiceEnd ? cues.current : undefined);
      delivery = result.delivery;
      abort.signal.throwIfAborted();
      const text = speechTextFromMessage(result.text).slice(0, 1600);
      if (!text) throw new Error('角色没有生成可朗读的回复');
      const { synthesizeAvatarAudio, playAvatarCallAudio, prepareFinalCallStream } = await import('../../services/avatarCallAudio');
      let saved: ReplayableAudio = {
        sessionId: record.id, branchName, text, delivery,
        speechTrace: result.speechTrace, voiceStyle: result.voiceStyle, voiceDelivery: result.voiceDelivery,
        voiceStillCurrent: replay?.voiceStillCurrent ?? delivery?.voiceStillCurrent,
      };
      setReplyStage('synthesizing');
      let buffer = replay?.buffer;
      let stream: PreparedVoice | undefined;
      let takeAudio = 'takeAudio' in result ? result.takeAudio : undefined;
      do {
        if (hasStaleVoice(saved)) {
          saved = { sessionId: record.id, branchName, text, delivery };
          buffer = undefined;
          takeAudio = undefined;
        }
        saveReplayAudio(saved);
        stream = await takeAudio?.() ?? (!buffer && !replay
          ? prepareFinalCallStream('voice', tts, character, text, language, abort.signal, saved) : undefined);
        buffer ??= await (stream?.first() ?? synthesizeAvatarAudio(tts, character, text, language, abort.signal, saved));
        abort.signal.throwIfAborted();
        if (readBranchName() !== branchName || delivery?.stillCurrent() === false) {
          saveReplayAudio(null);
          if (!replay) await delivery?.withdrawUnplayedReply();
          return;
        }
      } while (hasStaleVoice(saved));
      if (!stream) saveReplayAudio({ ...saved, buffer });
      if (output.context.state !== 'running') {
        setSoundBlocked(true);
        return;
      }
      setReplyStage('playing');
      playbackStarted = true;
      const started = performance.now();
      let next = output.context.currentTime;
      const playing: Promise<void>[] = [];
      const schedule = (part: AudioBuffer) => {
        const now = output.context.currentTime;
        if (playing.length && now > next) {
          logDeveloperDiagnostic('avatar-call:voice-buffer-gap', { gapMs: Math.round((now - next) * 1000) }, 'debug', 'avatar-call');
        }
        next = Math.max(next, now);
        const played = playAvatarCallAudio(output.context, output.gain, part, abort.signal, next);
        playing.push(played);
        // Abort can reject a scheduled source while the next block is still in flight.
        void played.catch(error => { if (!abort.signal.aborted) abort.abort(error); });
        next += part.duration;
      };
      schedule(buffer);
      markTiming(timingKey, 'play');
      if (voiceEnd) logDeveloperDiagnostic('avatar-call:voice-scheduled', { fromVoiceEndMs: Math.round(performance.now() - voiceEnd.end) });
      showCaption(text, stream ? Math.max(buffer.duration * 1000, text.length * 200) : buffer.duration * 1000);
      if (stream) {
        for await (const part of stream.remaining()) {
          if (readBranchName() !== branchName) throw new Error('通话已切换，已停止语音');
          schedule(part);
        }
        showCaption(text, stream.complete().duration * 1000, false, started);
      }
      await Promise.all(playing);
      finishTiming(timingKey, '已完成');
      if (audioEnabled.current) {
        priorSpeech.current = { branchName, voiceStyle: saved.voiceStyle, voiceDelivery: saved.voiceDelivery };
        if (!replay) lastUserReply.current = { at: Date.now(), branch: branchName };
      }
      saveReplayAudio(null);
    } catch (failure) {
      finishTiming(timingKey, abort.signal.aborted ? '已中断' : '失败');
      if (abort.signal.aborted && !playbackStarted && callRecord.current !== record && !replay && delivery) {
        void delivery.withdrawUnplayedReply().catch((error: unknown) => {
          logDeveloperDiagnostic('avatar-call:unplayed-reply-withdraw-failed', { errorType: error instanceof Error ? error.name : 'unknown' });
        });
      } else if (!abort.signal.aborted) {
        if (playbackStarted) { abort.abort(); clearCaption(); }
        setError(failure instanceof Error ? failure.message : '语音回复失败');
      }
    } finally {
      finishTiming(timingKey, abort.signal.aborted ? '已中断' : '未播放');
      voiceReply.current = false;
      controller.current = null;
      replySettled.current = null;
      completeReply();
      if (mounted.current) setReplyStage(null);
    }
  };
  // The room can become ready mid-turn. Finish each reply on the output it started on.
  const sendReply = (text: string, replay?: ReplayableAudio, voiceEnd?: SpeechEnd) => {
    const local = replay ? replay.sessionId === callRecord.current?.id
      : phaseRef.current === 'connecting' || connectedAt.current == null;
    return local ? speakVoice(text, replay, voiceEnd) : speak(text, replay, undefined, voiceEnd);
  };

  const interruptReply = useCallback(async (recoveryNotice?: string, waitingForNetwork = false) => {
    const reply = controller.current;
    const active = session.current;
    if (!reply || pendingInterrupt.current) return false;
    clearCaption();
    if (!active || voiceReply.current) {
      reply.abort();
      saveReplayAudio(null);
      return true;
    }
    const playback = playbackRequest.current;
    const startedPlayback = playback?.controller === reply;
    interactionEpoch.current++;
    setVisualEffect(undefined);
    openingAction.current = undefined;
    if (pendingBackground.current?.epoch !== undefined) pendingBackground.current = null;
    if (sceneRequest.current?.epoch !== undefined) sceneRequest.current = null;
    lastUserReply.current = undefined;
    if (!recoveryNotice) {
      saveReplayAudio(null);
    }
    if (startedPlayback) {
      if (activeAction.current?.listening) cancelCurrentAction(active, true);
      window.clearInterval(replyAudioProbe.current);
      playbackSuppressed.current = true;
      audio.current?.stop();
      const action = activeAction.current;
      if (action?.sessionId === active.id && action.id === playback.turnId) {
        activeAction.current = null;
        if (recentAction.current?.text === action.text) recentAction.current = null;
        deferredPose.current = { id: action.id, sessionId: active.id, branchName: action.branchName, sceneKey: appliedBackground.current?.key };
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
  }, [cancelCurrentAction, clearCaption, confirmReplyStopped, saveReplayAudio]);

  const updatePlaybackConnectivity = useCallback((available: boolean) => {
    const active = session.current;
    if (!active || phaseRef.current !== 'connected') return;
    if (available) {
      if (unconfirmedStop.current?.waitingForNetwork) void confirmReplyStopped(active);
      return;
    }
    const playback = playbackRequest.current;
    if (!playback || playback.controller !== controller.current || playback.controller.signal.aborted) return;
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
    if (interruptedPlayback) void interruptReply(audioTrackInterruptedNotice);
  };
  playReaction.current = async (reaction, { scene, stillRelevant, actionStillRelevant, referencePreparation, opening }) => {
    const sceneSignal = sceneController.current?.signal;
    const record = callRecord.current;
    if (!sceneSignal || !record || pendingReaction.current) return;
    const active = session.current;
    if (videoMode && !active) return;
    const preparation = new AbortController();
    const signal = AbortSignal.any([sceneSignal, preparation.signal]);
    const epoch = interactionEpoch.current;
    const voiceAt = lastVoiceSignal.current;
    const valid = (ownSpeechClientKey?: string) => !signal.aborted && callRecord.current === record &&
      session.current === active && !controller.current && !pendingInterrupt.current &&
      !unconfirmedStop.current && !userInputPending.current &&
      phaseRef.current === 'connected' && voiceAt === lastVoiceSignal.current &&
      (active ? callVideoAvailable() : audioEnabled.current && voiceOutput.current?.context.state === 'running' && navigator.onLine) &&
      epoch === interactionEpoch.current && stillRelevant(ownSpeechClientKey);
    if (!valid()) return;
    pendingReaction.current = preparation;
    let approvedAction: string | undefined;
    let actionId: string | undefined;
    let handedOff = false;
    const references = appliedReferences.current;
    const pendingReference = referencePreparation ?? changingBackground.current?.completed;
    let referencePending = Boolean(pendingReference);
    const referenceReady = pendingReference?.then(() => { referencePending = false; });
    const backgroundKey = scene?.key;
    const reviewedActionStillRelevant: ReactionValidity = (ownSpeechClientKey) =>
      (!referencePending || canOverlapBackground(scene)) &&
      references === appliedReferences.current && (!reaction.actionRequiresScene || visualReferenceIsReady(backgroundKey)) &&
      (actionStillRelevant ?? stillRelevant)?.(ownSpeechClientKey) !== false;
    try {
      const transitionCompleted = Boolean(scene?.transitionAssetId && references.appearance?.key === scene.key &&
        references.appearance?.transitionAssetId === scene.transitionAssetId);
      const reviewStart = performance.now();
      const review = await reaction.reviewPerformance?.(signal, active ? {
        background: readPresentedBackground()?.description,
        appearance: references.appearance?.description,
        garment: references.garment?.description,
        object: references.object?.description,
        camera: cameraFor(references.appearance),
        transitionCompleted,
      } : undefined, valid);
      if (!valid()) return;
      approvedAction = review?.action ? reaction.action : undefined;
      const response = speechTextFromMessage(review?.line ?? reaction.utterance ?? '');
      const awaitingReplay = () => replayAudio.current?.branchName === readBranchName();
      if (!review?.speech || (opening && !openingGreetingAvailable.current) || !tts || !response || awaitingReplay() ||
        (reaction.transition && (!transitionCompleted || references.appearance !== appliedReferences.current.appearance))) {
        return { action: approvedAction, actionStillRelevant: reviewedActionStillRelevant };
      }
      const { synthesizeAvatarAudio } = await import('../../services/avatarCallAudio');
      if (!valid()) return;
      reaction = { ...reaction, speechTrace: newSpeechTrace() };
      startTiming(reaction.speechTrace, record.id, active ? 'video' : 'voice', reviewStart);
      recordCallLine(reaction.speechTrace, 'roleLine', response);
      markTiming(reaction.speechTrace, 'reviewed');
      const bufferSource = synthesizeAvatarAudio(tts, character, response, language, signal, reaction);
      if (!active) {
        // Keep listening during preparation. Only commit a line we can play now.
        const buffer = await bufferSource;
        if (!valid() || awaitingReplay()) return;
        const branchName = readBranchName();
        const key = `call-speech-${record.id}-${++speechSequence.current}`;
        const delivery = await onCharacterSpeech(response, signal, { ...record, mode: 'voice' }, key, () => valid(key), reaction);
        if (!delivery) return;
        if (!valid(key)) {
          await delivery.withdrawUnplayedReply();
          return;
        }
        cancelRecording();
        setLiveTranscript('');
        if (opening) openingGreetingAvailable.current = false;
        await speakVoice(response, {
          sessionId: record.id, branchName, text: response, buffer, speechTrace: reaction.speechTrace,
          voiceStyle: reaction.voiceStyle, voiceDelivery: reaction.voiceDelivery,
          delivery: { ...delivery, stillCurrent: () => stillRelevant(key) },
        });
        return;
      }
      let voiceReady = false;
      const actionReady = () => valid() && reviewedActionStillRelevant() && !poseRestoration.current && (
        canOverlapBackground(scene) || (!changingBackground.current && !pendingBackground.current && (!backgroundKey || visualReferenceIsReady(backgroundKey)))
      );
      const prepareAction = () => {
        const lastAction = recentAction.current;
        if (actionId || voiceReady || pendingReaction.current !== preparation || !approvedAction || !actionReady() ||
          !audioEnabled.current || autoplayBlocked.current || !audio.current ||
          (lastAction?.branchName === readBranchName() && lastAction.text === approvedAction && performance.now() - lastAction.at < 5_000)) return;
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
      const buffer = await bufferSource;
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
          reaction: { ...reaction, action: approvedAction }, buffer, backgroundKey, stillRelevant,
          actionStillRelevant: reviewedActionStillRelevant, actionId, opening,
        });
      }
    } catch (failure) {
      finishTiming(reaction.speechTrace, signal.aborted ? '已中断' : '失败');
      if (!signal.aborted) logDeveloperDiagnostic('avatar-call:character-speech-failed', { errorType: failure instanceof Error ? failure.name : 'unknown' });
      return valid() ? { action: actionId ? undefined : approvedAction, actionStillRelevant: reviewedActionStillRelevant } : undefined;
    } finally {
      finishTiming(reaction.speechTrace, signal.aborted ? '已中断' : '未播放');
      if (active && !handedOff && actionId && session.current === active && activeAction.current?.id === actionId) cancelCurrentAction(active);
      if (pendingReaction.current === preparation) pendingReaction.current = null;
    }
  };

  const cues = useRef<CallExpression | undefined>(undefined);
  const sound = useRef<ReturnType<typeof import('../../services/callSound').observeCallSound> | undefined>(undefined);
  const listeningTurn = useRef(0);
  useEffect(() => {
    if (!inCall || !micEnabled) return;
    let closed = false;
    const failed = () => logDeveloperDiagnostic('avatar-call:local-sound-unavailable', {}, 'debug', 'avatar-call');
    void import('../../services/callSound').then(({ observeCallSound }) => {
      if (closed) return;
      sound.current = observeCallSound(value => {
        cues.current = { ...cues.current, ...value };
      }, failed);
    }).catch(failed);
    return () => { closed = true; sound.current?.close(); sound.current = undefined; };
  }, [inCall, micEnabled]);
  const [presenceCue] = useState(createAvatarPresence);
  const preparingReply = useRef(false);
  preparingReply.current = replyStage === 'thinking' || replyStage === 'synthesizing';
  const transcriptRef = useRef('');
  transcriptRef.current = liveTranscript;
  useEffect(() => {
    const active = session.current;
    const lifetime = sceneController.current?.signal;
    const profile = avatarCallProfile(character, profiles, 'text');
    if (!showVideo || phase !== 'connected' || !readyForInput || transportPaused || !active || !lifetime || !profile) return;
    const scope = new AbortController();
    const signal = AbortSignal.any([scope.signal, lifetime]);
    const modeNow = (allowOwnAction = false) => {
      const preparing = preparingReply.current;
      if (document.hidden || signal.aborted || session.current !== active || !callVideoAvailable() ||
        pendingInterrupt.current || unconfirmedStop.current || playbackRequest.current || (activeAction.current && !(allowOwnAction && activeAction.current.presence)) ||
        poseRestoration.current || changingBackground.current || pendingBackground.current || pendingReaction.current ||
        openingAction.current || openingPlanning.current || (controller.current && !preparing)) return;
      return preparing ? 'thinking' : Date.now() - lastVoiceSignal.current < 1200 ? 'listening' : 'waiting';
    };
    let planning = false;
    const tick = async () => {
      if (planning) return;
      const now = Date.now();
      const carried = activeAction.current?.carried ? activeAction.current : undefined;
      const mode = modeNow(Boolean(carried));
      if (carried && mode !== 'listening') return;
      const turn = listeningTurn.current;
      const awaitingSound = Boolean(sound.current && !cues.current?.sound && !cues.current?.emotion && !transcriptRef.current.trim());
      const emphasized = mode === 'listening' && voiceDynamics(0, now);
      if (!presenceCue.due(now, mode, emphasized, awaitingSound) || !mode) return;
      planning = true;
      const epoch = interactionEpoch.current;
      const references = appliedReferences.current;
      const branch = readBranchName();
      const background = readPresentedBackground();
      const sameTurn = () => turn === listeningTurn.current && (epoch === interactionEpoch.current ||
        (mode === 'listening' && epoch + 1 === interactionEpoch.current && (preparingReply.current ||
          Boolean(playbackRequest.current))));
      const current = () => !signal.aborted && session.current === active && sameTurn() &&
        readBranchName() === branch && references === appliedReferences.current && background === readPresentedBackground();
      try {
        const [{ buildAvatarCallSituation }, { collectAvatarSceneAssets, planAvatarScene, searchCallReference }] = await Promise.all([
          import('../../services/avatarCallSituation'), import('../../services/avatarCallScene'),
        ]);
        if (!current() || modeNow(Boolean(carried)) !== mode || (carried && activeAction.current !== carried)) return;
        const situation = buildAvatarCallSituation(situationInput());
        const assets = mode === 'waiting' ? collectAvatarSceneAssets(situation.sceneMessages,
          situation.generationInputs.speaker.visualIdentity, references.appearance?.assetId ?? referenceAssetId) : [];
        const camera = cameraFor(references.appearance);
        const request = AbortSignal.any([signal, AbortSignal.timeout(12000)]);
        const plan = await planAvatarScene({ profile, situation, signal: request, trigger: 'presence', assets, camera, previousTone: previousTone(branch),
          previousScene: background?.description, recentActions: activityHistory.recent(branch), shownGarments: shownGarments.current,
          presence: { mode, emphasized, activity: carried?.carried,
            secondsSinceAction: recentAction.current?.branchName === branch
              ? Math.round((performance.now() - recentAction.current.at) / 1000) : undefined, ...(mode === 'listening' ? {
            sound: cues.current?.sound, emotion: cues.current?.emotion,
            pitchSpan: cues.current?.pitchSpan, volumeSpan: cues.current?.volumeSpan,
            transcript: transcriptRef.current.trim().slice(-180),
          } : {}) } });
        const valid = (allowOwnAction = false) => {
          if (carried && !allowOwnAction && activeAction.current !== carried) return false;
          const nextMode = modeNow(allowOwnAction || Boolean(carried));
          if (carried && nextMode !== 'listening') return false;
          if (!current() || (nextMode !== mode && !(mode === 'listening' && nextMode === 'thinking'))) return false;
          const latest = buildAvatarCallSituation(situationInput());
          const sameDialogue = situation.dialogueKey === latest.dialogueKey ||
            (mode === 'listening' && nextMode === 'thinking' && epoch + 1 === interactionEpoch.current &&
              followsListeningTurn(situation.recentDialogue, latest.recentDialogue));
          return sameDialogue && situation.activityKey === latest.activityKey && situation.reactionKey === latest.reactionKey;
        };
        if (!valid()) return;
        presenceCue.defer(mode, Date.now(), plan.reconsiderSeconds ?? (mode === 'waiting' ? 18 : 8));
        const relevant = () => !lifetime.aborted && session.current === active && sameTurn() &&
          references === appliedReferences.current && branch === readBranchName() && background === readPresentedBackground();
        const canAdvance = () => (mode === 'listening' || !userInputPending.current) && !controller.current && valid(true);
        if (plan.holdMs && carried) {
          window.clearTimeout(actionResetTimer.current);
          actionResetTimer.current = window.setTimeout(() => {
            if (session.current === active && activeAction.current === carried) cancelCurrentAction(active, true);
          }, plan.holdMs);
        } else if (plan.resumeActivity && carried?.carried?.remaining.length && carried.intervalsMs) {
          const [next, ...remaining] = carried.carried.remaining;
          const delay = (carried.nextBeatAt ?? 0) - performance.now();
          if (delay > 0) await new Promise<void>(resolve => window.setTimeout(resolve, delay));
          if (!valid() || !canAdvance()) return;
          await sendQuietAction(active, next, AbortSignal.any([signal, AbortSignal.timeout(3000)]), 'presence',
            relevant, undefined, undefined, mode, {
              previousId: carried.id, remaining, intervalsMs: carried.intervalsMs.slice(1), scope: signal, valid: canAdvance,
            });
        } else if (plan.action && !activityHistory.recent(branch).includes(plan.sequence?.beats[0] ?? plan.action)) {
          const review = await plan.reviewPerformance?.(request, { camera, background: background?.description,
            appearance: references.appearance?.description, garment: references.garment?.description,
            object: references.object?.description, transitionCompleted: false }, valid);
          if (review?.action && valid()) {
            const sequence = plan.sequence;
            await sendQuietAction(active, sequence?.beats[0] ?? plan.action, request, 'presence', relevant, undefined,
              mode === 'waiting' ? plan.durationMs : undefined, mode, sequence || carried ? {
                previousId: carried?.id, remaining: sequence?.beats.slice(1) ?? [], intervalsMs: sequence?.intervalsMs ?? [], scope: signal,
                valid: canAdvance,
              } : undefined);
          }
        }
        if (mode === 'waiting' && plan.scene && valid(true) && !userInputPending.current && !controller.current) {
          const selected = await searchCallReference({ profile, situation, assets, intent: plan, callerLine: '',
            previousScene: background?.description, previousFrame: background?.frame, allowBackgroundGeneration: allowSceneGeneration, signal: request });
          if (selected && valid(true)) await prepareBackground(selected.plan, epoch, selected.assets, () => !lifetime.aborted &&
            session.current === active && epoch === interactionEpoch.current && readBranchName() === branch &&
            situation.activityKey === buildAvatarCallSituation(situationInput()).activityKey, true);
        }
      } catch (failure) {
        if (!signal.aborted) logDeveloperDiagnostic('avatar-call:presence-failed',
          { errorType: failure instanceof Error ? failure.name : 'unknown' }, 'debug', 'avatar-call');
      } finally { planning = false; }
    };
    const timer = window.setInterval(() => { void tick(); }, 200);
    return () => { scope.abort(); window.clearInterval(timer); };
  }, [activityHistory, allowSceneGeneration, callVideoAvailable, character, phase, prepareBackground, presenceCue, previousTone, profiles,
    readBranchName, readPresentedBackground, readyForInput, reference, referenceAssetId, sendQuietAction, showVideo,
    situationInput, transportPaused, voiceDynamics]);

  const takeUserTurn = () => {
    voiceOpeningBranch.current = null;
    lastUserReply.current = undefined;
    pendingReaction.current?.abort();
  };
  const spokenTurn = useRef<{ record: CallRecord; branch: string; confirm: ReturnType<typeof beginSpokenTurn> } | null>(null);
  const [waitingForStop, setWaitingForStop] = useState(false);
  const microphoneBlocked = !inCall || !readyForInput || transportPaused || interrupting || sendingText ||
    waitingForStop || stopNeedsRetry || !micEnabled || textInputOpen;
  const speech = useSpeechInput({
    profile: stt ?? undefined, disabled: microphoneBlocked, autoStop: true, prepareSeed: usesCallSeedVoice(tts), language,
    outputPlaying: replyStage === 'playing',
    takePreparedStream,
    getBaseText: () => '',
    onTranscript: (text) => {
      setLiveTranscript(text);
      const turn = spokenTurn.current;
      if (turn && turn.record === callRecord.current && turn.branch === readBranchName()) void turn.confirm(text);
    },
    onVoiceSamples: (samples, rate, end) => {
      if (end) voiceTiming.current.stop = performance.now();
      sound.current?.push(samples, rate, end);
    },
    onVoiceEmotion: emotion => { cues.current = { ...cues.current, emotion }; },
    onUtteranceStart: () => {
      sound.current?.reset();
      cues.current = undefined;
      const record = callRecord.current;
      const previous = replySettled.current;
      spokenTurn.current = record ? {
        record, branch: readBranchName(),
        confirm: beginSpokenTurn(previous, async () => {
          // A late transcript must never interrupt a different reply.
          if (replySettled.current !== previous) return !replySettled.current;
          takeUserTurn();
          return interruptReply();
        }, (failure: unknown) => {
          if (!isGenerationCancelledError(failure) && mounted.current && callRecord.current === record) {
            logDeveloperDiagnostic('avatar-call:interrupt-failed', { errorType: failure instanceof Error ? failure.name : 'unknown' });
            setError('未能确认上一轮回复已停止，请重试。');
          }
        }),
      } : null;
      if (previous) return;
      const cue = activeAction.current;
      const active = session.current;
      const carried = active && active.id === cue?.sessionId && !controller.current && !playbackRequest.current
        ? carryIntoListening(cue) : undefined;
      const turn = ++listeningTurn.current;
      if (active && cue && carried) {
        // Keep the current render, but the idle plan must not run ahead of the caller.
        window.clearTimeout(actionResetTimer.current);
        cue.presence = 'listening';
        cue.carried = carried;
        const references = appliedReferences.current;
        const background = appliedBackground.current;
        cue.stillRelevant = () => session.current === active && turn === listeningTurn.current &&
          readBranchName() === cue.branchName && references === appliedReferences.current && background === appliedBackground.current;
        actionResetTimer.current = window.setTimeout(() => {
          if (session.current === active && activeAction.current === cue) cancelCurrentAction(active, true);
        }, Math.max(gestureResetDelay(0), (cue.nextBeatAt ?? 0) - performance.now() + 1000));
      }
      presenceCue.confirmSpeech(Date.now(), Boolean(carried));
      takeUserTurn();
      clearCaption();
      if (!carried && session.current && (!activeAction.current?.listening || activeAction.current.presence === 'waiting')) cancelCurrentAction(session.current, true);
    },
    onLevel: (level) => recordAudioLevel('mic', level),
    onVoiceLevel: (level) => {
      voiceTiming.current.end = performance.now();
      voiceTiming.current.stop = undefined;
      lastVoiceSignal.current = Date.now();
      if (!playbackRequest.current) voiceDynamics(level, lastVoiceSignal.current);
    },
    onFinalized: (text) => {
      setLiveTranscript('');
      const turn = spokenTurn.current;
      if (!turn || turn.record !== callRecord.current || turn.branch !== readBranchName()) return;
      const confirmed = turn.confirm(text);
      if (!confirmed) return;
      const voiceEnd = { ...voiceTiming.current, final: performance.now() };
      logDeveloperDiagnostic('avatar-call:transcript-final', { fromVoiceEndMs: Math.round(voiceEnd.final - voiceEnd.end) }, 'debug', 'avatar-call');
      showCaption(text, 1400, true);
      setWaitingForStop(true);
      void confirmed.then((stopped) => {
        if (!mounted.current || spokenTurn.current !== turn || callRecord.current !== turn.record ||
          readBranchName() !== turn.branch || textSubmission.current) return;
        if (!stopped || unconfirmedStop.current || controller.current || !readyForInput || transportPaused) {
          setInput(value => value ? value + '\n' + text : text);
          setTextInputOpen(true);
          return;
        }
        void sendReply(text, undefined, voiceEnd).catch((failure: unknown) => {
          if (isGenerationCancelledError(failure) || !mounted.current || spokenTurn.current !== turn || callRecord.current !== turn.record) return;
          logDeveloperDiagnostic('avatar-call:spoken-reply-failed', { errorType: failure instanceof Error ? failure.name : 'unknown' });
          setError('语音回复未完成，请重试。');
        });
      }).finally(() => {
        if (mounted.current) setWaitingForStop(false);
      });
    },
    onError: setError,
    onFallbackNotice: setSpeechNotice,
    onStartError: (message) => {
      releasePreparedMicrophone();
      setLiveTranscript('');
      setMicIssue(message);
      setMicEnabled(false);
      setTextInputOpen(true);
    },
  });
  const { cancelRecording, startRecording, isRecording, isStarting, isTranscribing } = speech;
  // Keep an empty keyboard available for another turn without treating it as a draft.
  const typing = hasTextDraft.current || composingText.current;
  userInputPending.current = waitingForStop || textSubmission.current || typing || isTranscribing || Boolean(liveTranscript.trim());
  useEffect(() => {
    if (!microphoneBlocked && stt && !isRecording && !isStarting && !isTranscribing) {
      void startRecording();
    }
  }, [microphoneBlocked, stt, isRecording, isStarting, isTranscribing, startRecording]);
  useEffect(() => {
    if (!inCall || !readyForInput || transportPaused) {
      cancelRecording();
      if (transportPaused) setLiveTranscript('');
    }
  }, [inCall, readyForInput, transportPaused, cancelRecording]);

  useEffect(() => {
    const signal = sceneController.current?.signal;
    const record = callRecord.current;
    if (phase !== 'connected' || !readyForInput || transportPaused || !signal || !record) return;
    const reconsider = async () => {
      const active = session.current;
      const reply = lastUserReply.current;
      // Give the caller the first turn. Never greet again on a return from video.
      const elapsed = Date.now() - record.startedAt;
      const opening = !active && !videoMode && openingGreetingAvailable.current && voiceOpeningBranch.current === readBranchName() &&
        !isStarting && !userInputPending.current && elapsed >= 3_000 && elapsed < 15_000;
      const canPause = () => reply && lastUserReply.current === reply && reply.branch === readBranchName() &&
        !reply.checked && !userInputPending.current && !pendingReaction.current && !replayAudio.current;
      if (!active && (videoMode || (!opening && !canPause()) || !audioEnabled.current || voiceOutput.current?.context.state !== 'running')) return;
      const quiet = () => callRecord.current === record && active === session.current && !signal.aborted &&
        !openingPlanning.current && !controller.current && !pendingInterrupt.current && !unconfirmedStop.current &&
        (active ? callVideoAvailable() : navigator.onLine) && Date.now() - lastVoiceSignal.current > 1_200;
      if (!quiet() || ambientPlanning.current) return;
      const planning = Symbol();
      ambientPlanning.current = planning;
      let attemptedKey: string | undefined;
      try {
        const [{ buildAvatarCallSituation }, { avatarCallReactionScene, collectAvatarSceneAssets, planAvatarScene, conversationSceneSuggestions }] = await Promise.all([
          import('../../services/avatarCallSituation'), import('../../services/avatarCallScene'),
          opening && useChatStore.getState().loadWorldRuntime(),
        ]);
        if (!quiet() || (opening && voiceOpeningBranch.current !== readBranchName())) return;
        if (opening) voiceOpeningBranch.current = null;
        const readSituation = (ownSpeechClientKey?: string) => buildAvatarCallSituation(situationInput(ownSpeechClientKey));
        const situation = readSituation();
        const key = situation.activityKey;
        const branch = readBranchName();
        const currentAction = activeAction.current;
        if (active && currentAction?.sessionId === active.id && (currentAction.branchName !== branch ||
          (currentAction.activityKey !== null && currentAction.activityKey !== key) ||
          currentAction.stillRelevant?.() === false)) {
          cancelCurrentAction(active);
        }
        const previous = activityKey.current;
        const epoch = interactionEpoch.current;
        const worldChanged = active && key !== previous;
        const pauseMs = 14_000 - 100 * situation.expressionProfile.behavior.proactivity;
        const last = situation.sceneMessages.at(-1);
        const pauseDue = !worldChanged && reply && canPause() && last?.type === 'ai' &&
          last.metadata?.avatarCall?.id === record.id &&
          Date.now() - Math.max(reply.at, lastVoiceSignal.current) >= pauseMs;
        if (!opening && !worldChanged && !pauseDue) return;
        const profile = avatarCallProfile(situation.generationInputs.speaker, profiles, 'text');
        if ((active && previous === null) || !profile) {
          activityKey.current = key;
          return;
        }
        const assets = active ? collectAvatarSceneAssets(situation.sceneMessages, situation.generationInputs.speaker.visualIdentity,
          appliedReferences.current.appearance?.assetId ?? referenceAssetId) : [];
        if (active && pauseDue) {
          try {
            assets.push(...await conversationSceneSuggestions(situation.sceneMessages, situation.generationInputs.chat.id, situation.generationInputs.speaker.id));
          } catch (error) {
            logDeveloperDiagnostic('avatar-call:suggestions-failed', { errorType: error instanceof Error ? error.name : 'unknown' });
          }
          if (!quiet() || epoch !== interactionEpoch.current || readBranchName() !== branch) return;
        }
        const stillRelevant: ReactionValidity = (ownSpeechClientKey) => {
          if (interactionEpoch.current !== epoch || readBranchName() !== branch ||
            (opening && Date.now() - record.startedAt > 15_000) ||
            (pauseDue && lastUserReply.current !== reply)) return false;
          const current = readSituation(ownSpeechClientKey);
          return current.activityKey === key && current.reactionKey === situation.reactionKey &&
            current.dialogueKey === situation.dialogueKey;
        };
        if (pauseDue) reply.checked = true;
        else if (worldChanged) attemptedKey = key;
        const trigger = opening ? 'opening' : pauseDue ? 'pause' : 'world-change';
        const reactionController = opening || pauseDue ? new AbortController() : undefined;
        if (reactionController) pendingReaction.current = reactionController;
        const plan = await planAvatarScene({ situation, profile, assets, trigger, audioOnly: !active, previousTone: previousTone(branch),
          signal: reactionController ? AbortSignal.any([signal, reactionController.signal]) : signal,
          recentActions: activityHistory.recent(branch), shownGarments: shownGarments.current,
          previousAction: recentAction.current?.branchName === branch ? recentAction.current.text : undefined,
          previousScene: readPresentedBackground()?.description,
          camera: active ? cameraFor(appliedReferences.current.appearance) : undefined,
        }).finally(() => {
          if (pendingReaction.current === reactionController) pendingReaction.current = null;
        });
        if (!quiet() || reactionController?.signal.aborted || (reactionController && userInputPending.current)) return;
        if (!stillRelevant()) {
          if (pauseDue && !reply.retried && lastUserReply.current === reply && interactionEpoch.current === epoch &&
            readBranchName() === branch && readSituation().activityKey === key) {
            reply.retried = true;
            reply.checked = false;
            logDeveloperDiagnostic('avatar-call:pause-plan-context-changed', {}, 'debug', 'avatar-call');
          }
          return;
        }
        if (!active) {
          if (plan.utterance) await playReaction.current?.(plan, { stillRelevant, opening });
          return;
        }
        activityKey.current = key;
        // The plan is handled even if its media is still pending. A different
        // activity may start planning while the old image is being generated.
        ambientPlanning.current = null;
        const scene = avatarCallReactionScene(plan, assets);
        const followLocation = !pauseDue && scene.kind === 'background' &&
          Boolean(situation.scene.latestRecordedActivity?.location || situation.scene.currentPresence.location);
        const sceneStillRelevant = followLocation ? () => {
          const current = readSituation();
          return readBranchName() === branch && current.sceneKey === situation.sceneKey &&
            current.callerRelationshipNote === situation.callerRelationshipNote;
        } : stillRelevant;
        const referencePreparation = prepareBackground(plan, followLocation ? undefined : epoch, assets, sceneStillRelevant);
        const reviewAfterReference = scene.kind === 'appearance' || (plan.actionRequiresScene && !plan.utterance);
        if (reviewAfterReference && (!await referencePreparation || !quiet() || !stillRelevant())) return;
        if (userInputPending.current) return;
        const needsReview = plan.utterance || plan.action;
        const outcome = needsReview ? await playReaction.current?.(plan, { scene, stillRelevant, referencePreparation }) : undefined;
        if (needsReview && !outcome) return;
        if (plan.actionRequiresScene && !reviewAfterReference && !await referencePreparation) return;
        const actionIsCurrent = () => stillRelevant() && outcome?.actionStillRelevant() !== false;
        if (userInputPending.current || !quiet() || !actionIsCurrent()) return;
        if (plan.visualEffect) setVisualEffect(plan.visualEffect);
        if (outcome?.action && !(recentAction.current?.branchName === branch && outcome.action === recentAction.current.text)) {
          await sendQuietAction(active, outcome.action, signal, trigger, actionIsCurrent, undefined, plan.durationMs);
        }
      } catch (failure) {
        if (!signal.aborted && !(failure instanceof DOMException && failure.name === 'AbortError')) {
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
  }, [activityHistory, callVideoAvailable, cancelCurrentAction, isStarting, phase, prepareBackground, previousTone, profiles, reference, referenceAssetId, readBranchName, readPresentedBackground, readyForInput, sendQuietAction, situationInput, transportPaused, videoMode]);

  useEffect(() => {
    if (phase !== 'connected') return undefined;
    const active = session.current;
    if (!active) return undefined;
    const tick = () => {
      if (session.current !== active) return;
      const seconds = Math.max(0, Math.ceil((active.expiresAt - Date.now()) / 1000));
      setVideoCountdown(seconds <= 20 ? seconds : 0);
      if (!seconds) {
        void stopVideo('本次视频已达到时长上限，已切回语音通话。');
      }
      void showOpeningAction();
    };
    tick();
    const clock = window.setInterval(tick, 1000);
    let lastHeartbeat = Date.now();
    const heartbeat = window.setInterval(() => {
      void api.keepAvatarCallAlive(active.id, connectedAt.current != null).then(() => { lastHeartbeat = Date.now(); }).catch(() => {
        if (session.current !== active || Date.now() - lastHeartbeat < 15_000) return;
        void stopVideo('视频连接已断开，已切回语音通话。');
      });
    }, 8000);
    return () => { window.clearInterval(clock); window.clearInterval(heartbeat); };
  }, [phase, videoMode, stopVideo, showOpeningAction]);

  const startVoice = useEventCallback(() => {
    if (phaseRef.current !== 'preview' || !tts || !navigator.onLine) return;
    if (!window.AudioContext) { setError('当前浏览器不支持语音播放，请使用新版浏览器'); return; }
    let context: AudioContext;
    try {
      context = new AudioContext();
    } catch (failure) {
      logDeveloperDiagnostic('avatar-call:voice-output-unavailable', { errorType: failure instanceof Error ? failure.name : 'unknown' });
      setError('无法启动语音播放，请检查浏览器音频设置后重试。');
      return;
    }
    const gain = context.createGain();
    gain.connect(context.destination);
    voiceOutput.current = { context, gain };
    // A lazy route can outlive the original click. Some browsers leave resume pending.
    if (context.state === 'suspended') setSoundBlocked(true);
    void context.resume().then(() => {
      if (voiceOutput.current?.context === context) setSoundBlocked(false);
    }, () => {
      if (voiceOutput.current?.context === context) setSoundBlocked(true);
    });
    if (stt) speech.prepareAudioFromGesture();
    const record: CallRecord = { id: `voice-${uuidv4()}`, startedAt: Date.now(), mode: 'voice' };
    priorSpeech.current = null;
    callRecord.current = record;
    voiceOpeningBranch.current = readBranchName();
    sceneController.current = new AbortController();
    setCallStartedAt(record.startedAt);
    // Load the reply path while the caller is speaking, without loading Agora for voice calls.
    void Promise.all([
      import('../../services/directUserReplyFlow'), import('../../services/aiMessageOrchestrator'),
      import('../../services/chatEngine'), import('../../services/avatarCallAudio'),
      import('../../services/sessionEngineRegistry'), import('../../services/avatarCallSituation'),
      import('../../services/chatExecutionLease'),
    ]).catch((error: unknown) => {
      logDeveloperDiagnostic('avatar-call:preload-failed', { errorType: error instanceof Error ? error.name : 'unknown' });
    });
    changePhase('connected');
  });

  const [dialing, setDialing] = useState(() => hasVoiceCallRequest(chatId, dialRequest));
  useEffect(() => {
    if (!dialing) return;
    // Let Strict Mode finish its mount/cleanup cycle before allocating audio resources.
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setDialing(false);
      if (consumeVoiceCallRequest(chatId, dialRequest)) startVoice();
    });
    return () => { cancelled = true; };
  }, [chatId, dialRequest, dialing, startVoice]);

  const startVideo = async () => {
    if (!provider || !model) { setError('请先设置视频通话模型'); return; }
    if (browserIssue) { setError(browserIssue); return; }
    if (!callRecord.current || phaseRef.current !== 'connected' || videoStarting || closingVideo.current || (controller.current && !voiceReply.current) || !navigator.onLine) return;
    const issue = avatarCallImageIssue(reference);
    if (issue) { setError(issue); return; }
    // Keep the framing and the asset sent to the server together for this call.
    setChosenImage(reference);
    const startedAt = performance.now();
    setError('');
    setSceneNotice('');
    autoplayBlocked.current = false;
    if (!replayAudio.current) setSoundBlocked(false);
    setHasAudioTrack(false);
    setReconnecting(false);
    setVideoStarting(true);
    voiceOpeningBranch.current = null;
    setVideoMode(true);
    changePhase('connecting');
    sceneController.current?.abort();
    const backgroundController = new AbortController();
    sceneController.current = backgroundController;
    lostScene.current = false;
    sceneRequest.current = null;
    pendingBackground.current = null;
    appliedBackground.current = null;
    appliedReferences.current = {};
    recentAction.current = null;
    activeAction.current = null;
    deferredPose.current = null;
    actionCancellation.current = null;
    openingAction.current = undefined;
    lastUserReply.current = undefined;
    preparingOpeningReference.current = false;
    hasSpoken.current = voiceReply.current;
    activityKey.current = null;
    activityHistory.clear();
    shownGarments.current = [];
    const openingEpoch = interactionEpoch.current;
    const reportOpeningError = (failure: unknown) => {
      if (!backgroundController.signal.aborted) logDeveloperDiagnostic('avatar-call:opening-scene-failed', { errorType: failure instanceof Error ? failure.name : 'unknown' });
    };
    // Fetch the modules and world state during connection. Only plan a greeting once a room exists.
    const openingResources = Promise.all([
      import('../../services/avatarCallScene'),
      import('../../services/avatarCallSituation'),
      useChatStore.getState().loadWorldRuntime(),
    ]).catch(reportOpeningError);
    const prepareOpening = async () => {
      const resources = await openingResources;
      if (!resources || backgroundController.signal.aborted) return;
      const [{ avatarCallReactionScene, collectAvatarSceneAssets, planAvatarScene }, { buildAvatarCallSituation }] = resources;
      const textProfile = avatarCallProfile(character, profiles, 'text');
      if (!textProfile) return;
      const readSituation = (ownSpeechClientKey?: string) => buildAvatarCallSituation(situationInput(ownSpeechClientKey));
      const branch = readBranchName();
      const stillOpening = () => !backgroundController.signal.aborted && !hasSpoken.current && !userInputPending.current &&
        interactionEpoch.current === openingEpoch && readBranchName() === branch &&
        (connectedAt.current == null || Date.now() - connectedAt.current <= 15_000);
      if (!stillOpening()) return;
      let situation = readSituation();
      const collectOpeningAssets = (current: typeof situation) =>
        collectAvatarSceneAssets(current.sceneMessages, current.generationInputs.speaker.visualIdentity, referenceAssetId);
      let assets = collectOpeningAssets(situation);
      let assetsKey = JSON.stringify(assets);
      const matchesOpening = (current: typeof situation) =>
        current.activityKey === situation.activityKey && current.reactionKey === situation.reactionKey &&
        current.dialogueKey === situation.dialogueKey && JSON.stringify(collectOpeningAssets(current)) === assetsKey;
      activityKey.current = situation.activityKey;
      const planOpening = () => planAvatarScene({ profile: textProfile, situation, assets,
        signal: backgroundController.signal, trigger: 'opening', camera: cameraFor() });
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
      if (backgroundController.signal.aborted || hasSpoken.current || readBranchName() !== branch || !matchesOpening(readSituation())) return;
      activityKey.current = situation.activityKey;
      const stillRelevant: ReactionValidity = (ownSpeechClientKey) => {
        if (activityKey.current !== situation.activityKey || readBranchName() !== branch) return false;
        return matchesOpening(readSituation(ownSpeechClientKey));
      };
      const scene = avatarCallReactionScene(plan, assets);
      const canShow = !plan.actionRequiresScene || scene.key;
      const action = canShow ? plan.action : undefined;
      const reaction = action || (plan.utterance && openingGreetingAvailable.current) ? plan : undefined;
      const effect = canShow ? plan.visualEffect : undefined;
      openingAction.current = reaction || effect ? { text: action, scene, reaction, effect, stillRelevant } : undefined;
      preparingOpeningReference.current = Boolean(scene.key);
      if (!preparingOpeningReference.current) void showOpeningAction();
      const followLocation = scene.kind === 'background' &&
        Boolean(situation.scene.latestRecordedActivity?.location || situation.scene.currentPresence.location);
      const sceneStillRelevant = followLocation ? () => {
        const current = readSituation();
        return readBranchName() === branch && current.sceneKey === situation.sceneKey &&
          current.callerRelationshipNote === situation.callerRelationshipNote &&
          JSON.stringify(collectOpeningAssets(current)) === assetsKey;
      } : stillRelevant;
      try {
        await prepareBackground(plan, followLocation ? undefined : openingEpoch, assets, sceneStillRelevant);
      } finally {
        if (sceneController.current === backgroundController) {
          preparingOpeningReference.current = false;
          void showOpeningAction();
        }
      }
    };
    try {
      const characters = useCharacterStore.getState();
      const chats = useChatStore.getState();
      const [{ default: AgoraRTC }] = await Promise.all([
        import('agora-rtc-sdk-ng').catch(() => {
          throw new Error('Agora 音视频组件加载失败。请刷新生息后重试。');
        }),
        characters.pendingOperations.length ? characters.flushPendingOperations() : undefined,
        chats.pendingOperations.length ? chats.flushPendingOperations() : undefined,
      ]);
      if (!AgoraRTC.checkSystemRequirements()) throw new Error('当前浏览器未通过音视频兼容性检查');
      const signal = backgroundController.signal;
      signal.throwIfAborted();
      void inspectScene(referenceAssetId, signal);
      // Retrieve the room ID even if the user turns the camera off during creation.
      const active = await api.startAvatarCall(chatId, provider, model, { referenceAssetId });
      if (!mounted.current || signal.aborted) {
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
          void stopVideo('数字人画面未恢复，已切回语音通话。');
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
      const forgetVideoScene = () => {
        const request = sceneRequest.current;
        if (request && (visualReferenceIsReady(request.key) || changingBackground.current?.background.key === request.key)) {
          sceneRequest.current = null;
        }
        initialScene.current = undefined;
        if (videoPublisher !== undefined) lostScene.current = true;
        if (appliedBackground.current) appliedBackground.current = { presented: false };
        appliedReferences.current = {};
        recheckActiveAction();
      };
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
              forgetVideoScene();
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
                  if (callRecord.current) callRecord.current.mode = 'video';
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
                  void stopVideo('数字人画面停止更新，已切回语音通话。');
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
          forgetVideoScene();
          updateVideoReady(false);
          updateVideoStalled(false);
          if (connectedAt.current != null) cancelRecording();
          watchForVideo();
        }
      });
      client.on('connection-state-change', (state, _previous, reason) => {
        if (rtc.current !== client) return;
        setReconnecting(state === 'RECONNECTING');
        if (state === 'RECONNECTING') updatePlaybackConnectivity(false);
        if (state === 'CONNECTED' && navigator.onLine) updatePlaybackConnectivity(true);
        if (state === 'DISCONNECTED' && reason !== 'LEAVE' && phaseRef.current === 'connected') {
          void stopVideo('数字人音视频已断开，已切回语音通话。');
        }
      });
      void prepareOpening().catch(reportOpeningError);
      await client.join(active.rtc.appId, active.rtc.channelId, active.rtc.token, active.rtc.userId).catch((failure: unknown) => {
        throw new Error(agoraJoinMessage(failure));
      });
      if (!mounted.current || rtc.current !== client) return;
      changePhase('connected');
    } catch (failure) {
      if (sceneController.current !== backgroundController || backgroundController.signal.aborted) return;
      void stopVideo(failure instanceof Error ? failure.message : '数字人视频连接失败');
    } finally {
      if (mounted.current) setVideoStarting(false);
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
    const output = voiceOutput.current;
    if (output) {
      output.gain.gain.value = enable ? 1 : 0;
      if (enable) void output.context.resume().catch(() => { if (mounted.current) setSoundBlocked(true); });
    }
    if (enable) {
      autoplayBlocked.current = false;
      setSoundBlocked(false);
      playRemoteAudio();
    } else {
      audio.current?.stop();
    }
  };
  useEffect(() => {
    if (!inCall || !videoMode || !navigator.wakeLock) return;
    let lock: Promise<WakeLockSentinel | undefined> | undefined;
    const report = (error: unknown) => {
      logDeveloperDiagnostic('avatar-call:screen-wake-failed', { errorType: error instanceof Error ? error.name : 'unknown' });
    };
    const release = () => {
      // A request may resolve after the user has switched back to voice.
      void lock?.then(held => held?.release()).catch(report);
      lock = undefined;
    };
    const sync = () => {
      if (document.visibilityState !== 'visible') return release();
      lock ??= navigator.wakeLock.request('screen').catch((error: unknown) => { report(error); return undefined; });
    };
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => {
      document.removeEventListener('visibilitychange', sync);
      release();
    };
  }, [inCall, videoMode]);
  const preview = avatarCallPreview(character, reference);
  const phaseLabel = !online ? '网络已断开' : cameraPending ? '等待接听中…' : reconnecting ? '视频正在重连'
    : videoStalled ? '角色画面暂停' : !readyForInput ? '等待角色画面'
      : videoMode ? videoCountdown > 0 ? `视频剩余时长：${videoCountdown} 秒` : '视频通话中' : '语音通话中';
  const replyStatus = interrupting ? '正在停止回复' : sendingText && !replyStage ? '正在提交文字'
    : replyStage === 'thinking' ? '角色正在回应' : replyStage === 'synthesizing' ? '正在合成语音'
    : replyStage === 'waiting-video' ? '等待画面恢复'
    : replyStage === 'playing' ? '' : replyStage === 'waiting-audio' ? '等待角色声音' : '正在发送语音';
  const soundNotice = soundBlocked && !muted ? '浏览器未能自动播放声音。请点击「开启声音」，再重试播放。' : '';
  const offlineNotice = phase === 'preview' && !online ? '网络已断开。恢复网络后可以拨打通话。' : '';
  const notice = offlineNotice || error || (inCall ? soundNotice || micIssue || speechNotice || (videoMode ? sceneNotice : '') : '');
  const showTextInput = textInputOpen || !stt;
  const currentLine = captionLines(liveTranscript).at(-1) || caption?.line;
  const micOn = Boolean(stt && micEnabled && !textInputOpen);
  const micStatus = busy ? replyStatus : stopNeedsRetry ? '等待停止上一轮回复' : isTranscribing ? '正在转写'
    : !micOn || !readyForInput || transportPaused ? ''
      : isRecording ? speech.signalMissing ? '未检测到麦克风声音' : '正在聆听' : '正在开启麦克风';
  const canSendText = inCall && readyForInput && !transportPaused && !interrupting && !sendingText && Boolean(input.trim()) && Boolean(tts);
  const sendText = async () => {
    const active = connectedAt.current == null ? null : session.current;
    const record = callRecord.current;
    if (!record || !canSendText || textSubmission.current || pendingInterrupt.current || !callTransportAvailable(active ? rtc.current : null)) return;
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
      if (active && !await confirmReplyStopped(active)) return;
      if (!mounted.current || callRecord.current !== record || readBranchName() !== branch ||
        (active && (session.current !== active || !callVideoAvailable()))) return;
      setInput((value) => value === draft ? '' : value);
      void sendReply(draft);
    } finally {
      textSubmission.current = false;
      if (mounted.current) setSendingText(false);
    }
  };
  const meterActive = busy ? showVideo && replyStage === 'playing' : micOn && isRecording;
  const meterLabel = busy ? '角色声音' : '麦克风输入';

  if (dialing) return null;

  const canSetBackground = inCall && videoMode && Boolean(avatarCallProfile(character, profiles, 'image'));
  const copyCallDebug = async () => {
    setVideoMenu(null);
    const record = callRecord.current;
    const report = callDebugReport(record?.id);
    if (!report) {
      setDebugCopy({ count: 0 });
      return;
    }
    const copied = await copyTextToClipboard(report.text);
    if (mounted.current && record === callRecord.current) {
      setDebugCopy({ count: report.count, fallback: copied ? undefined : report.text });
    }
  };

  return (
    <Dialog open fullScreen onClose={inCall ? undefined : close} aria-labelledby="avatar-call-name"
      slotProps={{ paper: { sx: { bgcolor: callColors.background, color: callColors.text, backgroundImage: 'none',
        colorScheme: 'dark', border: 0, borderRadius: 0, '& ::selection': { bgcolor: callColors.accent, color: callColors.accentInk } } } }}>
      <Stack sx={{ position: 'relative', flex: '1 0 auto', minHeight: '100dvh', isolation: 'isolate' }}>
        <Box aria-hidden sx={{ position: 'absolute', inset: 0, overflow: 'hidden', zIndex: -1, pointerEvents: 'none',
          bgcolor: '#211826' }}>
          {preview ? <Box component="img" src={preview} alt="" sx={{ width: '12.5%', height: '12.5%', objectFit: 'cover',
            objectPosition: 'center 35%', filter: 'blur(8px)', opacity: 0.36, transform: 'scale(8.5)', transformOrigin: 'top left' }} /> : null}
          <Box sx={{ position: 'absolute', inset: 0, background: 'linear-gradient(110deg, rgba(23,18,29,.66), rgba(23,18,29,.9) 85%)' }} />
        </Box>

        <Stack component="header" direction="row" sx={{ position: 'relative', zIndex: 1, alignItems: 'center', gap: 1.5,
          px: { xs: 2, sm: 3, lg: 5 }, pt: 'max(16px, env(safe-area-inset-top))', pb: { xs: 1, sm: 2 } }}>
          {phase === 'preview' ? <Tooltip title="返回单聊">
            <span><IconButton aria-label="返回单聊" onClick={close} sx={iconButtonSx}><ArrowBackIcon /></IconButton></span>
          </Tooltip> : null}
          {inCall ? (
            <Stack sx={{ flex: 1, minWidth: 0, gap: 0.125 }}>
              <Typography id="avatar-call-name" variant="body1" noWrap sx={{ fontWeight: 800 }}>{character.name}</Typography>
              <Stack direction="row" sx={{ alignItems: 'center', gap: 0.75 }}>
                {connected && readyForInput && !transportPaused ? <Box aria-hidden sx={{ width: 7, height: 7, borderRadius: '50%', bgcolor: '#b8e5cd' }} /> : null}
                <Typography variant="caption" aria-live="polite" sx={{ color: callColors.muted }}>{phaseLabel}</Typography>
              </Stack>
            </Stack>
          ) : null}
          {inCall ? <CallTimer startedAt={callStartedAt} /> : null}
          {developerMode && inCall && <>
            <Tooltip title="通话耗时"><IconButton aria-label="通话耗时" onClick={() => setTimingOpen(true)}
              sx={{ ...iconButtonSx, width: 40, height: 40 }}><ChartLineIcon /></IconButton></Tooltip>
            {timingOpen && <CallTimingDialog call={callRecord.current?.id} onClose={() => setTimingOpen(false)} />}
          </>}
          {inCall && (developerMode || canSetBackground) ? (
            <>
              <IconButton aria-label={videoMode ? '视频设置' : '通话设置'} aria-haspopup="menu" aria-expanded={Boolean(videoMenu)} onClick={(event) => setVideoMenu(event.currentTarget)}
                sx={{ ...iconButtonSx, width: 44, height: 44 }}><MoreVertRounded /></IconButton>
              <Menu anchorEl={videoMenu} open={Boolean(videoMenu)} onClose={() => setVideoMenu(null)}>
                {canSetBackground && <MenuItem role="menuitemcheckbox" aria-checked={allowSceneGeneration} onClick={() => {
                  setAllowSceneGeneration(!allowSceneGeneration);
                  setVideoMenu(null);
                }}><Checkbox size="small" checked={allowSceneGeneration} tabIndex={-1} disableRipple slotProps={{ input: { 'aria-hidden': true } }} />生成新背景（使用图片额度）</MenuItem>}
                {developerMode && <MenuItem onClick={copyCallDebug}>复制调试信息（含双方台词）</MenuItem>}
              </Menu>
              {developerMode && debugCopy && (debugCopy.fallback
                ? <CopyTextDialog open label="通话调试信息（含双方台词）" value={debugCopy.fallback} onClose={() => setDebugCopy(null)} />
                : <AppSnackbar open offset="call" severity={debugCopy.count ? 'success' : 'info'}
                    message={debugCopy.count ? `已复制 ${debugCopy.count} 轮通话调试信息` : '暂无通话数据，请在第一轮对话后重试'}
                    onClose={() => setDebugCopy(null)} />)}
            </>
          ) : null}
        </Stack>

        <Box component="main" sx={{ width: '100%', flex: 1, mx: 'auto', display: 'grid', alignItems: 'center', justifyItems: 'center',
          alignContent: inCall ? 'stretch' : 'center', gridTemplateColumns: 'minmax(0, 1fr)',
          minHeight: inCall ? { xs: 168, sm: 224 } : 0, maxWidth: 1440,
          gap: inCall ? 0 : 2.5, px: { xs: 2, sm: 4 },
          pb: inCall ? 0 : 'max(24px, env(safe-area-inset-bottom))' }}>
          <Box sx={{ position: 'relative', overflow: 'hidden', width: '100%', mx: 'auto', display: 'grid', placeItems: 'center',
            borderRadius: 3, bgcolor: showVideo && !videoReady ? '#261d2c' : 'transparent',
            alignSelf: inCall ? 'stretch' : 'center',
            maxWidth: 1260,
          }}>
            {!visibleFrame ? <CallPortrait images={images} reference={reference} preview={preview} connecting={showVideo}
              onChoose={callProfile && !videoMode && (phase === 'preview' || connected) ? chooseImage : undefined} /> : null}
            <Box ref={videoHost} sx={{ position: 'absolute', inset: 0, opacity: visibleFrame ? 1 : 0, pointerEvents: visibleFrame ? 'auto' : 'none',
              '& > div': { backgroundColor: 'transparent !important' },
              '& > video': { width: '100%', height: '100%', objectFit: 'contain' } }} />
            <Box component="canvas" ref={heldVideoFrame} aria-hidden hidden sx={{ position: 'absolute', inset: 0,
              width: '100%', height: '100%', objectFit: 'contain', pointerEvents: 'none' }} />
            {visibleFrame && visualEffect ? <CallVisualEffect effect={visualEffect} hostRef={videoHost} /> : null}
            {inCall && currentLine ? (
              <Box sx={{ position: 'absolute', bottom: 12, insetInline: 12, textAlign: 'center', pointerEvents: 'none' }}>
                <Typography aria-live="polite" aria-label={liveTranscript || caption?.own ? '我的字幕' : '角色字幕'}
                  sx={{ display: 'inline-block', maxWidth: 'min(100%, 34em)', boxSizing: 'border-box',
                    color: '#fff', textShadow: '0 1px 3px rgba(0,0,0,.95), 0 2px 6px rgba(0,0,0,.7)',
                    fontSize: { xs: '1rem', sm: '1.125rem' }, fontWeight: 500, lineHeight: 1.45,
                    textWrap: 'balance', overflowWrap: 'anywhere' }}>{currentLine}</Typography>
              </Box>
            ) : null}
          </Box>

          {!inCall ? (
            <Stack sx={{ alignItems: 'center', textAlign: 'center',
              maxWidth: { xs: 450, md: '100%' }, width: '100%', justifySelf: 'center', gap: { xs: 1.5, md: 2.5 } }}>
              <Box>
                <Typography id="avatar-call-name" component="h1" sx={{ fontFamily: '"Noto Serif SC", "Songti SC", Georgia, serif',
                  fontWeight: 600, fontSize: { xs: '2rem', md: '3.5rem' }, lineHeight: 1.14, letterSpacing: '-0.025em',
                  overflowWrap: 'anywhere' }}>{character.name}</Typography>
              </Box>
              {notice ? <Alert severity="warning" variant="outlined" sx={callNoticeSx}>{notice}</Alert> : null}
              {phase === 'preview' ? (
                <>
                  {!tts ? <Typography variant="body2" sx={{ color: callColors.muted }}>请先配置语音合成模型</Typography> : null}
                  <Stack sx={{ width: { xs: '100%', sm: 'auto' }, gap: 1, mt: { xs: 2, md: 2.5 } }}>
                    <Button autoFocus disableFocusRipple variant="contained" startIcon={<CallRounded />} onClick={startVoice} sx={primaryButtonSx}
                      disabled={!online || !tts}>打电话</Button>
                  </Stack>
                </>
              ) : phase === 'ended' ? (
                <Stack sx={{ gap: 2, alignItems: 'center' }}>
                  <Typography sx={{ color: callColors.muted }}>{settlement} · {formatCallTime(voiceSeconds)}</Typography>
                  <Button autoFocus disableFocusRipple variant="contained" sx={primaryButtonSx} onClick={onClose}>返回聊天</Button>
                </Stack>
              ) : null}
            </Stack>
          ) : null}
        </Box>

        {inCall ? (
          <Stack component="footer" sx={{ position: 'relative', zIndex: 1, gap: 1.25, px: 2,
            pt: { xs: 1.25, sm: 2 }, pb: 'max(15px, env(safe-area-inset-bottom))', alignItems: 'center' }}>
            {notice ? <Alert severity="warning" variant="outlined" sx={callNoticeSx}>{notice}</Alert> : null}
            {/* Reserve the status row so speech and playback never move the portrait or video. */}
            <Stack direction="row" spacing={1} sx={{ minHeight: 32, color: callColors.muted, alignItems: 'center', justifyContent: 'center', flexWrap: 'wrap' }}>
              {micStatus ? <Typography variant="caption" role="status">{micStatus}</Typography> : null}
              {meterActive ? <CallAudioMeter ref={audioMeter} label={meterLabel} source={busy ? 'avatar' : 'mic'} /> : null}
              {stopNeedsRetry && !interrupting ? <Button sx={{ color: callColors.accent, py: 0 }} size="small"
                disabled={!online} onClick={() => {
                  if (session.current) void confirmReplyStopped(session.current);
                }}>重试停止回复</Button> : null}
            </Stack>
            {showTextInput ? (
              <Box component="form" id="avatar-call-composer" sx={{ display: 'flex', width: '100%', maxWidth: 465, gap: 1, alignItems: 'center' }}
                onCompositionStart={() => { composingText.current = true; takeUserTurn(); }}
                onCompositionEnd={() => { composingText.current = false; }}
                onKeyDown={(event) => {
                  if (event.key === 'Escape' && !event.nativeEvent.isComposing && !composingText.current && stt) {
                    event.stopPropagation();
                    setTextInputOpen(false);
                    keyboardToggle.current?.focus();
                  }
                }}
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!composingText.current) void sendText();
                }}>
                <TextField size="small" fullWidth autoFocus={textInputOpen} placeholder="输入文字" value={input} onChange={(event) => {
                  takeUserTurn();
                  setInput(event.target.value);
                }}
                  slotProps={{ htmlInput: { 'aria-label': '通话文字输入', enterKeyHint: 'send' } }}
                  sx={{ '& .MuiOutlinedInput-root': { bgcolor: callColors.control, color: callColors.text, borderRadius: '12px',
                    minHeight: 44, '& fieldset': { borderColor: callColors.line }, '&:hover fieldset': { borderColor: callColors.muted },
                    '&.Mui-focused fieldset': { borderColor: callColors.accent },
                  }, '& input::placeholder': { color: callColors.muted, opacity: 1 } }} />
                <IconButton type="submit" aria-label={replyStage && !interrupting ? '打断并发送' : '发送'}
                  title={replyStage && !interrupting ? '打断并发送' : undefined} sx={{ ...iconButtonSx, width: 44, height: 44, flexShrink: 0 }}
                  disabled={!canSendText}><SendRounded fontSize="small" /></IconButton>
              </Box>
            ) : null}
            {replayableAudio?.branchName === selectedBranchName && !busy ? <Button sx={{ color: callColors.accent }}
              disabled={!inCall || !readyForInput || transportPaused || muted || soundBlocked ||
                (replayableAudio.sessionId !== callRecord.current?.id && !hasAudioTrack) || stopNeedsRetry}
              onClick={() => void sendReply(replayableAudio.text, replayableAudio)}>重试播放上一轮回复</Button> : null}
            <Box sx={{ display: 'grid', gridTemplateColumns: `repeat(${stt ? 5 : 4}, minmax(0, 1fr))`, width: '100%', maxWidth: 420,
              alignItems: 'start', textAlign: 'center', gap: { xs: 0.75, sm: 1.25 } }}>
              <Stack sx={{ alignItems: 'center', gap: 0.625 }}>
                <IconButton aria-label={muted || soundBlocked ? '开启声音' : '关闭声音'} onClick={toggleSound} sx={iconButtonSx}>
                  {muted || soundBlocked ? <VolumeOffRounded /> : <VolumeUpRounded />}
                </IconButton>
                <Typography variant="caption" sx={{ color: callColors.muted }}>{muted ? '已静音' : soundBlocked ? '开启声音' : '声音'}</Typography>
              </Stack>
              <Stack sx={{ alignItems: 'center', gap: 0.625 }}>
                <IconButton aria-label={micOn ? '关闭麦克风' : '开启麦克风'}
                  disabled={!stt}
                  onClick={() => {
                    if (micOn) {
                      releasePreparedMicrophone();
                      cancelRecording();
                      setLiveTranscript('');
                      audioMeter.current?.clear();
                    } else {
                      speech.prepareAudioFromGesture();
                      setTextInputOpen(false);
                      setMicIssue('');
                    }
                    setMicEnabled(!micOn);
                  }}
                  sx={micOn ? { ...iconButtonSx, color: callColors.accentInk, bgcolor: callColors.accent, '&:hover': { bgcolor: '#f4eaff' } } : iconButtonSx}>
                  {micOn ? <MicRounded /> : <MicOffRounded />}
                </IconButton>
                <Typography variant="caption" sx={{ color: callColors.muted }}>{stt && !micEnabled ? '已关麦' : '麦克风'}</Typography>
              </Stack>
              <Stack sx={{ alignItems: 'center', gap: 0.625 }}>
                <IconButton aria-label={cameraPending ? '取消开启视频' : videoMode ? '关闭摄像头' : '打开摄像头'}
                  title={videoMode ? undefined : '开启角色视频'}
                  disabled={!videoMode && ((busy && !voiceReply.current) || videoStarting || videoClosing || !online)}
                  onClick={() => void (videoMode ? stopVideo() : startVideo())}
                  sx={visibleFrame ? { ...iconButtonSx, color: callColors.accentInk, bgcolor: callColors.accent, '&:hover': { bgcolor: '#f4eaff' } } : iconButtonSx}>
                  {cameraPending ? <CircularProgress size={19} color="inherit" aria-hidden /> : videoMode ? <VideocamRounded /> : <VideocamOffRounded />}
                </IconButton>
                <Typography variant="caption" sx={{ color: callColors.muted }}>{cameraPending ? '取消' : '摄像头'}</Typography>
              </Stack>
              {stt ? <Stack sx={{ alignItems: 'center', gap: 0.625 }}>
                <IconButton ref={keyboardToggle} aria-label={showTextInput ? '收起文字输入' : '展开文字输入'} aria-expanded={showTextInput}
                  aria-controls={showTextInput ? 'avatar-call-composer' : undefined} onClick={() => {
                    composingText.current = false;
                    if (!textInputOpen) {
                      pendingReaction.current?.abort();
                      releasePreparedMicrophone();
                      cancelRecording();
                      setLiveTranscript('');
                    }
                    setTextInputOpen(!textInputOpen);
                  }} sx={iconButtonSx}><KeyboardRounded /></IconButton>
                <Typography variant="caption" sx={{ color: callColors.muted }}>键盘</Typography>
              </Stack> : null}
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
});
