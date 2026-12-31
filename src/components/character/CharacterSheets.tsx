import { useState } from 'react';
import { Alert, Box, Button, Checkbox, FormControlLabel, Dialog, DialogActions, DialogContent, DialogTitle, Stack, TextField, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { UploadIcon } from '../../icons';
import { activeCharacterSheet, type CharacterVisualIdentity } from '../../types/character';
import VisualAssetGallery from './VisualAssetGallery';

export type SheetGeneration = { baseId?: string; stage: string; generatePortrait: boolean };

export default function CharacterSheets({ compact, identity, busy, generatingImage, onChange, onGenerate, onUpload, onRename, onDelete }: {
  compact: boolean;
  identity: CharacterVisualIdentity;
  busy: boolean;
  generatingImage: boolean;
  onChange: (patch: Partial<CharacterVisualIdentity>) => void;
  onRename: (id: string, label: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onGenerate: (request: SheetGeneration) => void;
  onUpload: (file: File, label: string) => Promise<void>;
}) {
  const zh = useTranslation().i18n.language.startsWith('zh');
  const current = activeCharacterSheet(identity);
  const [generation, setGeneration] = useState<SheetGeneration>();
  const openGeneration = (baseId?: string) => setGeneration({ baseId, generatePortrait: false, stage: baseId ? '' : zh ? '初始设定' : 'Original' });
  const [working, setWorking] = useState(false);
  const [error, setError] = useState(false);
  const disabled = busy || working || generatingImage;
  const activate = (id: string) => onChange({ activeSheetId: id, appearanceState: '' });
  async function run(action: () => Promise<void>) {
    setWorking(true);
    setError(false);
    try { await action(); }
    catch (reason) {
      console.warn('[character-sheet]', reason instanceof Error ? reason.name : 'Image operation failed');
      setError(true);
    } finally { setWorking(false); }
  }
  if (compact && !current) return null;
  return <Stack spacing={1} sx={{ minWidth: 0, mt: 1.25 }}>
    {!compact && <Typography variant="subtitle2">{zh ? '角色设定卡' : 'Character sheets'}</Typography>}
    {current && <VisualAssetGallery compact={compact} characterName="" busy={busy || working}
      assets={(identity.sheets || []).map(item => ({ ...item, assetId: item.id, isPrimary: item.id === current.id }))}
      sheetActions={{ hasAppearance: !!identity.appearanceState?.trim(), generate: generatingImage ? undefined : openGeneration }}
      onPrimary={async id => activate(id)} onDescribe={onRename} onDelete={onDelete} />}
    <Dialog open={!!generation} onClose={() => setGeneration(undefined)} fullWidth maxWidth="xs">
      <DialogTitle>{generation?.baseId ? (zh ? '生成新阶段' : 'Generate next stage') : (zh ? '生成设定卡' : 'Generate sheet')}</DialogTitle>
      <DialogContent>
        {generation && <TextField autoFocus fullWidth sx={{ mt: 1 }} label={zh ? '阶段名称或描述' : 'Stage name or description'}
          value={generation.stage} onChange={event => setGeneration({ ...generation, stage: event.target.value })}
          placeholder={zh ? '例如三年后，短发，左眉留疤，换了佩剑' : 'Three years later, short hair, scar on left brow'}
          slotProps={{ htmlInput: { maxLength: 120 } }} />}
        {generation && <FormControlLabel sx={{ mt: 0.5 }} label={zh ? '生成形象图' : 'Generate portrait'}
          control={<Checkbox checked={generation.generatePortrait}
            onChange={event => setGeneration({ ...generation, generatePortrait: event.target.checked })} />} />}
      </DialogContent>
      <DialogActions>
        <Button onClick={() => setGeneration(undefined)}>{zh ? '取消' : 'Cancel'}</Button>
        <Button variant="contained" disabled={disabled || !generation?.stage.trim()} onClick={() => {
          if (generation) onGenerate({ ...generation, stage: generation.stage.trim() });
          setGeneration(undefined);
        }}>{zh ? '生成' : 'Generate'}</Button>
      </DialogActions>
    </Dialog>
    {!compact && <Stack spacing={1}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
        <Button variant="outlined" size="small" disabled={disabled} onClick={() => openGeneration(current?.id)}>
          {current ? (zh ? '基于当前卡生成新阶段' : 'Generate next stage') : (zh ? '生成设定卡' : 'Generate sheet')}
        </Button>
        <Button component="label" variant="outlined" size="small" startIcon={<UploadIcon />} disabled={disabled}>
          {zh ? '上传' : 'Upload'}
          <input hidden type="file" accept="image/jpeg,image/png,image/webp" disabled={disabled} onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (!file) return;
            const prefix = zh ? '设定卡 ' : 'Sheet ';
            let number = (identity.sheets?.length || 0) + 1;
            while (identity.sheets?.some(item => item.label === prefix + number)) number++;
            void run(() => onUpload(file, prefix + number));
          }} />
        </Button>
      </Box>
      {error && <Alert severity="error">{zh ? '图片处理失败，请检查文件或网络后重试。' : 'Image operation failed. Check the file and connection.'}</Alert>}
      <Typography variant="subtitle2" sx={{ pt: 1 }}>{zh ? '形象图' : 'Portraits'}</Typography>
      <TextField size="small" label={zh ? '当前形象' : 'Current appearance'} multiline maxRows={4}
        placeholder={zh ? '例如左手缠绷带，痊愈后清空' : 'Bandaged left hand. Clear after recovery.'}
        value={identity.appearanceState || ''} onChange={event => onChange({ appearanceState: event.target.value })}
        slotProps={{ htmlInput: { maxLength: 500 } }} />
    </Stack>}
  </Stack>;
}
