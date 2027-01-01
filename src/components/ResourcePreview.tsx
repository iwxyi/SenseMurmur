import { isTextResource, mediaMime, readResourceText } from '../services/resourceFormats';
import { useEffect, useRef, useState } from 'react';
import { Box, Chip, Typography } from '@mui/material';
import { resourceType, type FileItem } from '../services/resourceCatalog';
import { libraryOwner, resourceBlob } from '../services/resourceFiles';

export function ResourceChips({ tabs, current, onChange, singleRow = false }: {
  singleRow?: boolean; tabs: string[][]; current: string; onChange: (key: string) => void;
}) {
  return <Box sx={{
    display: 'flex', flex: 1, minWidth: 0, gap: .75, flexWrap: 'wrap',
    ...(singleRow && {
      flexWrap: 'nowrap', overflowX: 'auto', scrollbarWidth: 'none', py: .5,
      '&::-webkit-scrollbar': { display: 'none' },
      gap: { xs: .25, sm: .75 },
      '& .MuiChip-root': {
        flex: { xs: '0 1 44px', sm: '0 0 auto' }, minWidth: 'max-content',
        fontSize: { xs: '0.75rem', sm: '0.8125rem' },
      },
      '& .MuiChip-label': { px: { xs: '2px', sm: 1 } },
    }),
  }}>
    {tabs.map(([key, label]) => <Chip key={key} label={label} size="small" aria-pressed={current === key}
      color={current === key ? 'primary' : 'default'} variant={current === key ? 'filled' : 'outlined'}
      onClick={() => onChange(key)} />)}
  </Box>;
}

type PreviewSource = Pick<FileItem, 'name' | 'category' | 'kind' | 'mimeType' | 'url' | 'checksum' | 'textContent'> & { key?: string };
async function preview(item: PreviewSource, full: boolean) {
  const type = resourceType(item.name, item.category, item.mimeType);
  const media = ['image', 'video', 'audio'].includes(type);
  if (type === 'video' && item.url.startsWith('local-video:')) {
    const { videoRecord } = await import('../services/chatVideoDb');
    const video = await videoRecord<Blob>('videos', item.url);
    if (!video) throw new Error('本机视频已不存在');
    return { url: URL.createObjectURL(video), owned: true };
  }
  if (media && item.url && !item.key) {
    if (/^\/uploads\/(media|visual-identity|avatars)\//.test(item.url)) {
      const { readMediaOriginal } = await import('../services/mediaOriginal');
      const blob = await readMediaOriginal(item.url, type === 'audio' || type === 'video' ? type : 'image', item.checksum);
      return { url: URL.createObjectURL(blob), owned: true };
    }
    return { url: item.url };
  }
  if (item.textContent != null) return { text: item.textContent };
  const key = item.key || (item.kind === 'file' && item.checksum);
  const office = /\.(docx|xlsx)$/i.test(item.name);
  const pdf = /\.pdf$/i.test(item.name) || item.mimeType === 'application/pdf';
  const textual = isTextResource(item.name, item.mimeType);
  if (!media && !office && !pdf && !textual) return { text: '此格式暂不支持预览' };
  if (!key && !item.url) return { text: '打开查看内容' };
  const blob = key ? await resourceBlob(libraryOwner(), key, item.mimeType) : await fetch(item.url).then(response => {
    if (!response.ok) throw new Error('读取失败');
    return response.blob();
  });
  if (media) {
    const mime = mediaMime(item.name, item.mimeType || blob.type);
    return { url: URL.createObjectURL(mime === blob.type ? blob : blob.slice(0, blob.size, mime)), owned: true };
  }
  if (office) {
    const { readOffice } = await import('../services/replyOffice');
    const parts = await readOffice(new File([blob], item.name));
    return { text: parts.map(part => 'text' in part ? part.text : part.rows.map(row => row.join(' · ')).join('\n')).join('\n') };
  }
  if (pdf) {
    const { pdfText } = await import('../services/replyPdf');
    const pages = await pdfText(new File([blob], item.name), 200000, full ? 100 : 1);
    return { text: pages.map(page => page.text).join('\n') || '未提取到文字' };
  }
  return { text: await readResourceText(blob, full ? 200000 : 1500) };
}

export default function ResourcePreview({ item, full = false }: { item: FileItem; full?: boolean }) {
  return <PreviewContent key={item.libraryFile?.versionId || item.id} item={item} full={full} />;
}

function PreviewContent({ item, full }: { item: FileItem; full: boolean }) {
  const target = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(full || typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (visible || !target.current) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setVisible(true);
    }, { rootMargin: '180px' });
    observer.observe(target.current);
    return () => observer.disconnect();
  }, [visible]);
  const [result, setResult] = useState<{ text?: string; url?: string }>();
  const type = resourceType(item.name, item.category, item.mimeType);
  const { name, category, kind, mimeType, url, checksum, textContent, libraryFile } = item;
  const key = libraryFile?.key || item.resourceKey;
  useEffect(() => {
    if (!visible) return;
    let disposed = false;
    let owned: string | undefined;
    void preview({ name, category, kind, mimeType, url, checksum, textContent, key }, full).then(value => {
      if (value.owned) owned = value.url;
      if (disposed && owned) URL.revokeObjectURL(owned);
      if (!disposed) setResult(value);
    }, () => { if (!disposed) setResult({ text: '无法读取预览' }); });
    return () => { disposed = true; if (owned) URL.revokeObjectURL(owned); };
  }, [visible, name, category, kind, mimeType, url, checksum, textContent, key, full]);
  if (!visible) return <Box ref={target} sx={{ width: '100%', height: '100%' }} />;
  const style = { display: 'block', width: '100%', height: full ? 'auto' : '100%', maxHeight: full ? '70vh' : '100%', objectFit: full ? 'contain' : 'cover' };
  const unavailable = () => setResult({ text: '当前设备无法预览此格式，可下载原文件' });
  if (result?.url && type === 'image') return <Box component="img" loading="lazy" onError={unavailable} src={result.url} alt={name} sx={style} />;
  if (result?.url && type === 'video') return <Box component="video" onError={unavailable} muted={!full} controls={full} preload="metadata" src={result.url} sx={style} />;
  if (result?.url && type === 'audio') return <audio controls preload="metadata" src={result.url} style={{ width: '100%' }} />;
  return <Typography component="div" variant={full ? 'body2' : 'caption'} color="text.secondary" sx={{
    width: '100%', height: '100%', maxHeight: full ? '65vh' : '100%', overflow: full ? 'auto' : 'hidden',
    whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', p: 1.25, textAlign: 'left', lineHeight: 1.65,
  }}>{result ? result.text?.slice(0, full ? 200000 : 600) || '空文档' : '正在加载预览…'}</Typography>;
}
