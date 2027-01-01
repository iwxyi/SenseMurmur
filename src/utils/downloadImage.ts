export class ImageReadError extends Error {}

export async function imageBlob(url: string, signal?: AbortSignal) {
  if (/^\/uploads\/(media|visual-identity|avatars)\//.test(url)) {
    signal?.throwIfAborted();
    const { readReferenceImage } = await import('../services/referenceImageCache');
    const blob = await readReferenceImage(url);
    signal?.throwIfAborted();
    return blob;
  }
  const response = await fetch(url, { signal });
  if (!response.ok) throw new ImageReadError(response.status === 404 ? '图片不存在或已删除（HTTP 404）' : `图片读取失败（HTTP ${response.status}）`);
  const blob = await response.blob();
  if (!blob.type.startsWith('image/')) throw new ImageReadError('返回的内容不是图片');
  return blob;
}

export async function downloadImage(url: string, name: string) {
  const blob = await imageBlob(url);
  downloadBlob(blob, name);
}

export function downloadBlob(blob: Blob, name: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  const extension = blob.type.split('/')[1].split(/[;+]/)[0];
  link.download = `${name}.${extension}`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}
