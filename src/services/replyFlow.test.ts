import { expect, it } from 'vitest';
import { connectNodes, dropNode, flowFeedback, flowSource, parseFlow } from './replyFlow';

it('round trips shapes, direction, branching and chained edges', () => {
  const graph = parseFlow('graph LR;A([开始]) --> B{审批} -->|通过| C((结束));B --- D(修改); D --> A')!;
  expect(graph.nodes.map(node => node.shape)).toEqual(['terminal', 'decision', 'circle', 'round']);
  expect(graph.edges[1].label).toBe('通过');
  expect(parseFlow(flowSource(graph))).toEqual(graph);
  expect(dropNode(graph, 'B').edges).toEqual([graph.edges[3]]);
});

it.each(['subgraph group\nA --> B\nend', 'A[(数据库)]', 'A --> B\nstyle B fill:red', 'A & B --> C', 'A -->'])('keeps unsupported syntax in source mode: %s', body => {
  expect(parseFlow('flowchart TD\n' + body)).toBeNull();
});

it('uses a longer fence when labels contain backticks', () => {
  const code = 'flowchart TD\nA["```"]';
  expect(flowFeedback(code)).toBe('我修改后的流程图\n````mermaid\n' + code + '\n````');
});

it('connects existing nodes once, preserves the previous version and round trips the new arrow', () => {
  const graph = parseFlow('flowchart TD\nA --> B --> C')!;
  const updated = connectNodes(graph, 'A', 'C')!;
  expect(graph.edges).toHaveLength(2);
  expect(updated.edges).toHaveLength(3);
  expect(parseFlow(flowSource(updated))).toEqual(updated);
  expect(connectNodes(updated, 'A', 'C')).toBeNull();
  expect(connectNodes(updated, 'A', 'missing')).toBeNull();
  expect(connectNodes(updated, 'B', 'B')).toBeNull();
});
