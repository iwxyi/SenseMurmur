import { avatarCallVoiceGain, type AvatarCallVoiceDelivery } from '../../services/avatarCall';
import { useContext, useEffect, useRef, useState } from 'react';
import { Box, IconButton, Typography } from '@mui/material';
import { PlayIcon as PlayArrowIcon, PauseIcon } from '../../icons';
import { useSettingsStore } from '../../stores/useSettingsStore';
import { VoiceWaveform } from './VoiceWaveform';
import { useVoicePlayback } from './useVoicePlayback';
import { Live2DVoiceContext, measureLive2DVoice } from './live2dVoice';

function smoothWaveform(values: number[], radius: number) {
  if (values.length < 2 || radius < 1) return values;
  const sigma = Math.max(1, radius / 2);
  const weights = Array.from({ length: radius * 2 + 1 }, (_, index) => {
    const distance = index - radius;
    return Math.exp(-(distance * distance) / (2 * sigma * sigma));
  });
  return values.map((_, index) => {
    let total = 0;
    let weightTotal = 0;
    weights.forEach((weight, weightIndex) => {
      const sourceIndex = Math.max(0, Math.min(values.length - 1, index + weightIndex - radius));
      total += values[sourceIndex] * weight;
      weightTotal += weight;
    });
    return total / weightTotal;
  });
}

function formatRemainingVoiceTime(milliseconds: number) {
  const rounded = Math.max(0, Math.ceil(milliseconds / 1000));
  const minutes = Math.floor(rounded / 60);
  const seconds = rounded % 60;
  return minutes > 0 ? `${minutes}′${String(seconds).padStart(2, '0')}″` : `${seconds}″`;
}

