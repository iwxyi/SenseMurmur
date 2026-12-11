import type { ComposerSendOrigin } from './outgoingMessageMotion';
import { isShortSendAnimation, type ShortSendAnimationStyle } from '../../types/settings';
import { buildComposerAccents, buildLandingAccent, buildSendTrail, buildShortSendCarrier, shortSendCarrierPath, shortSendComposerFrames, SHORT_SEND_LATEST_TAKEOFF_MS, SHORT_SEND_MOTIONS } from './shortSendMotion';

type Point = { x: number; y: number };

const PEEL_MS = 220;
const FLIGHT_MS = 580;
export const JELLY_LATEST_TAKEOFF_MS = 360;
const SHELL_CONTACT = 0.68;
const OUT = 'cubic-bezier(.2,.67,.23,1)';
const SOFT = 'cubic-bezier(.4,0,.24,1)';
const lastJellySend = new WeakMap<Element, number>();
const activeJellyFlights = new WeakMap<HTMLElement, () => void>();

export interface JellyComposerLaunch {
  takeOffAt: number;
  compact: boolean;
  accents: boolean;
  button: Point;
  variant?: ShortSendAnimationStyle;
  liftOff: (fadeAtSource?: (ink: DOMRect) => boolean) => DOMRect | undefined;
  cancel: () => void;
}

function makeOverlay(layer: HTMLElement, styles: Partial<CSSStyleDeclaration>, tag = 'div') {
  const node = layer.ownerDocument.createElement(tag);
  node.inert = true;
  Object.assign(node.style, { position: 'absolute', pointerEvents: 'none', ...styles });
  layer.append(node);
  return node;
}

