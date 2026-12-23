import { useState, type MouseEvent } from 'react';
import { Alert, Box, Button, Card, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, Menu, MenuItem, Snackbar, Typography } from '@mui/material';
import StarIcon from '@mui/icons-material/Star';
import MoreHorizIcon from '@mui/icons-material/MoreHoriz';
import { useTranslation } from 'react-i18next';
import type { CharacterVisualReferenceImage } from '../../types/character';
import { copyTextToClipboard } from '../../utils/clipboard';
import ConfirmDialog from '../common/ConfirmDialog';

type Asset = CharacterVisualReferenceImage;

async function imageBlob(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error('Image unavailable');
  const blob = await response.blob();
  if (!blob.type.startsWith('image/')) throw new Error('Invalid image');
  return blob;
}

async function pngBlob(url: string) {
  const blob = await imageBlob(url);
  if (blob.type === 'image/png') return blob;
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  try {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Image conversion unavailable');
    context.drawImage(bitmap, 0, 0);
  } finally {
    bitmap.close();
  }
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((png) => png ? resolve(png) : reject(new Error('Image conversion failed')), 'image/png');
  });
}

async function downloadImage(asset: Asset) {
  const blob = await imageBlob(asset.url);
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  const extension = blob.type.split('/')[1].split(/[;+]/)[0];
  link.download = `portrait-${asset.createdAt}.${extension}`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

export default function VisualAssetGallery({ assets, busy, onPrimary, onDelete }: {
  assets: Asset[];
  busy: boolean;
  onPrimary: (id: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const zh = useTranslation().i18n.language.startsWith('zh');
  const [menu, setMenu] = useState<{ asset: Asset; top: number; left: number } | null>(null);
  const [promptAsset, setPromptAsset] = useState<Asset | null>(null);
  const [deleting, setDeleting] = useState<Asset | null>(null);
  const [working, setWorking] = useState(false);
  const [notice, setNotice] = useState<{ text: string; severity: 'error' | 'success' } | null>(null);
  const showMenu = (event: MouseEvent<HTMLElement>, asset: Asset) => {
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    setMenu({ asset, top: event.type === 'contextmenu' ? event.clientY : rect.bottom, left: event.type === 'contextmenu' ? event.clientX : rect.left });
  };
  const run = async (action: () => Promise<void>, errorText: string, successText?: string) => {
    setMenu(null);
    setWorking(true);
    try {
      await action();
      if (successText) setNotice({ text: successText, severity: 'success' });
    } catch (error) {
      console.warn('[visual-asset]', error instanceof Error ? error.name : 'Action failed');
      setNotice({ text: errorText, severity: 'error' });
    } finally {
      setWorking(false);
    }
  };
  const selected = menu?.asset;
  const prompt = promptAsset?.generationPrompt?.trim();
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', sm: 'repeat(3, minmax(0, 1fr))' }, gap: 1 }}>
      {assets.map((asset) => {
        const label = asset.label || (asset.source === 'generated' ? (zh ? '生成图' : 'Generated') : (zh ? '参考图' : 'Reference'));
        return (
          <Card key={asset.id} variant="outlined" onContextMenu={(event) => showMenu(event, asset)}
            sx={{ overflow: 'hidden', borderColor: asset.isPrimary ? 'primary.main' : 'divider' }}>
            <Box component="img" src={asset.url} alt={label} sx={{ width: '100%', aspectRatio: '1 / 1', objectFit: 'cover', display: 'block', bgcolor: 'action.hover' }} />
            <Box sx={{ display: 'flex', alignItems: 'center', px: 0.75, py: 0.5, gap: 0.5 }}>
              {asset.isPrimary && <StarIcon color="primary" fontSize="small" titleAccess={zh ? '主形象图' : 'Primary image'} />}
              <Typography variant="caption" noWrap sx={{ flex: 1 }} title={label}>{label}</Typography>
              <IconButton size="small" aria-label={zh ? '形象图菜单' : 'Image menu'} aria-haspopup="menu" onClick={(event) => showMenu(event, asset)}>
                <MoreHorizIcon fontSize="inherit" />
              </IconButton>
            </Box>
          </Card>
        );
      })}
      <Menu open={Boolean(menu)} anchorReference="anchorPosition" anchorPosition={menu || undefined} onClose={() => setMenu(null)}>
        <MenuItem disabled={busy || working || selected?.isPrimary} onClick={() => selected && void run(() => onPrimary(selected.id), zh ? '设置主图失败' : 'Could not set the primary image')}>
          {zh ? '设为主形象图' : 'Set as primary image'}
        </MenuItem>
        <MenuItem onClick={() => { setPromptAsset(selected || null); setMenu(null); }}>{zh ? '查看提示词' : 'View prompt'}</MenuItem>
        <MenuItem disabled={working} onClick={() => selected && void run(async () => {
          if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new Error('Clipboard unavailable');
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob(selected.url) })]);
        }, zh ? '无法复制图片，请检查剪贴板权限或下载图片。' : 'Could not copy. Check clipboard permissions or download the image.', zh ? '已复制图片' : 'Image copied')}>
          {zh ? '复制' : 'Copy'}
        </MenuItem>
        <MenuItem disabled={working} onClick={() => selected && void run(() => downloadImage(selected), zh ? '下载图片失败' : 'Download failed')}>
          {zh ? '下载' : 'Download'}
        </MenuItem>
        <MenuItem disabled={busy || working} sx={{ color: 'error.main' }} onClick={() => { setDeleting(selected || null); setMenu(null); }}>
          {zh ? '删除' : 'Delete'}
        </MenuItem>
      </Menu>
      <Dialog open={Boolean(promptAsset)} onClose={() => setPromptAsset(null)} fullWidth maxWidth="sm">
        <DialogTitle>{zh ? '形象图提示词' : 'Image prompt'}</DialogTitle>
        <DialogContent>
          <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', userSelect: 'text' }}>
            {prompt || (zh ? '这张图片没有保存提示词。' : 'No prompt was saved for this image.')}
          </Typography>
        </DialogContent>
        <DialogActions>
          {prompt && <Button onClick={() => void run(async () => {
            if (!await copyTextToClipboard(prompt)) throw new Error('Clipboard unavailable');
          }, zh ? '复制失败' : 'Copy failed', zh ? '已复制提示词' : 'Prompt copied')}>{zh ? '复制提示词' : 'Copy prompt'}</Button>}
          <Button onClick={() => setPromptAsset(null)}>{zh ? '关闭' : 'Close'}</Button>
        </DialogActions>
      </Dialog>
      <ConfirmDialog open={Boolean(deleting)} destructive title={zh ? '删除形象图？' : 'Delete image?'}
        message={zh ? '删除后无法恢复这张图片。' : 'This image cannot be recovered.'}
        onCancel={() => setDeleting(null)} onConfirm={async () => {
          if (deleting) await run(() => onDelete(deleting.id), zh ? '删除图片失败' : 'Could not delete image');
          setDeleting(null);
        }} />
      <Snackbar open={Boolean(notice)} autoHideDuration={3000} onClose={() => setNotice(null)}>
        <Alert severity={notice?.severity} onClose={() => setNotice(null)}>{notice?.text}</Alert>
      </Snackbar>
    </Box>
  );
}
