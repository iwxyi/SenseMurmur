import { ChevronDownIcon as KeyboardArrowDownRounded, VideoIcon as VideocamOutlined, PhoneIcon as CallOutlined } from '../../icons';
import { Box, Stack, Typography } from '@mui/material';
import { useEffect, useState, type ReactNode } from 'react';
import { api } from '../../services/api';
import { logDeveloperDiagnostic } from '../../services/developerDiagnostics';
import type { Message } from '../../types/message';

type Props = {
  elapsedMs: number;
  settlementIds: string[];
  estimated?: boolean;
  mode?: 'voice' | 'video';
  historyRange?: { chatId: string; startedAt: number; before: number };
  children: (history: Message[]) => ReactNode;
};

type CallHistory = {
  key: string;
  status: 'loaded' | 'error';
  messages?: Message[];
};

function VideoCharge({ rooms }: { rooms: string }) {
  const [label, setLabel] = useState('正在查询视频消耗…');
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const pending = new Set(rooms.split(','));
    let total = 0;
    let timer: number | undefined;
    const deadline = Date.now() + 180_000;
    const load = async () => {
      try {
        for (const id of pending) {
          const { chargedPoints } = await api.getAvatarCallSettlement(id, signal);
          if (signal.aborted) return;
          if (chargedPoints == null) continue;
          total += chargedPoints;
          pending.delete(id);
        }
        if (!pending.size) {
          setLabel(`视频消耗 ${Number(total.toFixed(6))} P`);
          return;
        }
        if (Date.now() < deadline) {
          setLabel('视频费用结算中…');
          timer = window.setTimeout(() => void load(), 10_000);
        } else setLabel('视频费用尚未结算，稍后重新展开查看');
      } catch (error) {
        if (signal.aborted) return;
        logDeveloperDiagnostic('avatar-call:settlement-load-failed', { errorType: error instanceof Error ? error.name : 'unknown' });
        setLabel('视频费用读取失败，重新展开可重试');
      }
    };
    void load();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [rooms]);

  return <Typography role="status" variant="body2" align="center" color="text.secondary">{label}</Typography>;
}

export default function AvatarCallRecord({ settlementIds, elapsedMs, estimated, mode, historyRange, children }: Props) {
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState<CallHistory>();
  const { chatId, startedAt, before } = historyRange || {};
  const key = historyRange ? `${chatId}:${startedAt}:${before}` : undefined;
  const current = history?.key === key ? history : undefined;
  const status = current?.status ?? (open && key ? 'loading' : 'idle');
  const loaded = status === 'loaded';

  useEffect(() => {
    if (!open || loaded || !key || !chatId || startedAt === undefined || before === undefined) return;
    const controller = new AbortController();
    const loadHistory = async () => {
      try {
        const limit = 100;
        const messages: Message[] = [];
        let cursor = before;
        let cursorId: string | undefined;
        while (cursor >= startedAt) {
          const page = await api.getMessages(chatId, { before: cursor, beforeId: cursorId, limit, signal: controller.signal });
          controller.signal.throwIfAborted();
          const oldest = page[0];
          if (!oldest || oldest.timestamp > cursor || (oldest.timestamp === cursor && (!cursorId || oldest.id === cursorId))) break;
          messages.push(...page.filter((message) => message.timestamp >= startedAt));
          if (page.length < limit) break;
          cursor = oldest.timestamp;
          cursorId = oldest.id;
        }
        setHistory({ key, status: 'loaded', messages });
      } catch (error) {
        if (controller.signal.aborted) return;
        logDeveloperDiagnostic('avatar-call:history-load-failed', { errorType: error instanceof Error ? error.name : 'unknown' });
        setHistory({ key, status: 'error' });
      }
    };
    void loadHistory();
    return () => controller.abort();
  }, [before, chatId, key, loaded, open, startedAt]);

  const seconds = Math.max(0, Math.floor(elapsedMs / 1000));
  const duration = [Math.floor(seconds / 60), seconds % 60].map((part) => String(part).padStart(2, '0')).join(':');
  const transcript = children(current?.messages ?? []);
  return (
    <Box component="details" onToggle={(event) => {
      const expanded = event.currentTarget.open;
      if (expanded && status === 'error') setHistory(undefined);
      setOpen(expanded);
    }}
      sx={{ mx: 'auto', width: 'min(100%, 42rem)', '& > summary::-webkit-details-marker': { display: 'none' },
      '&[open] .call-record-chevron': { transform: 'rotate(180deg)' } }}>
      <Stack component="summary" direction="row" tabIndex={0} sx={{ listStyle: 'none', width: 'fit-content', maxWidth: '100%',
        minHeight: 42, mx: 'auto', px: 1.5, gap: 1, alignItems: 'center', cursor: 'pointer',
        border: '1px solid', borderColor: 'divider', borderRadius: 3, bgcolor: 'background.paper',
        '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: 2 } }}>
        {mode === 'voice' ? <CallOutlined fontSize="small" /> : <VideocamOutlined fontSize="small" />}
        <Typography variant="body2">{mode === 'voice' ? '语音通话' : '视频通话'}</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ fontVariantNumeric: 'tabular-nums' }}>{estimated ? `约 ${duration}` : duration}</Typography>
        <KeyboardArrowDownRounded className="call-record-chevron" fontSize="small" />
      </Stack>
      <Stack sx={{ gap: 1, pt: 1.25, '& [data-timeline-family="bubble"]': { boxSizing: 'border-box' } }}>
        {open && settlementIds.length > 0 && <VideoCharge key={settlementIds.join(',')} rooms={settlementIds.join(',')} />}
        {status === 'loading' && <Typography variant="body2" align="center" color="text.secondary">正在读取其余发言…</Typography>}
        {status === 'error' && <Typography variant="body2" align="center" color="text.secondary">其余发言读取失败，重新展开可重试</Typography>}
        {transcript || ((status === 'loaded' || (status === 'idle' && !historyRange))
          && <Typography variant="body2" align="center" color="text.secondary">这通电话没有文字记录</Typography>)}
      </Stack>
    </Box>
  );
}