export function prepareJellyComposer(composer: HTMLElement, editor: HTMLTextAreaElement | HTMLInputElement, button: HTMLButtonElement, origin: ComposerSendOrigin): JellyComposerLaunch | undefined {
  const { draft } = origin;
  const surface = composer.closest('[data-chat-flight-surface]');
  const layer = surface?.querySelector<HTMLElement>(':scope > [data-chat-flight-layer]');
  const inputFrame = editor.closest<HTMLElement>('[data-chat-composer-input]');
  if (!draft || !layer || !inputFrame || typeof layer.animate !== 'function') return;
  const variant = isShortSendAnimation(origin.animation) ? origin.animation : undefined;
  const preset = variant ? SHORT_SEND_MOTIONS[variant] : undefined;
  if (variant && origin.wasAtTail === false) return;

  const list = surface?.querySelector<HTMLElement>('[data-chat-message-list]');
  const compact = origin.time - (lastJellySend.get(layer) ?? -Infinity) < 850;
  lastJellySend.set(layer, origin.time);
  // On a rapid follow-up, finish the previous visual handoff before the
  // new source leaves the composer.
  activeJellyFlights.get(layer)?.();
  const accents = !compact && navigator.hardwareConcurrency > 4;
  const layerRect = layer.getBoundingClientRect();
  const buttonRect = button.getBoundingClientRect();
  const buttonX = buttonRect.left + buttonRect.width / 2;
  const buttonY = buttonRect.top + buttonRect.height / 2;
  const lead = Math.min(68, Math.max(10, buttonX - draft.left - draft.width)) * (preset?.pull ?? .8);
  const takeOff = preset?.takeOff ?? PEEL_MS;
  const peelDuration = variant ? SHORT_SEND_LATEST_TAKEOFF_MS : JELLY_LATEST_TAKEOFF_MS;
  const effects: Animation[] = [];
  const ornaments: Element[] = [];
  const source = makeOverlay(layer, {
    ...draft.typography,
    top: `${draft.top - layerRect.top}px`,
    left: `${draft.left - layerRect.left}px`,
    whiteSpace: 'pre',
    transformOrigin: 'left top',
  });
  source.dataset.jellyPeel = '';
  // Keep shaping and kerning intact for scripts whose letters join.
  const graphemes = accents && (!variant || variant === 'paper') && /^[\p{Script=Han}\p{Punctuation}\p{Number}\s]+$/u.test(draft.text)
    ? Array.from(draft.text)
    : [];
  if (graphemes.length > 1 && graphemes.length <= 13) {
    graphemes.forEach((grapheme, index) => {
      const letter = source.ownerDocument.createElement('span');
      letter.textContent = grapheme;
      letter.style.display = 'inline-block';
      source.append(letter);
      effects.push(letter.animate([
        { transform: 'translateY(0)' },
        { transform: variant === 'paper' ? 'translate(-2px,-2px) rotate(-8deg)' : 'translateY(-2px)' },
        { transform: 'translateY(0)' },
      ], { delay: 45 + (variant === 'paper' ? graphemes.length - 1 - index : Math.min(index, graphemes.length - 1 - index)) * 12, duration: 102, easing: OUT }));
    });
  } else {
    source.textContent = draft.text;
  }
  // The row may commit after the intended takeoff. Keep a small amount of
  // forward motion available so a late handoff still starts from moving ink.
  effects.push(source.animate(variant ? shortSendComposerFrames(variant, lead) : [
    { transform: 'translate(0, 0) scale(1)', easing: OUT },
    { transform: 'translate(0, -2px) scale(.97, 1.02)', offset: 74 / peelDuration, easing: SOFT },
    { transform: `translate(${lead * .79}px,-29px) scale(.73,1.05)`, opacity: 1, offset: takeOff / peelDuration },
    { transform: `translate(${lead}px,-41px) scale(.69,1.06)`, opacity: 1 },
  ], { id: `${variant ?? 'jelly'}-send-peel`, duration: peelDuration, fill: 'both' }));
  if (variant) {
    for (const { node, animation } of buildComposerAccents(variant, layer, editor.getBoundingClientRect(), buttonRect, layerRect, draft.width, Array.from(draft.text).length, accents)) {
      ornaments.push(node);
      effects.push(animation);
    }
  }

  const owner = String(origin.time);
  editor.dataset.draftInFlight = owner;
  editor.dataset.jellyCaret = owner;
  const restoreEditor = () => {
    if (editor.dataset.draftInFlight === owner) delete editor.dataset.draftInFlight;
    if (editor.dataset.jellyCaret === owner) delete editor.dataset.jellyCaret;
  };
  const highlight = !variant || !compact ? makeOverlay(inputFrame, {
    inset: '0',
    borderRadius: 'inherit',
    background: 'linear-gradient(270deg, transparent, color-mix(in srgb, var(--mui-palette-primary-main) 19%, transparent) 48%, transparent)',
    boxShadow: '0 0 0 1px color-mix(in srgb, var(--mui-palette-primary-main) 14%, transparent)',
  }) : undefined;
  if (highlight) {
    ornaments.push(highlight);
    effects.push(highlight.animate([
      { opacity: 0, clipPath: variant === 'ink' ? 'inset(0 96% 0 0)' : 'inset(0 0 0 96%)' },
      { opacity: 1, offset: 0.32 },
      { opacity: 0, clipPath: variant === 'ink' ? 'inset(0 0 0 96%)' : 'inset(0 96% 0 0)' },
    ], { delay: 75, duration: 125, fill: 'both', easing: 'ease-out' }));
  }
  if (!variant) effects.push(inputFrame.animate([
    { transform: 'scaleX(1)' },
    { transform: 'scaleX(.992)', offset: 0.3 },
    { transform: 'scaleX(1)' },
  ], { duration: 270, easing: OUT }));
  effects.push(button.animate([
    { transform: 'scale(1)' },
    { transform: `translateY(1px) scale(1.045,${preset?.press ?? .92})`, offset: 0.25 },
    { transform: `translateY(0) scale(1.025,${compact && variant ? 1 : 1.04})`, offset: 0.74 },
    { transform: 'scale(1)' },
  ], { id: `${variant ?? 'jelly'}-send-button`, duration: 295, easing: SOFT }));
  const icon = button.querySelector('svg[data-send-icon]');
  if (icon && (!variant || (variant === 'paper' && !compact))) {
    const iconRect = icon.getBoundingClientRect();
    const carrier = makeOverlay(layer, {
      left: `${iconRect.left - layerRect.left}px`,
      top: `${iconRect.top - layerRect.top}px`,
      color: getComputedStyle(button).color,
      display: 'grid',
    });
    carrier.append(icon.cloneNode(true));
    ornaments.push(carrier);
    effects.push(carrier.animate([
      { opacity: 0, transform: 'translate(0,0) rotate(0deg)' },
      { opacity: 0.85, transform: 'translate(7px,-6px) rotate(-15deg)', offset: 0.43 },
      { opacity: 0, transform: 'translate(0,0) rotate(0deg)' },
    ], { delay: 65, duration: 220, fill: 'both', easing: SOFT }));
  }

  const hint = makeOverlay(inputFrame, {
    insetInline: '14px',
    top: '8.5px',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    color: 'var(--mui-palette-text-secondary)',
    transformOrigin: 'left center',
  }, 'span');
  hint.textContent = editor.placeholder;
  ornaments.push(hint);
  effects.push(hint.animate([
    { opacity: 0, transform: `translateY(2px) scale(${variant ? .94 : .9})` },
    { opacity: 1, transform: 'translateY(0) scale(1.014)', offset: 0.78 },
    { opacity: 1, transform: 'translateY(0) scale(1)' },
  ], { delay: 170, duration: 170, fill: 'both', easing: OUT }));

  const caret = editor.ownerDocument.activeElement === editor ? makeOverlay(inputFrame, {
    left: '14px',
    top: '11px',
    width: '1px',
    height: '17px',
    background: 'var(--mui-palette-text-primary)',
  }) : undefined;
  if (caret) {
    ornaments.push(caret);
    effects.push(caret.animate([
      { opacity: 0, transform: 'scaleY(.8)' },
      { opacity: 1, transform: 'scaleY(1.07)', offset: 0.73 },
      { opacity: 1, transform: 'scaleY(1)' },
    ], { delay: 265, duration: 80, fill: 'both', easing: OUT }));
  }
  const removeHint = () => {
    hint.remove();
    caret?.remove();
    restoreEditor();
    editor.removeEventListener('input', removeHint);
  };
  editor.addEventListener('input', removeHint, { once: true });
  const chromeEnd = window.setTimeout(() => {
    removeHint();
    ornaments.forEach((node) => node.remove());
  }, 345);
  let running = true;
  const cancel = () => {
    if (!running) return;
    running = false;
    window.clearTimeout(chromeEnd);
    window.clearTimeout(expiry);
    window.removeEventListener('resize', cancel);
    effects.forEach((effect) => effect.cancel());
    source.remove();
    ornaments.forEach((node) => node.remove());
    removeHint();
  };
  const expiry = window.setTimeout(cancel, 620);
  window.addEventListener('resize', cancel, { once: true });
  return {
    takeOffAt: origin.time + takeOff,
    compact: compact || Boolean(list && list.scrollHeight - list.clientHeight - list.scrollTop > 24),
    accents,
    button: { x: buttonX, y: buttonY },
    variant,
    liftOff(fadeAtSource) {
      if (!running || !source.isConnected) return;
      window.clearTimeout(expiry);
      window.removeEventListener('resize', cancel);
      const rect = source.getBoundingClientRect();
      const sourceStyle = getComputedStyle(source);
      const { a: scaleX, d: scaleY } = new DOMMatrixReadOnly(sourceStyle.transform);
      const ink = new DOMRect(
        rect.left,
        rect.top + ((draft.inkTop ?? draft.top) - draft.top) * scaleY,
        draft.width * scaleX,
        (draft.inkHeight ?? rect.height / scaleY) * scaleY,
      );
      if (fadeAtSource?.(ink)) {
        const fade = source.animate([{ opacity: variant ? sourceStyle.opacity : .7 }, { opacity: 0 }], { duration: 95, fill: 'both' });
        effects.push(fade);
        fade.addEventListener('finish', () => source.remove(), { once: true });
      } else {
        source.style.visibility = 'hidden';
        source.remove();
      }
      return ink;
    },
    cancel,
  };
}

