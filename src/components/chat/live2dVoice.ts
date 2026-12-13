import { createContext } from 'react';

export interface Live2DVoiceSource {
  audio: Pick<HTMLAudioElement, 'paused' | 'ended' | 'muted' | 'seeking' | 'readyState' | 'currentTime' | 'volume'>;
  levels: Float32Array;
}

export function createLive2DVoice() {
  const sources = new Set<Live2DVoiceSource>();
  return {
    add: (source: Live2DVoiceSource) => {
      sources.add(source);
      return () => { sources.delete(source); };
    },
    level: () => {
      let level = 0;
      for (const { audio, levels } of sources) {
        if (audio.paused || audio.ended || audio.muted || audio.seeking || audio.readyState < 3) continue;
        level = Math.max(level, (levels[Math.floor(audio.currentTime * 50)] || 0) * audio.volume);
      }
      return level;
    },
  };
}

export const Live2DVoiceContext = createContext<{ characterId: string; voice: ReturnType<typeof createLive2DVoice> } | null>(null);

export function measureLive2DVoice(samples: Float32Array, sampleRate: number) {
  const stride = Math.max(1, Math.round(sampleRate / 50));
  const levels = new Float32Array(Math.ceil(samples.length / stride));
  for (let index = 0; index < levels.length; index += 1) {
    const start = index * stride;
    const end = Math.min(start + stride, samples.length);
    let power = 0;
    for (let offset = start; offset < end; offset += 1) power += samples[offset] ** 2;
    levels[index] = Math.min(1, Math.max(0, (Math.sqrt(power / (end - start)) - 0.012) * 5));
  }
  return levels;
}
