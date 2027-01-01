import { Mp3Preview, speechPreview, subscribeSpeechPreview } from '../../services/chatSpeechPreview';
import { useLocalChatImage, useStoredMedia } from '../../hooks/useLocalChatImage';
import { pendingImageUpload } from '../../services/referenceImageCache';
import { downloadBlob } from '../../utils/downloadImage';
import LibraryMedia from './LibraryMedia';
import { useLocalVideo } from '../../hooks/useLocalVideo';
import { capturePreviewFrame, useVideoPreview } from '../../hooks/useVideoPreview';
import { VideoDuration } from './VideoDuration';
import { chatMediaMaxHeight, getAttachmentKnownSize, getAttachmentMaxWidth, parseAttachmentRatio, useChatMediaWidth, readVideoInfo } from './chatMediaLayout';
import { formatVideoUsage } from '../../services/videoUsage';
import { downloadResourceFile, libraryOwner } from '../../services/resourceFiles';
import { ReplySource } from './replyContext';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type MouseEvent } from 'react';
import { Box, Button, CircularProgress, Dialog, LinearProgress, Typography, keyframes } from '@mui/material';
import { PlayIcon as PlayArrowIcon, VideoOffIcon } from '../../icons';
import type { Message, MessageAttachment, NarrativeBlock } from '../../types/message';
import type { AICharacter } from '../../types/character';
import { getAttachmentStatusDetail, getAttachmentStatusLabel } from '../../services/messageAttachmentDisplay';
import { backendUrl } from '../../services/backendUrl';
import MarkdownText from '../common/MarkdownText';
import { formatNarrativeLineText } from '../../services/narrativeLinePresentation';
import { useSettingsStore } from '../../stores/useSettingsStore';
import { downloadChatFile } from '../../services/chatFileTransfer';
import { reducedMotionSx } from '../../styles/motion';
import { VoicePlaybackBar } from './VoicePlaybackBar';
import { getAttachmentDisplayWidth, parseInlineAttachmentPlaceholders, shouldHideGeneratedMediaPlaceholderText } from './chatMessageContentUtils';

const typingBounce = keyframes`
  0%, 60%, 100% { transform: translateY(0); opacity: 0.5; }
  30% { transform: translateY(-4px); opacity: 1; }
`;

