const DEFAULT_MAX_SIZE = 320;
const DEFAULT_QUALITY = 0.82;
const DEFAULT_MAX_BYTES = 220 * 1024;

function loadImage(src: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Failed to load avatar image'));
    image.src = src;
  });
}

// Keep the full portrait framing, including 1024 × 1536 generations. Small
// images can go straight to storage without another lossy encode.
export async function prepareGeneratedPortraitUpload(dataUrl: string) {
  if (estimateDataUrlBytes(dataUrl) <= DEFAULT_MAX_BYTES) return dataUrl;
  return prepareAvatarUploadDataUrl(dataUrl, { maxSize: 1536, quality: 0.9 });
}

// The visual asset endpoint accepts base64 images up to 8 MiB. Keep small
// sheets lossless and retain fine details when encoding larger ones.
export async function prepareGeneratedSheet(value: string, signal: AbortSignal) {
  let dataUrl = value;
  if (!value.startsWith('data:')) {
    if (!/^https?:\/\//i.test(value)) throw new Error('Invalid sheet URL');
    const response = await fetch(value, {
      credentials: 'omit', referrerPolicy: 'no-referrer',
      signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
    });
    if (!response.ok) throw Object.assign(new Error('Sheet download failed'), { code: 'SHEET_DOWNLOAD', status: response.status });
    dataUrl = await readDataUrl(await response.blob());
  }
  const maxBytes = 8 * 1024 * 1024;
  if (estimateDataUrlBytes(dataUrl) > maxBytes) {
    dataUrl = await prepareAvatarUploadDataUrl(dataUrl, { maxSize: 4096, quality: 0.94, maxBytes });
  }
  const mimeType = /^data:(image\/(?:png|jpeg|webp|gif));base64,/i.exec(dataUrl)?.[1];
  if (!mimeType) throw Object.assign(new Error('Unsupported sheet image'), { code: 'SHEET_FORMAT' });
  if (estimateDataUrlBytes(dataUrl) > maxBytes) throw Object.assign(new Error('Sheet too large'), { code: 'SHEET_SIZE' });
  return { dataUrl, mimeType };
}

export async function prepareAvatarUploadDataUrl(dataUrl: string, options?: { maxSize?: number; quality?: number; maxBytes?: number }) {
  if (!dataUrl.startsWith('data:image/')) {
    return dataUrl;
  }

  const image = await loadImage(dataUrl);
  const maxSize = Math.max(128, options?.maxSize || DEFAULT_MAX_SIZE);
  const quality = Math.min(1, Math.max(0.5, options?.quality || DEFAULT_QUALITY));
  const scale = Math.min(1, maxSize / Math.max(image.naturalWidth || 1, image.naturalHeight || 1));
  const width = Math.max(1, Math.round((image.naturalWidth || 1) * scale));
  const height = Math.max(1, Math.round((image.naturalHeight || 1) * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  const context = canvas.getContext('2d');
  if (!context) {
    return dataUrl;
  }

  context.drawImage(image, 0, 0, width, height);

  // Let the browser encode off the UI thread. Only base64-encode the chosen copy.
  const encode = (type: string, quality: number) =>
    new Promise<Blob | null>(resolve => canvas.toBlob(resolve, type, quality));
  const candidates = [
    { mimeType: 'image/webp', qualities: [quality, 0.76, 0.68] },
    { mimeType: 'image/jpeg', qualities: [quality, 0.76, 0.68] },
  ] as const;

  for (const candidate of candidates) {
    for (const candidateQuality of candidate.qualities) {
      const encoded = await encode(candidate.mimeType, candidateQuality);
      if (encoded?.size && encoded.size <= (options?.maxBytes ?? DEFAULT_MAX_BYTES)) return readDataUrl(encoded);
    }
  }

  const fallback = await encode('image/jpeg', 0.62);
  return fallback?.size ? readDataUrl(fallback) : dataUrl;
}

export function readDataUrl(image: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(image);
  });
}

export function estimateDataUrlBytes(dataUrl: string) {
  const payload = dataUrl.slice(dataUrl.indexOf(',') + 1);
  const padding = payload.endsWith('==') ? 2 : (payload.endsWith('=') ? 1 : 0);
  return Math.floor((payload.length * 3) / 4) - padding;
}
