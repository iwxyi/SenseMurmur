import { useState } from 'react';
import {
  Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, IconButton,
  Menu, MenuItem, Stack, Switch, TextField, Tooltip, Typography, useTheme,
} from '@mui/material';
import {
  ImageIcon,
  UploadIcon,
  EllipsisIcon as MoreHorizIcon,
} from '../../icons';
import { useTranslation } from 'react-i18next';

export type VisualDialogMode = 'variation' | 'avatar' | null;

interface Props {
  mode: VisualDialogMode;
  onModeChange: (mode: VisualDialogMode) => void;
  seed?: number | string | null;
  onSeedChange: (seed: string | null) => void;
  primaryUrl?: string;
  hasSheet?: boolean;
  twoImages?: boolean;
  useReferences: boolean;
  onToggle: () => void;
  disabledReason: string;
  busy: boolean;
  canCancel: boolean;
  onCancel: () => void;
  onUpload: () => void;
  onGeneratePortrait: () => void;
  onGenerate: (direction: string, variation: boolean, callPortrait: boolean) => void;
}

export default function VisualAssetActions({ mode, onModeChange, seed, onSeedChange, primaryUrl, hasSheet, twoImages, useReferences, onToggle, disabledReason, busy, canCancel, onCancel, onGeneratePortrait, onGenerate, onUpload }: Props) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith('zh');
  const noteColor = useTheme().palette.mode === 'dark' ? 'grey.400' : 'grey.600';
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const variation = mode === 'variation';
  const [direction, setDirection] = useState('');
  const closeDialog = () => {
    setDirection('');
    onModeChange(null);
  };
  const portrait = zh
    ? ['正面肖像', '保留参考图的长相和画风，自然正视镜头，发顶留白，双肩和上臂入画，眼睛和嘴唇清晰，背景柔和。']
    : ['Front portrait', 'Keep the face and art style of the reference image. Look toward the lens at eye level. Leave space above the hair and show both shoulders and upper arms, with clear eyes and lips against a soft background.'];
  const presets = zh ? [
    portrait,
    ['45° 侧脸', '向左转头约 45°，取肩部以上近景，清晰呈现眉骨、鼻梁和下颌线。'],
    ['全身', '自然站立，从头到脚完整入画，展现身材比例、服装层次和鞋履。'],
    ['表情', '正面半身近景，放松地微笑，眼角自然弯起，眉眼和嘴部清晰。'],
    ['背景', '换到傍晚的街边，背景柔和虚化，人物自然回望镜头。'],
    ['细节', '拉近镜头，突出原有服饰、配件的材质、纹理和佩戴方式。'],
  ] : [
    portrait,
    ['Angle', 'Turn the head 45° to the left for a close view of the brow, nose and jawline.'],
    ['Full body', 'Stand naturally, framed head to toe to show proportions, clothing layers and shoes.'],
    ['Expression', 'Face the camera with a relaxed smile, clear eyes and mouth in a medium close-up.'],
    ['Setting', 'Look back at the camera on a street at dusk with a softly blurred background.'],
    ['Details', 'Show the materials, textures and placement of existing clothing and accessories up close.'],
  ];
  const title = hasSheet ? (zh ? '基于当前设定卡生成衍生图' : 'Generate a variation from the active sheet') : zh ? '基于主图生成衍生图' : 'Generate a variation from the primary image';
  const portraitTitle = twoImages ? (zh ? '生成设定卡和形象图（2 张）' : 'Sheet and portrait (2 images)') : zh ? '生成形象图' : 'Generate portrait';
  const more = zh ? '更多' : 'More';
  return (
    <>
      <Stack direction="row" spacing={{ xs: 0.5, sm: 1 }} sx={{
        '& .MuiButton-root': { minWidth: 0 },
        '& .MuiButton-startIcon': { display: { xs: 'none', sm: 'inline-flex' } },
      }}>
        <Button size="small" variant="outlined" startIcon={<ImageIcon />} disabled={busy && !canCancel}
          onClick={canCancel ? onCancel : onGeneratePortrait}>
          {canCancel ? (zh ? '取消生成' : 'Cancel') : portraitTitle}
        </Button>
        <Button size="small" variant="outlined" startIcon={<UploadIcon />} onClick={onUpload}>
          {zh ? '上传' : 'Upload'}
        </Button>
      </Stack>
      <Tooltip title={more}>
        <IconButton size="small" aria-label={more} aria-haspopup="menu" aria-expanded={Boolean(anchor)}
          onClick={(event) => setAnchor(event.currentTarget)}>
          <MoreHorizIcon />
        </IconButton>
      </Tooltip>
      <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}>
        <MenuItem role="menuitemcheckbox" aria-checked={useReferences} onClick={onToggle} sx={{ justifyContent: 'space-between', gap: 2 }}>
          <Box>
            {zh ? '出镜' : 'Reference'}
            <Typography variant="caption" sx={{ display: 'block', color: noteColor }}>
              {zh ? '聊天和朋友圈优先使用当前设定卡，无卡时使用形象图' : 'Prefer character references in chat images'}
            </Typography>
          </Box>
          <Switch size="small" checked={useReferences} slotProps={{ input: { readOnly: true, tabIndex: -1, 'aria-hidden': true } }} sx={{ pointerEvents: 'none' }} />
        </MenuItem>
        <MenuItem disabled={Boolean(disabledReason)} sx={{ whiteSpace: 'normal' }} onClick={() => {
          setAnchor(null);
          onModeChange('variation');
        }}>{title}</MenuItem>
        {disabledReason && <Typography variant="caption" component="li" sx={{ color: noteColor, px: 2, pb: 1 }}>{disabledReason}</Typography>}
        {seed !== undefined && (
          <Box component="li" role="none" sx={{ px: 2, pt: 1.5, pb: 0.5 }}>
            <TextField size="small" fullWidth label={zh ? '随机种子 (Seed)' : 'Seed'}
              placeholder={zh ? '留空随机生成' : 'Leave blank for random'}
              value={seed ?? ''}
              slotProps={{ htmlInput: { inputMode: 'numeric' } }}
              onKeyDown={event => {
                if (event.key === 'Enter') setAnchor(null);
                if (event.key !== 'Escape' && event.key !== 'Tab') event.stopPropagation();
              }}
              onChange={event => {
                const value = event.target.value;
                if (/^\d*$/.test(value)) onSeedChange(value || null);
              }} />
          </Box>
        )}
      </Menu>
      <Dialog open={Boolean(mode)} onClose={closeDialog} fullWidth maxWidth="xs">
        <DialogTitle>{variation ? title : portraitTitle}</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ pt: 1 }}>
            {variation && <Box component="img" src={primaryUrl} alt={zh ? '参考图' : 'Reference image'}
              sx={{ width: '100%', maxHeight: '26vh', objectFit: 'contain', borderRadius: 1, bgcolor: 'action.hover' }} />}
            {variation && <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 0.75 }}>
              {presets.map(([label, text]) => (
                <Chip key={label} label={label} size="small" color={direction === text ? 'primary' : 'default'} onClick={() => setDirection(text)} />
              ))}
            </Stack>}
            <TextField
              slotProps={{ htmlInput: { 'aria-label': zh ? '画面要求' : 'Shot request' } }}
              placeholder={variation
                ? (zh ? '选择上方预设，或描述想改变的细节。' : 'Choose a preset or describe the change.')
                : (zh ? '留空生成单人肖像，也可以写下服装、动作或场景。' : 'Leave blank for a portrait, or describe an outfit, pose or setting.')}
              value={direction}
              onChange={(event) => setDirection(event.target.value)} multiline minRows={3} maxRows={6}
              helperText={variation && disabledReason} />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={closeDialog}>{zh ? '取消' : 'Cancel'}</Button>
          <Button variant="contained" disabled={busy || (variation && Boolean(disabledReason))} onClick={() => {
            onGenerate(direction.trim(), variation, variation && direction.trim() === portrait[1]);
            closeDialog();
          }}>{!variation && twoImages ? portraitTitle : (zh ? '生成 1 张' : 'Generate 1 image')}</Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
