export const shapes = { box: ['[', ']'], round: ['(', ')'], decision: ['{', '}'], circle: ['((', '))'], terminal: ['([', '])'] } as const;
export type Shape = keyof typeof shapes;
export interface FlowNode { id: string; label: string; shape: Shape }
export interface FlowEdge { from: string; to: string; label: string; arrow: '-->' | '---' }
export interface Flow { direction: string; nodes: FlowNode[]; edges: FlowEdge[] }

// Only convert syntax we can round-trip. Other Mermaid features stay in the source editor.
export function parseFlow(source: string): Flow | null {
  const header = /^(?:flowchart|graph)\s+(TB|TD|LR|BT|RL)\s*(?:;|\n|$)/.exec(source.trim());
  if (!header) return null;
  const nodes = new Map<string, FlowNode>();
  const edges: FlowEdge[] = [];
  for (let line of source.trim().slice(header[0].length).split(/[;\n]/).map(s => s.trim()).filter(Boolean)) {
    function readNode() {
      const match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(line);
      if (!match) return null;
      const id = match[0];
      line = line.slice(id.length).trimStart();
      const shape = (['terminal', 'circle', 'box', 'round', 'decision'] as const).find(key => line.startsWith(shapes[key][0]));
      if (shape) {
        const [start, end] = shapes[shape];
        const stop = line.indexOf(end, start.length);
        if (stop < 0) return null;
        const label = line.slice(start.length, stop).replace(/^"([^"]*)"$/, '$1');
        if (!label.trim() || /["[\]{}()<>]/.test(label)) return null;
        nodes.set(id, { id, label, shape });
        line = line.slice(stop + end.length).trimStart();
      } else if (!nodes.has(id)) nodes.set(id, { id, label: id, shape: 'box' });
      return id;
    }
    let from = readNode();
    if (!from) return null;
    while (line) {
      const link = /^(-->|---)\s*(?:\|([^|]*)\|\s*)?/.exec(line);
      if (!link) return null;
      line = line.slice(link[0].length);
      const to = readNode();
      if (!to) return null;
      edges.push({ from, to, label: link[2] || '', arrow: link[1] === '---' ? '---' : '-->' });
      from = to;
    }
  }
  if (!nodes.size || nodes.size > 60 || edges.length > 100) return null;
  return { direction: header[1], nodes: [...nodes.values()], edges };
}

export function flowSource(flow: Flow) {
  const lines = ['flowchart ' + flow.direction];
  for (const node of flow.nodes) {
    const [left, right] = shapes[node.shape];
    lines.push('  ' + node.id + left + '"' + node.label.replaceAll('"', '#quot;') + '"' + right);
  }
  for (const { from, to, label, arrow } of flow.edges) {
    lines.push('  ' + from + ' ' + arrow + (label ? '|' + label.replaceAll('|', '#124;') + '|' : '') + ' ' + to);
  }
  return lines.join('\n');
}

export function dropNode(flow: Flow, id: string): Flow {
  return {
    ...flow,
    nodes: flow.nodes.filter(node => node.id !== id),
    edges: flow.edges.filter(edge => edge.from !== id && edge.to !== id),
  };
}

export function flowFeedback(source: string) {
  const fence = '`'.repeat((source.match(/`+/g) || []).reduce((n, run) => Math.max(n, run.length + 1), 3));
  return '我修改后的流程图\n' + fence + 'mermaid\n' + source + '\n' + fence;
}

export function connectNodes(graph: Flow, from: string, to: string): Flow | null {
  if (from === to || graph.edges.length >= 100 || ![from, to].every(id => graph.nodes.some(n => n.id === id))) return null;
  if (graph.edges.some(edge => edge.from === from && edge.to === to && edge.arrow === '-->' && !edge.label)) return null;
  return { ...graph, edges: [...graph.edges, { from, to, arrow: '-->', label: '' }] };
}
