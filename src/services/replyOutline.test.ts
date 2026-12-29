import { describe, expect, it } from 'vitest';
import { canReparent, outlineFeedback } from './replyOutline';

describe('reply outlines', () => {
  const nodes = [
    { label: '行程', parent: -1 }, { label: '上午', parent: 0 },
    { label: '咖啡', parent: 1 }, { label: '下午', parent: 0 },
  ];
  it('rejects moving under oneself or a descendant', () => {
    expect(canReparent(nodes, 0, 2)).toBe(false);
    expect(canReparent(nodes, 1, 1)).toBe(false);
    expect(canReparent(nodes, 1, 3)).toBe(true);
    expect(canReparent(nodes, 2, -1)).toBe(true);
  });
  it('moves descendants as a branch and preserves sibling order', () => {
    const moved = nodes.map((item, i) => i === 1 ? { ...item, parent: 3 } : item);
    expect(outlineFeedback(moved)).toBe('我调整后的结构\n- 行程\n  - 下午\n    - 上午\n      - 咖啡');
  });
});
