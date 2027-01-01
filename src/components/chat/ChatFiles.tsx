import { useEffect, useMemo, useState } from 'react';
import { Alert, Box, Button, ButtonBase, Dialog, DialogContent, DialogTitle, LinearProgress, Stack, Typography } from '@mui/material';
import { api } from '../../services/api';
import { mediaOrigin, messageFiles, resourceTabs, resourceType, type FileItem } from '../../services/resourceCatalog';
import { useAuthStore } from '../../stores/useAuthStore';
import { useMessageStore } from '../../stores/useMessageStore';
import type { Message } from '../../types/message';
import ResourcePreview, { ResourceChips } from '../ResourcePreview';
import { downloadResourceFile, libraryOwner } from '../../services/resourceFiles';
import { downloadChatFile } from '../../services/chatFileTransfer';

export default function ChatFiles({ chatId, messages }: { chatId: string; messages?: Message[] }) {
  const cloud = useAuthStore(state => state.authMode === 'cloud');
  const cached = useMessageStore(state => state.messageWindowsByChatId[chatId]?.messages ?? state.messages);
  const [history, setHistory] = useState<Message[]>([]);
  const [tab, setTab] = useState('all');
  const [opened, setOpened] = useState<FileItem>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (!cloud) return;
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setError('');
    void (async () => {
      let cursor: Message | undefined;
      const found: Message[] = [];
      while (!signal.aborted) {
        const page: Message[] = await api.getMessages(chatId, { limit: 500, before: cursor?.timestamp,
          beforeId: cursor?.serverId || cursor?.id, signal });
        found.push(...page.filter(m => m.metadata?.attachments?.length));
        if (page.length < 500 || page[0]?.id === cursor?.id) break;
        cursor = page[0];
      }
      if (!signal.aborted) setHistory(found);
    })().catch(() => { if (!signal.aborted) setError('部分历史文件未能加载'); })
      .finally(() => { if (!signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [chatId, cloud, attempt]);
  const rows = useMemo(() => {
    const unique = new Map([...history, ...cached, ...(messages ?? [])].filter(m => m.chatId === chatId).map(m => [m.serverId || m.id, m]));
    return messageFiles([...unique.values()]).sort((a,b) => b.createdAt - a.createdAt).map(item => ({
      item, type: resourceType(item.name, item.category, item.mimeType), origin: mediaOrigin(item),
    }));
  }, [history, cached, messages, chatId]);
  const tabs = resourceTabs(rows, false);
  const current = tabs.some(([key]) => key === tab) ? tab : 'all';
  async function download(item: FileItem) {
    try {
      if (item.resourceKey) await downloadResourceFile(libraryOwner(), item.resourceKey, item.name);
      else if (item.kind === 'file' && item.checksum) await downloadResourceFile(libraryOwner(), item.checksum, item.name);
      else if (!downloadChatFile(item)) throw new Error('文件不可用');
    } catch { setError('无法下载文件'); setOpened(undefined); }
  }
  return <Stack spacing={1.5}>
    <ResourceChips tabs={tabs} current={current} onChange={setTab} />
    {loading && <LinearProgress />}
    {error && <Alert severity="warning" action={<Button onClick={() => retry(n => n + 1)}>重试</Button>}>{error}</Alert>}
    {!rows.length && !loading && <Typography variant="body2" color="text.secondary">此会话暂无文件</Typography>}
    <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(min(124px,100%),1fr))', gap: 1 }}>
      {rows.filter(row => current === 'all' || current === row.type).map(({ item }) =>
        <ButtonBase key={item.messageId + '/' + item.attachmentId} onClick={() => setOpened(item)}
          sx={{ minWidth: 0, flexDirection: 'column', gap: .5, borderRadius: 2, overflow: 'hidden' }}>
          <Box sx={{ width: '100%', aspectRatio: '1', overflow: 'hidden', bgcolor: 'action.hover', borderRadius: 2, pointerEvents: 'none' }}>
            <ResourcePreview item={item} />
          </Box>
          <Typography noWrap variant="caption" sx={{ width: '100%' }}>{item.name}</Typography>
        </ButtonBase>)}
    </Box>
    <Dialog open={!!opened} onClose={() => setOpened(undefined)} fullWidth maxWidth="md">
      {opened && <><DialogTitle sx={{ overflowWrap: 'anywhere' }}>{opened.name}</DialogTitle>
        <DialogContent><ResourcePreview item={opened} full /><Button onClick={() => void download(opened)}>下载</Button>
          <Button onClick={() => setOpened(undefined)}>关闭</Button></DialogContent></>}
    </Dialog>
  </Stack>;
}
