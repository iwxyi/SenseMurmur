// Runs inside the preview iframe after authored scripts have created the drawing.
// Keep the original canvas buffer intact so animations and drawing coordinates survive.
export const mediaPreviewRuntime = String.raw`
let mediaRatio;
const fitMediaPreview = () => {
  const chain = [document.documentElement, document.body];
  let media = document.body;
  while (true) {
    const children = Array.from(media.childNodes).filter(node =>
      node.nodeType === Node.TEXT_NODE ? Boolean(node.textContent.trim())
        : node instanceof Element && !node.matches('style, title, meta, link, script, noscript'));
    if (children.length !== 1 || !(children[0] instanceof Element)) return;
    media = children[0];
    chain.push(media);
    if (media.matches('svg, canvas, img, video')) break;
    if (!media.matches('div, main, section, article, figure, picture, center')) return;
  }

  const update = () => {
    let width, height;
    if (media instanceof SVGSVGElement) {
      const box = media.viewBox.baseVal;
      if (!media.hasAttribute('viewBox')) {
        const dimension = key => Number(media.getAttribute(key)?.match(/^([\d.]+)(?:px)?$/i)?.[1]);
        width = dimension('width');
        height = dimension('height');
        if (!(width > 0 && height > 0)) return;
        media.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
      } else {
        width = box.width;
        height = box.height;
      }
      media.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    } else if (media instanceof HTMLImageElement) {
      width = media.naturalWidth;
      height = media.naturalHeight;
    } else if (media instanceof HTMLVideoElement) {
      width = media.videoWidth;
      height = media.videoHeight;
    } else {
      width = media.width;
      height = media.height;
    }
    const ratio = width / height;
    if (!(ratio > 0 && Number.isFinite(ratio)) || ratio === mediaRatio) return;
    if (!mediaRatio) {
      for (const element of chain) {
        element.style.cssText += ';display:block!important;margin:0!important;padding:0!important;border:0!important;width:100%!important;height:100%!important;min-width:0!important;min-height:0!important;max-width:none!important;max-height:none!important;box-sizing:border-box!important;overflow:hidden!important;object-fit:contain!important';
      }
    }
    mediaRatio = ratio;
    report();
  };
  if (media instanceof HTMLCanvasElement || media instanceof SVGSVGElement) {
    new MutationObserver(update).observe(media, {attributes:true, attributeFilter:['width','height','viewBox']});
  } else {
    media.addEventListener(media instanceof HTMLVideoElement ? 'resize' : 'load', update);
  }
  update();
};
`;

// Iframe keyboard and pointer events cannot bubble to the surrounding dialog.
export const mediaMenuRuntime = String.raw`
let holdTimer, holdStart, consumedHold = false;
const cancelHold = () => { clearTimeout(holdTimer); holdStart = null; };
const drawingAt = target => target instanceof Element && !target.closest('button,a,input,textarea,select,[contenteditable],[data-pneumata-action]') && target.closest('canvas,svg,img');
const showMediaMenu = (drawing, x, y) => {
  exportTarget = drawing;
  const rect = drawing.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const objectIndex = selectedSvgObject?.();
  send('media_menu', {payload: {objectIndex,x,y,u:(x-rect.left)/rect.width,v:(y-rect.top)/rect.height}});
};
window.addEventListener('contextmenu', event => {
  const drawing = drawingAt(event.target);
  if (!drawing || event.defaultPrevented) return;
  event.preventDefault();
  cancelHold();
  if (!consumedHold) showMediaMenu(drawing,event.clientX,event.clientY);
});
window.addEventListener('pointerdown', event => {
  cancelHold();
  consumedHold = false;
  const drawing = drawingAt(event.target);
  if (!drawing || !event.isPrimary || event.pointerType === 'mouse' || event.button !== 0) return;
  holdStart = event;
  holdTimer = setTimeout(() => {
    consumedHold = true;
    showMediaMenu(drawing,event.clientX,event.clientY);
    cancelHold();
  }, 500);
},true);
window.addEventListener('pointermove', event => {
  if (holdStart && Math.hypot(event.clientX-holdStart.clientX,event.clientY-holdStart.clientY)>10) cancelHold();
},true);
for(const name of ['pointerup','pointercancel','scroll','blur']) window.addEventListener(name,cancelHold,true);
window.addEventListener('touchend',event=>{
  if(consumedHold && event.cancelable)event.preventDefault();
},{capture:true,passive:false});
window.addEventListener('click',event=>{
  if(consumedHold){event.preventDefault();event.stopImmediatePropagation();consumedHold=false;}
},true);
`;

// Reply only on the private port supplied by the host for this export.
export const exportDrawingRuntime = String.raw`
let exportTarget;
window.addEventListener('message', event => {
  if (event.source !== parent || event.data?.type !== 'export_drawing' || !event.ports[0]) return;
  const port = event.ports[0];
  const finish = blob => { port.postMessage(blob); port.close(); };
  try {
    const node = exportTarget || document.body.querySelector('canvas, svg');
    if (node instanceof HTMLCanvasElement) {
      node.toBlob(finish, 'image/png');
      return;
    }
    if (!(node instanceof SVGSVGElement)) return finish(null);
    const clone = node.cloneNode(true);
    const box = node.viewBox.baseVal;
    const width = box.width || node.width.baseVal.value;
    const height = box.height || node.height.baseVal.value;
    if (!(width > 0 && height > 0)) return finish(null);
    clone.style.setProperty('width', width+'px', 'important');
    clone.style.setProperty('height', height+'px', 'important');
    clone.setAttribute('width', width);
    clone.setAttribute('height', height);
    const styles = Array.from(document.querySelectorAll('style')).filter(s => !node.contains(s));
    for (const s of styles.reverse()) clone.prepend(s.cloneNode(true));
    finish(new Blob([new XMLSerializer().serializeToString(clone)], {type:'image/svg+xml'}));
  } catch { finish(null); }
});
`;
