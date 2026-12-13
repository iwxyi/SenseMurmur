import KeyboardArrowDownRounded from '@mui/icons-material/KeyboardArrowDownRounded';
import VideocamOutlined from '@mui/icons-material/VideocamOutlined';
import { Box, Stack, Typography } from '@mui/material';
import type { ReactNode } from 'react';

export default function AvatarCallRecord({ elapsedMs, estimated, children }: { elapsedMs: number; estimated?: boolean; children?: ReactNode }) {
  const seconds = Math.max(0, Math.floor(elapsedMs / 1000));
  const duration = [Math.floor(seconds / 60), seconds % 60].map((part) => String(part).padStart(2, '0')).join(':');
  return (
    <Box component="details" sx={{ mx: 'auto', width: 'min(100%, 42rem)', '& > summary::-webkit-details-marker': { display: 'none' },
      '&[open] .call-record-chevron': { transform: 'rotate(180deg)' } }}>
      <Stack component="summary" direction="row" tabIndex={0} sx={{ listStyle: 'none', width: 'fit-content', maxWidth: '100%',
        minHeight: 42, mx: 'auto', px: 1.5, gap: 1, alignItems: 'center', cursor: 'pointer',
        border: '1px solid', borderColor: 'divider', borderRadius: 3, bgcolor: 'background.paper',
        '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: 2 } }}>
        <VideocamOutlined fontSize="small" />
        <Typography variant="body2">视频通话</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ fontVariantNumeric: 'tabular-nums' }}>{estimated ? `约 ${duration}` : duration}</Typography>
        <KeyboardArrowDownRounded className="call-record-chevron" fontSize="small" />
      </Stack>
      <Stack sx={{ gap: 1, pt: 1.25, '& [data-timeline-family="bubble"]': { boxSizing: 'border-box' } }}>
        {children || <Typography variant="body2" align="center" color="text.secondary">这通电话没有文字记录</Typography>}
      </Stack>
    </Box>
  );
}