function PendingImage({ chatId, attachment }: { chatId: string; attachment: MessageAttachment }) {
  const [image, setImage] = useState<{ blob: Blob; url: string } | null>();
  const { id, generationJobId, altText } = attachment;
  useEffect(() => {
    let active = true;
    let url: string | undefined;
    if (generationJobId) void pendingImageUpload(chatId, id, generationJobId).then(blob => {
      if (!active) return;
      if (!blob) return setImage(null);
      url = URL.createObjectURL(blob);
      setImage({ blob, url });
    });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [chatId, id, generationJobId]);
  if (!image) return image === null && attachment.status === 'failed'
    ? <Typography variant="caption">此设备找不到原图，请在生成图片的设备上查看。</Typography> : null;
  return <>
    <Box component="img" src={image.url} alt={altText} sx={{ width: '100%', maxHeight: '40dvh', objectFit: 'contain' }} />
    <Button size="small" onClick={() => downloadBlob(image.blob, '原图')}>保存原图到本机</Button>
  </>;
}

function FileDownload({ attachment }: { attachment: MessageAttachment }) {
  const [status, setStatus] = useState<'idle' | 'loading' | 'failed'>('idle');
  async function download() {
    const name = attachment.fileName || attachment.altText;
    const owner = libraryOwner();
    setStatus('loading');
    try {
      if (owner && attachment.checksum && /^[a-f0-9]{64}$/.test(attachment.checksum)) {
        await downloadResourceFile(owner, attachment.checksum, name);
      } else if (!downloadChatFile({ ...attachment, name })) {
        throw new Error('文件不可用');
      }
      setStatus('idle');
    } catch {
      setStatus('failed');
    }
  }
  return <Button size="small" disabled={status === 'loading'} onClick={() => void download()}>
    {status === 'failed' ? '文件不可用，重试' : status === 'loading' ? '下载中' : '下载'}
  </Button>;
}

export function PendingTypingDots() {
  return (
    <Box sx={{ display: 'flex', gap: 0.5, py: 0.25 }}>
      {[0, 1, 2].map((i) => (
        <Box
          key={i}
          sx={{
            width: 8,
            height: 8,
            borderRadius: '50%',
            bgcolor: 'text.disabled',
            animation: `${typingBounce} 1.4s ease-in-out infinite`,
            animationDelay: `${i * 0.18}s`,
            ...reducedMotionSx,
          }}
        />
      ))}
    </Box>
  );
}

function estimateAudioDurationMs(attachment: MessageAttachment) {
  if (attachment.durationMs && attachment.durationMs > 0) return attachment.durationMs;
  const textLength = (attachment.promptText || attachment.altText || '').replace(/\s/g, '').length;
  return Math.max(1_500, Math.min(60_000, Math.round((textLength / 4.5) * 1_000)));
}

function MessageAudioAttachment({ attachment, showTranscript, characterId, children }: {
  attachment: MessageAttachment; showTranscript: boolean; characterId?: string; children: ReactNode;
}) {
  const preview = useSyncExternalStore(subscribeSpeechPreview, () => speechPreview(attachment.generationJobId), () => undefined);
  // Keep the same audio source when storage finishes mid-playback. The generation key resets it on retry.
  const [received, setReceived] = useState(preview);
  if (preview && received !== preview) setReceived(preview);
  const [stream, setStream] = useState<Mp3Preview>();
  if (preview instanceof Mp3Preview && preview !== stream) setStream(preview);
  const [streamUrl, setStreamUrl] = useState<string>();
  const interrupted = !preview && received instanceof Mp3Preview;
  useEffect(() => {
    if (stream && !interrupted) return stream.attach(setStreamUrl);
  }, [stream, interrupted]);
  const full = typeof received === 'string' ? received : undefined;
  const local = !interrupted && streamUrl || full;
  const url = !local && attachment.status === 'ready' ? attachment.url : undefined;
  const audio = useStoredMedia(url?.startsWith('/') ? backendUrl(url) : url, 'audio', attachment.checksum);
  const audioSource = local || audio.src;
  if (audio.failed) return <Typography role="status">音频加载失败</Typography>;
  if (!audioSource) return url ? <CircularProgress size={18} aria-label="正在加载音频" /> : children;
  return (
    <>
      <VoicePlaybackBar
        src={audioSource}
        streaming={Boolean(streamUrl && local === streamUrl)}
        completeSource={full}
        onPlaybackError={streamUrl ? () => setStreamUrl(undefined) : undefined}
        loudness={attachment.ttsDelivery?.loudness}
        characterId={characterId}
        initialDurationMs={attachment.durationMs}
        estimatedDurationMs={estimateAudioDurationMs(attachment)}
        transcript={attachment.transcriptVisibility === 'hidden'
          ? undefined
          : attachment.transcriptVisibility === 'visible' || showTranscript ? attachment.promptText : undefined}
      />
      {local && attachment.status === 'failed' && children}
    </>
  );
}

function MessageVideoAttachment({ message, attachment, onOpenMedia, onRetry }: { onRetry?: () => void | Promise<void>; message: Message; attachment: MessageAttachment; onOpenMedia?: (message: Message, attachment: MessageAttachment, poster?: string, sourceRect?: DOMRect) => void }) {
  const source = attachment.url?.startsWith('/') ? backendUrl(attachment.url) : attachment.url;
  const [analyzing, setAnalyzing] = useState(false);
  const { src: videoSource, pending, poster, previewRef } = useVideoPreview(source);
  const [open, setOpen] = useState(false);
  const playback = useLocalVideo(open ? source : undefined);
  const [loaded, setLoaded] = useState<ReturnType<typeof readVideoInfo>>();
  const videoSize = loaded ?? getAttachmentKnownSize(attachment);
  const ratio = videoSize ? videoSize.width / videoSize.height : parseAttachmentRatio(attachment);
  const width = useChatMediaWidth(videoSize, ratio, 'video');
  const readMetadata = (event: React.SyntheticEvent<HTMLVideoElement>) => {
    const info = readVideoInfo(event.currentTarget);
    if (info) setLoaded(info);
  };
  const usage = attachment.videoDescription && <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
    视频理解 · {formatVideoUsage(attachment.videoUsage)}
  </Typography>;
  if (pending) return <Box aria-label="读取视频封面" sx={{ width, maxWidth: '100%', aspectRatio: String(ratio), bgcolor: 'action.hover' }} />;
  if (!videoSource && !poster) return (
    <>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, border: '1px solid', borderColor: 'divider', borderRadius: 1.5, px: 1.5, py: 1.25, color: 'text.secondary' }}>
        <VideoOffIcon fontSize="small" />
        <Typography variant="body2">视频不在此设备上</Typography>
      </Box>
      {usage}
    </>
  );
  return (
    <>
      <Box
        component="button"
        type="button"
        onClick={(event) => {
          if (onOpenMedia) onOpenMedia(message, attachment, poster ?? capturePreviewFrame(event.currentTarget.querySelector('video')), event.currentTarget.getBoundingClientRect());
          else setOpen(true);
        }}
        aria-label={`播放${attachment.altText || attachment.caption || '生成的视频'}`}
        sx={{ position: 'relative', display: 'block', width, maxWidth: '100%', maxHeight: chatMediaMaxHeight, aspectRatio: `${ratio} / 1`, p: 0, border: 0, borderRadius: 1.5, overflow: 'hidden', bgcolor: 'common.black', cursor: 'pointer', justifySelf: message.type === 'user' ? 'end' : 'start' }}
      >
        {poster ? <Box component="img" src={poster} alt=""
          sx={{ display: 'block', width: '100%', height: '100%', objectFit: 'contain', pointerEvents: 'none' }} /> : <Box
          component="video"
          ref={previewRef}
          src={previewRef ? undefined : videoSource}
          preload="metadata"
          muted
          playsInline
          onLoadedMetadata={readMetadata}
          onDurationChange={readMetadata}
          sx={{ display: 'block', width: '100%', height: '100%', objectFit: 'contain', pointerEvents: 'none' }}
        />}
        <Box sx={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', bgcolor: 'rgba(0, 0, 0, 0.16)' }}>
          <VideoDuration durationMs={loaded?.durationMs ?? attachment.durationMs} />
          <PlayArrowIcon sx={{ fontSize: 44, color: 'common.white', filter: 'drop-shadow(0 1px 4px rgba(0,0,0,.7))' }} />
        </Box>
      </Box>
      {usage}
      {onRetry && attachment.videoDescription && message.type === 'user' && (
        <Button size="small" sx={{ justifySelf: 'end' }} disabled={analyzing} onClick={async () => {
          setAnalyzing(true);
          try { await onRetry(); } finally { setAnalyzing(false); }
        }}>{analyzing ? '正在重新理解…' : '重新理解'}</Button>
      )}
      <Dialog open={open} onClose={() => setOpen(false)} maxWidth="lg" fullWidth slotProps={{ paper: { sx: { bgcolor: 'common.black', maxHeight: '95dvh' } } }}>
        {open && playback.src ? <Box component="video" src={playback.src} controls autoPlay playsInline aria-label={attachment.altText || attachment.caption || '生成的视频'} sx={{ display: 'block', width: '100%', maxHeight: '90dvh', objectFit: 'contain' }} /> : null}
      </Dialog>
    </>
  );
}

