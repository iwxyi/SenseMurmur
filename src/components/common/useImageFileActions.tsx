import { useState } from 'react';
import { downloadBlob } from '../../utils/downloadImage';
import { copyImage, imagePng } from '../../utils/imageExport';
import AppSnackbar from './AppSnackbar';

export function useImageFileActions() {
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const run = async (source: () => string | HTMLIFrameElement | null | undefined, copy: boolean, name: string) => {
    try {
      const target = source();
      if (!target) throw new Error('图片尚未就绪');
      const png = imagePng(target);
      if (copy) setNotice({ text: await copyImage(png) });
      else downloadBlob(await png, name);
    } catch {
      setNotice({ error: true, text: copy ? '复制失败，请尝试保存图片或导出 PNG' : '导出失败，请检查图片是否已加载或含跨域资源' });
    }
  };
  return {
    fileActions: (source: () => string | HTMLIFrameElement | null | undefined, name = 'image', exportPng = false) => [
      { label: '复制图片', run: () => void run(source, true, name) },
      ...(exportPng ? [{ label: '导出 PNG', run: () => void run(source, false, name) }] : []),
    ],
    fileNotice: notice && <AppSnackbar open severity={notice.error ? 'error' : 'success'} message={notice.text}
      autoHideDuration={3000} onClose={() => setNotice(null)} />,
  };
}
