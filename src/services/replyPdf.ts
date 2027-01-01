import { readDataUrl } from '../utils/avatarUpload';
import { getDocument, GlobalWorkerOptions, OPS, PDFDataRangeTransport } from 'pdfjs-dist/legacy/build/pdf.mjs';
import worker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

export async function pdfText(file: File, limit: number, maxPages?: number) {
  GlobalWorkerOptions.workerSrc = worker;
  const task = getDocument({ data: new Uint8Array(await file.arrayBuffer()), useWorkerFetch: false });
  try {
    const pdf = await task.promise;
    if (maxPages == null && pdf.numPages > 100) throw new Error('页数过多');
    const result = [];
    let length = 0;
    for (let i = 1; i <= Math.min(maxPages ?? 100, pdf.numPages); i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      const text = content.items.map(item => 'str' in item ? item.str + (item.hasEOL ? '\n' : '') : '').join('');
      page.cleanup();
      length += text.length;
      if (length > limit) throw new Error('文字过多');
      result.push({ title: '第 ' + i + ' 页', text });
    }
    return result;
  } finally { await task.destroy(); }
}

// PDF.js requests only the byte ranges needed for the outline or selected page.
async function withPdf<T>(blob: Blob, signal: AbortSignal, work: (pdf: import('pdfjs-dist').PDFDocumentProxy) => Promise<T>) {
  signal.throwIfAborted();
  GlobalWorkerOptions.workerSrc = worker;
  const initial = new Uint8Array(await blob.slice(0, 65536).arrayBuffer());
  signal.throwIfAborted();
  class BlobRange extends PDFDataRangeTransport {
    override requestDataRange(begin: number, end: number) {
      void blob.slice(begin, end).arrayBuffer().then(bytes => {
        if (!signal.aborted) this.onDataRange(begin, new Uint8Array(bytes));
      }, () => this.onDataRange(begin, null));
    }
  }
  const task = getDocument({ useWorkerFetch: false, disableStream: true, disableAutoFetch: true,
    ...(initial.length === blob.size ? { data: initial } : { range: new BlobRange(blob.size, initial) }) });
  const stop = () => { void task.destroy().catch(() => console.warn('停止 PDF 读取失败')); };
  signal.addEventListener('abort', stop, { once: true });
  try {
    const pdf = await task.promise;
    signal.throwIfAborted();
    return await work(pdf);
  } finally {
    signal.removeEventListener('abort', stop);
    if (!signal.aborted) await task.destroy();
  }
}

async function pageText(page: import('pdfjs-dist').PDFPageProxy) {
  const text = await page.getTextContent();
  return text.items.map(item => 'str' in item ? item.str + (item.hasEOL ? '\n' : '') : '').join('').trim();
}

export function pdfSample(blob: Blob, signal: AbortSignal) {
  return withPdf(blob, signal, async pdf => {
    const titles = (await pdf.getOutline() ?? []).slice(0, 24).map(item => item.title).join('、').slice(0, 600);
    const samples: string[] = [];
    let visual = false;
    for (let n = 1; n <= Math.min(3, pdf.numPages); n++) {
      signal.throwIfAborted();
      const page = await pdf.getPage(n);
      try {
        const text = await pageText(page);
        visual ||= text.length < 80 || (await page.getOperatorList()).fnArray.some(op =>
          op === OPS.paintImageXObject || op === OPS.paintInlineImageXObject);
        samples.push('第 ' + n + ' 页 ' + text.slice(0, 800));
      } finally { page.cleanup(); }
    }
    return { text: [titles, ...samples].join('\n'), total: pdf.numPages, visual };
  });
}

export function pdfPart(blob: Blob, number: number, visual: boolean, signal: AbortSignal) {
  return withPdf(blob, signal, async pdf => {
    const page = await pdf.getPage(number);
    try {
      if (!visual) return { text: (await pageText(page)).slice(0, 6000) };
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: 1280 / Math.max(base.width, base.height) });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      signal.throwIfAborted();
      const render = page.render({ canvas, viewport });
      const stop = () => render.cancel();
      signal.addEventListener('abort', stop, { once: true });
      try {
        await render.promise;
        signal.throwIfAborted();
        const image = await new Promise<Blob>((resolve, reject) => canvas.toBlob(
          value => value ? resolve(value) : reject(new Error('页面转换失败')), 'image/jpeg', .86));
        return { text: '', url: await readDataUrl(image) };
      } finally {
        signal.removeEventListener('abort', stop);
        canvas.width = canvas.height = 0;
      }
    } finally { page.cleanup(); }
  });
}
