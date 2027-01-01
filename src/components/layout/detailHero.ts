type Hero = {
  element: HTMLElement;
  kind: string;
  src: string;
  rect: DOMRect;
  radius: string;
  position: string;
  fit: string;
  aspect: number;
};

// Measure before either page is transformed. A matching URL alone isn't enough:
// a gallery item may be below the fold or behind the sticky toolbar.
export function visibleHeroes(root: HTMLElement | undefined, source = true): Hero[] {
  if (!root) return [];
  const heroes: Hero[] = [];
  for (const element of root.querySelectorAll<HTMLElement>('[data-route-hero]')) {
    const image = element instanceof HTMLImageElement ? element : element.querySelector('img');
    if (!image || (source && !image.naturalWidth) || (image.complete && !image.naturalWidth)) continue;
    const rect = element.getBoundingClientRect();
    if (!rect.width || !rect.height || rect.bottom <= 0 || rect.top >= innerHeight) continue;
    const tile = element.closest('[data-profile-card]') ?? element;
    const visible = [0.1, 0.5, 0.9].every(fraction => {
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height * fraction);
      return hit && tile.contains(hit);
    });
    if (!visible) continue;
    const style = getComputedStyle(image);
    const kind = element.dataset.routeHero;
    if (!kind || style.visibility !== 'visible' || style.opacity === '0') continue;
    const frame = kind === 'avatar'
      ? element.parentElement?.closest('button') ?? element
      : element.closest('.MuiCard-root') ?? element;
    heroes.push({
      element, kind, src: image.currentSrc || image.src, rect,
      radius: getComputedStyle(frame).borderRadius,
      position: style.objectPosition, fit: style.objectFit, aspect: image.naturalWidth / image.naturalHeight,
    });
  }
  return heroes;
}

// A single compositor transform can preserve the crop only for similar frames.
function sameCrop(from: Hero, to: Hero) {
  const start = from.rect.width / from.rect.height;
  const end = to.rect.width / to.rect.height;
  if (Math.abs(start / end - 1) > 0.05) return false;
  return from.fit === to.fit || Math.abs(from.aspect / end - 1) <= 0.05;
}

export function startDetailHero(sources: Hero[], root: HTMLElement, timing: KeyframeAnimationOptions) {
  const destinations = visibleHeroes(root, false);
  for (const kind of ['portrait', 'avatar']) {
    for (const from of sources) {
      if (from.kind !== kind) continue;
      const to = destinations.find(item => item.kind === kind && item.src === from.src);
      if (to && sameCrop(from, to)) return fly(from, to, timing);
    }
  }
}

function fly(from: Hero, to: Hero, timing: KeyframeAnimationOptions) {
  const layer = new Image();
  layer.alt = '';
  layer.src = from.src;
  layer.setAttribute('aria-hidden', 'true');
  Object.assign(layer.style, {
    position: 'fixed', top: '0', left: '0', pointerEvents: 'none', zIndex: '1250',
    width: to.rect.width + 'px', height: to.rect.height + 'px',
    borderRadius: to.radius, objectFit: to.fit, objectPosition: to.position,
    transformOrigin: 'top left',
  });
  // Hide the destination (including its blurred copy) until the moving image
  // is removed in the same frame. Never crossfade two copies in different places.
  const landing = to.element.closest<HTMLElement>('.character-showcase-visual-frame') ?? to.element;
  const previousVisibility = landing.style.visibility;
  landing.style.visibility = 'hidden';
  document.body.append(layer);
  const frame = (rect: DOMRect) => ({
    transform: `translate3d(${rect.left}px,${rect.top}px,0) scale(${rect.width / to.rect.width})`,
  });
  const flight = layer.animate([frame(from.rect), frame(to.rect)], { ...timing, fill: 'both' });
  const stop = () => {
    if (!layer.isConnected) return;
    flight.onfinish = null;
    flight.oncancel = null;
    flight.cancel();
    layer.remove();
    landing.style.visibility = previousVisibility;
    window.removeEventListener('resize', stop);
    document.removeEventListener('scroll', checkPosition, true);
  };
  const checkPosition = () => {
    const rect = to.element.getBoundingClientRect();
    if (Math.abs(rect.top - to.rect.top) > 1 || Math.abs(rect.left - to.rect.left) > 1) stop();
  };
  flight.onfinish = stop;
  flight.oncancel = stop;
  window.addEventListener('resize', stop);
  document.addEventListener('scroll', checkPosition, true);
  return stop;
}
