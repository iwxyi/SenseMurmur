import { useState } from 'react';
import { Button, Stack, Typography } from '@mui/material';
import type { GroupChat } from '../../types/chat';
import { allowsQuietPlans } from '../../services/personalActivity';
import { reportRecoverableError } from '../../services/diagnostics';
import { getWorkspaceSignal } from '../../services/workspaceLifecycle';
import { revokeQuietPlans } from '../../services/revokeQuietPlans';
import SurfaceCard from '../common/SurfaceCard';
import SectionHeader from '../common/SectionHeader';

export default function QuietPlanControl({ chat }: { chat: GroupChat }) {
  const [status, setStatus] = useState<'ready' | 'saving' | 'failed' | 'closed'>('ready');
  const workspace = getWorkspaceSignal();
  if (!allowsQuietPlans(chat)) return status === 'closed'
    ? <Typography role="status" variant="body2">本群已关闭停聊后的个人计划。</Typography> : null;
  const permission = chat.scenarioState?.allowQuietPlans;
  const close = async () => {
    setStatus('saving');
    try {
      const applied = await revokeQuietPlans(chat, workspace);
      if (!workspace.aborted) setStatus(applied ? 'closed' : 'failed');
    } catch (error) {
      if (workspace.aborted) return;
      setStatus('failed');
      reportRecoverableError({ location: 'quiet-plan-control', error, userMessage: '暂时无法关闭个人计划' });
    }
  };
  return <SurfaceCard>
    <SectionHeader title="群聊安静后的个人计划" dense />
    <Stack spacing={1} sx={{ alignItems: 'flex-start' }}>
      <Typography variant="body2">
        {permission === true ? '自然停聊后，一位角色可以私下考虑自己的计划，不会因此发言。'
          : permission === 'follow' ? '自然停聊后，角色可各自考虑一次，可以不发言就给自己留出时间，也可回顾多日投入的活动。有新计划时可自行预约一次私下跟进。跟进时或看到同伴续写自己的文稿时，可以写私人草稿，不会自动发布。全群最多一条邀约和一条自愿回复。跟进会额外调用模型。'
          : permission === 'exchange' ? '自然停聊后，角色可各自考虑一次。全群最多发一条邀约，受邀者可自愿回复一条。'
          : permission === 'each' ? '自然停聊后，有计划或留意过话题的角色可各自考虑一次，全群最多发一条消息。'
            : '自然停聊后，一位角色可以考虑自己的计划，最多发一条消息。'}
      </Typography>
      <Typography variant="caption" color="text.secondary">
        关闭后会取消本群尚未执行的安排。已发出的请求仍可能计费。可在编辑群聊时重新开启。
      </Typography>
      {status === 'failed' && <Typography variant="body2" color="error" role="alert">未能关闭，请重新打开侧栏后再试。</Typography>}
      <Button variant="outlined" size="small" disabled={status === 'saving' || chat.runtimeDetailLoaded === false} onClick={close}>
        {status === 'saving' ? '正在关闭…' : '关闭停聊后的个人计划'}
      </Button>
    </Stack>
  </SurfaceCard>;
}
