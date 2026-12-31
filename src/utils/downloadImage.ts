export async function imageBlob(url: string, signal?: AbortSignal) {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error('Image unavailable');
  const blob = await response.blob();
  if (!blob.type.startsWith('image/')) throw new Error('Invalid image');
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
