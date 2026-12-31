import { Box, Button, CircularProgress, Typography } from '@mui/material';
import { useStore } from 'zustand';
import { useSettingsStore } from '../../stores/useSettingsStore';
import { getUsablePreferredAIProfile } from '../../types/settings';
import type { PendingChatItem, VideoOutbox } from '../../services/chatVideoOutbox';

const labels = { reading: '正在读取', compressing: '正在压缩', waiting: '等待发送', uploading: '正在上传',
  understanding: '正在理解视频', sending: '正在发送', failed: '发送失败' };

export function VideoQueueItem({ item, queue, draft = false }: { item: PendingChatItem; queue: VideoOutbox; draft?: boolean }) {
  const video = item.attachments.find(entry => entry.kind === 'video');
  const preview = video?.url || item.preview;
  const ready = draft && item.phase === 'waiting';
  const progress = item.phase === 'compressing' || item.phase === 'uploading';
  const label = labels[item.phase];
  return <Box sx={{ maxWidth: '100%', minWidth: 0 }}>
    {preview && <Box sx={{ position: 'relative', width: 220, maxWidth: '100%', height: 124,
      borderRadius: 1.5, overflow: 'hidden', bgcolor: 'black', color: 'white' }}>
      <Box component="video" key={preview === item.preview ? 'source' : 'prepared'} src={preview} playsInline
        controls={ready} muted={!ready} preload="metadata" aria-label="视频预览"
        sx={{ width: '100%', height: '100%', objectFit: 'contain', opacity: ready ? 1 : 0.48 }} />
      {!ready && <Box sx={{ position: 'absolute', inset: 0, display: 'grid', placeContent: 'center', justifyItems: 'center', gap: 0.75 }}>
        {item.phase !== 'failed' && item.phase !== 'waiting' &&
          <Box sx={{ position: 'relative', display: 'grid', placeItems: 'center' }}>
            <CircularProgress color="inherit" size={52} thickness={3} aria-label={label}
              variant={progress && item.percent ? 'determinate' : 'indeterminate'} value={item.percent ?? 0} />
            {progress && <Typography variant="caption" sx={{ position: 'absolute' }}>{item.percent ?? 0}%</Typography>}
          </Box>}
        <Typography variant="caption" role="status">{label}</Typography>
      </Box>}
    </Box>}
    {!preview && item.attachments.map(attachment => <Typography key={attachment.id} variant="caption">{attachment.altText || '附件'}</Typography>)}
    {item.content && <Typography variant="body2" dir="auto" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', mt: preview ? 0.75 : 0 }}>{item.content}</Typography>}
    {item.error && <Typography variant="caption" role="alert" color="error">{item.error}</Typography>}
    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 0.5 }}>
      {!preview && !item.error && <Typography variant="caption" color="text.secondary">{label}</Typography>}
      {item.phase === 'failed' && <Button size="small" onClick={() => queue.retry(item,
        getUsablePreferredAIProfile(useSettingsStore.getState().aiProfiles, 'videoUnderstanding') ?? undefined)}>重试</Button>}
      {item.phase !== 'sending' && <Button size="small" color="inherit" onClick={() => queue.remove(item)}>{ready ? '移除视频' : '取消'}</Button>}
    </Box>
  </Box>;
}

export default function ChatVideoQueue({ queue }: { queue: VideoOutbox }) {
  const items = useStore(queue.store, state => state.items);
  return <Box sx={{ px: 2, display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 1 }}>
    {items.map(item => <Box key={item.id} sx={{ maxWidth: '82%', p: 1, borderRadius: 2, bgcolor: 'action.hover' }}>
      <VideoQueueItem item={item} queue={queue} />
    </Box>)}
  </Box>;
}
