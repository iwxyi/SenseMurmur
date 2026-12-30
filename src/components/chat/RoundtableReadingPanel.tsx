import { useState } from 'react';
import { Button, Stack, Typography } from '@mui/material';
import type { GroupChat } from '../../types/chat';
import { useChatStore } from '../../stores/useChatStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useFactArchiveStore } from '../../stores/useFactArchiveStore';
import { useMessageStore } from '../../stores/useMessageStore';
import { currentGroupTexts } from '../../services/factualMemory';
import { authorizeReading, canReadTogether, revokeReading, useReadings } from '../../services/roundtableReading';
import { sanitizeUserFacingText } from '../../services/displayTextSanitizer';
import { getWorkspaceSignal } from '../../services/workspaceLifecycle';
import SurfaceCard from '../common/SurfaceCard';
import SectionHeader from '../common/SectionHeader';

export default function RoundtableReadingPanel({ chat }: { chat: GroupChat }) {
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState(false);
  const local = useAuthStore(state => state.authMode === 'local');
  const grant = useReadings(state => state.get(chat.id));
  const chats = useChatStore(state => state.chats);
  useFactArchiveStore(state => expanded ? state.chats : null);
  useMessageStore(state => expanded ? state.messageWindowsByChatId : null);
  const workspace = getWorkspaceSignal();
  const viewer = chat.memberIds.find(id => id !== 'user');
  if (!local || !viewer) return null;
  const items = expanded && !grant ? chats.filter(source => canReadTogether(source, chat)).flatMap(source =>
    currentGroupTexts(source, viewer).map(work => ({ source, work }))) : [];
  return <SurfaceCard>
    <SectionHeader title="圆桌参考文稿" dense />
    <Stack spacing={1} sx={{ alignItems: 'flex-start', overflowWrap: 'anywhere' }}>
      {grant ? <>
        <Typography variant="body2">《{grant.title}》第 {grant.version.revision} 版</Typography>
        <Typography variant="caption" color="text.secondary">仅当前会话可读。撤销会中止正在生成的讨论，保留已发出的消息。</Typography>
        <Button size="small" variant="outlined" onClick={() => { revokeReading(grant); setExpanded(false); }}>撤销读取</Button>
      </> : <>
        <Button size="small" aria-expanded={expanded} onClick={() => { setExpanded(!expanded); setError(false); }}>
          {expanded ? '收起文稿' : '选择群内共创文稿'}
        </Button>
        {expanded && <>
          <Typography variant="caption" color="text.secondary">
            仅列出全体参会角色都在的普通群。授权后，所选版本会发给本次圆桌使用的模型，刷新后失效。已发出的讨论会保留。
          </Typography>
          {error && <Typography role="alert" color="error" variant="body2">文稿或参会范围已变化，请重新选择。</Typography>}
          {!items.length && <Typography variant="body2">暂无可用文稿</Typography>}
          {items.map(({ source, work }) => <details key={source.id + ':' + work.versions[0].id}>
            <Typography component="summary" variant="body2" sx={{ cursor: 'pointer' }}>
              {sanitizeUserFacingText(source.name)} · 《{work.title}》
            </Typography>
            {work.versions.slice().reverse().map(version => <Stack key={version.id} spacing={0.5} sx={{ py: 1, alignItems: 'flex-start' }}>
              <Typography variant="caption">第 {version.revision} 版</Typography>
              <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>{version.content}</Typography>
              {version.content.length > 2400 ? <Typography variant="caption">超过本次讨论可用的 2400 字</Typography>
                : <Button size="small" variant="outlined" onClick={() => {
                  const ok = authorizeReading(source, chat, work.title, version, workspace);
                  setError(!ok);
                  if (ok) setExpanded(false);
                }}>允许本次圆桌读取第 {version.revision} 版</Button>}
            </Stack>)}
          </details>)}
        </>}
      </>}
    </Stack>
  </SurfaceCard>;
}
