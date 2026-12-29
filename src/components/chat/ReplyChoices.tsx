import { useContext, useState } from 'react';
import { Box, Button, Checkbox, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, Rating, Stack, Typography } from '@mui/material';
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';
import { choiceFeedback } from '../../services/replyPlanning';
import { ReplyContext } from './replyContext';

export default function ReplyChoices({ labels, storageKey }: { labels: string[]; storageKey: string }) {
  const context = useContext(ReplyContext)!;
  const [open, setOpen] = useState(false);
  const [answer, setAnswer] = useState(() => context.cache.choices(storageKey, labels.length));
  const { selected, scores, notice } = answer;
  const [result, setResult] = useState('');
  const feedback = choiceFeedback(labels, selected, scores);

  function update(order: number[], ratings = scores) {
    const saved = context.cache.saveChoices(storageKey, order, ratings);
    setAnswer({ selected: order, scores: ratings, notice: saved ? '' : '选择仅保留到离开会话。' });
    setResult('');
  }

  function move(i: number, delta: number) {
    const next = selected.slice();
    [next[i], next[i + delta]] = [next[i + delta], next[i]];
    update(next);
  }

  return <Box onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
    <Button size="small" onClick={() => { setOpen(true); setResult(''); }}>选择与评分</Button>
    <Dialog open={open} fullWidth maxWidth="sm" onClose={() => setOpen(false)}>
      <DialogTitle>选择与评分</DialogTitle>
      <DialogContent dividers>
        <Typography variant="body2" color="text.secondary">可多选，按勾选顺序排列。评分可单独使用。</Typography>
        {labels.map((label, i) => <Stack key={i} direction="row" sx={{ alignItems: 'center', flexWrap: 'wrap', py: 0.75, borderBottom: 1, borderColor: 'divider' }}>
          <Box component="label" sx={{ display: 'flex', alignItems: 'center', flex: '1 1 11rem', minWidth: 0, cursor: 'pointer' }}>
            <Checkbox size="small" checked={selected.includes(i)} onChange={() =>
              update(selected.includes(i) ? selected.filter(id => id !== i) : [...selected, i])} />
            <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{label}</Typography>
          </Box>
          <Rating value={scores[i]} size="small" sx={{ ml: 'auto', gap: 0.25 }}
            getLabelText={value => '第 ' + (i + 1) + ' 项，' + value + ' 分'}
            emptyLabelText={'清除第 ' + (i + 1) + ' 项评分'}
            onChange={(_, value) => update(selected, scores.map((score, j) => i === j ? value ?? 0 : score))} />
        </Stack>)}
        {selected.length > 1 && <Box sx={{ mt: 1.5 }}>
          <Typography variant="subtitle2">优先顺序</Typography>
          {selected.map((index, i) => <Stack direction="row" key={index} sx={{ alignItems: 'center', gap: 0.5 }}>
            <Typography variant="body2" sx={{ flex: 1, overflowWrap: 'anywhere' }}>{i + 1}. {labels[index]}</Typography>
            <IconButton size="small" disabled={i === 0} aria-label={'上移第 ' + (i + 1) + ' 项'} onClick={() => move(i, -1)}><ArrowUpwardIcon fontSize="small" /></IconButton>
            <IconButton size="small" disabled={i === selected.length - 1} aria-label={'下移第 ' + (i + 1) + ' 项'} onClick={() => move(i, 1)}><ArrowDownwardIcon fontSize="small" /></IconButton>
          </Stack>)}
        </Box>}
        {notice && <Typography variant="caption" role="status">{notice}</Typography>}
        {result && <Typography color="error" role="alert">{result}</Typography>}
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap' }}>
        <Button disabled={!feedback} sx={{ mr: 'auto' }} onClick={() => update([], scores.map(() => 0))}>重置</Button>
        <Button onClick={() => setOpen(false)}>关闭</Button>
        <Button variant="contained" disabled={!feedback} onClick={() => {
          if (!context.composer.current?.addFeedback(feedback)) { setResult('输入框暂不可用，请稍后再试。'); return; }
          setOpen(false);
        }}>加入草稿</Button>
      </DialogActions>
    </Dialog>
  </Box>;
}
