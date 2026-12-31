import { imageBlob, downloadImage } from '../../utils/downloadImage';
import { useState, type MouseEvent } from 'react';
import { Alert, Box, Button, Card, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, Menu, MenuItem, Snackbar, TextField, Typography } from '@mui/material';
import { StarFilledIcon as StarIcon, EllipsisIcon as MoreHorizIcon } from '../../icons';
import { useTranslation } from 'react-i18next';
import { visualImageDescription, type CharacterVisualReferenceImage } from '../../types/character';
import { copyTextToClipboard } from '../../utils/clipboard';
import ConfirmDialog from '../common/ConfirmDialog';

type Asset = CharacterVisualReferenceImage;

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

export default function VisualAssetGallery({ characterName, assets, busy, onPrimary, onDescribe, onDelete }: {
  characterName: string;
  assets: Asset[];
  busy: boolean;
  onPrimary: (id: string) => Promise<void>;
  onDescribe: (id: string, label: string, visionDescription?: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const zh = useTranslation().i18n.language.startsWith('zh');
  const [menu, setMenu] = useState<{ asset: Asset; top: number; left: number } | null>(null);
  const [promptAsset, setPromptAsset] = useState<Asset | null>(null);
  const [editing, setEditing] = useState<{ asset: Asset; text: string; visionDescription?: string } | null>(null);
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
        const label = visualImageDescription(asset, characterName) || (asset.source === 'generated' ? (zh ? '生成图' : 'Generated') : (zh ? '参考图' : 'Reference'));
        return (
          <Card key={asset.id} variant="outlined" onContextMenu={(event) => showMenu(event, asset)}
            sx={{ overflow: 'hidden', borderColor: asset.isPrimary ? 'primary.main' : 'divider' }}>
            <Box component="img" src={asset.url} alt={label} sx={{ width: '100%', aspectRatio: '1 / 1', objectFit: 'cover', objectPosition: 'center 20%', display: 'block', bgcolor: 'action.hover' }} />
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
        <MenuItem disabled={busy || working} onClick={() => {
          if (selected) setEditing({ asset: selected, visionDescription: selected.visionDescription, text: visualImageDescription(selected, characterName) || '' });
          setMenu(null);
        }}>{zh ? '编辑画面描述' : 'Edit image description'}</MenuItem>
        <MenuItem onClick={() => { setPromptAsset(selected || null); setMenu(null); }}>{zh ? '查看提示词' : 'View prompt'}</MenuItem>
        <MenuItem disabled={working} onClick={() => selected && void run(async () => {
          if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new Error('Clipboard unavailable');
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob(selected.url) })]);
        }, zh ? '无法复制图片，请检查剪贴板权限或下载图片。' : 'Could not copy. Check clipboard permissions or download the image.', zh ? '已复制图片' : 'Image copied')}>
          {zh ? '复制' : 'Copy'}
        </MenuItem>
        <MenuItem disabled={working} onClick={() => selected && void run(() => downloadImage(selected.url, `portrait-${selected.createdAt}`), zh ? '下载图片失败' : 'Download failed')}>
          {zh ? '下载' : 'Download'}
        </MenuItem>
        <MenuItem disabled={busy || working} sx={{ color: 'error.main' }} onClick={() => { setDeleting(selected || null); setMenu(null); }}>
          {zh ? '删除' : 'Delete'}
        </MenuItem>
      </Menu>
      <Dialog open={Boolean(editing)} onClose={() => !working && setEditing(null)} fullWidth maxWidth="xs">
        <DialogTitle>{zh ? '画面描述' : 'Image description'}</DialogTitle>
        {editing && <DialogContent>
          <Box component="img" src={editing.asset.url} alt="" sx={{ width: '100%', height: 'min(24dvh, 180px)', objectFit: 'contain', mb: 2 }} />
          <TextField autoFocus fullWidth multiline minRows={2} disabled={working} value={editing.text}
            placeholder={zh ? '例如，半身近景，双手放在桌上' : 'For example, waist up with hands on the table'}
            label={editing.visionDescription !== undefined ? (zh ? '图片标题' : 'Image title') : undefined}
            helperText={editing.visionDescription !== undefined ? undefined : zh ? '通话时，角色会参考画面描述来选择动作。' : 'Helps the character choose gestures during video calls.'}
            slotProps={{ htmlInput: { maxLength: 200, 'aria-label': zh ? '画面描述' : 'Image description' } }}
            onChange={event => setEditing({ ...editing, text: event.target.value })} />
          {editing.visionDescription !== undefined && <TextField sx={{ mt: 2 }} fullWidth multiline minRows={3}
            label={zh ? '通话画面描述' : 'Video call description'} disabled={working} value={editing.visionDescription}
            helperText={zh ? '根据图片自动识别，可修正取景和姿势。清空后下次视频通话将重新识别。' : 'Check the detected framing and pose. Clear to analyze again on the next video call.'}
            slotProps={{ htmlInput: { maxLength: 180 } }}
            onChange={event => setEditing({ ...editing, visionDescription: event.target.value })} />}
        </DialogContent>}
        <DialogActions>
          <Button disabled={working} onClick={() => setEditing(null)}>{zh ? '取消' : 'Cancel'}</Button>
          <Button disabled={working || busy} onClick={() => editing && void run(async () => {
            await onDescribe(editing.asset.id, editing.text.trim(), editing.visionDescription?.trim());
            setEditing(null);
          }, zh ? '保存画面描述失败' : 'Could not save the description')}>{zh ? '保存' : 'Save'}</Button>
        </DialogActions>
      </Dialog>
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