export function animateJellyArrival(bubble: HTMLElement, variant?: ShortSendAnimationStyle) {
  const appearance = bubble.animate([
    { opacity: 0.7, transform: 'scale(.985)' },
    { opacity: 1, transform: 'scale(1)' },
  ], { id: variant ? `${variant}-send-reduced` : 'jelly-send-reduced', duration: variant ? SHORT_SEND_MOTIONS[variant].reduced : 150, easing: 'ease-out' });
  return () => appearance.cancel();
}

function cubic(a: number, b: number, c: number, d: number, t: number) {
  const u = 1 - t;
  return a * u ** 3 + 3 * b * u ** 2 * t + 3 * c * u * t ** 2 + d * t ** 3;
}

export function jellyFlightFrames(from: Point, lift: Point, horizontal?: { min: number; max: number }): Keyframe[] {
  // Bend sideways while approaching the landing. Keep the approach on
  // one side vertically so contact is followed by just one rebound.
  const bend = Math.sign(lift.x - from.x || 1) * 26;
  const insideLayer = (x: number) => horizontal ? Math.max(horizontal.min, Math.min(horizontal.max, x)) : x;
  const liftX = insideLayer(lift.x);
  const bendX = insideLayer(bend);
  const nearY = from.y * 0.13;
  const liftY = Math.max(Math.min(from.y, nearY), Math.min(Math.max(from.y, nearY), lift.y));
  const curve = Array.from({ length: 13 }, (_, index) => {
    const progress = index / 12;
    const t = progress * (0.55 + 0.45 * progress);
    const x = cubic(from.x, liftX, bendX, 0, t);
    const y = cubic(from.y, liftY, nearY, 0, t);
    return {
      transform: `translate(${x}px, ${y}px)`,
      offset: progress * SHELL_CONTACT,
    };
  });
  return [
    ...curve,
    { transform: 'translate(0px, -3px)', offset: 0.85, easing: 'ease-in-out' },
    { transform: 'translate(0px, 0px)' },
  ];
}

