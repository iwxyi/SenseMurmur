import { useEffect, useState, type RefObject } from 'react';
import { readMediaOriginal, mediaPath } from '../services/mediaOriginal';

// A chat upload has an immutable URL. Message sync supplies the next URL or checksum.
export function useLocalChatImage(source?: string, checksum?: string, attempt = 0, element?: RefObject<HTMLImageElement | null>) {
  return useStoredMedia(source, 'image', checksum, attempt, element);
}

export function useStoredMedia(source: string | undefined, kind: 'audio' | 'image' | 'video', checksum?: string, attempt = 0, element?: RefObject<HTMLElement | null>) {
  const path = mediaPath(source) || (kind === 'image' && /^\/uploads\/(avatars|visual-identity)\//.test(source || '') ? source : undefined);
  const [result, setResult] = useState<{ path: string; checksum?: string; attempt: number; src?: string }>();
  useEffect(() => {
    if (!path) return;
    let active = true;
    let src: string | undefined;
    let observer: IntersectionObserver | undefined;
    const load = () => {
      observer?.disconnect();
      void readMediaOriginal(path, kind, checksum).then(blob => {
        if (!active) return;
        src = URL.createObjectURL(blob);
        setResult({ path, checksum, attempt, src });
      }).catch(error => {
        if (!active) return;
        console.warn('[stored-media]', error instanceof Error ? error.name : 'ImageLoadError');
        setResult({ path, checksum, attempt });
      });
    };
    if (element?.current && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) load();
      }, { rootMargin: '400px' });
      observer.observe(element.current);
    } else load();
    return () => {
      active = false;
      observer?.disconnect();
      if (src) URL.revokeObjectURL(src);
    };
  }, [path, checksum, attempt, element, kind]);
  if (!path) return { src: source, failed: false };
  const current = result?.path === path && result.checksum === checksum && result.attempt === attempt;
  return { src: current ? result.src : undefined, failed: current && !result.src };
}
