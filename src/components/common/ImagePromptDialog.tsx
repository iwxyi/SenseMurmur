import { useState } from 'react';
import { Button, Dialog, DialogActions, DialogContent, DialogTitle, Divider, Typography } from '@mui/material';
import type { MessageAttachment } from '../../types/message';
import { copyTextToClipboard } from '../../utils/clipboard';
import AppSnackbar from './AppSnackbar';

export default function ImagePromptDialog({ promptAttachment, onClose }: {
  promptAttachment?: Pick<MessageAttachment, 'promptText' | 'imageModel' | 'quickImage' | 'quickImageUsedDefault'> | null;
  onClose: () => void;
}) {
  const [copyStatus, setCopyStatus] = useState<'success' | 'error' | null>(null);
  const handleCopyPrompt = async () => {
    if (!promptAttachment?.promptText) return;
    setCopyStatus(await copyTextToClipboard(promptAttachment.promptText) ? 'success' : 'error');
  };
  return (
    <>
      <Dialog open={Boolean(promptAttachment)} onClose={onClose} maxWidth="sm" fullWidth>
        <DialogTitle>图片提示词</DialogTitle>
        <DialogContent sx={{ pt: 0.5 }}>
          <Typography
            component="pre"
            sx={{
              m: 0,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              userSelect: 'text',
              WebkitUserSelect: 'text',
              fontFamily: 'inherit',
              lineHeight: 1.7,
            }}
          >
            {promptAttachment?.promptText || '未记录提示词'}
          </Typography>
          <Divider sx={{ my: 1.5 }} />
          <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere', userSelect: 'text' }}>
            生成模型 · {promptAttachment?.imageModel || '未记录'}
            {promptAttachment?.quickImage && (promptAttachment.quickImageUsedDefault ? '（快速出图 · 使用默认模型）' : '（快速出图）')}
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={handleCopyPrompt} disabled={!promptAttachment?.promptText}>复制</Button>
          <Button onClick={onClose}>关闭</Button>
        </DialogActions>
      </Dialog>
      <AppSnackbar open={Boolean(copyStatus)} autoHideDuration={1600}
        severity={copyStatus === 'error' ? 'error' : 'success'} message={copyStatus === 'error' ? '复制失败' : '已复制'}
        onClose={() => setCopyStatus(null)} />
    </>
  );
}
