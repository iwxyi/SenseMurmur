import { useContext, useEffect, useState } from 'react';
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, MenuItem, Stack, TextField, Typography } from '@mui/material';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlined';
import { dropNode, flowSource, parseFlow, type Flow, type Shape } from '../../services/replyFlow';
import FlowPreview from './FlowPreview';
import MermaidDiagram from '../common/MermaidDiagram';
import { ReplyContext, ReplySource } from './replyContext';

const names: Record<Shape, string> = { box: '矩形', round: '圆角', decision: '判断', circle: '圆形', terminal: '起止' };
const directions = { TD: '从上到下', TB: '从上到下', LR: '从左到右', RL: '从右到左', BT: '从下到上' };

function FlowFields({ graph, change }: { graph: Flow; change: (next: Flow) => void }) {
  const { nodes, edges } = graph;
  function node(index: number, patch: Partial<Flow['nodes'][number]>) {
    change({ ...graph, nodes: nodes.map((item, i) => i === index ? { ...item, ...patch } : item) });
  }
  function edge(index: number, patch: Partial<Flow['edges'][number]>) {
    change({ ...graph, edges: edges.map((item, i) => i === index ? { ...item, ...patch } : item) });
  }
  return <Stack sx={{ gap: 1.5 }}>
    <TextField select label="方向" size="small" value={graph.direction === 'TB' ? 'TD' : graph.direction}
      onChange={event => change({ ...graph, direction: event.target.value })}>
      {Object.entries(directions).filter(([id]) => id !== 'TB').map(([id, title]) => <MenuItem key={id} value={id}>{title}</MenuItem>)}
    </TextField>
    <Typography variant="subtitle2">节点</Typography>
    {nodes.map((item, i) => <Stack key={item.id} direction="row" sx={{ gap: 0.5, alignItems: 'center' }}>
      <TextField label={'节点 ' + (i + 1)} size="small" sx={{ flex: 1, minWidth: 0 }} value={item.label}
        error={!item.label.trim()} onChange={e => node(i, { label: e.target.value })} />
      <TextField select size="small" value={item.shape} slotProps={{ select: { inputProps: { 'aria-label': '节点形状' } } }}
        onChange={e => node(i, { shape: e.target.value as Shape })}>
        {Object.entries(names).map(([id, name]) => <MenuItem key={id} value={id}>{name}</MenuItem>)}
      </TextField>
      <IconButton size="small" aria-label={'删除节点 ' + (i + 1) + ' 和相关连线'} disabled={nodes.length < 2}
        onClick={() => change(dropNode(graph, item.id))}><DeleteOutlineIcon fontSize="small" /></IconButton>
    </Stack>)}
    <Button size="small" disabled={nodes.length >= 60} onClick={() => {
      let n = nodes.length + 1;
      while (nodes.some(item => item.id === 'N' + n)) n++;
      change({ ...graph, nodes: [...nodes, { id: 'N' + n, label: '新节点 ' + n, shape: 'box' }] });
    }}>添加节点</Button>
    <Typography variant="subtitle2">连线</Typography>
    {edges.map((item, i) => <Box key={i} sx={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr) auto', gap: 1 }}>
      {(['from', 'to'] as const).map(end => <TextField key={end} select size="small" label={end === 'from' ? '起点' : '终点'} value={item[end]}
        onChange={e => edge(i, { [end]: e.target.value })}>
        {nodes.map((n,j) => <MenuItem key={n.id} value={n.id} sx={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{j + 1}. {n.label}</MenuItem>)}
      </TextField>)}
      <IconButton size="small" aria-label={'删除连线 ' + (i + 1)} onClick={() => change({ ...graph, edges: edges.filter((_, j) => i !== j) })}><DeleteOutlineIcon fontSize="small" /></IconButton>
      <TextField size="small" label="连线说明" value={item.label} onChange={e => edge(i, { label: e.target.value })} />
      <TextField select size="small" label="类型" value={item.arrow} onChange={e => edge(i, { arrow: e.target.value === '---' ? '---' : '-->' })}>
        <MenuItem value="-->">箭头</MenuItem><MenuItem value="---">直线</MenuItem>
      </TextField>
    </Box>)}
    <Button size="small" disabled={edges.length >= 100} onClick={() => change({ ...graph, edges: [...edges, {
      from: nodes[Math.max(0, nodes.length - 2)].id, to: nodes[nodes.length - 1].id, arrow: '-->', label: '',
    }] })}>添加连线</Button>
  </Stack>;
}

type Version = { code: string; graph: Flow | null };

export function FlowEditor({ source, close, apply }: { source: string; close: () => void; apply: (code: string) => boolean }) {
  const [version, setVersion] = useState<Version>(() => ({ code: source, graph: parseFlow(source) }));
  const [history, setHistory] = useState<Version[]>([]);
  const [preview, setPreview] = useState(source);
  const [valid, setValid] = useState('');
  const [error, setError] = useState('');
  const { code, graph } = version;
  const complete = !!code.trim() && !graph?.nodes.some(node => !node.label.trim());
  useEffect(() => {
    if (!complete || code === preview) return;
    const timer = setTimeout(() => setPreview(code), 400);
    return () => clearTimeout(timer);
  }, [code, complete, preview]);

  function update(next: Version) {
    setHistory(prev => [...prev.slice(-29), version]);
    setVersion(next);
    setError('');
  }
  const changeGraph = (next: Flow) => update({ graph: next, code: flowSource(next) });
  return <Dialog open onClose={close} maxWidth="md" fullWidth>
    <DialogTitle>编辑流程图</DialogTitle>
    <DialogContent dividers sx={{ display: 'flex', flexDirection: { xs: 'column', md: 'row-reverse' }, gap: 1.5, px: { xs: 1.5, sm: 2.5 } }}>
      <Box sx={{ flex: 1, minHeight: { xs: 'min(31vh, 260px)', md: 110 }, overflow: 'auto', minWidth: 0, bgcolor: 'action.hover', borderRadius: 1, p: 1 }}>
        <FlowPreview key={preview} graph={complete && code === valid && code === preview ? graph : null} change={changeGraph}>
          <MermaidDiagram source={preview} onRenderSettled={ok => setValid(ok ? preview : '')} />
        </FlowPreview>
      </Box>
      <Box sx={{ flex: 1.2, overflowY: 'auto', minWidth: 0, minHeight: 150, pr: 0.5 }}>
        <Stack direction="row" sx={{ flexWrap: 'wrap', mb: 1, gap: 0.5 }}>
          <Button size="small" onClick={() => {
            if (graph) setVersion({ code, graph: null });
            else {
              const next = parseFlow(code);
              if (!next) { setError('该语法暂不支持表单编辑，可继续修改 Mermaid 源码。'); return; }
              setVersion({ code, graph: next });
            }
            setError('');
          }}>{graph ? '修改源码' : '编辑节点'}</Button>
          <Button size="small" disabled={!history.length} onClick={() => {
            setVersion(history[history.length - 1]);
            setHistory(history.slice(0, -1));
            setError('');
          }}>撤销</Button>
          <Button size="small" disabled={code === source} onClick={() => update({ code: source, graph: parseFlow(source) })}>重置</Button>
        </Stack>
        {error && <Alert severity="warning">{error}</Alert>}
        {graph ? <FlowFields graph={graph} change={changeGraph} />
          : <TextField fullWidth multiline minRows={6} label="Mermaid 源码" value={code}
            onChange={e => update({ graph: null, code: e.target.value })} />}
      </Box>
    </DialogContent>
    <DialogActions sx={{ flexWrap: 'wrap' }}>
      <Button onClick={close}>取消</Button>
      <Button disabled={!complete || valid !== code || code !== preview} variant="contained" onClick={() => {
        if (apply(code)) close();
        else setError('输入框暂不可用，请稍后再试。');
      }}>加入草稿</Button>
    </DialogActions>
  </Dialog>;
}

export default function ReplyFlow({ source }: { source: string }) {
  const context = useContext(ReplyContext);
  const origin = useContext(ReplySource);
  if (!origin || !context?.enabled('flow', origin.actor) || !/^(?:graph|flowchart)\b/.test(source.trim())) return null;
  return <Box onClick={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}>
    <Button size="small" onClick={() => context.composer.current?.editFlow(source)}>编辑流程图</Button>
  </Box>;
}
