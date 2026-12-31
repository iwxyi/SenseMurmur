import { useVideoPreview } from '../../hooks/useVideoPreview';
import { VideoDuration } from './VideoDuration';
import { chatMediaMaxHeight, getAttachmentKnownSize, parseAttachmentRatio, readVideoInfo, useChatMediaWidth } from './chatMediaLayout';
import { Box, Button, CircularProgress, Typography } from '@mui/material';
import { useStore } from 'zustand';
import { useSettingsStore } from '../../stores/useSettingsStore';
import { getUsablePreferredAIProfile } from '../../types/settings';
import type { PendingChatItem, VideoOutbox } from '../../services/chatVideoOutbox';

const labels = { reading: '正在读取', compressing: '正在压缩', waiting: '等待发送', uploading: '正在上传',
  recovering: '正在查询上次结果', understanding: '正在理解视频', sending: '正在发送', failed: '发送失败' };

export function VideoQueueItem({ item, queue, draft = false }: { item: PendingChatItem; queue: VideoOutbox; draft?: boolean }) {
  const video = item.attachments.find(entry => entry.kind === 'video');
  const ready = draft && item.phase === 'waiting';
  const { src, poster, previewRef } = useVideoPreview(video?.url || item.preview, ready);
  const preview = poster || src;
  const progress = item.phase === 'compressing' || item.phase === 'uploading';
  const label = labels[item.phase];
  const size = item.videoInfo ?? (video ? getAttachmentKnownSize(video) : null);
  const ratio = size ? size.width / size.height : parseAttachmentRatio(video ?? { kind: 'video' });
  const width = useChatMediaWidth(size, ratio, 'video');
  const readMetadata = (event: React.SyntheticEvent<HTMLVideoElement>) => {
    const info = readVideoInfo(event.currentTarget);
    if (info) queue.setVideoInfo(item, info);
  };
  const cancel = item.phase !== 'sending' && (
    <Button size="small" color="inherit" variant={preview && !ready ? 'outlined' : 'text'}
      sx={{ minWidth: 0, px: 1.5, py: 0.25, lineHeight: 1.6, borderRadius: 4 }}
      onClick={() => queue.remove(item)}>{ready ? '移除视频' : '取消'}</Button>
  );
  return <Box sx={{ maxWidth: '100%', minWidth: 0 }}>
    {preview && <Box sx={{ position: 'relative', width: draft ? Math.min(width, 220, 160 * ratio) : width,
      maxWidth: '100%', maxHeight: chatMediaMaxHeight, ml: 'auto', mr: draft ? 'auto' : undefined, aspectRatio: String(ratio), containerType: 'size',
      borderRadius: 1.5, overflow: 'hidden', bgcolor: 'black', color: 'white' }}>
      {poster ? <Box component="img" alt="" src={poster}
        sx={{ display: 'block', width: '100%', height: '100%', objectFit: 'contain', opacity: 0.48 }} />
        : <Box component="video" key={ready ? 'interactive' : 'preview'} ref={previewRef} src={previewRef ? undefined : src} playsInline
        onLoadedMetadata={readMetadata} onDurationChange={readMetadata} controls={ready} muted={!ready} preload="metadata" aria-label="视频预览"
        sx={{ display: 'block', width: '100%', height: '100%', objectFit: 'contain', opacity: ready ? 1 : 0.48 }} />}
      {!ready && <Box sx={{ position: 'absolute', inset: 0, display: 'grid', placeContent: 'center', justifyItems: 'center', gap: 0.5,
        '@container (max-height: 112px)': { '& .video-ring': { display: 'none' }, '& .compact-progress': { display: 'inline' } } }}>
        {item.phase !== 'failed' && item.phase !== 'waiting' &&
          <Box className="video-ring" sx={{ position: 'relative', display: 'grid', placeItems: 'center' }}>
            <CircularProgress color="inherit" size={42} thickness={3} aria-label={label}
              variant={progress && item.percent ? 'determinate' : 'indeterminate'} value={item.percent ?? 0} />
            {progress && <Typography variant="caption" sx={{ position: 'absolute' }}>{item.percent ?? 0}%</Typography>}
          </Box>}
        <Typography variant="caption" role="status">{label}
          {progress && <Box component="span" className="compact-progress" sx={{ display: 'none' }}> {item.percent ?? 0}%</Box>}
        </Typography>
        {cancel}
      </Box>}
      {!ready && <VideoDuration durationMs={item.videoInfo?.durationMs ?? video?.durationMs} />}
    </Box>}
    {!preview && item.attachments.map(attachment => <Typography key={attachment.id} variant="caption">{attachment.altText || '附件'}</Typography>)}
    {item.content && <Typography variant="body2" dir="auto" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', mt: preview ? 0.75 : 0 }}>{item.content}</Typography>}
    {item.error && <Typography variant="caption" role="alert" color="error">{item.error}</Typography>}
    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 0.5 }}>
      {!preview && !item.error && <Typography variant="caption" color="text.secondary">{label}</Typography>}
      {item.phase === 'failed' && <Button size="small" onClick={() => {
        if (item.unconfirmed && !window.confirm('请先确认聊天记录里没有这条消息，继续可能重复发送。')) return;
        queue.retry(item, getUsablePreferredAIProfile(useSettingsStore.getState().aiProfiles, 'videoUnderstanding') ?? undefined);
      }}>{item.lookup ? '查询并继续发送' : item.resubmit ? '重新提交' : item.restored ? '继续发送' : '重试'}</Button>}
      {(!preview || ready) && cancel}
    </Box>
  </Box>;
}

export default function ChatVideoQueue({ queue, privateConversation }: { queue: VideoOutbox; privateConversation?: boolean }) {
  const hideIdentity = useSettingsStore(state => privateConversation && state.hidePrivateChatIdentity);
  const items = useStore(queue.store, state => state.items);
  // Match the user bubble's gutters, including the 38px avatar and its gap.
  return <Box sx={{ px: hideIdentity ? { xs: 2, sm: 3 } : 2, pr: hideIdentity ? undefined : theme => `calc(${theme.spacing(3.25)} + 38px)`,
    display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 1 }}>
    {items.map(item => <Box key={item.id} sx={{
      maxWidth: hideIdentity ? { xs: 'calc(100% - 16px)', sm: 'calc(100% - 24px)' } : '100%',
      minWidth: 0, boxSizing: 'border-box', px: 1.4, py: 1, border: '1px solid transparent', borderRadius: '18px', bgcolor: 'action.hover',
    }}>
      <VideoQueueItem item={item} queue={queue} />
    </Box>)}
  </Box>;
}
