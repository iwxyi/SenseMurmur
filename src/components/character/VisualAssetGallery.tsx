import { useLocalChatImage } from '../../hooks/useLocalChatImage';
import type { BoxProps } from '@mui/material';
import { imageBlob, downloadImage } from '../../utils/downloadImage';
import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { Alert, Box, Button, ButtonBase, Card, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, Menu, MenuItem, Snackbar, TextField, Typography } from '@mui/material';
import { StarFilledIcon as StarIcon, EllipsisVerticalIcon as MoreIcon, XIcon } from '../../icons';
import { useTranslation } from 'react-i18next';
import { visualImageDescription, type CharacterVisualReferenceImage } from '../../types/character';
import { copyTextToClipboard } from '../../utils/clipboard';
import { buildApiErrorUserMessage } from '../../services/apiErrorMessage';
import ConfirmDialog from '../common/ConfirmDialog';

type Asset = CharacterVisualReferenceImage;

const menuButtonSx = {
  borderRadius: 1,
  bgcolor: 'transparent',
  '&:hover': { bgcolor: 'action.hover' },
  '&:active': { bgcolor: 'action.selected' },
};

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

function GalleryImage({ src, alt, sx, ...props }: Pick<BoxProps, 'sx'> & { src: string; alt: string; draggable?: boolean }) {
  const image = useLocalChatImage(src);
  if (image.failed) return <Typography role="status">原图加载失败</Typography>;
  return <Box component="img" {...props} src={image.src} alt={alt} sx={sx} />;
}

