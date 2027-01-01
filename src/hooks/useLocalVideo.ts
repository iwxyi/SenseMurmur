import { useStoredMedia } from './useLocalChatImage';
import { useEffect, useState } from 'react';
import { localVideoPrefix, videoRecord } from '../services/chatVideoDb';

// Poster-only bubbles don't open the underlying video again. Playback owns its own URL.
export function useLocalVideo(source?: string, preferPoster = false) {
  const [resolved, setResolved] = useState<{ key: string; src?: string; poster?: string }>();
  const remote = useStoredMedia(source, 'video');
  const key = source?.startsWith(localVideoPrefix) ? source : undefined;
  useEffect(() => {
    if (!key) return;
    let active = true;
    let url: string | undefined;
    async function resolve(ref: string) {
      const poster = preferPoster && await videoRecord<string>('posters', ref);
      if (!active) return;
      if (poster) return setResolved({ key: ref, poster });
      const blob = await videoRecord<Blob>('videos', ref);
      if (!active) return;
      if (blob) url = URL.createObjectURL(blob);
      setResolved({ key: ref, src: url });
    }
    void resolve(key).catch(() => {
      if (active) setResolved({ key });
      console.warn('本地视频读取失败');
    });
    return () => { active = false; if (url) URL.revokeObjectURL(url); };
  }, [key, preferPoster]);
  if (!key) return { src: remote.src, pending: !!source && !remote.src && !remote.failed, poster: undefined };
  return resolved?.key === key ? { ...resolved, pending: false } : { pending: true };
}
