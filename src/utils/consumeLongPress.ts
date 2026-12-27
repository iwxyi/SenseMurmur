// A long press can synthesize a click on the newly mounted menu backdrop.
// A new pointer down is always a separate, intentional action.
export function consumeLongPressRelease() {
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  const clear = () => controller.abort();
  // Keep focus on the new menu so Escape still reaches it after release.
  window.addEventListener('mousedown', event => event.preventDefault(), options);
  window.addEventListener('click', event => {
    if (event.detail > 0) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    clear();
  }, options);
  window.addEventListener('touchend', () => window.setTimeout(clear, 500), options);
  window.addEventListener('blur', clear, { signal: controller.signal });
  for (const name of ['touchcancel', 'pointerdown']) window.addEventListener(name, clear, options);
}