export default function VisualAssetGallery({ compact, characterName, assets, busy, onPrimary, onDescribe, onDelete, sheetActions }: {
  compact: boolean;
  sheetActions?: { hasAppearance: boolean; generate?: (id: string) => void };
  characterName: string;
  assets: Asset[];
  busy: boolean;
  onPrimary: (id: string) => Promise<void>;
  onDescribe: (id: string, label: string, visionDescription?: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const zh = useTranslation().i18n.language.startsWith('zh');
  const [menu, setMenu] = useState<{ asset: Asset; top: number; left: number } | null>(null);
  const [previewId, setPreviewId] = useState<string>();
  const preview = previewId ? assets.find(asset => asset.id === previewId) : undefined;
  const [promptAsset, setPromptAsset] = useState<Asset | null>(null);
  const [editing, setEditing] = useState<{ asset: Asset; text: string; visionDescription?: string } | null>(null);
  const [deleting, setDeleting] = useState<Asset | null>(null);
  const [working, setWorking] = useState(false);
  const [notice, setNotice] = useState<{ text: string; severity: 'error' | 'success' } | null>(null);
  const editTitle = sheetActions ? (zh ? '阶段名称' : 'Stage name') : (zh ? '画面描述' : 'Image description');
  const press = useRef<{ timer: number; x: number; y: number } | null>(null);
  const held = useRef(false);
  const cancelPress = () => {
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = null;
  };
  useEffect(() => cancelPress, []);
  const showMenu = (event: MouseEvent<HTMLElement>, asset: Asset) => {
    event.preventDefault();
    cancelPress();
    if (event.type === 'contextmenu') held.current = true;
    const rect = event.currentTarget.getBoundingClientRect();
    setMenu({ asset, top: event.type === 'contextmenu' ? event.clientY : rect.bottom, left: event.type === 'contextmenu' ? event.clientX : rect.left });
  };
  const run = async (action: () => Promise<void>, errorText: string | ((error: unknown) => string), successText?: string) => {
    setMenu(null);
    setWorking(true);
    try {
      await action();
      if (successText) setNotice({ text: successText, severity: 'success' });
    } catch (error) {
      console.warn('[visual-asset]', error instanceof Error ? error.name : 'Action failed');
      setNotice({ text: typeof errorText === 'function' ? errorText(error) : errorText, severity: 'error' });
    } finally {
      setWorking(false);
    }
  };
  const grid = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(1);
  useEffect(() => {
    const element = grid.current;
    if (!compact || !element) return;
    const observer = new ResizeObserver(([entry]) => {
      // Match the actual card width, including split-pane and sidebar layouts.
      setColumns(Math.max(1, Math.floor((entry.contentRect.width + 8) / (104 + 8))));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [compact]);
  const visible = compact ? assets.slice(0, columns) : assets;
  if (compact && !visible.some(item => item.isPrimary)) {
    const primary = assets.find(item => item.isPrimary);
    if (primary) visible[columns - 1] = primary;
  }
  const labelFor = (asset: Asset) => sheetActions
    ? asset.label || (zh ? '设定卡 ' : 'Sheet ') + (assets.indexOf(asset) + 1)
    : visualImageDescription(asset, characterName) || (asset.source === 'generated' ? (zh ? '生成图' : 'Generated') : (zh ? '参考图' : 'Reference'));
  const selected = menu?.asset;
  const prompt = promptAsset?.generationPrompt?.trim();
  return (
    <Box ref={grid} sx={{ display: 'grid', minWidth: 0, gap: '8px',
      gridTemplateColumns: compact ? `repeat(${columns}, minmax(0, 1fr))`
        : { xs: 'repeat(2, minmax(0, 1fr))', sm: 'repeat(3, minmax(0, 1fr))' } }}>
      {visible.map(asset => {
        const label = labelFor(asset);
        const image = <GalleryImage data-route-hero={sheetActions ? undefined : 'portrait'} src={asset.url} alt={label} draggable={false}
          sx={{ width: '100%', aspectRatio: sheetActions ? '3 / 4' : '1 / 1', objectFit: sheetActions ? 'contain' : 'cover',
            objectPosition: sheetActions ? 'center' : 'center 20%', display: 'block', bgcolor: 'action.hover' }} />;
        return (
          <Card key={asset.id} variant="outlined" onContextMenu={(event) => showMenu(event, asset)}
            sx={{ overflow: 'hidden', position: 'relative', borderColor: asset.isPrimary ? 'primary.main' : 'divider' }}>
            <Box sx={{ WebkitTouchCallout: 'none', userSelect: 'none' }}
              onPointerDown={event => {
                cancelPress();
                held.current = false;
                if (!event.isPrimary || event.pointerType === 'mouse' || event.button !== 0) return;
                const { clientX: x, clientY: y } = event;
                press.current = { x, y, timer: window.setTimeout(() => {
                  held.current = true;
                  press.current = null;
                  setMenu({ asset, left: x, top: y });
                }, 500) };
              }}
              onPointerMove={({ clientX, clientY }) => {
                const start = press.current;
                if (start && Math.hypot(clientX - start.x, clientY - start.y) > 8) cancelPress();
              }}
              onTouchEnd={event => {
                // Suppress the synthetic tap on the menu backdrop after a long press.
                if (held.current && event.cancelable) event.preventDefault();
              }}
              onPointerUp={cancelPress} onPointerCancel={cancelPress} onPointerLeave={cancelPress}>
              <ButtonBase sx={{ width: '100%' }} onClick={event => {
                if (!held.current || !event.detail) setPreviewId(asset.id);
              }}>{image}</ButtonBase>
            </Box>
            <IconButton aria-label={sheetActions ? (zh ? '设定卡菜单' : 'Sheet menu') : (zh ? '形象图菜单' : 'Image menu')}
              aria-haspopup="menu" onClick={event => showMenu(event, asset)}
              sx={{ ...menuButtonSx, position: 'absolute', top: 4, right: 4, width: 36, height: 36 }}>
              <MoreIcon fontSize="small" />
            </IconButton>
            <Box sx={{ display: 'flex', alignItems: 'center', px: 0.75, py: 0.5, gap: 0.5 }}>
              {asset.isPrimary && <StarIcon color="primary" fontSize="small" titleAccess={sheetActions ? (zh ? '当前设定卡' : 'Active sheet') : (zh ? '主形象图' : 'Primary image')} />}
              <Typography variant="caption" noWrap sx={{ flex: 1 }} title={label}>{label}</Typography>
            </Box>
          </Card>
        );
      })}
      <Dialog open={!!preview} onClose={() => setPreviewId(undefined)} fullWidth maxWidth="md"
        slotProps={{ paper: { sx: { m: { xs: 1.5, sm: 4 }, width: { xs: 'calc(100% - 24px)', sm: 'calc(100% - 64px)' } } } }}>
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 0.5, py: 0.75, pl: 2, pr: 1 }}>
          <Typography component="span" variant="subtitle1" noWrap sx={{ flex: 1, minWidth: 0 }}>
            {preview && labelFor(preview)}
          </Typography>
          <IconButton aria-label={zh ? '更多操作' : 'More actions'} aria-haspopup="menu" sx={menuButtonSx}
            onClick={event => preview && showMenu(event, preview)}>
            <MoreIcon />
          </IconButton>
          <IconButton aria-label={zh ? '关闭' : 'Close'} onClick={() => setPreviewId(undefined)}>
            <XIcon />
          </IconButton>
        </DialogTitle>
        <DialogContent sx={{ p: 0 }}>
          {preview && <GalleryImage src={preview.url} alt={labelFor(preview)}
            sx={{ display: 'block', width: '100%', maxHeight: 'calc(100dvh - 124px)', objectFit: 'contain' }} />}
          {preview?.visionDescription && <Typography variant="body2" sx={{ p: 1.5, overflowWrap: 'anywhere' }}>
            {preview.visionDescription}
          </Typography>}
        </DialogContent>
      </Dialog>
      <Menu open={Boolean(menu)} anchorReference="anchorPosition" anchorPosition={menu || undefined} onClose={() => setMenu(null)}>
        <MenuItem disabled={busy || working || selected?.isPrimary} onClick={() => selected && void run(async () => {
          await onPrimary(selected.id);
          setPreviewId(undefined);
        }, zh ? '切换失败' : 'Could not switch images')}>
          <Box>
            {sheetActions ? (zh ? '设为当前设定卡' : 'Activate sheet') : (zh ? '设为主形象图' : 'Set as primary image')}
            {sheetActions?.hasAppearance && !selected?.isPrimary && (
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                {zh ? '会清空「当前形象」' : 'Clears the current appearance'}
              </Typography>
            )}
          </Box>
        </MenuItem>
        {!preview && sheetActions && <MenuItem disabled={busy || working || !sheetActions.generate} onClick={() => {
          if (selected) sheetActions.generate?.(selected.id);
          setMenu(null);
        }}>{zh ? '基于此卡生成新阶段' : 'Generate stage from this sheet'}</MenuItem>}
        {!preview && <MenuItem disabled={busy || working} onClick={() => {
          if (selected) setEditing({ asset: selected, visionDescription: selected.visionDescription, text: (sheetActions ? selected.label : visualImageDescription(selected, characterName)) || '' });
          setMenu(null);
        }}>{sheetActions ? (zh ? '编辑阶段名称' : 'Edit stage name') : (zh ? '编辑画面描述' : 'Edit image description')}</MenuItem>}
        {!preview && (!sheetActions || selected?.generationPrompt) && <MenuItem onClick={() => { setPromptAsset(selected || null); setMenu(null); }}>{zh ? '查看提示词' : 'View prompt'}</MenuItem>}
        {!preview && <MenuItem disabled={working} onClick={() => selected && void run(async () => {
          if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new Error('Clipboard unavailable');
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob(selected.url) })]);
        }, zh ? '无法复制图片，请检查剪贴板权限或下载图片。' : 'Could not copy. Check clipboard permissions or download the image.', zh ? '已复制图片' : 'Image copied')}>
          {zh ? '复制' : 'Copy'}
        </MenuItem>}
        <MenuItem disabled={working} onClick={() => selected && void run(() => downloadImage(selected.url, `${sheetActions ? 'sheet' : 'portrait'}-${selected.createdAt}`), zh ? '下载图片失败' : 'Download failed')}>
          {zh ? '下载' : 'Download'}
        </MenuItem>
        {!preview && <MenuItem disabled={busy || working} sx={{ color: 'error.main' }} onClick={() => { setDeleting(selected || null); setMenu(null); }}>
          {zh ? '删除' : 'Delete'}
        </MenuItem>}
      </Menu>
      <Dialog open={Boolean(editing)} onClose={() => !working && setEditing(null)} fullWidth maxWidth="xs">
        <DialogTitle>{editTitle}</DialogTitle>
        {editing && <DialogContent>
          <GalleryImage src={editing.asset.url} alt="" sx={{ width: '100%', height: 'min(24dvh, 180px)', objectFit: 'contain', mb: 2 }} />
          <TextField autoFocus fullWidth multiline={!sheetActions} minRows={sheetActions ? undefined : 2} disabled={working} value={editing.text}
            placeholder={sheetActions ? editTitle : zh ? '例如，半身近景，双手放在桌上' : 'For example, waist up with hands on the table'}
            label={editing.visionDescription !== undefined ? (zh ? '图片标题' : 'Image title') : undefined}
            helperText={sheetActions || editing.visionDescription !== undefined ? undefined : zh ? '通话时，角色会参考画面描述来选择动作。' : 'Helps the character choose gestures during video calls.'}
            slotProps={{ htmlInput: { maxLength: sheetActions ? 120 : 200, 'aria-label': editTitle } }}
            onChange={event => setEditing({ ...editing, text: event.target.value })} />
          {editing.visionDescription !== undefined && <TextField sx={{ mt: 2 }} fullWidth multiline minRows={3}
            label={zh ? '通话画面描述' : 'Video call description'} disabled={working} value={editing.visionDescription}
            helperText={zh ? '根据图片自动识别，可修正取景和姿势。清空后下次视频通话将重新识别。' : 'Check the detected framing and pose. Clear to analyze again on the next video call.'}
            slotProps={{ htmlInput: { maxLength: 180 } }}
            onChange={event => setEditing({ ...editing, visionDescription: event.target.value })} />}
        </DialogContent>}
        <DialogActions>
          <Button disabled={working} onClick={() => setEditing(null)}>{zh ? '取消' : 'Cancel'}</Button>
          <Button disabled={working || busy || (!!sheetActions && !editing?.text.trim())} onClick={() => editing && void run(async () => {
            await onDescribe(editing.asset.id, editing.text.trim(), editing.visionDescription?.trim());
            setEditing(null);
          }, zh ? '保存失败' : 'Could not save the description')}>{zh ? '保存' : 'Save'}</Button>
        </DialogActions>
      </Dialog>
      <Dialog open={Boolean(promptAsset)} onClose={() => setPromptAsset(null)} fullWidth maxWidth="sm">
        <DialogTitle>{sheetActions ? (zh ? '设定卡提示词' : 'Sheet prompt') : zh ? '形象图提示词' : 'Image prompt'}</DialogTitle>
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
      <ConfirmDialog open={Boolean(deleting)} destructive title={sheetActions ? (zh ? '删除设定卡？' : 'Delete sheet?') : zh ? '删除形象图？' : 'Delete image?'}
        message={zh ? '删除后无法恢复这张图片。' : 'This image cannot be recovered.'}
        onCancel={() => setDeleting(null)} onConfirm={async () => {
          if (deleting) await run(() => onDelete(deleting.id), zh ? error => buildApiErrorUserMessage(error, sheetActions ? '删除设定卡' : '删除形象图') : 'Could not delete image');
          setDeleting(null);
        }} />
      <Snackbar open={Boolean(notice)} autoHideDuration={3000} onClose={() => setNotice(null)}>
        <Alert severity={notice?.severity} onClose={() => setNotice(null)}>{notice?.text}</Alert>
      </Snackbar>
    </Box>
  );
}
