import { useState } from 'react';
import { Alert, Box, Button, CircularProgress, IconButton, Stack, Typography } from '@mui/material';
import { ImageIcon, XIcon } from '../../icons';
import { prepareAvatarUploadDataUrl, readDataUrl } from '../../utils/avatarUpload';
import type { CharacterDraftReference } from '../../services/characterDraftReferences';

export default function DraftReferenceImages({ images, busy, loading, zh, onChange, onLoading }: {
  images: CharacterDraftReference[];
  busy: boolean;
  loading: boolean;
  zh: boolean;
  onChange: (images: CharacterDraftReference[]) => void;
  onLoading: (loading: boolean) => void;
}) {
  const [error, setError] = useState('');
  async function add(files: File[]) {
    if (!files.length) return;
    setError('');
    if (files.length + images.length > 10) {
      setError(zh ? '一次最多使用 10 张参考图。' : 'Use up to 10 reference images.');
      return;
    }
    onLoading(true);
    try {
      const next = [...images];
      for (const file of files) {
        if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.type)) {
          setError(zh ? '请选择 JPG、PNG、WebP 或 GIF 图片。' : 'Choose JPG, PNG, WebP or GIF images.');
          return;
        }
        const url = await prepareAvatarUploadDataUrl(await readDataUrl(file), { maxSize: 1280, quality: 0.88 });
        if (next.some(image => image.url === url)) continue;
        next.push({ number: (next.at(-1)?.number || 0) + 1, url, mimeType: url.slice(5, url.indexOf(';')) });
      }
      onChange(next);
    } catch (reason) {
      console.warn('[character-reference]', reason instanceof Error ? reason.name : 'Image processing failed');
      setError(zh ? '无法读取参考图，请检查图片后重试。' : 'Could not read the images. Check the files and try again.');
    } finally {
      onLoading(false);
    }
  }
  return <Stack spacing={1}>
    <Stack direction="row" sx={{ gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
      {images.map(image => <Box key={image.number} sx={{ width: 82, height: 82, position: 'relative', overflow: 'hidden', bgcolor: 'action.hover', borderRadius: 1 }}>
        <Box component="img" src={image.url} alt={zh ? '图' + image.number : 'P' + image.number}
          sx={{ display: 'block', width: '100%', height: '100%', objectFit: 'contain' }} />
        <Typography variant="caption" sx={{ position: 'absolute', bottom: 0, left: 0, px: 0.75, bgcolor: 'rgba(0,0,0,.65)', color: 'white', borderTopRightRadius: 6 }}>
          {zh ? '图' + image.number : 'P' + image.number}
        </Typography>
        <IconButton size="small" aria-label={(zh ? '移除图' : 'Remove P') + image.number} disabled={busy || loading}
          onClick={() => { onChange(images.filter(item => item !== image)); setError(''); }}
          sx={{ position: 'absolute', top: 2, right: 2, color: 'white', bgcolor: 'rgba(0,0,0,.55)', '&:hover': { bgcolor: 'rgba(0,0,0,.75)' } }}>
          <XIcon fontSize="small" />
        </IconButton>
      </Box>)}
      <Button component="label" size="small" variant="outlined" disabled={busy || loading || images.length >= 10}
        startIcon={loading ? <CircularProgress size={16} /> : <ImageIcon />}>
        {zh ? '上传参考图' : 'Add references'}
        <input hidden type="file" multiple accept="image/jpeg,image/png,image/webp,image/gif" disabled={busy || loading || images.length >= 10}
          onChange={event => {
            const files = Array.from(event.target.files || []);
            event.target.value = '';
            void add(files);
          }} />
      </Button>
    </Stack>
    {error && <Alert severity="error">{error}</Alert>}
  </Stack>;
}
