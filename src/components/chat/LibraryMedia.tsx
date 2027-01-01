import { Box, Button, Dialog, DialogActions, DialogContent } from '@mui/material';
import { useState } from 'react';
import type { MessageAttachment } from '../../types/message';
import ResourcePreview from '../ResourcePreview';

export default function LibraryMedia({ attachment, compact }: { attachment: MessageAttachment; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const item = {
    id: attachment.id, resourceKey: attachment.resourceKey, name: attachment.fileName || attachment.altText,
    category: attachment.kind, kind: attachment.kind, mimeType: attachment.mimeType || '', url: '',
    sizeBytes: attachment.sizeBytes || 0, createdAt: attachment.createdAt, deletedAt: null,
  };
  const video = attachment.kind === 'video';
  return <>
    <Box component={compact ? 'span' : 'button'} aria-label={item.name}
      onClick={compact ? undefined : () => setOpen(true)}
      sx={{ p: 0, border: 0, display: 'block', overflow: 'hidden', borderRadius: compact ? '50%' : 2,
        bgcolor: 'action.hover', cursor: 'pointer', width: compact ? 24 : 'min(220px, 60vw)', maxWidth: '100%',
        aspectRatio: video ? '16 / 9' : '1', position: 'relative' }}>
      <ResourcePreview item={item} />
      {video && <Box component="span" sx={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', color: 'white', textShadow: '0 1px 6px black' }}>▶</Box>}
    </Box>
    {open && <Dialog open onClose={() => setOpen(false)} maxWidth="md" fullWidth>
      <DialogContent><ResourcePreview item={item} full /></DialogContent>
      <DialogActions><Button onClick={() => setOpen(false)}>关闭</Button></DialogActions>
    </Dialog>}
  </>;
}
