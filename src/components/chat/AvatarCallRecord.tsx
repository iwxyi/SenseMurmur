import KeyboardArrowDownRounded from '@mui/icons-material/KeyboardArrowDownRounded';
import VideocamOutlined from '@mui/icons-material/VideocamOutlined';
import { Box, Stack, Typography } from '@mui/material';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api } from '../../services/api';
import { logDeveloperDiagnostic } from '../../services/developerDiagnostics';
import type { Message } from '../../types/message';

type Props = {
  elapsedMs: number;
  estimated?: boolean;
  earlier?: { chatId: string; startedAt: number; before: number };
  children: (earlierMessages: Message[]) => ReactNode;
};

export default function AvatarCallRecord({ elapsedMs, estimated, earlier, children }: Props) {
  const [earlierMessages, setEarlierMessages] = useState<Message[]>([]);
  const [status, setStatus] = useState<'idle' | 'loading' | 'loaded' | 'error'>('idle');
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  const loadEarlier = async () => {
    if (!earlier || request.current || status === 'loaded') return;
    const controller = new AbortController();
    request.current = controller;
    setStatus('loading');
    try {
      const limit = 100;
      const history: Message[] = [];
      let before = earlier.before;
      while (before > earlier.startedAt) {
        const page = await api.getMessages(earlier.chatId, { before, limit, signal: controller.signal });
        controller.signal.throwIfAborted();
        const oldest = page[0]?.timestamp;
        if (oldest === undefined || oldest >= before) break;
        history.push(...page.filter((message) => message.timestamp >= earlier.startedAt));
        if (page.length < limit) break;
        before = oldest;
      }
      setEarlierMessages(history);
      setStatus('loaded');
    } catch (error) {
      if (controller.signal.aborted) return;
      logDeveloperDiagnostic('avatar-call:history-load-failed', { errorType: error instanceof Error ? error.name : 'unknown' });
      setStatus('error');
    } finally {
      request.current = null;
    }
  };

  const seconds = Math.max(0, Math.floor(elapsedMs / 1000));
  const duration = [Math.floor(seconds / 60), seconds % 60].map((part) => String(part).padStart(2, '0')).join(':');
  const transcript = children(earlierMessages);
  return (
    <Box component="details" onToggle={(event) => { if (event.currentTarget.open) void loadEarlier(); }}
      sx={{ mx: 'auto', width: 'min(100%, 42rem)', '& > summary::-webkit-details-marker': { display: 'none' },
      '&[open] .call-record-chevron': { transform: 'rotate(180deg)' } }}>
      <Stack component="summary" direction="row" tabIndex={0} sx={{ listStyle: 'none', width: 'fit-content', maxWidth: '100%',
        minHeight: 42, mx: 'auto', px: 1.5, gap: 1, alignItems: 'center', cursor: 'pointer',
        border: '1px solid', borderColor: 'divider', borderRadius: 3, bgcolor: 'background.paper',
        '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: 2 } }}>
        <VideocamOutlined fontSize="small" />
        <Typography variant="body2">视频通话</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ fontVariantNumeric: 'tabular-nums' }}>{estimated ? `约 ${duration}` : duration}</Typography>
        <KeyboardArrowDownRounded className="call-record-chevron" fontSize="small" />
      </Stack>
      <Stack sx={{ gap: 1, pt: 1.25, '& [data-timeline-family="bubble"]': { boxSizing: 'border-box' } }}>
        {status === 'loading' && <Typography variant="body2" align="center" color="text.secondary">正在读取较早的发言…</Typography>}
        {status === 'error' && <Typography variant="body2" align="center" color="text.secondary">较早的发言读取失败，重新展开可重试</Typography>}
        {transcript || ((status === 'loaded' || (status === 'idle' && !earlier))
          && <Typography variant="body2" align="center" color="text.secondary">这通电话没有文字记录</Typography>)}
      </Stack>
    </Box>
  );
}
