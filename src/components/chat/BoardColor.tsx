import { useState, type PointerEvent } from 'react';
import { Box, Slider, TextField, Typography } from '@mui/material';
import { clamp, toHex, toHsv } from '../../services/replyBoard';

export default function BoardColor({ color, change }: { color: string; change: (hex: string) => void }) {
  const [hue, setHue] = useState(0);
  const [draft, setDraft] = useState<string>();
  const [preview, setPreview] = useState<ReturnType<typeof toHsv>>();
  const hsv = preview ?? toHsv(color, hue);
  const value = toHex(hsv);
  function apply(next: typeof hsv) {
    setHue(next.h);
    setPreview(undefined);
    change(toHex(next));
  }
  function sample(event: PointerEvent<HTMLDivElement>) {
    const r = event.currentTarget.getBoundingClientRect();
    return { h: hsv.h, s: clamp((event.clientX - r.left) / r.width, 0, 1), v: clamp(1 - (event.clientY - r.top) / r.height, 0, 1) };
  }
  const valid = /^#?[0-9a-f]{6}$/i.test(draft ?? color);
  function enterHex() {
    if (valid && draft) change('#' + draft.replace('#', '').toLowerCase());
    setDraft(undefined);
  }
  return <Box>
    <Box role="group" aria-label="饱和度和明度" tabIndex={0}
      onPointerDown={e => {
        if (e.button || !e.isPrimary) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        setPreview(sample(e));
      }}
      onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) setPreview(sample(e)); }}
      onPointerUp={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) apply(sample(e)); }}
      onPointerCancel={() => setPreview(undefined)}
      onKeyDown={e => {
        const dx = Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft');
        const dy = Number(e.key === 'ArrowUp') - Number(e.key === 'ArrowDown');
        if (dx || dy) {
          e.preventDefault();
          apply({ h: hsv.h, s: clamp(hsv.s + dx * 0.02, 0, 1), v: clamp(hsv.v + dy * 0.02, 0, 1) });
        }
      }}
      sx={{ position: 'relative', cursor: 'crosshair', height: 104, touchAction: 'none', borderRadius: 1.5,
        background: 'linear-gradient(transparent,black),linear-gradient(90deg,white,transparent),hsl(' + hsv.h + ' 100% 50%)' }}>
      <Box sx={{ position: 'absolute', left: hsv.s * 100 + '%', top: (1 - hsv.v) * 100 + '%', transform: 'translate(-50%,-50%)',
        width: 14, height: 14, border: '2px solid white', boxShadow: '0 0 0 1px #0008', borderRadius: '50%', bgcolor: value, pointerEvents: 'none' }} />
    </Box>
    <Box sx={{ display: 'flex', alignItems: 'center', height: 36, px: 1 }}>
      <Slider aria-label="色相" max={359} value={Math.round(hsv.h) % 360} track={false}
        onChange={(_, h) => setPreview({ ...hsv, h: Number(h) })}
        onChangeCommitted={(_, h) => apply({ ...hsv, h: Number(h) })}
        sx={{ height: 9, '& .MuiSlider-rail': { opacity: 1, background: 'linear-gradient(90deg,#f00,#ff0,#0f0,#0ff,#00f,#f0f,#f00)' },
          '& .MuiSlider-thumb': { width: 15, height: 15, bgcolor: 'hsl(' + hsv.h + ' 100% 50%)', border: '2px solid white' } }} />
    </Box>
    <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
      <Typography variant="caption" color="text.secondary">HEX</Typography>
      <TextField size="small" value={draft ?? value.toUpperCase()} error={!valid} onChange={e => setDraft(e.target.value)}
        slotProps={{ htmlInput: { 'aria-label': '十六进制色值', maxLength: 7, style: { fontFamily: 'monospace', padding: '5px 8px' } } }}
        onBlur={enterHex} onKeyDown={e => {
          if (e.key === 'Enter' && valid) (e.target as HTMLInputElement).blur();
          if (e.key === 'Escape') { e.stopPropagation(); setDraft(undefined); }
        }} />
      <Box sx={{ width: 44, height: 28, flexShrink: 0, bgcolor: value, border: '1px solid', borderColor: 'divider', borderRadius: 1 }} />
    </Box>
  </Box>;
}
