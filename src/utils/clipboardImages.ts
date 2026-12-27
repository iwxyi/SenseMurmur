// Prefer native clipboard files. HTTP rich-text copies can carry only an embedded PNG.
export function clipboardImages(data: DataTransfer, limit: number): File[] {
  const files = Array.from(data.files).filter(file => file.type.startsWith('image/'));
  if (files.length) return files;
  const items = Array.from(data.items).flatMap(item => {
    const file = item.kind === 'file' && item.type.startsWith('image/') && item.getAsFile();
    return file ? [file] : [];
  });
  if (items.length) return items;
  const html = data.getData('text/html');
  if (!html || !/data:image\//i.test(html) || data.getData('text/plain').trim()) return [];
  const template = document.createElement('template');
  template.innerHTML = html;
  const images: File[] = [];
  for (const node of template.content.querySelectorAll('img[src]')) {
    const match = /^data:image\/(png|jpeg|webp|gif);base64,([a-z0-9+/=\s]+)$/i.exec(node.getAttribute('src') || '');
    if (!match) continue;
    const bytes = atob(match[2]);
    const buffer = new Uint8Array(bytes.length);
    for (let i = 0; i < bytes.length; i++) buffer[i] = bytes.charCodeAt(i);
    const type = match[1].toLowerCase();
    images.push(new File([buffer], '粘贴图片-' + (images.length + 1) + '.' + type, { type: 'image/' + type }));
    if (images.length >= limit) break;
  }
  return images;
}
