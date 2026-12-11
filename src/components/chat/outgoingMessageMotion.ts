import { prefersReducedMotion } from '../../styles/motion';
import { isShortSendAnimation, type SendAnimationStyle } from '../../types/settings';
import { animateJellyArrival, animateJellyFlight, JELLY_LATEST_TAKEOFF_MS, type JellyComposerLaunch } from './jellySendMotion';
import { animateShortSendArrival, needsLocalSendLanding, SHORT_SEND_LATEST_TAKEOFF_MS } from './shortSendMotion';

export const SEND_TAIL_THRESHOLD = 24;

type TextStyle = Pick<CSSStyleDeclaration, 'fontFamily' | 'fontSize' | 'fontWeight' | 'lineHeight' | 'letterSpacing' | 'color'>;

export interface ComposerSendOrigin {
  top: number;
  time: number;
  animation?: SendAnimationStyle;
  wasAtTail?: boolean;
  jelly?: JellyComposerLaunch;
  draft?: {
    text: string;
    left: number;
    top: number;
    inkTop?: number;
    inkHeight?: number;
    width: number;
    wrapWidth: number;
    typography: TextStyle;
  };
}

export interface OutgoingMessageMotion {
  messageKey: string;
  notifyWhileReading?: boolean;
  play: (bubble: HTMLElement) => (() => void) | undefined;
}

function readTextStyle(element: Element): TextStyle {
  const { fontFamily, fontSize, fontWeight, lineHeight, letterSpacing, color } = getComputedStyle(element);
  return { fontFamily, fontSize, fontWeight, lineHeight, letterSpacing, color };
}

export function isMessageTailVisible(list: HTMLElement): boolean {
  if (list.hasAttribute('data-chat-has-newer')) return false;
  if (list.scrollHeight - list.clientHeight - list.scrollTop <= SEND_TAIL_THRESHOLD) return true;
  const tail = list.querySelector('[data-chat-message-tail]');
  if (!tail) return false;
  const listBottom = list.getBoundingClientRect().bottom;
  const dock = list.closest('[data-chat-flight-surface]')?.querySelector('[data-chat-composer-dock]');
  const visibleBottom = dock ? Math.min(listBottom, dock.getBoundingClientRect().top) : listBottom;
  return tail.getBoundingClientRect().top <= visibleBottom + SEND_TAIL_THRESHOLD;
}

export function captureComposerSendOrigin(composer: HTMLElement, editor: HTMLElement, text: string): ComposerSendOrigin | undefined {
  const editorBounds = editor.getBoundingClientRect();
  if (!editorBounds.width) return;
  const list = composer.closest('[data-chat-flight-surface]')?.querySelector<HTMLElement>('[data-chat-message-list]');
  const origin: ComposerSendOrigin = {
    top: composer.getBoundingClientRect().top,
    time: performance.now(),
    wasAtTail: !list || isMessageTailVisible(list),
  };
  const preview = text && text.length <= 120 && !/[\r\n]/.test(text) && !editor.scrollTop
    ? composer.querySelector('[data-composer-draft-text]')
    : null;
  if (!preview) return origin;

  const range = editor.ownerDocument.createRange();
  range.selectNodeContents(preview);
  const rect = range.getBoundingClientRect();
  const typography = readTextStyle(preview);
  if (!rect.width || rect.bottom > editorBounds.bottom + 2 || rect.height > (Number.parseFloat(typography.lineHeight) || editorBounds.height) + 2) return origin;
  origin.draft = {
    text,
    left: rect.left,
    top: editorBounds.top,
    inkTop: rect.top,
    inkHeight: rect.height,
    width: rect.width,
    wrapWidth: editorBounds.width,
    typography,
  };
  return origin;
}

