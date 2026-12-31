import { Typography } from '@mui/material';

export function VideoDuration({ durationMs }: { durationMs?: number }) {
  if (!durationMs || !Number.isFinite(durationMs) || durationMs < 0) return null;
  const seconds = Math.max(1, Math.round(durationMs / 1000));
  const hours = Math.floor(seconds / 3600);
  const digits = (n: number) => String(n).padStart(2, '0');
  const label = (hours ? hours + ':' : '') + digits(Math.floor(seconds / 60) % 60) + ':' + digits(seconds % 60);
  return <Typography component="span" variant="caption" aria-label={'视频时长 ' + label}
    sx={{ position: 'absolute', bottom: 6, right: 6, px: 0.65, py: 0.2, borderRadius: 0.75, lineHeight: 1.4,
      pointerEvents: 'none', bgcolor: 'rgba(0,0,0,.58)', color: '#fff', fontVariantNumeric: 'tabular-nums' }}>
    {label}
  </Typography>;
}
