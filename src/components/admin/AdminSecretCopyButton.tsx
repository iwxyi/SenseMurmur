import { useEffect, useState } from 'react';
import { Button, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, TextField, Tooltip } from '@mui/material';
import { CopyIcon } from '../../icons';
import { copyTextToClipboard } from '../../utils/clipboard';

export default function AdminSecretCopyButton({ label, value }: { label: string; value: string }) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'manual'>('idle');
  useEffect(() => {
    if (status !== 'copied') return;
    const timer = window.setTimeout(() => setStatus('idle'), 1800);
    return () => window.clearTimeout(timer);
  }, [status]);

  async function copy() {
    setStatus(await copyTextToClipboard(value) ? 'copied' : 'manual');
  }

  return (
    <>
      <Tooltip title={status === 'copied' ? '已复制' : '复制'}>
        <span>
          <IconButton size="small" edge="end" aria-label={`复制${label}`} disabled={!value} onClick={() => void copy()}>
            <CopyIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>
      {status === 'manual' && (
        <Dialog open onClose={() => setStatus('idle')} maxWidth="xs" fullWidth>
          <DialogTitle>手动复制</DialogTitle>
          <DialogContent>
            <TextField autoFocus fullWidth multiline label={label} value={value} margin="dense"
              onFocus={event => event.target.select()} slotProps={{ input: { readOnly: true } }}
              sx={{ '& textarea': { WebkitTextSecurity: 'disc' } }}
              helperText="浏览器未允许自动复制，请按 Ctrl/Cmd + C 或长按复制。" />
          </DialogContent>
          <DialogActions><Button onClick={() => setStatus('idle')}>关闭</Button></DialogActions>
        </Dialog>
      )}
    </>
  );
}