interface JellyFlightElements {
  bubble: HTMLElement;
  layer: HTMLElement;
  flight: HTMLElement;
  shell: HTMLElement;
  glyphs: HTMLElement;
  ink: DOMRect;
  source: DOMRect;
  sourceColor: string;
  targetColor: string;
  launch: JellyComposerLaunch;
  local?: boolean;
}

export function animateJellyFlight({ bubble, layer, flight, shell, glyphs, ink, source, sourceColor, targetColor, launch, local = false }: JellyFlightElements) {
  const variant = launch.variant;
  const preset = variant ? SHORT_SEND_MOTIONS[variant] : undefined;
  const layerBounds = layer.getBoundingClientRect();
  const landing = bubble.getBoundingClientRect();
  const edgeGutter = 6 + landing.width * 0.045;
  const frameAt = (x = 0, y = 0) => {
    const horizontal = {
      min: Math.min(0, layerBounds.left + edgeGutter - landing.left - x),
      max: Math.max(0, layerBounds.right - edgeGutter - landing.right - x),
    };
    if (variant) {
      return shortSendCarrierPath(variant, {
        x: launch.button.x - 19 - (landing.left + landing.width / 2) - x,
        y: launch.button.y - 30 - (landing.top + landing.height / 2) - y,
      }, horizontal, local);
    }
    return jellyFlightFrames(
      { x: source.left - ink.left - x, y: source.top - ink.top - y },
      { x: launch.button.x - ink.left - Math.min(92, ink.width * .52) - x, y: launch.button.y - ink.top - 49 - y },
      horizontal,
    );
  };
  const lateBy = Math.max(0, performance.now() - launch.takeOffAt);
  const duration = preset
    ? Math.max(225, preset.duration - preset.takeOff - lateBy - (launch.compact ? 45 : 0))
    : Math.max(420, FLIGHT_MS - lateBy - (launch.compact ? 50 : 0));
  const at = (ms: number) => ms * duration / FLIGHT_MS;
  const shellDelay = variant === 'glow' ? duration * .36 : variant ? duration * .54 : 0;
  const path = flight.animate(frameAt(), { duration, id: `${variant ?? 'jelly'}-send-flight`, fill: 'both' });
  flight.dataset.jellyFlight = '';
  const decorations: HTMLElement[] = [];
  const effects: Animation[] = [];
  const scaleX = source.width / Math.max(ink.width, 1);
  const scaleY = source.height / Math.max(ink.height, 1);
  const edge = `color-mix(in srgb, ${sourceColor} 78%, transparent)`;
  const inkEdge = `-.5px 0 ${edge}, .5px 0 ${edge}, 0 -.5px ${edge}, 0 .5px ${edge}`;
  shell.style.transformOrigin = '50% 100%';
  if (variant) {
    shell.style.opacity = '0';
    glyphs.style.opacity = '0';
  }
  const fill = variant ? 'forwards' : 'both';
  effects.push(shell.animate(preset?.shell ?? [
    { opacity: 0, transform: 'scale(.60)', easing: OUT },
    { opacity: .82, transform: 'scale(1.06,1.025)', offset: 0.21, easing: SOFT },
    { opacity: 1, transform: 'scale(.965,1.075)', offset: 0.42, easing: SOFT },
    { opacity: 1, transform: 'scale(1.08,.90)', offset: SHELL_CONTACT, easing: OUT },
    { opacity: 1, transform: 'scale(.985,1.035)', offset: 0.85, easing: SOFT },
    { opacity: 1, transform: 'scale(1)' },
  ], { id: `${variant ?? 'jelly'}-send-shell`, delay: shellDelay, duration: duration - shellDelay, fill }));

  if (local) {
    effects.push(flight.animate([{ opacity: 0 }, { opacity: 1, offset: .16 }, { opacity: 1 }], { duration, fill: 'both' }));
  }
  if (variant) {
    const carrier = buildShortSendCarrier(variant, flight, duration);
    flight.insertBefore(carrier.node, glyphs);
    decorations.push(carrier.node);
    effects.push(carrier.animation);
    if (variant !== 'glow') {
      const { node, animation } = buildLandingAccent(variant, flight, duration);
      node.style.borderRadius = shell.style.borderRadius;
      flight.insertBefore(node, glyphs);
      decorations.push(node);
      effects.push(animation);
    }
    if (variant !== 'ink' && launch.accents) {
      const trail = buildSendTrail(variant, flight, duration);
      decorations.push(trail.node);
      effects.push(trail.animation);
    }
  }
  if (!variant) {
    const rim = makeOverlay(flight, {
      inset: '0',
      border: '1px solid color-mix(in srgb, white 56%, transparent)',
      borderRadius: shell.style.borderRadius,
      background: 'linear-gradient(150deg, color-mix(in srgb, white 32%, transparent), transparent 53%)',
      boxSizing: 'border-box',
    });
    // The rim stays behind the ink and shares the shell's deformation.
    shell.append(rim);
    effects.push(rim.animate([
      { opacity: 0 },
      { opacity: .85, offset: 0.33 },
      { opacity: 0 },
    ], { duration: at(280), fill: 'both', easing: OUT }));
  }

  const presetInk = preset?.ink.map((frame) => ({ ...frame, color: targetColor }));
  effects.push(glyphs.animate(presetInk ?? [
    { color: sourceColor, transform: `scale(${scaleX},${scaleY})`, textShadow: 'none', easing: OUT },
    { color: sourceColor, textShadow: 'none', offset: 0.12 },
    { color: `color-mix(in srgb, ${sourceColor}, ${targetColor})`, textShadow: inkEdge, offset: 0.23 },
    { color: targetColor, transform: 'translate(-1px,2px) scale(1)', textShadow: 'none', offset: 0.34, easing: SOFT },
    { color: targetColor, transform: 'translate(-1px,1px)', offset: 0.52, easing: SOFT },
    { color: targetColor, transform: 'translate(0px,1.8px)', offset: 0.73, easing: OUT },
    { color: targetColor, transform: 'translate(0px,0px)', offset: 0.92 },
    { color: targetColor, transform: 'translate(0px,0px)' },
  ], { id: `${variant ?? 'jelly'}-send-ink`, delay: shellDelay, duration: duration - shellDelay, fill }));

  const row = variant && launch.compact ? null : bubble.closest<HTMLElement>('[data-selection-key]');
  row?.querySelectorAll<HTMLElement>('[data-send-meta]').forEach((item) => {
    const start = preset ? duration * .86 : at(487);
    effects.push(item.animate([
      { opacity: 0, transform: 'scale(.92)' },
      { opacity: 1, transform: 'scale(1)' },
    ], { delay: start, duration: preset ? duration - start : at(91), fill: 'both', easing: OUT }));
  });

  if (launch.accents && !variant) {
    const dotOffsets = [[12, 9], [22, -2], [17, 18], [-2, 14], [25, 12]];
    dotOffsets.forEach(([x, y], index) => {
      const dot = makeOverlay(layer, {
        left: `${launch.button.x - layerBounds.left}px`,
        top: `${launch.button.y - layerBounds.top - 8}px`,
        width: `${index % 3 + 2}px`,
        height: `${index % 3 + 2}px`,
        borderRadius: '50%',
        background: 'var(--mui-palette-primary-main)',
      });
      dot.dataset.jellyAccent = 'dot';
      decorations.push(dot);
      effects.push(dot.animate([
        { opacity: 0, transform: 'translate(0px,0px) scale(.4)' },
        { opacity: .62, offset: 0.18 },
        { opacity: 0, transform: `translate(${x}px,${y}px) scale(.36)` },
      ], { delay: 42 + index * 11, duration: 216, fill: 'both', easing: OUT }));
    });
    [0, 1].forEach((i) => {
      const trail = makeOverlay(flight, {
        top: `${48 + i * 14}%`,
        right: '1px',
        width: `${17 - i * 5}px`,
        height: '1px',
        borderRadius: '2px',
        background: 'linear-gradient(90deg, var(--mui-palette-primary-main), transparent)',
      });
      trail.dataset.jellyAccent = 'trail';
      decorations.push(trail);
      effects.push(trail.animate([
        { opacity: 0, transform: 'translate(0px,0px) rotate(24deg)' },
        { opacity: .55, offset: 0.31 },
        { opacity: 0, transform: 'translate(21px,14px) rotate(17deg)' },
      ], { delay: 115 + i * 22, duration: 212, fill: 'both', easing: OUT }));
    });
  }

  const start = flight.ownerDocument.timeline?.currentTime;
  if (start != null) {
    for (const animation of [path, ...effects]) {
      if (animation.playState === 'running') animation.startTime = start;
    }
  }
  let interrupt: (() => void) | undefined;
  return {
    path,
    onInterrupt(stop: () => void) {
      interrupt = stop;
      activeJellyFlights.set(layer, stop);
    },
    updateLanding(x: number, y: number) {
      if (!local) (path.effect as KeyframeEffect | null)?.setKeyframes(frameAt(x, y));
    },
    stop() {
      if (activeJellyFlights.get(layer) === interrupt) activeJellyFlights.delete(layer);
      effects.forEach((effect) => effect.cancel());
      decorations.forEach((node) => node.remove());
    },
  };
}
