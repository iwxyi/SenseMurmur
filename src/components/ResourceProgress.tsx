import { useState } from 'react';
import { Box, Button, CircularProgress, Popover, Stack, Typography } from '@mui/material';
import { analysisSettings, nextPart } from '../services/resourceInsights';
import { analysisKind, controlResource, type LibraryFile } from '../services/resourceFiles';
import { deferReason, taskRank, taskState, todayUsage } from '../services/resourcePolicy';
import { pauseAnalysis, analysisPauseKey } from '../services/resourceAnalysis';

export function ResourceProgress({ owner, files }: { owner: string; files: LibraryFile[] }) {
  const [anchor,setAnchor] = useState<HTMLElement | null>(null);
  const [error,setError] = useState('');
  const [limit,setLimit] = useState(8);
  const settings = analysisSettings(owner);
  const paused = localStorage.getItem(analysisPauseKey(owner)) === '1';
  const jobs = files.flatMap(file => {
    const state = taskState(file,settings);
    return state && state !== 'cancelled' ? [{ file,state }] : [];
  }).sort((a,b) => Number(b.state === 'running') - Number(a.state === 'running') ||
    taskRank(a.file) - taskRank(b.file) || a.file.updatedAt - b.file.updatedAt);
  if (!jobs.length && !paused) return null;
  const usage = todayUsage(owner);
  const running = jobs.some(job => job.state === 'running');
  const title = paused ? '已暂停' : running ? '分析中' : jobs.some(j => j.state === 'queued') ? '等待分析' : '待处理';
  const labels = { paused: '已暂停', running: '正在分析', failed: '分析失败', queued: '排队中', model: '等待可用模型' };
  function waiting(file: LibraryFile) {
    if (file.task?.retryAt) return '等待重试';
    const step = file.documentIndex && !file.task?.refresh && nextPart(file.documentIndex, settings);
    const kind = analysisKind(file);
    const tokens = step ? step.tokens : kind === 'video' ? file.analysisRequestId ? 0 : 1600 : kind === 'image' ? 900 : 600;
    if (settings.daily && usage.reserved + tokens > settings.daily) return '今日额度不足，明日继续';
    return (step || taskRank(file) === 4) && deferReason(settings) || labels.queued;
  }
  function control(file: LibraryFile, command: Parameters<typeof controlResource>[2]) {
    setError('');
    void controlResource(owner,file.key,command).catch(() => setError('未能更改任务状态'));
  }
  return <>
    <Button variant="contained" color="inherit" size="small" onClick={e => setAnchor(e.currentTarget)}
      sx={{ position: 'fixed', left: 20, bottom: 'calc(80px + env(safe-area-inset-bottom))', borderRadius: 6,
        bgcolor: 'background.paper', color: 'text.primary', gap: 1, px: 1.5, minHeight: 40, zIndex: 2 }}>
      {running && !paused && <CircularProgress size={14} />}{title} · {jobs.length} 项
    </Button>
    <Popover open={!!anchor} anchorEl={anchor} onClose={() => { setAnchor(null); setLimit(8); }}
      anchorOrigin={{ vertical:'top', horizontal:'left' }} transformOrigin={{ vertical:'bottom', horizontal:'left' }}>
      <Stack spacing={1} sx={{ p: 1.5, width: 'min(330px, calc(100vw - 32px))', maxHeight: 'min(410px,65dvh)', overflow:'auto' }}>
        <Stack direction="row" sx={{ alignItems:'center', justifyContent:'space-between' }}>
          <Typography variant="subtitle2">分析进度 · 剩余 {jobs.length} 项</Typography>
          <Button size="small" onClick={() => {
            try { pauseAnalysis(owner,!paused); } catch { setError('分析状态更新失败'); }
          }}>{paused ? '全部继续' : '全部暂停'}</Button>
        </Stack>
        <Typography variant="caption" color="text.secondary">今日输出已用及预留 {usage.reserved} / {settings.daily || '不限'} Token
          {usage.total > 0 && ' · 已报告总量 ' + usage.total}
          {Object.entries(usage.charges).map(([unit,n]) => ' · ' + Number(n.toFixed(4)) + unit)}</Typography>
        {error && <Typography color="error">{error}</Typography>}
        {jobs.slice(0,limit).map(({file,state}) => <Box key={file.key} sx={{ borderTop:1, borderColor:'divider', pt:1 }}>
          <Typography variant="body2" noWrap>{file.edits?.title || file.name.split('/').pop()}</Typography>
          <Typography variant="caption" color="text.secondary">
            {state === 'queued' ? waiting(file) : labels[state]}
            {file.documentIndex && ' · 已读 ' + file.documentIndex.parts.length + '/' + file.documentIndex.total}
            {file.task?.problem && ' · ' + file.task.problem}
          </Typography>
          <Stack direction="row">
            {state !== 'running' && <Button size="small" onClick={() => control(file,'now')}>{state === 'failed' ? '重试' : '优先分析'}</Button>}
            <Button size="small" onClick={() => control(file,state === 'paused' ? 'resume' : 'pause')}>{state === 'paused' ? '继续' : '暂停'}</Button>
            <Button size="small" color="inherit" onClick={() => control(file,'cancel')}>取消</Button>
          </Stack>
        </Box>)}
        {limit < jobs.length && <Button onClick={() => setLimit(limit+8)}>显示更多</Button>}
      </Stack>
    </Popover>
  </>;
}
