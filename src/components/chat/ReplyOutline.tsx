import { useContext, useState, type ReactNode } from 'react';
import { Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { canReparent, outlineFeedback, type OutlineNode } from '../../services/replyOutline';
import { ReplyContext } from './replyContext';

export default function ReplyOutline({ initial }: { initial: OutlineNode[] }) {
  const context = useContext(ReplyContext)!;
  const [open, setOpen] = useState(false);
  const [nodes, setNodes] = useState(initial);
  const [index, setIndex] = useState(0);
  const [previous, setPrevious] = useState<OutlineNode[]>();
  const [notice, setNotice] = useState('');
  const [vertical, setVertical] = useState(false);
  const node = nodes[index];
  const ready = nodes.every(item => item.label.trim());
  const changed = nodes.some((item, i) => item.label !== initial[i].label || item.parent !== initial[i].parent);
  function update(patch: Partial<OutlineNode>) {
    if ('parent' in patch) setPrevious(nodes);
    setNodes(nodes.map((item, i) => i === index ? { ...item, ...patch } : item));
    setNotice('');
  }
  function branches(parent: number): ReactNode {
    const children = nodes.flatMap((item, i) => item.parent === parent ? [i] : []);
    if (!children.length) return null;
    const line = '1px solid';
    return <Stack direction={vertical ? 'row' : 'column'} sx={{ alignItems: 'flex-start', gap: 1, position: 'relative',
      ...(parent < 0 ? {} : vertical ? { borderTop: line } : { borderLeft: line }), borderColor: 'divider' }}>
      {children.map(i => <Stack key={i} direction={vertical ? 'column' : 'row'} sx={{ alignItems: 'center', alignSelf: 'stretch' }}>
        {parent >= 0 && <Box sx={{ flexShrink: 0, ...(vertical ? { height: 12, borderLeft: line } : { width: 12, borderTop: line }), borderColor: 'divider' }} />}
        <Button size="small" variant={index === i ? 'contained' : 'outlined'} aria-pressed={index === i}
          sx={{ flexShrink: 0, textTransform: 'none', maxWidth: '11rem', overflowWrap: 'anywhere' }}
          onClick={() => setIndex(i)}>{nodes[i].label || '未命名'}</Button>
        {nodes.some(n => n.parent === i) && <Box sx={{ flexShrink: 0, ...(vertical ? { height: 12, borderLeft: line } : { width: 12, borderTop: line }), borderColor: 'divider' }} />}
        {branches(i)}
      </Stack>)}
    </Stack>;
  }
  return <Box onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
    <Button size="small" onClick={() => { setNotice(''); setOpen(true); }}>思维导图</Button>
    <Dialog open={open} onClose={() => setOpen(false)} fullWidth maxWidth="md">
      <DialogTitle>思维导图</DialogTitle>
      <DialogContent dividers>
        <Stack direction="row" sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
          <Typography variant="body2" color="text.secondary" sx={{ mr: 'auto' }}>点选节点后修改名称或上级</Typography>
          <Button size="small" onClick={() => setVertical(!vertical)}>{vertical ? '横向排列' : '纵向排列'}</Button>
        </Stack>
        <Box sx={{ overflow: 'auto', maxHeight: '42dvh', my: 1, bgcolor: 'action.hover', borderRadius: 1 }}>
          <Box sx={{ p: 2, width: 'max-content', mx: 'auto' }}>{branches(-1)}</Box>
        </Box>
        <Stack direction={{ xs: 'column', sm: 'row' }} sx={{ gap: 1.5, pt: 1 }}>
          <TextField fullWidth size="small" label="节点名称" value={node.label} error={!node.label.trim()}
            onFocus={() => setPrevious(nodes)} onChange={event => update({ label: event.target.value })} />
          <TextField fullWidth size="small" select label="上级节点" value={node.parent}
            onChange={event => update({ parent: Number(event.target.value) })}>
            <MenuItem value={-1}>顶层</MenuItem>
            {nodes.map((item, i) => canReparent(nodes, index, i) && <MenuItem key={i} value={i}
              sx={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{item.label || '未命名'}</MenuItem>)}
          </TextField>
        </Stack>
        {!ready && <Typography color="error" variant="caption">请补全空白节点。</Typography>}
        {notice && <Typography role="alert" color="error">{notice}</Typography>}
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap' }}>
        <Button disabled={!previous || previous === nodes} onClick={() => { if (previous) setNodes(previous); setPrevious(undefined); }}>撤销</Button>
        <Button sx={{ mr: 'auto' }} disabled={!changed} onClick={() => { setPrevious(nodes); setNodes(initial); }}>重置</Button>
        <Button onClick={() => setOpen(false)}>关闭</Button>
        <Button variant="contained" disabled={!ready} onClick={() => {
          if (!context.composer.current?.addFeedback(outlineFeedback(nodes))) { setNotice('输入框暂不可用'); return; }
          setOpen(false);
        }}>加入草稿</Button>
      </DialogActions>
    </Dialog>
  </Box>;
}
