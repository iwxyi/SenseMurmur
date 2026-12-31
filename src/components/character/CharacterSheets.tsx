import { useState } from 'react';
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, TextField, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { activeCharacterSheet, type CharacterVisualIdentity } from '../../types/character';
import { downloadImage } from '../../utils/downloadImage';

export default function CharacterSheets({ identity, busy, onChange, onGenerate, onUpload }: {
  identity: CharacterVisualIdentity;
  busy: boolean;
  onChange: (patch: Partial<CharacterVisualIdentity>) => void;
  onGenerate: (stage: string) => void;
  onUpload: (file: File, label: string) => Promise<void>;
}) {
  const zh = useTranslation().i18n.language.startsWith('zh');
  const current = activeCharacterSheet(identity);
  const [preview, setPreview] = useState<string>();
  const [stage, setStage] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState(false);
  const selected = identity.sheets?.find(item => item.id === preview);
  const label = stage.trim() || (zh ? '初始设定' : 'Original');
  const disabled = busy || working || (!!current && !stage.trim());
  async function run(action: () => Promise<void>) {
    setWorking(true);
    setError(false);
    try { await action(); }
    catch (reason) {
      console.warn('[character-sheet]', reason instanceof Error ? reason.name : 'Image operation failed');
      setError(true);
    } finally { setWorking(false); }
  }
  return <Stack spacing={1} sx={{ minWidth: 0 }}>
    <Typography variant="subtitle2">{zh ? '角色设定卡' : 'Character sheets'}</Typography>
    <Typography variant="caption" color="text.secondary">
      {zh ? '当前卡用于生成形象图和出镜。切换后保存角色即可生效，头像和通话主图保持不变。' : 'Save to apply the selected reference to future images. Your avatar and call portrait stay the same.'}
    </Typography>
    {current && <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(min(108px,100%),1fr))', gap: 1 }}>
      {identity.sheets?.map((item, index) => <Button key={item.id} variant="outlined" onClick={() => setPreview(item.id)}
        sx={{ flexDirection: 'column', p: 0.5, minWidth: 0, textTransform: 'none', borderColor: current.id === item.id ? 'primary.main' : 'divider' }}>
        <Box component="img" src={item.url} alt={item.label || ''} sx={{ width: '100%', aspectRatio: '3/4', objectFit: 'contain' }} />
        <Typography variant="caption" noWrap sx={{ maxWidth: '100%' }}>
          {current.id === item.id && (zh ? '当前 · ' : 'Active · ')}{item.label || index + 1}
        </Typography>
      </Button>)}
    </Box>}
    <TextField size="small" label={zh ? '阶段名称与变化' : 'Stage and changes'} value={stage}
      placeholder={zh ? '例如三年后，短发，左眉留疤，换了佩剑' : 'Three years later, short hair, scar on left brow'}
      onChange={event => setStage(event.target.value)} slotProps={{ htmlInput: { maxLength: 120 } }} />
    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
      <Button variant="outlined" size="small" disabled={disabled} onClick={() => onGenerate(label)}>
        {current ? (zh ? '基于当前卡生成新阶段' : 'Generate next stage') : (zh ? '生成设定卡' : 'Generate sheet')}
      </Button>
      <Button component="label" size="small" disabled={disabled}>{zh ? '上传设定卡' : 'Upload sheet'}
        <input hidden type="file" accept="image/jpeg,image/png,image/webp" disabled={disabled} onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void run(() => onUpload(file, label));
        }} />
      </Button>
    </Box>
    {error && <Alert severity="error">{zh ? '图片处理失败，请检查文件或网络后重试。' : 'Image operation failed. Check the file and connection.'}</Alert>}
    <TextField size="small" label={zh ? '当前外观状态' : 'Current appearance'} multiline maxRows={4}
      placeholder={zh ? '例如左手缠绷带，痊愈后清空' : 'Bandaged left hand. Clear after recovery.'}
      value={identity.appearanceState || ''} onChange={event => onChange({ appearanceState: event.target.value })}
      slotProps={{ htmlInput: { maxLength: 500 } }} />
    <Dialog open={!!selected} onClose={() => setPreview(undefined)} maxWidth="md" fullWidth>
      <DialogTitle sx={{ overflowWrap: 'anywhere' }}>{selected?.label}</DialogTitle>
      <DialogContent>{selected && <Box component="img" src={selected.url} alt={selected.label || ''} sx={{ width: '100%' }} />}</DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap' }}>
        <Button onClick={() => setPreview(undefined)}>{zh ? '关闭' : 'Close'}</Button>
        <Button disabled={working} onClick={() => selected && void run(() => downloadImage(selected.url, 'character-sheet'))}>{zh ? '下载' : 'Download'}</Button>
        <Button variant="contained" disabled={busy || selected?.id === current?.id} onClick={() => {
          onChange({ activeSheetId: selected?.id, appearanceState: '' });
          setPreview(undefined);
        }}>{zh ? '设为当前并清空临时状态' : 'Activate and clear temporary state'}</Button>
      </DialogActions>
    </Dialog>
  </Stack>;
}