export function VoicePlaybackBar({
  src,
  streaming, completeSource,
  loudness,
  initialDurationMs,
  estimatedDurationMs,
  transcript,
  autoPlay = false,
  onAutoPlayStarted,
  onToggleReady,
  onPlaybackError,
  characterId,
}: {
  src: string;
  streaming?: boolean;
  completeSource?: string;
  loudness?: AvatarCallVoiceDelivery['loudness'];
  initialDurationMs?: number;
  estimatedDurationMs?: number;
  transcript?: string;
  autoPlay?: boolean;
  onAutoPlayStarted?: () => void;
  onToggleReady?: (toggle: () => Promise<void>) => void;
  onPlaybackError?: (message: string) => void;
  characterId?: string;
}) {
  const live2d = useContext(Live2DVoiceContext);
  const live2dVoice = live2d?.characterId === characterId ? live2d?.voice : undefined;
  const waveformStyle = useSettingsStore((state) => state.chatAppearance.voiceWaveformStyle || 'wave');
  const playback = useVoicePlayback({ src, streaming, initialDurationMs, estimatedDurationMs, onError: onPlaybackError });
  const { audioRef, audioProps, playing, progress, remainingDurationMs, playbackError, seek, toggle } = playback;
  useEffect(() => {
    // Media elements cap volume at 1. Reserve headroom for emphatic delivery.
    if (audioRef.current) audioRef.current.volume = characterId && loudness
      ? avatarCallVoiceGain({ loudness }) / avatarCallVoiceGain({ loudness: 'firm' }) : 1;
  }, [audioRef, characterId, loudness, src]);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const autoPlayedSourceRef = useRef<string | null>(null);
  const waveformSource = streaming ? completeSource : src;
  const [waveform, setWaveform] = useState<number[]>([]);
  useEffect(() => {
    let cancelled = false;
    let removeVoiceSource: (() => void) | undefined;
    const loadWaveform = async () => {
      try {
        if (!waveformSource) return;
        const response = await fetch(waveformSource);
        if (!response.ok) throw new Error(`无法读取语音波形：${response.status}`);
        const audioData = await response.arrayBuffer();
        const AudioContextConstructor = window.AudioContext;
        if (!AudioContextConstructor) return;
        const context = new AudioContextConstructor();
        try {
          const decoded = await context.decodeAudioData(audioData.slice(0));
          const samples = decoded.getChannelData(0);
          if (!cancelled && live2dVoice && audioRef.current) {
            removeVoiceSource = live2dVoice.add({
              audio: audioRef.current,
              levels: measureLive2DVoice(samples, decoded.sampleRate),
            });
          }
          const barCount = 96;
          const samplesPerBar = Math.max(1, Math.floor(samples.length / barCount));
          const rawEnergy = Array.from({ length: barCount }, (_, index) => {
            const start = index * samplesPerBar;
            const end = Math.min(samples.length, start + samplesPerBar);
            let energy = 0;
            for (let position = start; position < end; position += 1) energy += (samples[position] || 0) ** 2;
            return Math.sqrt(energy / Math.max(1, end - start));
          });
          const smoothed = smoothWaveform(rawEnergy, 7);
          const ordered = [...smoothed].sort((left, right) => left - right);
          const quiet = ordered[Math.floor(ordered.length * 0.08)] || 0;
          const loud = ordered[Math.max(0, Math.ceil(ordered.length * 0.92) - 1)] || quiet;
          const range = loud - quiet;
          const normalized = range > 0.000001
            ? smoothWaveform(smoothed.map((energy) => Math.max(0, Math.min(1, 0.5 + ((energy - quiet) / range - 0.5) * 1.22))), 2)
            : Array.from({ length: barCount }, () => 0.5);
          if (!cancelled) setWaveform(normalized);
        } finally {
          await context.close();
        }
      } catch {
        if (!cancelled) setWaveform([]);
      }
    };
    void loadWaveform();
    return () => {
      cancelled = true;
      removeVoiceSource?.();
    };
  }, [audioRef, live2dVoice, waveformSource]);

  useEffect(() => {
    if (!autoPlay || autoPlayedSourceRef.current === src) return;
    autoPlayedSourceRef.current = src;
    onAutoPlayStarted?.();
    void toggle();
  }, [autoPlay, onAutoPlayStarted, src, toggle]);

  useEffect(() => {
    onToggleReady?.(toggle);
  }, [onToggleReady, toggle]);

  const seekAt = (clientX: number) => seek(clientX, trackRef.current);
  return (
    <Box sx={(theme) => ({
      '--voice-accent': theme.palette.primary.main,
      '--voice-secondary': theme.palette.secondary.main,
      '--voice-muted': theme.palette.mode === 'dark' ? 'rgba(255,255,255,.24)' : 'rgba(15,23,42,.18)',
      display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: transcript ? 0.55 : 0, width: 'clamp(180px, 55vw, 300px)', minWidth: 0, maxWidth: '100%',
    })}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.65, py: 0.5, minWidth: 0 }}>
        <audio {...audioProps} style={{ display: 'none' }} />
        <IconButton size="small" color="primary" onClick={() => void toggle()} aria-label={playing ? '暂停语音' : '播放语音'}>
          {playing ? <PauseIcon fontSize="small" /> : <PlayArrowIcon fontSize="small" />}
        </IconButton>
        <Box
          ref={trackRef}
          role="slider"
          tabIndex={0}
          aria-label="语音播放进度"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
          sx={{ position: 'relative', flex: 1, minWidth: 0, height: 30, cursor: 'pointer', touchAction: 'none', outline: 'none', '&:focus-visible': { borderRadius: 1, boxShadow: '0 0 0 2px rgba(255,112,67,.48)' } }}
          onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); seekAt(event.clientX); }}
          onPointerMove={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) seekAt(event.clientX); }}
          onPointerUp={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); seekAt(event.clientX); }}
          onPointerCancel={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }}
          onKeyDown={(event) => {
            const audio = audioRef.current;
            if (!audio?.duration || !Number.isFinite(audio.duration)) return;
            const stepSeconds = event.shiftKey ? 10 : 5;
            if (event.key === 'ArrowLeft') { event.preventDefault(); audio.currentTime = Math.max(0, audio.currentTime - stepSeconds); }
            else if (event.key === 'ArrowRight') { event.preventDefault(); audio.currentTime = Math.min(audio.duration, audio.currentTime + stepSeconds); }
            else if (event.key === 'Home') { event.preventDefault(); audio.currentTime = 0; }
            else if (event.key === 'End') { event.preventDefault(); audio.currentTime = audio.duration; }
          }}
        >
          <VoiceWaveform waveformStyle={waveformStyle} samples={waveform} playing={playing} />
          <Box sx={{ position: 'absolute', top: -3, bottom: -3, left: `calc(${progress * 100}% - 1px)`, width: 2, borderRadius: 2, bgcolor: 'var(--voice-accent)', boxShadow: '0 0 8px color-mix(in srgb, var(--voice-accent) 66%, transparent)', transform: 'translateX(-1px)', pointerEvents: 'none', willChange: 'left' }} />
        </Box>
        <Typography component="span" variant="caption" aria-label="剩余播放时长" sx={{ minWidth: 30, textAlign: 'right', fontVariantNumeric: 'tabular-nums', color: 'text.secondary', fontWeight: 650 }}>
          {formatRemainingVoiceTime(remainingDurationMs)}
        </Typography>
      </Box>
      {playbackError ? <Typography variant="caption" sx={{ color: 'error.main' }}>{playbackError}</Typography> : null}
      {transcript ? <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: 'text.secondary' }}>{transcript}</Typography> : null}
    </Box>
  );
}
