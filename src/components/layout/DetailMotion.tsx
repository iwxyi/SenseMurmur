import { Component, type ReactNode } from 'react';
import { routeMotionKind } from '../../routes/masterDetailRoutes';
import { startDetailHero, visibleHeroes } from './detailHero';
import { motion, prefersReducedMotion } from '../../styles/motion';

type Props = { pathname: string; split: boolean; accountScope: string; children: ReactNode };

function visible(selector: string) {
  return Array.from(document.querySelectorAll<HTMLElement>(selector)).find(node => node.getClientRects().length);
}

function cardFor(path: string) {
  return visible(`[data-pneumata-scroll-region] [data-detail-path="${CSS.escape(path)}"]`);
}

type Snapshot = {
  kind: 'open' | 'return' | 'page';
  card?: DOMRect;
  heroes?: ReturnType<typeof visibleHeroes>;
  started: number;
};

// Read the outgoing card before Activity hides it. On return, measure after
// the child scroll regions have restored their positions in layout effects.
export default class DetailMotion extends Component<Props, object, Snapshot | null> {
  private animation?: Animation;
  private titleAnimation?: Animation;
  private pending?: MutationObserver;
  private stopHero?: () => void;
  private returning?: HTMLElement;
  private returnFrame?: number;

  private stop() {
    if (this.returnFrame !== undefined) cancelAnimationFrame(this.returnFrame);
    this.returnFrame = undefined;
    this.returning?.removeAttribute('data-returning');
    this.returning = undefined;
    this.stopHero?.();
    this.stopHero = undefined;
    this.pending?.disconnect();
    this.pending = undefined;
    this.titleAnimation?.cancel();
    this.titleAnimation = undefined;
    this.animation?.cancel();
    this.animation = undefined;
  }

  getSnapshotBeforeUpdate(previous: Props): Snapshot | null {
    const { pathname, split, accountScope } = this.props;
    if (previous.accountScope !== accountScope || previous.split !== split) return null;
    const kind = routeMotionKind(previous.pathname, pathname, split);
    if (!kind || prefersReducedMotion() || !Element.prototype.animate) return null;
    const started = performance.now();
    if (kind === 'page') return { kind, started };
    if (kind === 'return') {
      const detail = visible(`[data-pneumata-scroll-region="${split ? 'pane-detail' : 'main'}"]`);
      return { kind, started, heroes: visibleHeroes(detail) };
    }
    const card = split ? undefined : cardFor(pathname);
    return { kind, started, card: card?.getBoundingClientRect(), heroes: visibleHeroes(card) };
  }

  componentDidUpdate(previous: Props, _state: object, snapshot: Snapshot | null) {
    if (previous.pathname !== this.props.pathname || previous.split !== this.props.split || previous.accountScope !== this.props.accountScope) {
      this.stop();
    }
    if (!snapshot) return;
    const { split } = this.props;
    if (snapshot.kind === 'return') {
      // Activity has restored scroll now. Let tab updates and content-visibility
      // settle before hit-testing the destination, still before the next paint.
      this.returnFrame = requestAnimationFrame(() => {
        this.returnFrame = undefined;
        if (!prefersReducedMotion()) this.returnToCard(previous.pathname, snapshot);
      });
      return;
    }
    const paneOnly = split && snapshot.kind === 'open';
    const target = visible(`[data-pneumata-scroll-region="${paneOnly ? 'pane-detail' : 'main'}"]`);
    if (!target) return;
    // A lazy route can commit its progress bar first. Start on the content
    // commit so slow imports don't consume the entrance animation.
    const playWhenReady = () => {
      const fallback = target.querySelector('[data-route-fallback]');
      if (fallback && fallback.parentElement) {
        this.pending = new MutationObserver(() => {
          if (target.contains(fallback)) return;
          this.pending?.disconnect();
          this.pending = undefined;
          if (target.isConnected && !prefersReducedMotion()) playWhenReady();
        });
        this.pending.observe(fallback.parentElement, { childList: true });
        return;
      }
      if (snapshot.kind === 'page') {
        // Fixed actions and sticky tabs must keep their viewport coordinates.
        this.animation = target.animate([{ opacity: 0.48 }, { opacity: 1 }], {
          duration: motion.durations.label, easing: motion.standard,
        });
        const title = visible('main [data-route-title]');
        this.titleAnimation = title?.animate([
          { opacity: 0.35, transform: 'translateY(5px)' },
          { opacity: 1, transform: 'translateY(0)' },
        ], { duration: motion.durations.base, easing: motion.softOut });
      } else {
        this.openDetail(target, snapshot);
      }
    };
    playWhenReady();
  }

  private returnToCard(path: string, { heroes }: Snapshot) {
    const card = cardFor(path);
    if (!card) return;
    const region = card.closest<HTMLElement>('[data-pneumata-scroll-region]');
    if (!region) return;
    // A new message may have moved the conversation out of the restored viewport.
    const rect = card.getBoundingClientRect();
    const bounds = region.getBoundingClientRect();
    if (rect.bottom <= bounds.top || rect.top >= bounds.bottom) {
      region.scrollTop += (rect.top + rect.bottom - bounds.top - bounds.bottom) / 2;
    }
    if (heroes?.length) {
      this.stopHero = startDetailHero(heroes, card, {
        duration: motion.durations.navTrack, easing: 'cubic-bezier(.25,.1,.25,1)',
      });
    }
    this.returning = card;
    card.setAttribute('data-returning', '');
    // Keep the landing point fixed during an image flight. Without an image,
    // settle only the selected card, leaving neighbouring rows stationary.
    if (!this.stopHero) {
      this.animation = card.animate([{ scale: '0.996' }, { scale: '1' }], {
        duration: motion.durations.base, easing: motion.softOut,
      });
    }
  }

  private openDetail(target: HTMLElement, { card, heroes, started }: Snapshot) {
    // Don't replay a stale gesture after a slow route or profile load.
    if (heroes?.length && performance.now() - started < motion.durations.slow) {
      const timing = { duration: motion.durations.navTrack, easing: 'cubic-bezier(.25,.1,.25,1)' };
      this.stopHero = startDetailHero(heroes, target, timing);
      if (!this.stopHero) {
        this.animation = target.animate([{ opacity: 0.75 }, { opacity: 1 }], {
          duration: motion.durations.fast, easing: motion.standard,
        });
      }
      return;
    }
    const bounds = target.getBoundingClientRect();
    const left = Math.max(bounds.left, card?.left ?? bounds.left);
    const top = Math.max(bounds.top, card?.top ?? bounds.top);
    const right = Math.min(bounds.right, card?.right ?? bounds.right);
    const bottom = Math.min(bounds.bottom, card?.bottom ?? bounds.bottom);
    const anchored = card && left < right && top < bottom;
    const scale = anchored ? 0.9 : 0.975;
    // Translate by the scale offset to keep the card center stationary.
    // Only transform and opacity change, never the page's visible area.
    const x = anchored ? (left + right - bounds.left - bounds.right) * (1 - scale) / 2 : 0;
    const y = anchored ? (top + bottom - bounds.top - bounds.bottom) * (1 - scale) / 2 : 0;
    this.animation = target.animate([
      { transform: `translate3d(${x}px, ${y}px, 0) scale(${scale})`, opacity: 0.65 },
      { transform: 'translate3d(0, 0, 0) scale(1)', opacity: 1 },
    ], {
      duration: anchored ? motion.durations.slow : motion.durations.base,
      easing: 'cubic-bezier(0.25, 0.1, 0.25, 1)',
    });
  }

  componentWillUnmount() {
    this.stop();
  }

  render() {
    return this.props.children;
  }
}
