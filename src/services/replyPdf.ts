import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

export async function pdfText(file: File, limit: number) {
  GlobalWorkerOptions.workerSrc = worker;
  const task = getDocument({ data: new Uint8Array(await file.arrayBuffer()), useWorkerFetch: false });
  try {
    const pdf = await task.promise;
    if (pdf.numPages > 100) throw new Error('页数过多');
    const result = [];
    let length = 0;
    for (let i = 1; i <= pdf.numPages; i++) {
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
