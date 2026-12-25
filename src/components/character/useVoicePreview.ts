import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../services/api';

export function useVoicePreview(provider: string, model: string, expanded: boolean) {
  const current = useRef<{ voice: string; controller: AbortController; audio?: HTMLAudioElement } | null>(null);
  const [state, setState] = useState<{ voice: string; phase: 'loading' | 'playing' | 'paused' | 'error' }>();
  const stop = useCallback(() => {
    const previous = current.current;
    current.current = null;
    previous?.controller.abort();
    previous?.audio?.pause();
    setState(undefined);
  }, []);
  useEffect(() => stop, [stop, provider, model, expanded]);

  async function toggle(voice: string) {
    if (current.current?.voice !== voice) stop();
    const entry: NonNullable<typeof current.current> = current.current ?? { voice, controller: new AbortController() };
    current.current = entry;
    const update = (phase: 'loading' | 'playing' | 'paused' | 'error') => {
      if (current.current === entry) setState({ voice, phase });
    };
    try {
      if (entry.audio && !entry.audio.paused) {
        entry.audio.pause();
        update('paused');
        return;
      }
      if (!entry.audio) {
        update('loading');
        const result = await api.previewSpeechVoice(provider, model, voice, entry.controller.signal);
        if (current.current !== entry) return;
        entry.audio = new Audio(result.audioDataUrl);
        entry.audio.onended = () => update('paused');
        entry.audio.onerror = () => update('error');
      }
      await entry.audio.play();
      if (current.current !== entry) entry.audio.pause();
      else update('playing');
    } catch {
      if (current.current === entry) {
        update('error');
        current.current = null;
      }
    }
  }
  return { state, stop, toggle };
}
