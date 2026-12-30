// Measure before animating the panel so nested transforms don't change the endpoints.
export function animateProfileCard(card: HTMLElement, panel: HTMLElement, closing: boolean, duration: number) {
  const from = card.getBoundingClientRect();
  const to = panel.getBoundingClientRect();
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
  // With a portrait the labels travel on the sheet itself.
  const portrait = card.querySelector<HTMLImageElement>('img[data-profile-part="portrait"]');
  const sources = portrait ? [portrait] : card.querySelectorAll<HTMLElement>('[data-profile-part]');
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
      sheetTravel = to.bottom - sheet.getBoundingClientRect().top;
      const image = source.cloneNode() as HTMLImageElement;
      image.setAttribute('aria-hidden', 'true');
      Object.assign(image.style, {
        position: 'absolute', inset: '0 auto auto 0', width: '100%', pointerEvents: 'none',
      });
      panel.prepend(image);
      layers.push(image);
      animations.push(target.animate([{ visibility: 'hidden' }, { visibility: 'hidden' }], timing));
      animations.push(image.animate([
        { height: to.height + 'px', objectPosition: getComputedStyle(source).objectPosition },
        { height: end.height + 'px', objectPosition: getComputedStyle(target).objectPosition },
      ], timing));
      continue;
    }
    const text = part !== 'avatar';
    const initial = getComputedStyle(source);
    const final = getComputedStyle(target);
    const layer = source.cloneNode(true) as HTMLElement;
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
  animations.push(panel.animate([
    { transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})`, opacity: sheetTravel ? 1 : 0 },
    { transform: 'none', opacity: 1 },
  ], timing));
  const cleanup = () => {
    for (const animation of animations) animation.cancel();
    for (const layer of layers) layer.remove();
  };
  if (!closing) animations[animations.length - 1].onfinish = cleanup;
  return cleanup;
}
