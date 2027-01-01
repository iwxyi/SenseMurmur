import { Component, createRef, type ReactNode } from 'react';
import { motion, prefersReducedMotion } from '../../styles/motion';

interface Props {
  children: ReactNode;
  loading: boolean;
  count: number;
  scope: string;
  order?: string;
}

type Snapshot = Map<HTMLElement, DOMRect> | 'fade' | 'reset' | null;

function visible(rect: DOMRect) {
  return rect.width > 0 && rect.bottom > 0 && rect.top < window.innerHeight;
}

// React 在提交 DOM 变更前提供旧位置。平时的消息、选中态和分页更新无需测量。
export default class ListMotion extends Component<Props, object, Snapshot> {
  private root = createRef<HTMLDivElement>();
  private animations: Animation[] = [];

  getSnapshotBeforeUpdate(prev: Props): Snapshot {
    const { loading, count, scope, order } = this.props;
    if (scope !== prev.scope || loading || !count) return 'reset';
    if (!prev.loading && count >= prev.count && order === prev.order) return null;
    const root = this.root.current;
    if (!root?.animate || prefersReducedMotion() || !root.getClientRects().length) return 'reset';
    // 排序时卡片可能交换位置，统一淡入，避免在中途互相覆盖。
    if (prev.loading || order !== prev.order) return 'fade';
    if (Math.max(count, prev.count) > 64) return 'reset';

    const positions = new Map<HTMLElement, DOMRect>();
    for (const card of root.querySelectorAll<HTMLElement>('[data-detail-path]')) {
      const rect = card.getBoundingClientRect();
      if (visible(rect)) positions.set(card, rect);
    }
    return positions;
  }

  private reset() {
    this.animations.forEach((animation) => animation.cancel());
    this.animations = [];
  }

  componentWillUnmount() {
    this.reset();
  }

  componentDidUpdate(_prev: Props, _state: object, snapshot: Snapshot) {
    if (!snapshot) return;
    this.reset();
    const root = this.root.current;
    if (!root || snapshot === 'reset') return;
    if (snapshot === 'fade') {
      this.animations.push(root.animate([{ opacity: 0.65 }, { opacity: 1 }], {
        duration: motion.durations.fast, easing: motion.standard,
      }));
      return;
    }

    const moves = [];
    for (const [card, before] of snapshot) {
      if (!root.contains(card)) continue;
      const after = card.getBoundingClientRect();
      if (!visible(after)) continue;
      const x = Math.round(before.left - after.left);
      const y = Math.round(before.top - after.top);
      if (!x && !y) continue;
      // 整组跳过跨行或远距离移动，避免已就位的卡片遮住移动中的卡片。
      if ((x && y) || Math.abs(x) > after.width + 24 || Math.abs(y) > Math.max(before.height, after.height) + 24) return;
      moves.push({ card, x, y });
    }
    for (const { card, x, y } of moves) {
      this.animations.push(card.animate([{ translate: `${x}px ${y}px` }, { translate: '0px 0px' }], {
        duration: motion.durations.base, easing: motion.softOut,
      }));
    }
  }

  render() {
    return <div ref={this.root}>{this.props.children}</div>;
  }
}
