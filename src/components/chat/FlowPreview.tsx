import { Box, Typography } from '@mui/material';
import { useState, type ReactNode } from 'react';
import { connectNodes, type Flow } from '../../services/replyFlow';

type Point = { x: number; y: number };
type Drag = { pointer: number; from: string; start: Point; end: Point };

function nodeAt(root: HTMLElement, x: number, y: number) {
  const node = document.elementFromPoint(x, y)?.closest('g.node');
  if (!node || !root.contains(node)) return;
  return /(?:^|-)flowchart-(\w+)-\d+$/.exec(node.id)?.[1];
}

export default function FlowPreview({ graph, change, children }: {
  graph: Flow | null; change: (next: Flow) => void; children: ReactNode;
}) {
  const [drag, setDrag] = useState<Drag>();
  const [selected, setSelected] = useState('');
  const [notice, setNotice] = useState('');
  const start = graph?.nodes.find(n => n.id === selected);
  return <Box>
    {graph && <Typography variant="caption" component="div" role="status" sx={{ overflowWrap: 'anywhere' }}>
      {start ? '已选「' + start.label + '」，点终点连线，再点起点取消' : notice || '拖动节点到另一节点，或依次点选两端连线'}
    </Typography>}
    <Box sx={{ position: 'relative', userSelect: 'none',
      '& > div > div:has(> svg)': { maxHeight: { xs: '22vh', md: '52vh' } },
      '& svg g.node': graph ? { cursor: 'crosshair', touchAction: 'none' } : {},
      ...(start && { ['& g.node[id*="flowchart-' + start.id + '-"]']: { filter: 'drop-shadow(0 0 4px #1976d2)' } }),
    }}
      onPointerDown={e => {
        if (!graph || !e.isPrimary || e.button !== 0) return;
        const from = nodeAt(e.currentTarget, e.clientX, e.clientY);
        setNotice('');
        if (!from || !graph.nodes.some(n => n.id === from)) { setSelected(''); return; }
        const rect = e.currentTarget.getBoundingClientRect();
        const point = { x: e.clientX - rect.left, y: e.clientY - rect.top };
        e.currentTarget.setPointerCapture(e.pointerId);
        setDrag({ pointer: e.pointerId, from, start: point, end: point });
      }}
      onPointerMove={e => {
        if (drag?.pointer !== e.pointerId) return;
        const rect = e.currentTarget.getBoundingClientRect();
        setDrag({ ...drag, end: { x: e.clientX - rect.left, y: e.clientY - rect.top } });
      }}
      onLostPointerCapture={e => { if (drag?.pointer === e.pointerId) setDrag(undefined); }}
      onPointerUp={e => {
        if (!graph || drag?.pointer !== e.pointerId) return;
        setDrag(undefined);
        const to = nodeAt(e.currentTarget, e.clientX, e.clientY);
        setSelected('');
        if (!to) return;
        if (to === drag.from && !start) { setSelected(to); return; }
        const from = to === drag.from && start ? start.id : drag.from;
        if (from === to) return;
        const next = connectNodes(graph, from, to);
        if (next) change(next);
        else setNotice(graph.edges.length >= 100 ? '连线已达上限' : '这条连线已存在');
      }}>
      {children}
      {drag && <Box component="svg" aria-hidden sx={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none', color: 'primary.main' }}>
        <line x1={drag.start.x} y1={drag.start.y} x2={drag.end.x} y2={drag.end.y} stroke="currentColor" strokeWidth="2" strokeDasharray="5 3" />
        <circle cx={drag.end.x} cy={drag.end.y} r="4" fill="currentColor" />
      </Box>}
    </Box>
  </Box>;
}
