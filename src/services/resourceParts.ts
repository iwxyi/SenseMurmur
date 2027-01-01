import type { LibraryFile } from './resourceFiles';
import { formatInsight } from './resourceInsights';

export type Locator = { kind: 'object'; box: [number,number,number,number] } |
  { kind: 'page'; number: number } | { kind: 'clip'; start: number; end: number; frame: number };
export type ResourcePart = { label: string; tags: string[]; locator: Locator };

export function resourceParts(file: Pick<LibraryFile,'insight'|'documentIndex'>) {
  const parts: ResourcePart[] = [];
  for (const { label, tags, box } of file.insight?.objects ?? []) parts.push({ label, tags, locator: { kind: 'object', box } });
  for (const { event, tags, start, end, frame } of file.insight?.timeline ?? []) {
    if (start != null && end != null) parts.push({ label: event, tags: tags ?? [],
      locator: { kind: 'clip', start, end, frame: frame ?? (start + end) / 2 } });
  }
  if (file.documentIndex?.pdf) for (const part of file.documentIndex.parts) {
    parts.push({ label: formatInsight(part), tags: part.tags, locator: { kind: 'page', number: part.number } });
  }
  return parts;
}

function snapshot(source: CanvasImageSource, x: number, y: number, w: number, h: number) {
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 1280 / Math.max(w,h));
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建预览');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.drawImage(source,x,y,w,h,0,0,canvas.width,canvas.height);
  return canvas.toDataURL('image/jpeg', .9);
}

export async function extractPart(blob: Blob, part: Locator, signal: AbortSignal) {
  signal.throwIfAborted();
  if (part.kind === 'page') {
    const { pdfPart } = await import('./replyPdf');
    const { url } = await pdfPart(blob, part.number, true, signal);
    if (!url) throw new Error('无法读取页面');
    return url;
  }
  if (part.kind === 'object') {
    const image = await createImageBitmap(blob);
    try {
      signal.throwIfAborted();
      const [l,t,r,b] = part.box;
      return snapshot(image,l*image.width,t*image.height,(r-l)*image.width,(b-t)*image.height);
    } finally { image.close(); }
  }
  const video = document.createElement('video');
  const url = URL.createObjectURL(blob);
  const request = AbortSignal.any([signal, AbortSignal.timeout(12000)]);
  function wait(event: string) {
    return new Promise<void>((resolve,reject) => {
      const cleanup = new AbortController();
      const options = { signal: cleanup.signal };
      video.addEventListener(event, () => { cleanup.abort(); resolve(); }, options);
      video.addEventListener('error', () => { cleanup.abort(); reject(new Error('视频解码失败')); }, options);
      request.addEventListener('abort', () => { cleanup.abort(); reject(request.reason); }, options);
    });
  }
  try {
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    const loaded = wait('loadeddata');
    video.src = url;
    await loaded;
    request.throwIfAborted();
    if (part.start >= video.duration) throw new Error('片段超出视频长度');
    const time = Math.min(part.frame, Math.max(0, video.duration - .01));
    if (time !== video.currentTime) {
      const ready = wait('seeked');
      video.currentTime = time;
      await ready;
    }
    request.throwIfAborted();
    return snapshot(video,0,0,video.videoWidth,video.videoHeight);
  } finally { video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url); }
}
