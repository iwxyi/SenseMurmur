import { useEffect, useRef } from 'react';
import { Box } from '@mui/material';
import { PlusIcon as Add } from '../../icons';

const button = {
  position: 'relative', minWidth: 0, height: 38, border: 0, p: 0, background: 'none', cursor: 'pointer',
  borderRadius: 1, touchAction: 'manipulation', userSelect: 'none', WebkitTouchCallout: 'none',
  '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main' },
  '&:hover': { bgcolor: 'action.hover' },
};
const dot = {
  display: 'grid', placeItems: 'center', width: '80%', maxWidth: 30, aspectRatio: '1', mx: 'auto',
  borderRadius: '50%', border: '1px solid #8593a755',
};
const ring = { outline: '2px solid', outlineColor: 'text.primary', outlineOffset: 2 };

export default function BoardPalette({ colors, color, change, edit }: {
  colors: string[]; color: string; change: (value: string) => void; edit: (slot: number | 'custom') => void;
}) {
  const timer = useRef<number | undefined>(undefined);
  const start = useRef<{ x: number; y: number } | null>(null);
  const cancel = () => {
    window.clearTimeout(timer.current);
    start.current = null;
  };
  useEffect(() => cancel, []);
  return <Box role="group" aria-label="画笔颜色" sx={{ display: 'grid', gridTemplateColumns: 'repeat(7,minmax(0,1fr))' }}>
    {colors.map((c, i) => <Box component="button" type="button" key={i} sx={button}
      aria-label={'颜色 ' + c} aria-pressed={c === color} title="点击选色，长按修改" aria-keyshortcuts="F2"
      onContextMenu={e => e.preventDefault()}
      onKeyDown={e => { if (e.key === 'F2') { e.preventDefault(); edit(i); } }}
      onPointerDown={e => {
        if (!e.isPrimary || e.button !== 0) return;
        // Suppress the synthetic mouse down on the dialog backdrop after a touch hold.
        if (e.pointerType !== 'mouse') e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { x: e.clientX, y: e.clientY };
        timer.current = window.setTimeout(() => { cancel(); edit(i); }, 500);
      }}
      onPointerMove={e => {
        const p = start.current;
        if (p && e.isPrimary && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 10) cancel();
      }}
      onPointerUp={e => {
        if (!e.isPrimary || e.button !== 0) return;
        if (start.current) change(c);
        cancel();
      }}
      onLostPointerCapture={cancel} onPointerCancel={cancel}
      onClick={e => { if (e.detail === 0) change(c); }}>
      <Box component="span" sx={{ ...dot, bgcolor: c, ...(color === c && ring) }} />
    </Box>)}
    <Box component="button" type="button" sx={button} aria-label="自定义颜色" title="自定义颜色" onClick={() => edit('custom')}>
      <Box component="span" sx={{ ...dot, background: 'conic-gradient(#ed4667,#f9ce38,#32bf86,#29b7e3,#525bea,#bd52d5,#ed4667)',
        ...(!colors.includes(color) && ring) }}>
        <Add sx={{ fontSize: 17, color: 'white', filter: 'drop-shadow(0 1px 1px #0006)' }} />
      </Box>
    </Box>
  </Box>;
}
