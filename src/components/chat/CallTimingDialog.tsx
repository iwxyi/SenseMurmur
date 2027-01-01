import { useSyncExternalStore } from 'react';
import { Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, Typography } from '@mui/material';
import { callTimings, subscribeTiming, timingSummary, timingVersion } from '../../services/callTiming';

export function CallTimingDialog({ call, trace, onClose }: { call?: string; trace?: string; onClose: () => void }) {
  useSyncExternalStore(subscribeTiming, timingVersion, timingVersion);
  const turns = callTimings(call, trace);
  return <Dialog open fullWidth maxWidth="sm" onClose={onClose} aria-labelledby="call-timing-title">
    <DialogTitle id="call-timing-title">通话耗时</DialogTitle>
    <DialogContent dividers sx={{ userSelect: 'text', fontVariantNumeric: 'tabular-nums' }}>
      <Typography variant="body2" color="text.secondary">
        从停声或文字提交开始计时。语音取浏览器排入播放的时刻，视频取返回音轨首次检测到声音的时刻。各阶段可重叠，请勿相加。仅在本页保留最近 100 轮。
      </Typography>
      {!turns.length && <Typography sx={{ mt: 2 }}>暂无本次调试的通话数据</Typography>}
      {turns.map(turn => {
        const { total, rows } = timingSummary(turn);
        return <Box key={turn.key} component="details" open={turn === turns[0]} sx={{ mt: 2 }}>
          <Box component="summary" sx={{ cursor: 'pointer', fontWeight: 600 }}>
            第 {turn.number} 轮 · {turn.mode === 'voice' ? '语音' : '视频'} · {turn.source} · {turn.status}
            {total !== undefined && <Typography component="span" color="primary" sx={{ ml: 1, whiteSpace: 'nowrap' }}>{total} ms</Typography>}
          </Box>
          <Stack spacing={0.5} sx={{ mt: 1 }}>
            {turn.source === '主动发言' && <Typography variant="caption">从台词核对开始计时</Typography>}
            <Typography variant="caption" color="text.secondary">模型请求 {turn.attempts} 次 · 合成准备 {turn.syntheses} 次（展示最后一次）</Typography>
            {rows.map(([label, ms]) => <Stack key={label} direction="row" sx={{ justifyContent: 'space-between', gap: 1 }}>
              <Typography variant="body2">{label}</Typography>
              <Typography variant="body2" noWrap sx={{ flexShrink: 0 }}>{ms} ms</Typography>
            </Stack>)}
          </Stack>
        </Box>;
      })}
    </DialogContent>
    <DialogActions><Button onClick={onClose}>关闭</Button></DialogActions>
  </Dialog>;
}
