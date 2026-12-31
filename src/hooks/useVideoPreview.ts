import { useCallback, useState } from 'react';
import { localVideoPrefix, videoRecord } from '../services/chatVideoDb';
import { useLocalVideo } from './useLocalVideo';

export function capturePreviewFrame(video: HTMLVideoElement | null) {
  if (!video || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth || !video.videoHeight) return;
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 720 / Math.max(video.videoWidth, video.videoHeight));
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  try {
    const context = canvas.getContext('2d');
    if (!context) return;
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.78);
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'SecurityError')) throw error;
    // A cross-origin video can still play without a captured poster.
    return undefined;
  } finally {
    canvas.width = canvas.height = 0;
  }
}

export function useVideoPreview(source?: string, interactive = false) {
  const [frame, setFrame] = useState<{ source: string; poster: string }>();
  const captured = !interactive && frame?.source === source ? frame?.poster : undefined;
  // Stop holding the Blob URL as soon as the static preview replaces the decoder.
  const resolved = useLocalVideo(captured ? undefined : source, !interactive);
  const stored = source?.startsWith(localVideoPrefix);
  const localSource = !interactive && (stored || source?.startsWith('data:video/') || source?.startsWith('blob:'))
    ? resolved.src : undefined;
  // Release the decoder after the first frame, including when navigating away mid-load.
  const attachLocalPreview = useCallback((video: HTMLVideoElement | null) => {
    if (!video || !localSource) return;
    // loadeddata can fire before Chrome has presented a drawable frame.
    const capture = () => {
      const preview = capturePreviewFrame(video);
      if (preview && source) {
        setFrame({ source, poster: preview });
        if (stored) void videoRecord('posters', source, preview).catch(() => console.warn('视频封面缓存失败'));
      }
    };
    const seekPreview = () => {
      video.currentTime = Number.isFinite(video.duration) ? Math.min(0.05, video.duration / 2) : 0.05;
    };
    video.addEventListener('loadedmetadata', seekPreview, { once: true });
    video.addEventListener('seeked', capture, { once: true });
    video.src = localSource;
    return () => {
      video.removeEventListener('loadedmetadata', seekPreview);
      video.removeEventListener('seeked', capture);
      video.removeAttribute('src');
      video.load();
    };
  }, [localSource, source, stored]);
  return { pending: resolved.pending, poster: captured ?? resolved.poster, src: resolved.src,
    previewRef: localSource ? attachLocalPreview : undefined };
}
