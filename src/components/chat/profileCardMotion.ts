// Measure before animating the panel so nested transforms don't change the endpoints.
export function animateProfileCard(card: HTMLElement, panel: HTMLElement, duration: number, onClosed?: () => void) {
  const closing = !!onClosed;
  const from = card.getBoundingClientRect();
  const to = panel.getBoundingClientRect();
  const scaleX = from.width / to.width;
  const scaleY = from.height / to.height;
  const timing: KeyframeAnimationOptions = {
    duration, direction: closing ? 'reverse' : 'normal', fill: 'both',
    easing: closing ? 'cubic-bezier(.34,0,.66,.2)' : 'cubic-bezier(.2,.82,.22,1)',
  };
  const animations: Animation[] = [];
  const layers: HTMLElement[] = [];
  const body = panel.querySelector<HTMLElement>('.profile-preview-content');
  const content = body?.getBoundingClientRect() ?? to;
  const sheet = panel.querySelector<HTMLElement>('[data-profile-sheet]');
  let sheetTravel = 0;
  // Photo tiles carry their gradient and labels as a unit, independent of the profile text.
  const photo = card.querySelector<HTMLImageElement>('img[data-profile-part]');
  const caption = card.querySelector<HTMLElement>('[data-profile-caption]');
  const addCaption = (parent: HTMLElement, scale = '') => {
    if (!caption) return;
    const overlay = caption.cloneNode(true) as HTMLElement;
    overlay.setAttribute('aria-hidden', 'true');
    Object.assign(overlay.style, {
      width: from.width + 'px', color: getComputedStyle(caption).color, textAlign: 'left',
      transformOrigin: 'bottom left', pointerEvents: 'none',
    });
    parent.insertBefore(overlay, parent === panel ? body : null);
    layers.push(overlay);
    // Reversing this motion brings the caption up through the clipped bottom edge.
    const hidden = { opacity: 0, transform: `${scale} translateY(100%)` };
    animations.push(overlay.animate([
      { opacity: 1, transform: `${scale} translateY(0)`, easing: 'cubic-bezier(.5,0,.8,.5)' },
      { ...hidden, offset: 0.6 },
      hidden,
    ], { ...timing, easing: 'linear' }));
  };
  const sources = photo ? [photo] : card.querySelectorAll<HTMLElement>('[data-profile-part]');
  for (const source of sources) {
    const part = source.dataset.profilePart;
    const target = panel.querySelector<HTMLElement>(`[data-profile-part="${part}"]`);
    if (!target) continue;
    const start = source instanceof HTMLImageElement ? from : source.getBoundingClientRect();
    const end = target.getBoundingClientRect();
    if (!end.width || !end.height || end.top >= content.bottom || end.bottom <= content.top) continue;
    // Keep the image behind the opaque sheet throughout the transition. Moving
    // the scroll container and footer together preserves the seam between them.
    if (part === 'portrait' && body && sheet && source instanceof HTMLImageElement) {
      sheetTravel = to.bottom - Math.max(content.top, sheet.getBoundingClientRect().top);
      const image = source.cloneNode() as HTMLImageElement;
      image.setAttribute('aria-hidden', 'true');
      Object.assign(image.style, {
        position: 'absolute', inset: '0 auto auto 0', width: '100%', pointerEvents: 'none',
        transformOrigin: 'top left',
      });
      panel.prepend(image);
      layers.push(image);
      animations.push(target.animate([{ visibility: 'hidden' }, { visibility: 'hidden' }], timing));
      const frames = [
        // Match the tile's cover crop before the panel's non-uniform scale is applied.
        { height: from.height / scaleX + 'px', transform: `scaleY(${scaleX / scaleY})`, objectPosition: getComputedStyle(source).objectPosition },
        { height: end.height + 'px', transform: `translateY(${end.top - content.top}px)`, objectPosition: getComputedStyle(target).objectPosition },
      ];
      animations.push(image.animate(frames, timing));
      // A browsed image fades back to the tile's cover during the return flight.
      if (closing && target instanceof HTMLImageElement && target.src !== source.src) {
        const current = image.cloneNode() as HTMLImageElement;
        current.src = target.src;
        image.after(current);
        layers.push(current);
        animations.push(current.animate(frames, timing));
        animations.push(current.animate([{ opacity: 0 }, { opacity: 1, offset: 0.7 }], timing));
      }
      addCaption(panel, `scale(${1 / scaleX}, ${1 / scaleY})`);
      continue;
    }
    const text = part !== 'avatar';
    const initial = getComputedStyle(source);
    const final = getComputedStyle(target);
    const layer = source === photo ? document.createElement('div') : source.cloneNode(true) as HTMLElement;
    if (source === photo) {
      layer.appendChild(photo.cloneNode());
      addCaption(layer);
    }
    layer.setAttribute('aria-hidden', 'true');
    Object.assign(layer.style, {
      position: 'fixed', pointerEvents: 'none', zIndex: text ? '1603' : '1602',
      left: '0', top: '0', margin: '0', visibility: 'visible', overflow: 'hidden',
      fontFamily: initial.fontFamily, textAlign: 'left', transition: 'none',
    });
    document.body.appendChild(layer);
    layers.push(layer);
    const frame = (rect: DOMRect, style: CSSStyleDeclaration, atTarget: boolean) => ({
      transform: `translate(${rect.left}px, ${rect.top}px)`,
      width: rect.width + 'px', height: rect.height + 'px',
      ...(text ? {
        fontSize: style.fontSize, lineHeight: style.lineHeight, fontWeight: style.fontWeight, color: style.color,
      } : {
        borderRadius: atTarget ? (part === 'avatar' ? '50%' : '24px') : '16px',
        objectPosition: atTarget && part === 'avatar' ? 'center' : style.objectPosition,
      }),
    });
    animations.push(layer.animate([frame(start, initial, false), frame(end, final, true)], timing));
    animations.push(layer.animate([{ opacity: 1 }, { opacity: 1, offset: 0.55 }, { opacity: 0 }], timing));
    animations.push(target.animate([{ opacity: 0 }, { opacity: 0, offset: 0.55 }, { opacity: Number(final.opacity) }], timing));
  }
  if (sheetTravel && body) {
    for (const element of [body, body.nextElementSibling]) {
      if (!element) continue;
      animations.push(element.animate([
        { transform: `translateY(${sheetTravel}px)` },
        { transform: 'translateY(0)' },
      ], timing));
    }
  }
  const cardEdge = sheetTravel ? {
    borderRadius: `${16 / scaleX}px / ${16 / scaleY}px`, boxShadow: 'none',
  } : {};
  const motion = panel.animate([
    { transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${scaleX}, ${scaleY})`, ...cardEdge, opacity: sheetTravel ? 1 : 0 },
    { transform: 'none', opacity: 1 },
  ], timing);
  panel.setAttribute('data-profile-motion', '');
  const cleanup = () => {
    panel.removeAttribute('data-profile-motion');
    motion.onfinish = null;
    motion.cancel();
    for (const animation of animations) animation.cancel();
    for (const layer of layers) layer.remove();
  };
  motion.onfinish = onClosed ?? cleanup;
  return {
    cleanup,
    reverse(closeDuration: number, finish: () => void) {
      if (motion.playState === 'idle') return false;
      if (motion.playState === 'finished') {
        cleanup();
        return false;
      }
      // Keep the current frame and all its layers when closing mid-flight.
      motion.onfinish = finish;
      for (const animation of [motion, ...animations]) {
        animation.updatePlaybackRate(-duration / closeDuration);
      }
      return true;
    },
  };
}