function MessageImageAttachment({
  message,
  attachment,
  onOpenImage,
  onOpenPrompt,
  onRetryMedia,
  caption,
}: {
  message: Message;
  attachment: MessageAttachment;
  onOpenImage?: (message: Message, attachment: MessageAttachment, poster?: string, sourceRect?: DOMRect) => void;
  onOpenPrompt?: (attachment: MessageAttachment, event: MouseEvent<HTMLElement>) => void;
  onRetryMedia?: (message: Message, attachmentId: string) => void | Promise<void>;
  caption?: string;
}) {
  const knownSize = getAttachmentKnownSize(attachment);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const imageElement = useRef<HTMLImageElement>(null);
  const local = useLocalChatImage(attachment.kind === 'image' ? attachment.url : undefined, attachment.checksum, loadAttempt, imageElement);
  const resolved = attachment.kind === 'image' ? local.src : attachment.url;
  const imageSource = resolved?.startsWith('/') ? backendUrl(resolved) : resolved;
  const [loadedImage, setLoadedImage] = useState<{
    source?: string;
    size: { width: number; height: number } | null;
    status: 'loading' | 'ready' | 'failed';
  }>(() => ({ source: imageSource, size: knownSize, status: 'loading' }));
  const activeImage = loadedImage.source === imageSource
    ? loadedImage
    : { source: imageSource, size: knownSize, status: 'loading' as const };
  const isSticker = attachment.kind === 'sticker';
  const displaySize = activeImage.size || knownSize;
  const imageStatus = local.failed ? 'failed' : activeImage.status;
  const hasDeclaredRatio = Boolean(displaySize || attachment.aspectRatio);
  const ratioValue = displaySize ? displaySize.width / displaySize.height : parseAttachmentRatio(attachment);
  const width = useChatMediaWidth(displaySize, ratioValue, attachment.kind);

  return (
    <Box
      sx={{
        display: 'grid',
        gridTemplateColumns: 'minmax(0, 1fr)',
        gap: 0.45,
        width: imageStatus === 'failed' ? 200 : isSticker && !hasDeclaredRatio ? 'fit-content' : width,
        minWidth: 0,
        maxWidth: '100%',
        justifySelf: 'start',
      }}
    >
      <Box
        sx={{
          position: 'relative',
          minWidth: isSticker && !hasDeclaredRatio && imageStatus !== 'failed' ? 44 : 0,
          maxWidth: '100%',
          aspectRatio: imageStatus === 'failed' || isSticker ? undefined : `${ratioValue} / 1`,
          minHeight: isSticker && !hasDeclaredRatio && imageStatus !== 'failed' ? 44 : 0,
          width: imageStatus !== 'failed' && isSticker ? 'fit-content' : undefined,
          borderRadius: 1.5,
          overflow: 'hidden',
          bgcolor: 'action.hover',
        }}
      >
          <Box
            key={loadAttempt}
            ref={imageElement}
            component="img"
            src={imageSource}
            data-prompt-attachment={attachment.id}
            draggable={imageStatus === 'ready'}
            onDragStart={event => {
              const src = event.currentTarget.currentSrc || event.currentTarget.src;
              const mime = attachment.mimeType || /^data:(image\/[^;,]+)/i.exec(src)?.[1];
              event.dataTransfer.effectAllowed = 'copy';
              if (mime && /^image\/[a-z0-9.+-]+$/i.test(mime) && /^(https?:|blob:|data:image\/)/i.test(src)) {
                const extension = mime.split('/')[1].split('+')[0].replace('jpeg', 'jpg');
                event.dataTransfer.setData('DownloadURL', `${mime}:image.${extension}:${src}`);
              }
            }}
            alt={attachment.altText}
            loading="lazy"
            decoding="async"
            onLoad={async (event) => {
              const image = event.currentTarget;
              const size = image.naturalWidth > 0 && image.naturalHeight > 0
                ? { width: image.naturalWidth, height: image.naturalHeight }
                : knownSize;
              setLoadedImage({ source: imageSource, size, status: 'loading' });
              const source = image.currentSrc || image.src;
              try {
                await image.decode?.();
                if ((image.currentSrc || image.src) === source) {
                  setLoadedImage((current) => current.source === imageSource ? { ...current, status: 'ready' } : current);
                }
              } catch {
                if ((image.currentSrc || image.src) === source) {
                  setLoadedImage((current) => current.source === imageSource ? { ...current, status: 'failed' } : current);
                }
              }
            }}
            onError={() => setLoadedImage((current) => current.source === imageSource
              ? { ...current, status: 'failed' }
              : { source: imageSource, size: knownSize, status: 'failed' })}
            onClick={(event) => onOpenImage?.(message, attachment, undefined, event.currentTarget.getBoundingClientRect())}
            onContextMenu={(event) => {
              if (!onOpenPrompt) return;
              event.preventDefault();
              event.stopPropagation();
              onOpenPrompt(attachment, event);
            }}
            sx={{
              width: isSticker ? 'auto' : '100%',
              boxSizing: 'border-box',
              height: isSticker ? 'auto' : '100%',
              opacity: imageStatus === 'ready' ? 1 : 0,
              transition: 'opacity 120ms ease-out',
              maxWidth: isSticker ? `min(100%, 240px${displaySize ? `, ${displaySize.width}px` : ''})` : '100%',
              maxHeight: isSticker ? `min(56vh, 240px${displaySize ? `, ${displaySize.height}px` : ''})` : chatMediaMaxHeight,
              objectFit: 'contain',
              display: imageStatus === 'failed' ? 'none' : 'block',
              WebkitTouchCallout: 'none',
              cursor: onOpenImage ? 'zoom-in' : 'default',
              borderRadius: 1.5,
              border: '1px solid',
              borderColor: 'divider',
              bgcolor: 'action.hover',
            }}
          />
          {imageStatus === 'loading' ? (
            <Box role="status" aria-label={isSticker ? '正在加载表情包' : '正在加载图片'} sx={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', pointerEvents: 'none' }}>
              <CircularProgress size={22} thickness={4} sx={{ color: 'text.secondary' }} />
            </Box>
          ) : null}
          {imageStatus === 'failed' ? (
            <Box sx={{ display: 'grid', justifyItems: 'center', alignContent: 'center', gap: 1, minHeight: 112, boxSizing: 'border-box', p: 1.5 }}>
              <Typography role="status" variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere', textAlign: 'center' }}>{isSticker ? '表情包加载失败' : '图片加载失败'}</Typography>
              <Button size="small" variant="outlined" onClick={() => {
                if (isSticker && onRetryMedia) {
                  void onRetryMedia(message, attachment.id);
                  return;
                }
                setLoadedImage({ source: imageSource, size: knownSize, status: 'loading' });
                setLoadAttempt((attempt) => attempt + 1);
              }}>重试</Button>
            </Box>
          ) : null}
      </Box>
      {caption ? (
        <Typography variant="caption" sx={{ color: 'text.secondary', lineHeight: 1.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
          {caption}
        </Typography>
      ) : null}
    </Box>
  );
}

function NarrativeChoiceCard({ block, showDeveloperDetails = false }: { block: NarrativeBlock; showDeveloperDetails?: boolean }) {
  const chatAppearance = useSettingsStore((state) => state.chatAppearance);
  const maxContentWidth = chatAppearance.maxContentWidthUnlimited ? '100%' : chatAppearance.maxContentWidth;
  const choice = block.choices?.[0];
  const meta = showDeveloperDetails ? [
    choice?.intent ? `意图：${choice.intent}` : '',
    choice?.risk ? `风险：${choice.risk}` : '',
    choice?.reward ? `收益：${choice.reward}` : '',
  ].filter(Boolean) : [];
  return (
    <Box sx={{ display: 'flex', justifyContent: 'center' }}>
      <Box
        sx={(theme) => ({
          width: '100%',
          maxWidth: maxContentWidth,
          borderRadius: 2,
          px: { xs: 1.35, sm: 1.6 },
          py: { xs: 1, sm: 1.15 },
          border: '1px solid',
          borderColor: theme.palette.mode === 'light' ? 'rgba(99,102,241,0.22)' : 'rgba(129,140,248,0.32)',
          bgcolor: theme.palette.mode === 'light' ? 'rgba(238,242,255,0.62)' : 'rgba(49,46,129,0.20)',
        })}
      >
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', fontWeight: 700, mb: 0.35 }}>
          你选择了
        </Typography>
        <Typography variant="body2" sx={{ lineHeight: 1.75, fontWeight: 700, wordBreak: 'break-word' }}>
          {block.text}
        </Typography>
        {meta.length ? (
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.55, lineHeight: 1.6, wordBreak: 'break-word' }}>
            {meta.join(' · ')}
          </Typography>
        ) : null}
      </Box>
    </Box>
  );
}

function NarrativeSystemPanel({ block, characters }: { block: NarrativeBlock; characters: AICharacter[] }) {
  const chatAppearance = useSettingsStore((state) => state.chatAppearance);
  const maxContentWidth = chatAppearance.maxContentWidthUnlimited ? '100%' : chatAppearance.maxContentWidth;
  const lines = block.text.split('\n').map((line) => line.trim()).filter(Boolean);
  const title = lines[0] || '章节回顾';
  const bodyLines = lines.slice(1);
  return (
    <Box sx={{ display: 'flex', justifyContent: 'center' }}>
      <Box
        sx={(theme) => ({
          width: '100%',
          maxWidth: maxContentWidth,
          borderRadius: 2,
          px: { xs: 1.35, sm: 1.6 },
          py: { xs: 1, sm: 1.15 },
          border: '1px solid',
          borderColor: theme.palette.mode === 'light' ? 'rgba(14,165,233,0.24)' : 'rgba(125,211,252,0.26)',
          bgcolor: theme.palette.mode === 'light' ? 'rgba(240,249,255,0.72)' : 'rgba(8,47,73,0.26)',
          boxShadow: theme.palette.mode === 'light' ? '0 10px 28px rgba(15,23,42,0.06)' : '0 12px 30px rgba(0,0,0,0.22)',
        })}
      >
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', fontWeight: 700, mb: 0.45 }}>
          {formatNarrativeLineText(title, characters)}
        </Typography>
        {bodyLines.map((line) => (
          <Typography key={line} component="div" variant="body2" sx={{ lineHeight: 1.75, wordBreak: 'break-word', mt: 0.35 }}>
            <MarkdownText text={formatNarrativeLineText(line, characters)} />
          </Typography>
        ))}
      </Box>
    </Box>
  );
}

export function NarrativeParagraphContent({ blocks, characters = [], showDeveloperDetails = false }: { blocks: NarrativeBlock[]; characters?: AICharacter[]; showDeveloperDetails?: boolean }) {
  return (
    <Box sx={{ display: 'grid', gap: 1.75 }}>
      {blocks.filter((block) => block.displayMode !== 'bubble').map((block) => {
        return block.displayMode === 'choice_card' ? (
        <NarrativeChoiceCard key={block.id} block={block} showDeveloperDetails={showDeveloperDetails} />
      ) : block.displayMode === 'system_panel' ? (
        showDeveloperDetails ? <NarrativeSystemPanel key={block.id} block={block} characters={characters} /> : null
      ) : (
        <Box key={block.id} sx={{ fontSize: 'inherit', lineHeight: 'inherit', color: 'text.primary', wordBreak: 'break-word', userSelect: 'text', WebkitUserSelect: 'text' }}>
          <MarkdownText text={block.text} />
        </Box>
      );
      })}
    </Box>
  );
}

export function MessageContent({ message, onRetryMedia, onOpenImage, onOpenPrompt, onOpenDiagram, characters, onCharacterMentionClick, compactMediaLayout = false }: {
  message: Message;
  characters?: AICharacter[];
  onCharacterMentionClick?: (character: import('../../services/markdownCharacterMentions').MentionCharacter, anchorEl: HTMLElement) => void;
  onRetryMedia?: (message: Message, attachmentId: string) => void | Promise<void>;
  onOpenImage?: (message: Message, attachment: MessageAttachment, poster?: string, sourceRect?: DOMRect) => void;
  onOpenPrompt?: (attachment: MessageAttachment, event: MouseEvent<HTMLElement>) => void;
  onOpenDiagram?: (message: Message, diagram: { source: string; svg: string; dataUrl: string }) => void;
  compactMediaLayout?: boolean;
}) {
  const showVoiceTranscript = useSettingsStore((state) => state.showVoiceTranscript);
  const attachments = message.metadata?.attachments || [];
  const shouldHideMediaPlaceholderText = shouldHideGeneratedMediaPlaceholderText(message);
  const isAttachmentProcessing = (status: string | undefined) => status === 'queued' || status === 'generating' || status === 'placeholder';
  const getMediaFrameStyle = (attachment: Pick<MessageAttachment, 'kind' | 'width' | 'height' | 'aspectRatio'>) => {
    const knownSize = getAttachmentKnownSize(attachment);
    const ratioValue = parseAttachmentRatio(attachment);
    const ratio = `${ratioValue} / 1`;
    const isSticker = attachment.kind === 'sticker';
    const maxWidth = getAttachmentMaxWidth(ratioValue, attachment.kind);
    const viewportHeight = typeof window === 'undefined' ? 900 : window.innerHeight;
    const maxHeight = Math.min(viewportHeight * 0.56, isSticker ? 240 : 520);
    const width = getAttachmentDisplayWidth({ displaySize: knownSize, ratioValue, maxWidth, maxHeight });
    return {
      width,
      minWidth: 0,
      maxWidth: '100%',
      maxHeight: isSticker ? undefined : chatMediaMaxHeight,
      boxSizing: 'border-box' as const,
      justifySelf: 'start',
      aspectRatio: ratio,
      borderRadius: 1.5,
      border: '1px solid',
      borderColor: 'divider',
      overflow: 'hidden',
      bgcolor: 'action.hover',
      position: 'relative' as const,
    };
  };
  const findAttachmentBySlotId = (slotId: string) => attachments.find((attachment) => attachment.slotId === slotId || attachment.id === slotId);
  const visibleContentParts = shouldHideMediaPlaceholderText ? [] : parseInlineAttachmentPlaceholders(message.content, true);
  const hasInlineAttachments = visibleContentParts.some((part) => part.kind === 'attachment');
  const usedAttachmentIds = new Set<string>();
  const renderAttachment = (attachment: MessageAttachment, captionOverride?: string) => {
    if (attachment.status === 'deleted') return (
      <Box key={attachment.id} role="note" sx={{ px: 1.5, py: 1, borderRadius: 1.5, bgcolor: 'action.hover', color: 'text.secondary', typography: 'body2' }}>
        此文件已删除
      </Box>
    );
    if (attachment.resourceKey && (attachment.kind === 'image' || attachment.kind === 'video')) {
      return <LibraryMedia key={attachment.id} attachment={attachment} />;
    }
    if (attachment.kind === 'image' || attachment.kind === 'sticker') {
      const canRetryAttachment = attachment.status === 'failed' || attachment.status === 'queued' || attachment.status === 'generating' || (attachment.status === 'ready' && !attachment.url);
      if (attachment.status === 'ready' && attachment.url) {
        return (
          <MessageImageAttachment
            key={attachment.id}
            message={message}
            attachment={attachment}
            caption={captionOverride || attachment.caption}
            onOpenImage={onOpenImage}
            onOpenPrompt={onOpenPrompt}
            onRetryMedia={onRetryMedia}
          />
        );
      }
      return (
        <Box key={attachment.id} sx={{ ...getMediaFrameStyle(attachment), display: 'grid', aspectRatio: attachment.status === 'failed' || attachment.pendingImageUpload ? undefined : getMediaFrameStyle(attachment).aspectRatio }}>
          <Box sx={{ display: 'grid', placeItems: 'center', minWidth: 0, minHeight: 112, p: 1.5, boxSizing: 'border-box', textAlign: 'center' }}>
            <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 0.75, minWidth: 0, maxWidth: '85%' }}>
              <Typography variant="caption" color={attachment.status === 'failed' ? 'error' : 'text.secondary'}>
                {getAttachmentStatusLabel(attachment)}
              </Typography>
              {isAttachmentProcessing(attachment.status) ? <LinearProgress /> : null}
              {attachment.status === 'failed' ? (
                <Typography variant="caption" sx={{ color: 'error.main', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                  {getAttachmentStatusDetail(attachment)}
                </Typography>
              ) : null}
              {attachment.pendingImageUpload ? <PendingImage key={attachment.generationJobId} chatId={message.chatId} attachment={attachment} /> : null}
              {canRetryAttachment && onRetryMedia && (!attachment.pendingImageUpload || attachment.status === 'failed') ? (
                <Button size="small" variant="outlined" color={attachment.status === 'failed' ? 'error' : 'primary'} sx={{ minWidth: 0 }} onClick={() => void onRetryMedia?.(message, attachment.id)}>
                  {attachment.pendingImageUpload ? '重试上传' : '重试'}
                </Button>
              ) : null}
              <Typography variant="caption" sx={{ color: 'text.secondary', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                {captionOverride || attachment.caption || attachment.altText}
              </Typography>
            </Box>
          </Box>
        </Box>
      );
    }
    if (attachment.kind === 'audio') {
      const estimatedDurationMs = estimateAudioDurationMs(attachment);
      const loadingWidth = Math.round(Math.min(300, Math.max(142, 118 + (estimatedDurationMs / 1000) * 9)));
      return (
        <MessageAudioAttachment key={JSON.stringify([attachment.id, attachment.generationJobId])} attachment={attachment}
          showTranscript={showVoiceTranscript} characterId={message.type === 'ai' ? message.senderId : undefined}>
          <Box sx={{ width: loadingWidth, minWidth: 0, maxWidth: '100%', overflow: 'hidden', borderRadius: 999, border: '1px solid', borderColor: 'divider', px: 1.25, py: 0.75, bgcolor: 'action.hover' }}>
            <Typography variant="caption" color={attachment.status === 'failed' ? 'error.main' : 'text.secondary'} sx={{ overflowWrap: 'anywhere' }}>
              {attachment.status === 'failed' || attachment.audioPurpose === 'music_generation' ? getAttachmentStatusDetail(attachment) : getAttachmentStatusLabel(attachment)}
            </Typography>
            {attachment.status === 'generating' && attachment.audioPurpose === 'music_generation' && attachment.error ? (
              <Typography variant="caption" color="warning.main" sx={{ overflowWrap: 'anywhere' }}>{attachment.error}。可检查原任务结果。</Typography>
            ) : null}
            {attachment.status !== 'failed' ? <LinearProgress sx={{ mt: 0.5 }} /> : null}
            {(attachment.status === 'failed' || (attachment.audioPurpose === 'music_generation' && attachment.status === 'generating' && Boolean(attachment.mediaTaskId))) && onRetryMedia ? (
              <Button size="small" variant="outlined" color={attachment.status === 'failed' ? 'error' : 'primary'} sx={{ mt: 0.6 }} onClick={() => void onRetryMedia?.(message, attachment.id)}>
                {attachment.status === 'failed' ? '重试' : '检查结果'}
              </Button>
            ) : null}
          </Box>
        </MessageAudioAttachment>
      );
    }
    if (attachment.kind === 'video') {
      if (attachment.status === 'ready' && (attachment.url || attachment.videoDescription)) {
        return <MessageVideoAttachment key={attachment.id} message={message} attachment={attachment} onOpenMedia={onOpenImage} onRetry={onRetryMedia ? () => onRetryMedia(message, attachment.id) : undefined} />;
      }
      const processing = isAttachmentProcessing(attachment.status);
      const frameStyle = getMediaFrameStyle(attachment);
      return (
        <Box key={attachment.id} sx={{ ...frameStyle, display: 'grid', aspectRatio: processing ? frameStyle.aspectRatio : undefined }}>
          <Box sx={{ display: 'grid', placeItems: 'center', minHeight: processing ? 96 : 112, p: 1.5, textAlign: 'center' }}>
            <Box sx={{ display: 'grid', gap: 0.75, minWidth: 0, width: '100%', maxWidth: '85%' }}>
              <Typography variant="caption" color={attachment.status === 'failed' ? 'error' : 'text.secondary'}>
                {getAttachmentStatusDetail(attachment)}
              </Typography>
              {attachment.status === 'generating' && attachment.error ? (
                <Typography variant="caption" color="warning.main" sx={{ overflowWrap: 'anywhere' }}>{attachment.error}。可检查原任务结果。</Typography>
              ) : null}
              {processing ? <LinearProgress /> : null}
              {(attachment.status === 'failed' || (attachment.status === 'generating' && Boolean(attachment.mediaTaskId))) && onRetryMedia ? (
                <Button size="small" variant="outlined" color={attachment.status === 'failed' ? 'error' : 'primary'} onClick={() => void onRetryMedia?.(message, attachment.id)}>
                  {attachment.status === 'failed' ? '重试' : '检查结果'}
                </Button>
              ) : null}
            </Box>
          </Box>
        </Box>
      );
    }
    if (attachment.kind === 'file') {
      return (
        <Box key={attachment.id} sx={{ display: 'flex', alignItems: 'center', gap: 1, p: 1, border: '1px solid', borderColor: 'divider', borderRadius: 1.5, minWidth: 0, maxWidth: 'min(360px, 100%)', width: 'fit-content' }}>
          <Typography variant="body2" sx={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{attachment.fileName || attachment.altText}</Typography>
          <FileDownload attachment={attachment} />
        </Box>
      );
    }
    return null;
  };
  // An auto grid track keeps media's intrinsic width even after the bubble
  // shrinks. Allow the track itself to shrink so maxWidth on attachments applies.
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 0.9, width: compactMediaLayout ? 'fit-content' : 'auto', minWidth: 0, maxWidth: '100%' }}>
      {visibleContentParts.map((part, index) => {
        if (part.kind === 'text') {
          if (!part.text.trim()) return null;
          return (
            <Box key={`text-${index}`} sx={{ typography: 'body2', minWidth: 0, maxWidth: '100%', overflow: 'hidden', overflowWrap: 'anywhere', wordBreak: 'break-word', userSelect: 'text', WebkitUserSelect: 'text', '& table': { width: '100%', borderCollapse: 'collapse' }, '& th, & td': { border: '1px solid', borderColor: 'divider', px: 0.75, py: 0.4 } }}>
              <ReplySource.Provider value={message.type === 'ai' && !message.isStreaming ? { actor: message.senderId, block: message.id + ':' + index } : null}>
                <MarkdownText
                  text={part.text}
                  mentionCharacters={characters}
                  mentions={message.metadata?.mentions?.filter((mention) => {
                    const offset = part.sourceStart ?? 0;
                    return mention.start >= offset && mention.end <= offset + part.text.length;
                  }).map((mention) => {
                    const offset = part.sourceStart ?? 0;
                    return { ...mention, start: mention.start - offset, end: mention.end - offset };
                  })}
                  onCharacterMentionClick={onCharacterMentionClick}
                  paragraphBreaks={message.type === 'ai'}
                  forceRich={message.metadata?.format === 'markdown'}
                  deferDiagrams={Boolean(message.isStreaming)}
                  onOpenDiagram={onOpenDiagram ? (diagram) => onOpenDiagram(message, diagram) : undefined}
                />
              </ReplySource.Provider>
            </Box>
          );
        }
        const attachment = findAttachmentBySlotId(part.slotId);
        if (!attachment) {
          return (
            <Box key={`missing-attachment-${part.slotId}-${index}`} sx={{ minWidth: 0, maxWidth: '100%', overflowWrap: 'anywhere', borderRadius: 1.5, border: '1px dashed', borderColor: 'divider', px: 1.25, py: 1, color: 'text.secondary' }}>
              <Typography variant="caption">{part.altText || '图片'}的生成任务数据缺失</Typography>
            </Box>
          );
        }
        usedAttachmentIds.add(attachment.id);
        return renderAttachment(attachment, part.altText || attachment.caption);
      })}
      {attachments
        .filter((attachment) => !hasInlineAttachments || !usedAttachmentIds.has(attachment.id))
        .map((attachment) => renderAttachment(attachment))}
    </Box>
  );
}