export function createOutgoingMessageMotion(messageKey: string, origin: ComposerSendOrigin, isStillSelected?: () => boolean): OutgoingMessageMotion {
  const variant = isShortSendAnimation(origin.animation) ? origin.animation : undefined;
  const hasComposerFlight = origin.animation === 'jelly' || Boolean(variant);
  const latestTakeOff = variant ? SHORT_SEND_LATEST_TAKEOFF_MS : JELLY_LATEST_TAKEOFF_MS;
  const arrival = (bubble: HTMLElement) => {
    origin.jelly?.cancel();
    return variant && !prefersReducedMotion()
      ? animateShortSendArrival(bubble, variant)
      : animateJellyArrival(bubble, variant);
  };
  const playFlight = (bubble: HTMLElement) => {
    const list = bubble.closest<HTMLElement>('[data-chat-message-list]');
    const surface = bubble.closest('[data-chat-flight-surface]');
    const layer = surface?.querySelector<HTMLElement>(':scope > [data-chat-flight-layer]');
    if (!list || !surface || !layer) return hasComposerFlight ? arrival(bubble) : undefined;

    const bounds = bubble.getBoundingClientRect();
    if (!bounds.height || bounds.bottom <= list.getBoundingClientRect().top || bounds.top >= origin.top + 72) {
      return hasComposerFlight ? arrival(bubble) : undefined;
    }
    const draft = bounds.height <= 52 && bubble.textContent?.trim() === origin.draft?.text
      && !bubble.querySelector('a, code, pre, blockquote, table, li, strong, em')
      ? origin.draft : undefined;
    const paragraph = draft ? bubble.querySelector('p') : null;
    const textNode = paragraph?.firstChild;
    if (!draft || !paragraph || !textNode || textNode.nodeType !== Node.TEXT_NODE
      || paragraph.childNodes.length !== 1 || bubble.querySelector('[id], img, svg, iframe, video, audio, canvas, object, embed')) {
      if (hasComposerFlight) return arrival(bubble);
      // Keep taller rows inside the scrollport instead of flying them over the editor.
      const fade = bubble.animate([{ opacity: 0.65 }, { opacity: 1 }], { duration: 180, easing: 'ease-out' });
      return () => fade.cancel();
    }

    const layerBounds = layer.getBoundingClientRect();
    const style = getComputedStyle(bubble);
    const px = (value?: string) => Number.parseFloat(value ?? '') || 0;
    const padX = px(style.paddingLeft) + px(style.borderLeftWidth);
    const range = bubble.ownerDocument.createRange();
    range.selectNodeContents(textNode);
    const ink = range.getBoundingClientRect();
    const textBounds = paragraph.getBoundingClientRect();
    // Typography itself transitions inherited color as the row mounts.
    // The bubble already has the final color the plain paragraph inherits.
    const textStyle = { ...readTextStyle(paragraph), color: style.color };
    const x = draft.left - ink.left;
    const y = (draft.inkTop ?? draft.top) - ink.top;
    const split = !hasComposerFlight && (Math.abs(y) > 240 || Math.abs(x) > Math.min(820, layerBounds.width * 0.88));
    let local = false;
    const composerLaunch = origin.jelly;
    const source = composerLaunch?.liftOff(variant && composerLaunch ? () => {
      const button = composerLaunch.button;
      local = needsLocalSendLanding(button.x - bounds.left - bounds.width / 2, button.y - bounds.top - bounds.height / 2, layerBounds.width);
      return local;
    } : undefined);
    if (hasComposerFlight && (!source?.width || !ink.width)) return arrival(bubble);
    const duration = split ? 370 : 420;
    const approach = 'cubic-bezier(.24,.72,.26,1)';
    const rebound = split ? 3 : Math.min(7, Math.max(3, Math.round(Math.abs(y) * 0.055)));
    const apex = split ? 0.78 : 0.73;
    const timelineStart = bubble.ownerDocument.timeline?.currentTime;

    // Only the overlay moves. The real row stays in the list's normal layout.
    const track = bubble.ownerDocument.createElement('div');
    const flight = bubble.ownerDocument.createElement('div');
    const shell = bubble.ownerDocument.createElement('div');
    const glyphs = bubble.ownerDocument.createElement('p');
    flight.inert = true;
    Object.assign(track.style, {
      position: 'absolute',
      top: `${bounds.top - layerBounds.top}px`,
      left: `${bounds.left - layerBounds.left}px`,
      width: `${bounds.width}px`,
      height: `${bounds.height}px`,
      pointerEvents: 'none',
    });
    Object.assign(flight.style, { position: 'relative', width: '100%', height: '100%' });
    Object.assign(shell.style, {
      position: 'absolute',
      inset: '0',
      boxSizing: 'border-box',
      transformOrigin: 'left center',
      background: style.background,
      border: style.border,
      borderRadius: style.borderRadius,
      boxShadow: style.boxShadow,
    });
    glyphs.textContent = draft.text;
    Object.assign(glyphs.style, textStyle, {
      position: 'absolute',
      margin: '0',
      left: `${textBounds.left - bounds.left}px`,
      top: `${textBounds.top - bounds.top}px`,
      whiteSpace: 'pre',
      webkitTextFillColor: 'currentColor',
      transformOrigin: `${ink.left - textBounds.left}px ${ink.top - textBounds.top}px`,
    });
    flight.append(shell, glyphs);
    track.append(flight);
    layer.append(track);
    const launchFromDraft = (offsetX = 0, offsetY = 0) => `translate(${x - offsetX}px, ${y - offsetY}px)`;
    const launch = split ? 'translateY(14px)' : launchFromDraft();
    const keyframes: Keyframe[] = [
      { opacity: split ? 0 : 1, transform: launch, easing: approach },
      ...(split ? [{ opacity: 0, transform: launch, offset: 0.23, easing: approach }] : []),
      // The shell and its text share one settle, relative to the real row.
      { opacity: 1, transform: `translateY(${-rebound}px)`, offset: apex, easing: 'cubic-bezier(.36,0,.36,1)' },
      { opacity: 1, transform: 'translateY(0)' },
    ];
    const jellyMotion = source && origin.jelly ? animateJellyFlight({
      bubble, layer, flight, shell, glyphs, ink, source,
      sourceColor: draft.typography.color, targetColor: textStyle.color, launch: origin.jelly, local,
    }) : undefined;
    const animation = jellyMotion?.path ?? flight.animate(keyframes, { id: 'outgoing-message-flight', duration });
    const detailAnimations: Animation[] = [];
    let draftCopy: HTMLElement | undefined;
    const editor = surface.querySelector<HTMLElement>('[data-chat-draft-editor]');
    const restorePlaceholder = () => {
      if (editor?.dataset.draftInFlight === messageKey) delete editor.dataset.draftInFlight;
    };
    if (editor && !jellyMotion) editor.dataset.draftInFlight = messageKey;
    if (split) {
      draftCopy = bubble.ownerDocument.createElement('span');
      draftCopy.inert = true;
      draftCopy.textContent = draft.text;
      Object.assign(draftCopy.style, draft.typography, {
        position: 'absolute',
        top: `${draft.top - layerBounds.top}px`,
        left: `${draft.left - layerBounds.left}px`,
        width: `${draft.wrapWidth}px`,
        whiteSpace: 'pre-wrap',
        overflowWrap: 'break-word',
        transformOrigin: 'top left',
      });
      layer.append(draftCopy);
      detailAnimations.push(draftCopy.animate([
        { opacity: 1, transform: 'translateY(0)' },
        { opacity: 0, transform: 'translateY(-20px)' },
      ], { duration: 170, easing: approach, fill: 'both' }));
    } else if (!jellyMotion) {
      const startWidth = Math.max(0.82, Math.min(1.12, (draft.width + padX * 2) / bounds.width));
      const textScale = px(draft.typography.fontSize) / (px(textStyle.fontSize) || 1);
      const sourceColor = draft.typography.color;
      const targetColor = textStyle.color;
      const colorsChange = sourceColor !== targetColor;
      // Keep the glyph edge readable as the ink and the translucent shell
      // briefly pass through similar tones.
      const edgeColor = `color-mix(in srgb, ${sourceColor} 82%, transparent)`;
      const inkEdge = `-.55px 0 ${edgeColor}, .55px 0 ${edgeColor}, 0 -.55px ${edgeColor}, 0 .55px ${edgeColor}`;
      detailAnimations.push(glyphs.animate([
        { color: sourceColor, transform: `scale(${textScale})`, textShadow: 'none', easing: approach },
        { color: sourceColor, textShadow: 'none', offset: 0.16 },
        ...(colorsChange ? [{
          color: `color-mix(in srgb, ${sourceColor}, ${targetColor})`,
          textShadow: inkEdge,
          offset: 0.28,
        }] : []),
        { color: targetColor, transform: 'scale(1)', textShadow: 'none', offset: 0.4 },
        { color: targetColor, transform: 'scale(1)', textShadow: 'none' },
      ], { id: 'outgoing-message-text', duration, fill: 'both' }));
      detailAnimations.push(shell.animate([
        { opacity: 0, transform: `scale(${startWidth}, .94)`, easing: approach },
        { opacity: 0.72, transform: 'scale(.99, 1.025)', offset: 0.24, easing: 'ease-out' },
        { opacity: 1, transform: 'scale(1)', offset: 0.52 },
        { opacity: 1, transform: 'scale(1)' },
      ], { id: 'outgoing-message-shell', duration, fill: 'both' }));
    }
    if (!jellyMotion && timelineStart != null) {
      for (const part of [animation, ...detailAnimations]) {
        if (part.playState === 'running') part.startTime = timelineStart;
      }
    }
    const originalOpacity = bubble.style.opacity;
    bubble.style.opacity = '0';

    let lastOffsetX = 0;
    let lastOffsetY = 0;
    const syncLanding = () => {
      const current = bubble.getBoundingClientRect();
      const offsetX = current.left - bounds.left;
      const offsetY = current.top - bounds.top;
      if (offsetX === lastOffsetX && offsetY === lastOffsetY) return;
      lastOffsetX = offsetX;
      lastOffsetY = offsetY;
      track.style.transform = `translate(${offsetX}px, ${offsetY}px)`;
      // An automatic tail scroll moves the landing row, while the first
      // frame still belongs to the original position of the composer text.
      const effect = animation.effect as KeyframeEffect | null;
      if (jellyMotion) {
        jellyMotion.updateLanding(offsetX, offsetY);
      } else if (!split && effect?.setKeyframes) {
        keyframes[0] = { ...keyframes[0], transform: launchFromDraft(offsetX, offsetY) };
        effect.setKeyframes(keyframes);
      }
    };
    // A waiting reply can disappear and move the virtual rows without
    // a scroll event. Keep the flight aligned with the new row geometry.
    const virtualRows = jellyMotion ? bubble.closest('[data-selection-key]')?.parentElement : null;
    const landingResize = virtualRows && typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(syncLanding)
      : undefined;
    if (virtualRows) landingResize?.observe(virtualRows);

    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      landingResize?.disconnect();
      list.removeEventListener('scroll', syncLanding);
      window.removeEventListener('resize', stop);
      window.visualViewport?.removeEventListener('resize', stop);
      animation.removeEventListener('finish', stop);
      animation.removeEventListener('cancel', stop);
      animation.cancel();
      jellyMotion?.stop();
      detailAnimations.forEach((detail) => detail.cancel());
      restorePlaceholder();
      draftCopy?.remove();
      track.remove();
      bubble.style.opacity = originalOpacity;
    };
    list.addEventListener('scroll', syncLanding, { passive: true });
    window.addEventListener('resize', stop, { once: true });
    window.visualViewport?.addEventListener('resize', stop, { once: true });
    animation.addEventListener('finish', stop, { once: true });
    animation.addEventListener('cancel', stop, { once: true });
    jellyMotion?.onInterrupt(stop);
    return stop;
  };
  let played = false;
  return {
    messageKey,
    notifyWhileReading: Boolean(variant) && origin.wasAtTail === false,
    play(bubble) {
      if (played) return;
      played = true;
      if (origin.animation === 'off' || typeof bubble.animate !== 'function') return;
      if (isStillSelected?.() === false) {
        origin.jelly?.cancel();
        return;
      }
      if (variant && origin.wasAtTail === false) {
        origin.jelly?.cancel();
        return;
      }
      const reduced = prefersReducedMotion();
      if (hasComposerFlight && (reduced || !origin.jelly || performance.now() - origin.time > latestTakeOff)) {
        return arrival(bubble);
      }
      if (reduced || performance.now() - origin.time > 750) return;
      const launch = origin.jelly;
      if (!launch) return playFlight(bubble);

      const remaining = launch.takeOffAt - performance.now();
      if (remaining <= 0) return playFlight(bubble);
      const opacity = bubble.style.opacity;
      bubble.style.opacity = '0';
      let endFlight: (() => void) | undefined;
      let started = false;
      const timer = window.setTimeout(() => {
        started = true;
        bubble.style.opacity = opacity;
        if (isStillSelected?.() === false) {
          launch.cancel();
          return;
        }
        if (prefersReducedMotion() || performance.now() - origin.time > latestTakeOff) {
          endFlight = arrival(bubble);
        } else {
          endFlight = playFlight(bubble);
        }
      }, remaining);
      return () => {
        window.clearTimeout(timer);
        if (!started) bubble.style.opacity = opacity;
        launch.cancel();
        endFlight?.();
      };
    },
  };
}
