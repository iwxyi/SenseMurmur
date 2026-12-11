import { Box } from '@mui/material';
import { useContext, useLayoutEffect, useRef, type ReactNode } from 'react';
import { CONTENT_SCROLL_TO_TOP_EVENT, restoreContentScrollTop, type ContentScrollToTopDetail } from '../../services/contentScrollRegion';
import { AppContentScrollContext } from './AppLayoutContext';

export default function AppRouteScroll({ children, scrollKey, internal = false }: { children: ReactNode; scrollKey: string; internal?: boolean }) {
  const layout = useContext(AppContentScrollContext);
  if (!layout) throw new Error('AppRouteScroll must be used within AppLayout');
  const { positions, headerOffset, resetHeader, syncHeaderScrollTop, handleHeaderScrollTop } = layout;
  const region = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const restoring = useRef(false);
  const restoredTop = useRef<number | null>(null);
  const suppressHeader = useRef(false);

  useLayoutEffect(() => {
    const container = region.current;
    if (!container || internal) return;
    const savedTop = positions.get(scrollKey) || 0;
    let resizeObserver: ResizeObserver | null = null;
    let releaseFrame: number | null = null;
    const restore = () => {
      if (!restoring.current) return;
      const reached = restoreContentScrollTop(container, savedTop);
      restoredTop.current = container.scrollTop;
      syncHeaderScrollTop(container.scrollTop, scrollKey);
      if (reached) {
        restoring.current = false;
        resizeObserver?.disconnect();
      }
    };
    const cancelRestore = () => {
      restoring.current = false;
      restoredTop.current = null;
      resizeObserver?.disconnect();
    };
    const scrollToTop = (event: Event) => {
      cancelRestore();
      positions.set(scrollKey, 0);
      container.scrollTop = 0;
      if ((event as CustomEvent<ContentScrollToTopDetail>).detail?.preserveHeader) {
        suppressHeader.current = true;
        syncHeaderScrollTop(0, scrollKey);
        if (releaseFrame !== null) window.cancelAnimationFrame(releaseFrame);
        releaseFrame = window.requestAnimationFrame(() => { suppressHeader.current = false; });
      } else {
        resetHeader(scrollKey);
      }
    };
    restoring.current = true;
    restore();
    if (restoring.current && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(restore);
      resizeObserver.observe(container);
      if (content.current) resizeObserver.observe(content.current);
    }
    container.addEventListener(CONTENT_SCROLL_TO_TOP_EVENT, scrollToTop);
    container.addEventListener('wheel', cancelRestore, { passive: true });
    container.addEventListener('touchmove', cancelRestore, { passive: true });
    return () => {
      cancelRestore();
      suppressHeader.current = false;
      if (releaseFrame !== null) window.cancelAnimationFrame(releaseFrame);
      container.removeEventListener(CONTENT_SCROLL_TO_TOP_EVENT, scrollToTop);
      container.removeEventListener('wheel', cancelRestore);
      container.removeEventListener('touchmove', cancelRestore);
    };
  }, [internal, positions, resetHeader, scrollKey, syncHeaderScrollTop]);

  return (
    <Box
      ref={region}
      data-pneumata-scroll-region="main"
      onScroll={({ currentTarget }) => {
        if (internal || currentTarget.getClientRects().length === 0) return;
        const top = currentTarget.scrollTop;
        if (restoredTop.current === top) return;
        restoredTop.current = null;
        if (!restoring.current) positions.set(scrollKey, top);
        if (restoring.current || suppressHeader.current) syncHeaderScrollTop(top, scrollKey);
        else handleHeaderScrollTop(top, currentTarget, scrollKey);
      }}
      sx={{
        flex: 1,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        overflow: internal ? 'hidden' : 'auto',
        scrollbarGutter: internal ? 'auto' : 'stable',
      }}
    >
      {headerOffset ? <Box aria-hidden sx={{ height: headerOffset, flexShrink: 0, pointerEvents: 'none' }} /> : null}
      <Box ref={content} sx={internal ? { flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' } : { flex: '0 0 auto' }}>
        {children}
      </Box>
    </Box>
  );
}
