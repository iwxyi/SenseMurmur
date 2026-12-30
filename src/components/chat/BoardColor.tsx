import { useState, type PointerEvent } from 'react';
import { Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Slider, TextField, Typography } from '@mui/material';
import { clamp, toHex, toHsv } from '../../services/replyBoard';

export default function BoardColor({ color: initial, slot, save, close }: {
  color: string; slot: number | 'custom'; save: (hex: string) => void; close: () => void;
}) {
  const [color, change] = useState(initial);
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
  function enterHex(text: string) {
    setDraft(text);
    if (/^#?[0-9a-f]{6}$/i.test(text)) change('#' + text.replace('#', '').toLowerCase());
  }
  return <Dialog open fullWidth maxWidth="xs" onClose={close} sx={{ zIndex: theme => theme.zIndex.modal + 2 }}>
    <DialogTitle>{slot === 'custom' ? '自定义颜色' : '修改常用颜色 ' + (slot + 1)}</DialogTitle>
    <DialogContent>
      <Box sx={{ pt: 1 }}>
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
          sx={{ position: 'relative', cursor: 'crosshair', height: 168, touchAction: 'none', borderRadius: 1.5,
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
          <TextField size="small" value={draft ?? value.toUpperCase()} error={!valid} onChange={e => enterHex(e.target.value)}
            slotProps={{ htmlInput: { 'aria-label': '十六进制色值', maxLength: 7, style: { fontFamily: 'monospace', padding: '5px 8px' } } }}
            onBlur={() => setDraft(undefined)} onKeyDown={e => {
              if (e.key === 'Enter' && valid) (e.target as HTMLInputElement).blur();
              if (e.key === 'Escape') { e.stopPropagation(); setDraft(undefined); }
            }} />
          <Box component="label" title="系统取色器" sx={{ position: 'relative', width: 44, height: 28, flexShrink: 0,
            bgcolor: value, border: '1px solid', borderColor: 'divider', borderRadius: 1, '&:focus-within': { outline: '2px solid' } }}>
            <input aria-label="系统取色器" type="color" value={value} onChange={e => change(e.target.value)}
              style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', opacity: 0, cursor: 'pointer' }} />
          </Box>
        </Box>
      </Box>
    </DialogContent>
    <DialogActions>
      <Button onClick={close}>取消</Button>
      <Button variant="contained" disabled={!valid} onClick={() => save(color)}>{slot === 'custom' ? '使用' : '保存并使用'}</Button>
    </DialogActions>
  </Dialog>;
}
