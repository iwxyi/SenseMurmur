export interface OutlineNode {
  label: string;
  parent: number;
}

export function canReparent(nodes: OutlineNode[], index: number, target: number) {
  for (let at = target, count = 0; at !== -1; at = nodes[at].parent) {
    if (at === index || !nodes[at] || count++ >= nodes.length) return false;
  }
  return true;
}

export function outlineFeedback(nodes: OutlineNode[]) {
  const lines: string[] = [];
  function visit(parent: number, depth: number) {
    nodes.forEach((node, index) => {
      if (node.parent !== parent) return;
      lines.push('  '.repeat(depth) + '- ' + node.label);
      visit(index, depth + 1);
    });
  }
  visit(-1, 0);
  return '我调整后的结构\n' + lines.join('\n');
}
