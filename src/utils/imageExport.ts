import { imageBlob } from './downloadImage';

function snapshot(frame: HTMLIFrameElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const { port1, port2 } = new MessageChannel();
    const finish = (value?: unknown) => {
      clearTimeout(timer);
      port1.close();
      if (value instanceof Blob && ['image/png', 'image/svg+xml'].includes(value.type) && value.size && value.size <= 64 * 1024 * 1024) resolve(value);
      else reject(new Error('无法读取画面'));
    };
    const timer = window.setTimeout(finish, 8000);
    port1.onmessage = event => finish(event.data);
    frame.contentWindow?.postMessage({ type: 'export_drawing' }, '*', [port2]);
  });
}

export async function imagePng(source: string | HTMLIFrameElement) {
  const blob = typeof source === 'string' ? await imageBlob(source) : await snapshot(source);
  const image = new Image();
  const url = URL.createObjectURL(blob);
  try {
    image.src = url;
    await image.decode();
    const { naturalWidth: width, naturalHeight: height } = image;
    if (!width || !height || width * height > 32_000_000) throw new Error('图片尺寸无效或过大');
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('无法创建画布');
    context.drawImage(image, 0, 0);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(
      value => value ? resolve(value) : reject(new Error('PNG 编码失败')), 'image/png'));
  } finally {
    URL.revokeObjectURL(url);
  }
}

// HTTP pages can copy a selected inline image as rich text in some browsers.
export async function copyImage(png: Promise<Blob>) {
  if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
      return '已复制图片';
    } catch (error) {
      if (!(error instanceof DOMException)) throw error;
    }
  }
  const blob = await png;
  const image = new Image();
  image.src = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  await image.decode();
  const selection = window.getSelection();
  if (!selection) throw new Error('无法选择图片');
  const previous = Array.from({ length: selection.rangeCount }, (_, i) => selection.getRangeAt(i).cloneRange());
  image.style.cssText = 'position:fixed;left:-10000px;top:0';
  document.body.append(image);
  try {
    const range = document.createRange();
    range.selectNode(image);
    selection.removeAllRanges();
    selection.addRange(range);
    if (!document.execCommand('copy')) throw new Error('浏览器禁止复制');
    return '已复制图片，可粘贴到富文本编辑器';
  } finally {
    selection.removeAllRanges();
    image.remove();
    previous.forEach(range => selection.addRange(range));
  }
}
