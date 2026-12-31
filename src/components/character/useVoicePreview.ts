import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../services/api';

// undefined uses the existing synthesis endpoint. A missing Doubao sample must never trigger synthesis.
export function voicePreviewSource(provider: string | undefined, trialUrl?: string) {
  return provider === 'volcengine' ? trialUrl?.trim() || null : undefined;
}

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

  async function toggle(voice: string, trialUrl?: string) {
    if (current.current?.voice !== voice) stop();
    let entry: NonNullable<typeof current.current> = current.current ?? { voice, controller: new AbortController() };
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
      let audio = entry.audio;
      if (!audio) {
        update('loading');
        const src = trialUrl || (await api.previewSpeechVoice(provider, model, voice, entry.controller.signal)).audioDataUrl;
        if (current.current !== entry) return;
        audio = new Audio(src);
        audio.onended = () => update('paused');
        audio.onerror = () => {
          update('error');
          if (current.current === entry) current.current = null;
        };
        entry = { ...entry, audio };
        current.current = entry;
      }
      await audio.play();
      if (current.current !== entry) audio.pause();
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
