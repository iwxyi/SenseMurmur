import { useState } from 'react';
import {
  Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, IconButton,
  Menu, MenuItem, Stack, Switch, TextField, Tooltip, Typography,
} from '@mui/material';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import ImageIcon from '@mui/icons-material/Image';
import UploadIcon from '@mui/icons-material/Upload';
import MoreHorizIcon from '@mui/icons-material/MoreHoriz';
import { useTranslation } from 'react-i18next';

interface Props {
  advancedOpen: boolean;
  onToggleAdvanced: () => void;
  primaryUrl?: string;
  useReferences: boolean;
  onToggle: () => void;
  disabledReason: string;
  busy: boolean;
  canCancel: boolean;
  onCancel: () => void;
  onUpload: () => void;
  onGenerate: (direction: string, variationLabel?: string, callPortrait?: boolean) => void;
}

export default function VisualAssetActions({ advancedOpen, onToggleAdvanced, primaryUrl, useReferences, onToggle, disabledReason, busy, canCancel, onCancel, onGenerate, onUpload }: Props) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith('zh');
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [mode, setMode] = useState<'portrait' | 'variation' | null>(null);
  const variation = mode === 'variation';
  const [direction, setDirection] = useState('');
  const portrait = zh
    ? ['通话近景', '保留主图的长相和画风，平视镜头，头肩自然入画，眼睛和嘴唇清晰，背景柔和。']
    : ['Call portrait', 'Keep the face and art style of the primary image. Frame the head and shoulders at eye level, with clear eyes and lips against a soft background.'];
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
  const title = zh ? '基于主图生成衍生图' : 'Generate a variation from the primary image';
  const portraitTitle = zh ? '生成形象图' : 'Generate portrait';
  const more = zh ? '更多' : 'More';
  return (
    <>
      <Stack direction="row" spacing={{ xs: 0.5, sm: 1 }} sx={{
        '& .MuiButton-root': { minWidth: 0 },
        '& .MuiButton-startIcon': { display: { xs: 'none', sm: 'inline-flex' } },
      }}>
        <Button size="small" variant="outlined" startIcon={<ImageIcon />} disabled={busy && !canCancel}
          onClick={() => {
            if (canCancel) return onCancel();
            setDirection('');
            setMode('portrait');
          }}>
          {canCancel ? (zh ? '取消生成' : 'Cancel') : portraitTitle}
        </Button>
        <Button size="small" variant="outlined" startIcon={<UploadIcon />} onClick={onUpload}>
          {zh ? '上传' : 'Upload'}
        </Button>
      </Stack>
      <Stack direction="row" sx={{ ml: 'auto', alignItems: 'center' }}>
        <Button size="small" aria-expanded={advancedOpen} onClick={onToggleAdvanced}
          endIcon={advancedOpen ? <ExpandLessIcon /> : <ExpandMoreIcon />} sx={{ '& .MuiButton-endIcon': { ml: 0 } }}>
          {zh ? '高级设置' : 'Advanced settings'}
        </Button>
        <Tooltip title={more}>
          <IconButton size="small" aria-label={more} aria-haspopup="menu" aria-expanded={Boolean(anchor)}
            onClick={(event) => setAnchor(event.currentTarget)}>
            <MoreHorizIcon />
          </IconButton>
        </Tooltip>
      </Stack>
      <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}>
        <MenuItem role="menuitemcheckbox" aria-checked={useReferences} onClick={onToggle} sx={{ justifyContent: 'space-between', gap: 2 }}>
          <Box>
            {zh ? '出镜' : 'Reference'}
            <Typography variant="caption" sx={{ display: 'block' }} color="text.secondary">
              {zh ? '聊天生图时优先使用角色参考图' : 'Prefer character references in chat images'}
            </Typography>
          </Box>
          <Switch size="small" checked={useReferences} slotProps={{ input: { readOnly: true, tabIndex: -1, 'aria-hidden': true } }} sx={{ pointerEvents: 'none' }} />
        </MenuItem>
        <MenuItem disabled={Boolean(disabledReason)} sx={{ whiteSpace: 'normal' }} onClick={() => {
          setAnchor(null);
          setDirection('');
          setMode('variation');
        }}>{title}</MenuItem>
        {disabledReason && <Typography variant="caption" component="li" color="text.secondary" sx={{ px: 2, pb: 1 }}>{disabledReason}</Typography>}
      </Menu>
      <Dialog open={Boolean(mode)} onClose={() => setMode(null)} fullWidth maxWidth="xs">
        <DialogTitle>{variation ? title : portraitTitle}</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ pt: 1 }}>
            {variation && <Box component="img" src={primaryUrl} alt={zh ? '主图' : 'Primary image'}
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
                : (zh ? '留空生成适合通话的单人近景，也可指定景别、动作或场景。' : 'Leave blank for a close portrait or describe a shot, pose or setting.')}
              value={direction}
              onChange={(event) => setDirection(event.target.value)} multiline minRows={3} maxRows={6}
              helperText={variation && disabledReason} />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setMode(null)}>{zh ? '取消' : 'Cancel'}</Button>
          <Button variant="contained" disabled={busy || (variation && Boolean(disabledReason))} onClick={() => {
            const selected = presets.find(([, text]) => text === direction.trim());
            onGenerate(direction.trim(), variation ? selected?.[0] || (zh ? '衍生图' : 'Variation') : undefined, selected === portrait);
            setMode(null);
          }}>{zh ? '生成 1 张' : 'Generate 1 image'}</Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
