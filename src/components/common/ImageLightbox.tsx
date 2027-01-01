import { useLocalChatImage } from '../../hooks/useLocalChatImage';
import { useLocalVideo } from '../../hooks/useLocalVideo';
import type { MessageAttachment } from '../../types/message';
import ImagePointActions, { type PictureActions } from './ImagePointActions';
import {
  PencilIcon as EditOutlinedIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  XIcon as CloseIcon,
  RotateCcwIcon as RestartAltIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from '../../icons';
import BoardDialog from '../chat/BoardDialog';
import { ReplyContext } from '../chat/replyContext';
import { useContext, useCallback, useEffect, useRef, useState } from 'react';
import { Box, CircularProgress, Dialog, Fade, IconButton, Typography, Zoom } from '@mui/material';
import { TransformComponent, TransformWrapper, type ReactZoomPanPinchRef } from 'react-zoom-pan-pinch';
import { motion, prefersReducedMotion, transition } from '../../styles/motion';
import { previewWheel } from './previewZoom';

export interface LightboxImageItem {
  key?: string;
  kind?: 'image' | 'video';
  src: string;
  fullSrc?: string;
  checksum?: string;
  alt?: string;
  poster?: string;
}

interface ImageLightboxProps {
  imageAttachment?: MessageAttachment;
  enableImageMenu?: boolean;
  onRegenerateImage?: () => void;
  pictureActions?: PictureActions;
  open: boolean;
  images: LightboxImageItem[];
  index: number;
  onIndexChange: (index: number) => void;
  resolveImageSrc?: (src: string) => Promise<string | undefined>;
  onReachStart?: () => void | Promise<void>;
  reachStartVersion?: string | number;
  maxReachStartAttempts?: number;
  onClose: () => void;
  onExited?: () => void;
  thumbnailOrigin?: { key: string; rect: { x: number; y: number; width: number; height: number } };
}

const SWIPE_THRESHOLD = 54;

function LightboxVideo({ src, poster, alt, sourceRatio }: { src: string; poster?: string; alt?: string; sourceRatio?: number }) {
  const playback = useLocalVideo(src);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <Box
      data-media-stage
      sx={{
        position: 'relative',
        width: sourceRatio ? `min(calc(88dvh * ${sourceRatio}), calc(100vw - 24px))` : 'auto',
        maxWidth: '100%',
        maxHeight: '88dvh',
        aspectRatio: sourceRatio ? `${sourceRatio}` : undefined,
        bgcolor: 'common.black',
        overflow: 'hidden',
      }}
    >
      {playback.src && <Box
        component="video"
        src={playback.src}
        poster={poster}
        controls
        autoPlay
        playsInline
        onLoadedData={() => setReady(true)}
        onError={() => setFailed(true)}
        aria-label={alt || '聊天视频'}
        sx={{ display: 'block', width: '100%', height: '100%', maxHeight: '88dvh', objectFit: 'contain' }}
      />}
      {!ready ? (
        <Box sx={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', pointerEvents: 'none' }}>
          {failed || (!playback.pending && !playback.src) ? <Typography color="common.white" variant="body2">视频加载失败</Typography> : <CircularProgress size={28} sx={{ color: 'common.white' }} />}
        </Box>
      ) : null}
    </Box>
  );
}

function animateFromThumbnail(node: HTMLElement, rect: { x: number; y: number; width: number; height: number }, opening: boolean) {
  if (prefersReducedMotion()) return;
  const stage = node.querySelector<HTMLElement>('[data-media-stage]');
  if (!stage) return;
  stage.getAnimations().forEach((animation) => animation.cancel());
  const target = stage.getBoundingClientRect();
  if (!target.width || !target.height) return;
  const thumbnail = {
    transform: `translate3d(${rect.x - target.x}px, ${rect.y - target.y}px, 0) scale(${rect.width / target.width}, ${rect.height / target.height})`,
    borderRadius: '8px',
  };
  const fullscreen = { transform: 'translate3d(0, 0, 0) scale(1)', borderRadius: '0px' };
  stage.animate(opening ? [thumbnail, fullscreen] : [fullscreen, thumbnail], {
    duration: opening ? 240 : 190,
    easing: opening ? 'cubic-bezier(0.2, 0, 0, 1)' : 'cubic-bezier(0.4, 0, 1, 1)',
    fill: 'forwards',
  });
}

function photoKey(item: LightboxImageItem) {
  return [item.key, item.fullSrc || item.src, item.checksum].join('\0');
}

function LightboxPhoto({ item, sourceRect, pending, imageRef, interactive, onReady }: {
  item: LightboxImageItem;
  sourceRect?: NonNullable<ImageLightboxProps['thumbnailOrigin']>['rect'];
  pending: boolean;
  imageRef: React.RefObject<HTMLImageElement | null>;
  interactive: boolean;
  onReady: (src: string) => void;
}) {
  const request = item.fullSrc || item.src;
  const stored = item.kind === 'image' && request.startsWith('/uploads/media/');
  const local = useLocalChatImage(stored ? request : undefined, item.checksum);
  const activeSrc = stored ? local.src : request;
  const [broken, setBroken] = useState(false);
  const failed = local.failed || broken;
  useEffect(() => {
    if (failed && pending) onReady('');
  }, [failed, pending, onReady]);
  // Percentage-sized SVGs have no intrinsic pixel width in a shrink-to-fit grid.
  const fitSvg = !sourceRect && activeSrc?.startsWith('data:image/svg+xml');
  return (
    <Box
      data-media-stage={sourceRect && !pending ? true : undefined}
      aria-hidden={pending}
      style={pending ? { position: 'absolute', visibility: 'hidden', pointerEvents: 'none' } : undefined}
      sx={{
        width: sourceRect ? `min(calc(88dvh * ${sourceRect.width / sourceRect.height}), calc(100vw - 24px))` : fitSvg ? '100%' : 'auto',
        maxWidth: '100%',
        maxHeight: '88dvh',
        aspectRatio: sourceRect ? `${sourceRect.width / sourceRect.height}` : undefined,
        display: 'grid',
        placeItems: 'center',
      }}
    >
      {failed || !activeSrc ? (
        failed ? <Typography color="text.primary" role="status">原图加载失败，请重新打开</Typography>
          : <CircularProgress size={28} aria-label="正在加载原图" />
      ) : <Box
        ref={pending ? undefined : imageRef}
        onLoad={async (event: React.SyntheticEvent<HTMLImageElement>) => {
          const image = event.currentTarget;
          if (pending && image.decode) {
            try {
              await image.decode();
            } catch {
              if (image.isConnected) setBroken(true);
              return;
            }
          }
          if (image.isConnected) onReady(activeSrc);
        }}
        onError={() => setBroken(true)}
        component="img"
        src={activeSrc}
        alt={item.alt || ''}
        draggable={false}
        style={interactive ? { pointerEvents: 'auto', WebkitTouchCallout: 'none' } : undefined}
        sx={{
          width: sourceRect || fitSvg ? '100%' : undefined,
          height: sourceRect ? '100%' : undefined,
          maxWidth: '100%',
          maxHeight: '88vh',
          objectFit: 'contain',
          userSelect: 'none',
          borderRadius: activeSrc.startsWith('data:image/svg') ? 2 : 1.25,
          boxShadow: (theme) => fitSvg ? 'none' : theme.palette.mode === 'light' ? '0 28px 80px rgba(15,23,42,0.18)' : '0 28px 80px rgba(0,0,0,0.34)',
          transition: transition(['translate'], motion.durations.label, motion.softOut),
          '@media (prefers-reduced-motion: reduce)': { transition: 'none' },
        }}
      />}
    </Box>
  );
}

export default function ImageLightbox({ onRegenerateImage, enableImageMenu, imageAttachment, pictureActions, open, images, index, onIndexChange, resolveImageSrc, onReachStart, reachStartVersion, maxReachStartAttempts = 20, onClose, onExited, thumbnailOrigin }: ImageLightboxProps) {
  const replies = useContext(ReplyContext);
  const [annotation, setAnnotation] = useState('');
  const imageRef = useRef<HTMLImageElement | null>(null);
  const [zoomScale, setZoomScale] = useState(1);
  const [resolvedActiveSrc, setResolvedActiveSrc] = useState<{ request: string; src: string } | null>(null);
  const pointerStartRef = useRef<{ x: number; y: number; pointerId: number; reduced: boolean } | null>(null);
  const draggedRef = useRef(false);
  const activePointerIdsRef = useRef<Set<number>>(new Set());
  const transformRef = useRef<ReactZoomPanPinchRef | null>(null);
  const lastWheelSwitchAtRef = useRef(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const safeIndex = images.length ? Math.min(Math.max(index, 0), images.length - 1) : 0;
  const activeImage = images[safeIndex];
  // 切图时保持 Dialog 的过渡组件不变，只有原图使用缩略图的位置和比例。
  const sourceRect = thumbnailOrigin && thumbnailOrigin.key === activeImage?.key ? thumbnailOrigin.rect : undefined;
  const activeSrcRequest = activeImage?.fullSrc || activeImage?.src || '';
  const resolvedSrc = resolvedActiveSrc?.request === activeSrcRequest ? resolvedActiveSrc.src : activeSrcRequest;
  const [displayed, setDisplayed] = useState<{ item: LightboxImageItem; src: string } | null>(null);
  const photo = activeImage && activeImage.kind !== 'video'
    ? (resolveImageSrc ? { ...activeImage, fullSrc: resolvedSrc } : activeImage) : null;
  // 保留已显示的图片和它的本地 URL。新图加载完成后原位接替，快速连翻只保留最后一次请求。
  const ready = photo && displayed && photoKey(displayed.item) === photoKey(photo);
  const photos = photo ? (displayed?.src && !ready ? [displayed.item, photo] : [photo]) : [];
  const activeSrc = ready ? displayed?.src : undefined;
  const hasMultiple = images.length > 1;
  const canUseGalleryNavigation = zoomScale <= 1.01;
  const canGoPrev = hasMultiple && safeIndex > 0;
  const canGoNext = hasMultiple && safeIndex < images.length - 1;
  const reachStartTokenRef = useRef<string | null>(null);
  const reachStartAttemptsRef = useRef(0);

  const resetDrag = useCallback(() => {
    pointerStartRef.current = null;
    const image = imageRef.current;
    if (!image) return;
    image.style.removeProperty('transition');
    image.style.removeProperty('translate');
  }, []);

  const goPrev = useCallback(() => {
    if (!hasMultiple) return;
    if (!canUseGalleryNavigation) return;
    if (!canGoPrev) return;
    resetDrag();
    setZoomScale(1);
    transformRef.current?.resetTransform(0);
    onIndexChange(safeIndex - 1);
  }, [canGoPrev, canUseGalleryNavigation, hasMultiple, onIndexChange, resetDrag, safeIndex]);

  const goNext = useCallback(() => {
    if (!canUseGalleryNavigation) return;
    if (!canGoNext) return;
    resetDrag();
    setZoomScale(1);
    transformRef.current?.resetTransform(0);
    onIndexChange(safeIndex + 1);
  }, [canGoNext, canUseGalleryNavigation, onIndexChange, resetDrag, safeIndex]);

  const handleKeyDown = useCallback((event: KeyboardEvent | React.KeyboardEvent<HTMLElement>) => {
    if (annotation || event.defaultPrevented) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      transformRef.current?.zoomIn(0.32, 180);
      return;
    }
    if (event.key === '-' || event.key === '_') {
      event.preventDefault();
      transformRef.current?.zoomOut(0.32, 180);
      return;
    }
    if (event.key === '0') {
      event.preventDefault();
      transformRef.current?.resetTransform(180);
      return;
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      goPrev();
      return;
    }
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      goNext();
    }
  }, [annotation, goNext, goPrev, onClose]);

  useEffect(() => {
    if (!open) return undefined;
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleKeyDown, open]);

  useEffect(() => {
    if (open) requestAnimationFrame(() => containerRef.current?.focus());
  }, [open]);

  useEffect(() => {
    if (!open) {
      reachStartTokenRef.current = null;
      reachStartAttemptsRef.current = 0;
      return;
    }
    if (!activeImage || safeIndex !== 0 || !onReachStart) return;
    if (reachStartAttemptsRef.current >= maxReachStartAttempts) return;
    const token = `${reachStartVersion ?? 'static'}:${images.length}:${activeImage.key || activeImage.fullSrc || activeImage.src}`;
    if (reachStartTokenRef.current === token) return;
    reachStartTokenRef.current = token;
    reachStartAttemptsRef.current += 1;
    void onReachStart?.();
  }, [activeImage, images.length, maxReachStartAttempts, onReachStart, open, reachStartVersion, safeIndex]);

  useEffect(() => {
    if (!open) {
      resetDrag();
      activePointerIdsRef.current.clear();
    }
  }, [open, resetDrag]);

  useEffect(() => {
    resetDrag();
    transformRef.current?.resetTransform(0);
  }, [activeSrcRequest, resetDrag]);

  useEffect(() => {
    if (!open || !activeSrcRequest || !resolveImageSrc) return undefined;
    let active = true;
    void resolveImageSrc(activeSrcRequest).then((resolved) => {
      if (active && resolved) setResolvedActiveSrc({ request: activeSrcRequest, src: resolved });
    }).catch(() => undefined);
    return () => { active = false; };
  }, [activeSrcRequest, open, resolveImageSrc]);

  const handlePointerDown = (event: React.PointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    const target = event.target;
    if (target instanceof HTMLVideoElement && event.clientY >= target.getBoundingClientRect().bottom - 56) return;
    activePointerIdsRef.current.add(event.pointerId);
    draggedRef.current = activePointerIdsRef.current.size > 1;
    if (!hasMultiple) return;
    if (!canUseGalleryNavigation) return;
    if (activePointerIdsRef.current.size > 1) {
      resetDrag();
      return;
    }
    pointerStartRef.current = { x: event.clientX, y: event.clientY, pointerId: event.pointerId, reduced: prefersReducedMotion() };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLElement>) => {
    const start = pointerStartRef.current;
    if (!start || start.pointerId !== event.pointerId) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    // 指针捕获会让拖动后的 click 落在背景上。
    if (Math.max(Math.abs(dx), Math.abs(dy)) > 6) draggedRef.current = true;
    const image = imageRef.current;
    if (!image || start.reduced || !canUseGalleryNavigation) return;
    const blocked = dx > 0 ? !canGoPrev : !canGoNext;
    const limit = blocked ? 40 : 160;
    const offset = Math.abs(dy) > Math.abs(dx) * 1.3 ? 0 : Math.sign(dx) * Math.min(limit, Math.abs(dx) * (blocked ? 0.2 : 1));
    image.style.transition = 'none';
    image.style.translate = `${offset}px 0`;
  };

  const finishPointerGesture = (event: React.PointerEvent<HTMLElement>) => {
    activePointerIdsRef.current.delete(event.pointerId);
    const start = pointerStartRef.current;
    if (!start || start.pointerId !== event.pointerId) return;
    resetDrag();
    if (event.type !== 'pointerup' || !canUseGalleryNavigation) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (Math.abs(dy) > Math.abs(dx) * 1.3) return;
    if (dx <= -SWIPE_THRESHOLD) goNext();
    if (dx >= SWIPE_THRESHOLD) goPrev();
  };

  const handleWheel = (event: React.WheelEvent<HTMLElement>) => {
    if (!canUseGalleryNavigation) return;
    if (!hasMultiple || Math.abs(event.deltaX) < Math.max(40, Math.abs(event.deltaY) * 1.5)) return;
    const now = Date.now();
    if (now - lastWheelSwitchAtRef.current < 360) return;
    lastWheelSwitchAtRef.current = now;
    if (event.deltaX > 0) goNext();
    if (event.deltaX < 0) goPrev();
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth={false}
      fullScreen
      slots={{ transition: thumbnailOrigin ? Fade : Zoom }}
      slotProps={{
        transition: {
          timeout: { enter: sourceRect ? 240 : 180, exit: sourceRect ? 190 : 140 },
          onEnter: (node: HTMLElement) => { if (sourceRect) animateFromThumbnail(node, sourceRect, true); },
          onExit: (node: HTMLElement) => { if (sourceRect && photos.length < 2) animateFromThumbnail(node, sourceRect, false); },
          onExited: () => { setDisplayed(null); onExited?.(); },
        },
        backdrop: {
          sx: (theme) => ({
            bgcolor: theme.palette.mode === 'light' ? 'rgba(248,250,252,0.72)' : 'rgba(8,12,18,0.74)',
            backdropFilter: 'blur(24px) saturate(1.18)',
            WebkitBackdropFilter: 'blur(24px) saturate(1.18)',
          }),
        },
        paper: {
          sx: (theme) => ({
            m: 0,
            width: '100%',
            height: '100%',
            maxWidth: 'none',
            maxHeight: 'none',
            bgcolor: 'transparent',
            boxShadow: 'none',
            overflow: 'hidden',
            color: theme.palette.text.primary,
          }),
        },
      }}
    >
      <Box
        ref={containerRef}
        tabIndex={-1}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishPointerGesture}
        onPointerCancel={finishPointerGesture}
        onWheel={handleWheel}
        onKeyDown={handleKeyDown}
        onClick={(event) => {
          if (!draggedRef.current && event.target === event.currentTarget) onClose();
        }}
        sx={{
          position: 'relative',
          width: '100%',
          height: '100dvh',
          maxWidth: '100%',
          boxSizing: 'border-box',
          display: 'grid',
          placeItems: 'center',
          p: { xs: 1.5, sm: 3 },
          outline: 'none',
          touchAction: 'none',
          overflow: 'hidden',
          bgcolor: (theme) => theme.palette.mode === 'light' ? 'rgba(255,255,255,0.18)' : 'rgba(2,6,23,0.12)',
        }}
      >
        <IconButton
          aria-label="关闭媒体浏览器"
          onClick={onClose}
          onPointerDown={(event) => event.stopPropagation()}
          sx={{
            position: 'absolute',
            top: { xs: 10, sm: 18 },
            right: { xs: 10, sm: 18 },
            zIndex: 3,
            color: (theme) => theme.palette.mode === 'light' ? 'rgba(15,23,42,0.82)' : 'rgba(248,250,252,0.9)',
            bgcolor: (theme) => theme.palette.mode === 'light' ? 'rgba(255,255,255,0.48)' : 'rgba(15,23,42,0.48)',
            border: 1,
            borderColor: (theme) => theme.palette.mode === 'light' ? 'rgba(15,23,42,0.08)' : 'rgba(248,250,252,0.12)',
            backdropFilter: 'blur(16px) saturate(1.2)',
            WebkitBackdropFilter: 'blur(16px) saturate(1.2)',
            boxShadow: (theme) => theme.palette.mode === 'light' ? '0 12px 30px rgba(15,23,42,0.10)' : '0 12px 30px rgba(0,0,0,0.22)',
            '&:hover': {
              bgcolor: (theme) => theme.palette.mode === 'light' ? 'rgba(255,255,255,0.68)' : 'rgba(30,41,59,0.64)',
            },
          }}
        >
          <CloseIcon />
        </IconButton>

        {hasMultiple ? (
          <Box
            component="button"
            type="button"
            aria-label="上一个媒体"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              goPrev();
            }}
            sx={{
              position: 'absolute',
              inset: '0 auto 0 0',
              zIndex: 2,
              width: { xs: 68, sm: 112, md: 148 },
              p: 0,
              border: 0,
              bgcolor: 'transparent',
              cursor: canGoPrev && canUseGalleryNavigation ? 'pointer' : 'default',
              opacity: canGoPrev && canUseGalleryNavigation ? 1 : 0.18,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'flex-start',
              pl: { xs: 1, sm: 2 },
              '&:hover .lightbox-edge-icon': canGoPrev && canUseGalleryNavigation ? {
                opacity: 1,
                transform: 'translateX(0) scale(1)',
                bgcolor: (theme) => theme.palette.mode === 'light' ? 'rgba(255,255,255,0.64)' : 'rgba(30,41,59,0.58)',
              } : {},
            }}
          >
            <Box
              component="span"
              className="lightbox-edge-icon"
              sx={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: '50%',
                p: 1,
                color: (theme) => theme.palette.mode === 'light' ? 'rgba(15,23,42,0.76)' : 'rgba(248,250,252,0.86)',
                bgcolor: (theme) => theme.palette.mode === 'light' ? 'rgba(255,255,255,0.42)' : 'rgba(15,23,42,0.42)',
                border: 1,
                borderColor: (theme) => theme.palette.mode === 'light' ? 'rgba(15,23,42,0.08)' : 'rgba(248,250,252,0.12)',
                backdropFilter: 'blur(16px) saturate(1.2)',
                WebkitBackdropFilter: 'blur(16px) saturate(1.2)',
                boxShadow: (theme) => theme.palette.mode === 'light' ? '0 14px 34px rgba(15,23,42,0.12)' : '0 14px 34px rgba(0,0,0,0.24)',
                opacity: { xs: 0.76, sm: 0.86 },
                transform: { xs: 'translateX(-4px) scale(0.98)', sm: 'translateX(-6px) scale(0.98)' },
                transition: 'background-color 160ms ease, opacity 160ms ease, transform 160ms ease',
                pointerEvents: 'none',
              }}
            >
              <ChevronLeftIcon />
            </Box>
          </Box>
        ) : null}

        {open && activeSrc && activeImage && activeImage.kind !== 'video' && (enableImageMenu || pictureActions) && (
          <ImagePointActions regenerate={onRegenerateImage} key={activeImage.key || activeSrc} image={imageRef} attachment={imageAttachment} actions={pictureActions} close={onClose} />
        )}
        {activeImage ? (
          <Box
            sx={{
              width: '100%',
              height: '100%',
              display: 'grid',
              placeItems: 'center',
              minWidth: 0,
              minHeight: 0,
              zIndex: 1,
            }}
          >
            <TransformWrapper
              key={activeImage.kind === 'video' ? activeImage.key || activeSrcRequest : 'photos'}
              ref={transformRef}
              initialScale={1}
              minScale={1}
              maxScale={6}
              centerOnInit
              centerZoomedOut
              limitToBounds
              doubleClick={{ mode: 'toggle', step: 1.5, animationTime: 180 }}
              wheel={previewWheel}
              pinch={{ step: 5 }}
              panning={{ disabled: canUseGalleryNavigation, velocityDisabled: false, allowLeftClickPan: true }}
              onTransform={(ref) => setZoomScale(ref.state.scale)}
              onInit={(ref) => {
                transformRef.current = ref;
                if (activeImage.kind === 'video') setDisplayed(null);
                setZoomScale(ref.state.scale);
              }}
            >
              <TransformComponent
                wrapperStyle={{
                  width: '100%',
                  height: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  overflow: 'hidden',
                }}
                contentStyle={{
                  width: '100%',
                  height: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {activeImage.kind === 'video' ? (
                  <LightboxVideo
                    key={activeImage.key || activeSrcRequest}
                    src={resolvedSrc}
                    poster={activeImage.poster}
                    alt={activeImage.alt}
                    sourceRatio={sourceRect ? sourceRect.width / sourceRect.height : undefined}
                  />
                ) : (
                  photos.map((item) => (
                    <LightboxPhoto
                      key={photoKey(item)}
                      item={item}
                      sourceRect={thumbnailOrigin?.key === item.key ? thumbnailOrigin?.rect : undefined}
                      pending={photos.length > 1 && item === photo}
                      imageRef={imageRef}
                      interactive={Boolean(enableImageMenu || pictureActions)}
                      onReady={(src) => setDisplayed({ item, src })}
                    />
                  ))
                )}
              </TransformComponent>
            </TransformWrapper>
          </Box>
        ) : null}

        {hasMultiple ? (
          <Box
            component="button"
            type="button"
            aria-label="下一个媒体"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              goNext();
            }}
            sx={{
              position: 'absolute',
              inset: '0 0 0 auto',
              zIndex: 2,
              width: { xs: 68, sm: 112, md: 148 },
              p: 0,
              border: 0,
              bgcolor: 'transparent',
              cursor: canGoNext && canUseGalleryNavigation ? 'pointer' : 'default',
              opacity: canGoNext && canUseGalleryNavigation ? 1 : 0.18,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'flex-end',
              pr: { xs: 1, sm: 2 },
              '&:hover .lightbox-edge-icon': canGoNext && canUseGalleryNavigation ? {
                opacity: 1,
                transform: 'translateX(0) scale(1)',
                bgcolor: (theme) => theme.palette.mode === 'light' ? 'rgba(255,255,255,0.64)' : 'rgba(30,41,59,0.58)',
              } : {},
            }}
          >
            <Box
              component="span"
              className="lightbox-edge-icon"
              sx={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: '50%',
                p: 1,
                color: (theme) => theme.palette.mode === 'light' ? 'rgba(15,23,42,0.76)' : 'rgba(248,250,252,0.86)',
                bgcolor: (theme) => theme.palette.mode === 'light' ? 'rgba(255,255,255,0.42)' : 'rgba(15,23,42,0.42)',
                border: 1,
                borderColor: (theme) => theme.palette.mode === 'light' ? 'rgba(15,23,42,0.08)' : 'rgba(248,250,252,0.12)',
                backdropFilter: 'blur(16px) saturate(1.2)',
                WebkitBackdropFilter: 'blur(16px) saturate(1.2)',
                boxShadow: (theme) => theme.palette.mode === 'light' ? '0 14px 34px rgba(15,23,42,0.12)' : '0 14px 34px rgba(0,0,0,0.24)',
                opacity: { xs: 0.76, sm: 0.86 },
                transform: { xs: 'translateX(4px) scale(0.98)', sm: 'translateX(6px) scale(0.98)' },
                transition: 'background-color 160ms ease, opacity 160ms ease, transform 160ms ease',
                pointerEvents: 'none',
              }}
            >
              <ChevronRightIcon />
            </Box>
          </Box>
        ) : null}

        <Box
          sx={{
            position: 'absolute',
            top: { xs: 10, sm: 18 },
            left: { xs: 10, sm: 18 },
            zIndex: 3,
            display: 'flex',
            gap: 0.75,
          }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          {[
            { label: '放大', icon: <ZoomInIcon />, action: 'zoomIn' },
            { label: '缩小', icon: <ZoomOutIcon />, action: 'zoomOut' },
            { label: '还原', icon: <RestartAltIcon />, action: 'reset' },
            ...((activeSrc || photos.length > 1) && (!replies || replies.enabled('board'))
              ? [{ label: '编辑图片', icon: <EditOutlinedIcon />, action: 'edit' }] : []),
          ].map((item) => (
            <IconButton
              key={item.label}
              aria-label={item.label}
              title={item.label}
              aria-disabled={item.action === 'edit' && !activeSrc || undefined}
              onClick={(event) => {
                event.stopPropagation();
                if (item.action === 'edit' && activeSrc) setAnnotation(activeSrc);
                if (item.action === 'zoomIn') transformRef.current?.zoomIn(0.32, 180);
                if (item.action === 'zoomOut') transformRef.current?.zoomOut(0.32, 180);
                if (item.action === 'reset') transformRef.current?.resetTransform(180);
              }}
              sx={{
                color: (theme) => theme.palette.mode === 'light' ? 'rgba(15,23,42,0.78)' : 'rgba(248,250,252,0.88)',
                bgcolor: (theme) => theme.palette.mode === 'light' ? 'rgba(255,255,255,0.46)' : 'rgba(15,23,42,0.46)',
                border: 1,
                borderColor: (theme) => theme.palette.mode === 'light' ? 'rgba(15,23,42,0.08)' : 'rgba(248,250,252,0.12)',
                backdropFilter: 'blur(16px) saturate(1.2)',
                WebkitBackdropFilter: 'blur(16px) saturate(1.2)',
                boxShadow: (theme) => theme.palette.mode === 'light' ? '0 12px 30px rgba(15,23,42,0.10)' : '0 12px 30px rgba(0,0,0,0.22)',
                '&:hover': {
                  bgcolor: (theme) => theme.palette.mode === 'light' ? 'rgba(255,255,255,0.68)' : 'rgba(30,41,59,0.64)',
                },
              }}
            >
              {item.icon}
            </IconButton>
          ))}
        </Box>

        {hasMultiple ? (
          <Typography
            variant="caption"
            sx={{
              position: 'absolute',
              bottom: { xs: 14, sm: 20 },
              px: 1.1,
              py: 0.35,
              borderRadius: 99,
              color: (theme) => theme.palette.mode === 'light' ? 'rgba(15,23,42,0.68)' : 'rgba(248,250,252,0.76)',
              bgcolor: (theme) => theme.palette.mode === 'light' ? 'rgba(255,255,255,0.40)' : 'rgba(15,23,42,0.34)',
              backdropFilter: 'blur(14px) saturate(1.15)',
              WebkitBackdropFilter: 'blur(14px) saturate(1.15)',
            }}
          >
            {safeIndex + 1} / {images.length}
          </Typography>
        ) : null}
      </Box>
      {open && annotation && <BoardDialog source={annotation} close={() => setAnnotation('')}
        onAdded={() => { setAnnotation(''); onClose(); }} />}
    </Dialog>
  );
}
