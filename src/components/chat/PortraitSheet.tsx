import { alpha, Box, ButtonBase, IconButton } from '@mui/material';
import { ChevronLeftIcon, ChevronRightIcon } from '../../icons';
import { useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';

const header = 104;
const peek = 40;
const travel = (height: number) => Math.max(0, height - header - peek);
const defaultStop = (height: number) => Math.round(travel(height) * 0.4);

type Drag = { y: number; top: number; lastY: number; time: number; velocity: number };

export default function PortraitSheet({ src, name, onError, onStep, children }: {
  src: string;
  name: string;
  onError: () => void;
  onStep?: (delta: number) => void;
  children: ReactNode;
}) {
  const [hovered, setHovered] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const swiped = useRef(false);
  const dragged = useRef(false);
  const drag = useRef<Drag | null>(null);

  // One native scroll area handles momentum, including the hand-off to long biographies.
  const updatePortrait = () => {
    const view = viewport.current;
    if (!view || !image.current) return;
    const distance = Math.max(0, Math.min(32, travel(view.clientHeight) / 10, view.scrollTop / 10));
    const exposed = view.clientHeight - header - view.scrollTop;
    view.style.setProperty('--portrait-center', `${Math.max(0, exposed / 2)}px`);
    image.current.style.transform = `translateY(${-distance}px)`;
  };
  useLayoutEffect(() => {
    const view = viewport.current;
    if (!view) return;
    view.scrollTop = defaultStop(view.clientHeight);
    updatePortrait();
  }, []);

  const moveTo = (top: number) => {
    viewport.current?.scrollTo({ top, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  };
  const startDrag = (event: PointerEvent<HTMLButtonElement>) => {
    const view = viewport.current;
    dragged.current = false;
    if (!view || event.pointerType !== 'mouse' || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { y: event.clientY, top: view.scrollTop, lastY: event.clientY, time: event.timeStamp, velocity: 0 };
    view.style.scrollSnapType = 'none';
  };
  const moveDrag = (event: PointerEvent<HTMLButtonElement>) => {
    const state = drag.current;
    const view = viewport.current;
    if (!state || !view) return;
    if (Math.abs(state.y - event.clientY) >= 4) dragged.current = true;
    view.scrollTop = state.top + state.y - event.clientY;
    state.velocity = (state.lastY - event.clientY) / Math.max(8, event.timeStamp - state.time);
    state.lastY = event.clientY;
    state.time = event.timeStamp;
  };
  const endDrag = (event: PointerEvent<HTMLButtonElement>) => {
    const state = drag.current;
    const view = viewport.current;
    if (!state || !view) return;
    drag.current = null;
    const top = view.scrollTop;
    const projected = top + (event.timeStamp - state.time < 90 ? state.velocity * 100 : 0);
    const end = travel(view.clientHeight);
    const middle = defaultStop(view.clientHeight);
    view.style.removeProperty('scroll-snap-type');
    if (!dragged.current) return;
    moveTo(projected < middle / 2 ? 0 : projected < (middle + end) / 2 ? middle : end);
  };

  return <Box ref={viewport} onScroll={updatePortrait} sx={{
    position: 'relative', height: 480, minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain',
    scrollSnapType: 'y mandatory', scrollbarWidth: 'none', '&::-webkit-scrollbar': { display: 'none' },
  }}>
    {[0, 0.4].map(fraction => <Box key={fraction} aria-hidden sx={{
      position: 'absolute', top: `max(0px, calc((100% - ${header + peek}px) * ${fraction}))`,
      width: 1, height: '1px', scrollSnapAlign: 'start', pointerEvents: 'none',
    }} />)}
    <Box onPointerEnter={event => setHovered(event.pointerType !== 'touch')} onPointerLeave={() => setHovered(false)}
      sx={{
      position: 'sticky', top: 0, height: `calc(100% - ${header - peek}px)`, mb: `-${peek}px`,
      '&:has(:focus-visible) .portrait-arrow': { opacity: 1, pointerEvents: 'auto' },
    }} onKeyDown={event => {
      if (!onStep || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      onStep(event.key === 'ArrowLeft' ? -1 : 1);
    }}>
      <ButtonBase disableRipple aria-label="切换形象图和角色资料"
        onPointerDown={event => {
          swiped.current = false;
          swipe.current = onStep && event.isPrimary ? { x: event.clientX, y: event.clientY } : null;
        }}
        onPointerCancel={() => { swipe.current = null; }}
        onPointerUp={event => {
          const start = swipe.current;
          swipe.current = null;
          if (!onStep || !start) return;
          const dx = event.clientX - start.x;
          if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(event.clientY - start.y) * 1.5) return;
          swiped.current = true;
          onStep(dx < 0 ? 1 : -1);
        }}
        onClick={event => {
          const view = viewport.current;
          if (!view || (event.detail && swiped.current)) return;
          moveTo(view.scrollTop < 2 ? defaultStop(view.clientHeight) : 0);
        }}
        sx={{ display: 'block', width: '100%', height: '100%', touchAction: onStep ? 'pan-y pinch-zoom' : 'auto' }}>
        <Box component="img" ref={image} data-profile-part="portrait" src={src} alt={`${name}的形象图`}
          onError={onError} draggable={false} sx={{
            width: '100%', height: '100%', display: 'block', objectFit: 'cover', objectPosition: 'center 20%',
            '@media (prefers-reduced-motion: reduce)': { transform: 'none !important' },
          }} />
      </ButtonBase>
      {onStep && [-1, 1].map(delta => (
        <IconButton key={delta} disableRipple className="portrait-arrow" aria-label={delta < 0 ? '上一张形象图' : '下一张形象图'}
          onClick={() => onStep(delta)} sx={{
            position: 'absolute', [delta < 0 ? 'left' : 'right']: 10, top: 'calc(var(--portrait-center) - 17px)',
            width: 34, height: 34,
            opacity: hovered ? 1 : 0, pointerEvents: hovered ? 'auto' : 'none',
            color: 'common.white', bgcolor: 'rgba(0,0,0,0.38)', '&:hover': { bgcolor: 'rgba(0,0,0,0.58)' },
            '@media (prefers-reduced-motion: no-preference)': { transition: 'opacity 150ms, background-color 150ms' },
          }}>
          {delta < 0 ? <ChevronLeftIcon /> : <ChevronRightIcon />}
        </IconButton>
      ))}
    </Box>
    <Box data-profile-sheet="" sx={{
      position: 'relative', bgcolor: theme => alpha(theme.palette.background.paper, 1), borderRadius: '24px 24px 0 0',
      minHeight: `calc(100% - ${peek}px)`, scrollMarginTop: `${peek}px`, scrollSnapAlign: 'start',
    }}>
      <ButtonBase disableRipple aria-label="展开或收起角色资料"
        onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={endDrag} onLostPointerCapture={endDrag}
        onClick={event => {
          const view = viewport.current;
          if (!view || (event.detail && dragged.current)) return;
          const end = travel(view.clientHeight);
          moveTo(view.scrollTop >= end - 1 ? defaultStop(view.clientHeight) : end);
        }}
        sx={{ width: '100%', height: 24, display: 'flex', cursor: 'grab', '&:active': { cursor: 'grabbing' },
          '&::after': { content: '""', width: 34, height: 4, borderRadius: 3, bgcolor: 'text.disabled' },
          '&.Mui-focusVisible::after': { bgcolor: 'primary.main' },
        }} />
      {children}
    </Box>
  </Box>;
}
