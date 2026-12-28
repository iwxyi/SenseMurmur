import { memo, useId, useMemo } from 'react';
import { Box } from '@mui/material';
import type { ChatAppearanceSettings } from '../../types/settings';

const previewSamples = [0.35, 0.42, 0.65, 0.85, 0.7, 0.42, 0.24, 0.32, 0.65, 0.9, 0.72, 0.44, 0.28, 0.55, 0.7, 0.4, 0.34];

function waveformPath(amplitudes: number[], width: number, height: number) {
  if (!amplitudes.length) return '';
  const step = width / Math.max(amplitudes.length - 1, 1);
  const points = amplitudes.map((amplitude, index) => [
    index * step,
    height - (Math.max(0, Math.min(1, amplitude)) * height * 0.86 + height * 0.07),
  ] as const);
  if (points.length === 1) return `M ${points[0][0]} ${points[0][1]}`;
  let path = `M ${points[0][0]} ${points[0][1]}`;
  for (let index = 0; index < points.length - 1; index += 1) {
    const previous = points[Math.max(0, index - 1)];
    const current = points[index];
    const next = points[index + 1];
    const following = points[Math.min(points.length - 1, index + 2)];
    const controlOneX = current[0] + (next[0] - previous[0]) / 9;
    const controlOneY = current[1] + (next[1] - previous[1]) / 9;
    const controlTwoX = next[0] - (following[0] - current[0]) / 9;
    const controlTwoY = next[1] - (following[1] - current[1]) / 9;
    path += ` C ${controlOneX} ${controlOneY} ${controlTwoX} ${controlTwoY} ${next[0]} ${next[1]}`;
  }
  return path;
}

export const VoiceWaveform = memo(function VoiceWaveform({ waveformStyle, samples, playing }: {
  waveformStyle: ChatAppearanceSettings['voiceWaveformStyle'];
  samples?: number[];
  playing: boolean;
}) {
  const waveform = samples?.length ? samples : previewSamples;
  const gradientId = useId().replace(/:/g, '');
  const waveformPathValue = useMemo(() => waveformPath(waveform, 260, 38), [waveform]);
  const visibleBars = Array.from({ length: 24 }, (_, i) =>
    20 + waveform[Math.round(i * (waveform.length - 1) / 23)] * 80);
  const constellationPoints = Array.from({ length: 7 }, (_, i) => ({
    x: 8 + i * 40.5, y: 31 - waveform[Math.round(i * (waveform.length - 1) / 6)] * 24,
  }));
  return (
    <Box aria-hidden="true" sx={(theme) => ({
      '--voice-accent': theme.palette.primary.main,
      '--voice-secondary': theme.palette.secondary.main,
      height: '100%', width: '100%', pointerEvents: 'none',
      '@keyframes voiceEchoRing': { '0%': { transform: 'scale(.55)', opacity: 0 }, '35%': { opacity: 0.75 }, '100%': { transform: 'scale(1.08)', opacity: 0 } }, '@keyframes voiceStarPulse': { '0%, 100%': { transform: 'scale(.72)', opacity: 0.55 }, '50%': { transform: 'scale(1.35)', opacity: 1 } }, '@keyframes voiceHelix': { '0%, 100%': { transform: 'translateY(-5px)' }, '50%': { transform: 'translateY(5px)' } }, '@keyframes voiceComet': { from: { strokeDashoffset: 280 }, to: { strokeDashoffset: -30 } }, '@media (prefers-reduced-motion: reduce)': { '& .voice-playback-motion': { animation: 'none !important' } },
    })}>
      {waveformStyle === 'blocks' || waveformStyle === 'pulse' ? (
        <Box aria-hidden="true" sx={{ height: '100%', display: 'flex', alignItems: 'center', gap: '3px', overflow: 'hidden' }}>
          {visibleBars.map((peak, index) => <Box key={index} sx={{ flex: 1, minWidth: 0, height: `${Math.max(waveformStyle === 'pulse' ? 18 : 26, peak)}%`, borderRadius: 99, bgcolor: 'var(--voice-accent)', opacity: waveformStyle === 'pulse' ? 0.42 + (peak / 100) * 0.58 : 0.82, transformOrigin: 'center', animation: waveformStyle === 'pulse' && playing ? `voicePulse ${0.78 + (index % 5) * 0.11}s ease-in-out ${-(index % 4) * 0.12}s infinite alternate` : 'none', '@keyframes voicePulse': { from: { transform: 'scaleY(.72)' }, to: { transform: 'scaleY(1.08)' } }, '@media (prefers-reduced-motion: reduce)': { animation: 'none' } }} />)}
        </Box>
      ) : waveformStyle === 'spectrum' ? (
        <Box aria-hidden="true" sx={{ height: '100%', display: 'flex', alignItems: 'center', gap: '2px', overflow: 'hidden' }}>
          {visibleBars.map((peak, index) => <Box key={index} sx={{ flex: 1, minWidth: 0, height: `${Math.max(24, peak)}%`, borderRadius: 1, background: 'linear-gradient(180deg, var(--voice-secondary), var(--voice-accent))', opacity: 0.44 + (index % 5) * 0.11, boxShadow: '0 0 6px color-mix(in srgb, var(--voice-secondary) 55%, transparent)' }} />)}
        </Box>
      ) : waveformStyle === 'echo' ? (
        <Box aria-hidden="true" sx={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-around', overflow: 'hidden' }}>
          {Array.from({ length: 7 }, (_, index) => <Box key={index} sx={{ position: 'relative', width: 26, height: 22, display: 'grid', placeItems: 'center' }}><Box sx={{ width: 3.5, height: 3.5, borderRadius: '50%', bgcolor: index % 2 ? 'var(--voice-secondary)' : 'var(--voice-accent)' }} />{[0, 1].map((ring) => <Box key={ring} className="voice-playback-motion" sx={{ position: 'absolute', width: 24, height: 14, border: '1px solid', borderColor: index % 2 ? 'var(--voice-secondary)' : 'var(--voice-accent)', borderRadius: '50%', animation: playing ? `voiceEchoRing 1.8s ease-out ${ring * 0.7 + index * 0.08}s infinite` : 'none' }} />)}</Box>)}
        </Box>
      ) : waveformStyle === 'constellation' ? (
        <svg viewBox="0 0 260 38" preserveAspectRatio="none" aria-hidden="true" style={{ width: '100%', height: '100%', display: 'block', overflow: 'visible' }}>
          <polyline points={constellationPoints.map((point) => `${point.x},${point.y}`).join(' ')} fill="none" stroke="var(--voice-accent)" strokeWidth="1" opacity=".34" vectorEffect="non-scaling-stroke" />
          {constellationPoints.map((point, index) => <circle key={point.x} className="voice-playback-motion" cx={point.x} cy={point.y} r={index % 3 === 0 ? 3 : 2.2} fill={index % 2 ? 'var(--voice-secondary)' : 'var(--voice-accent)'} style={{ transformBox: 'fill-box', transformOrigin: 'center', animation: playing ? `voiceStarPulse 1.7s ease-in-out ${index * 0.16}s infinite` : 'none', filter: 'drop-shadow(0 0 3px var(--voice-accent))' }} />)}
        </svg>
      ) : waveformStyle === 'helix' ? (
        <Box aria-hidden="true" sx={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-around', overflow: 'hidden' }}>
          {Array.from({ length: 18 }, (_, index) => <Box key={index} sx={{ width: 2, height: 14, position: 'relative', bgcolor: 'divider' }}><Box className="voice-playback-motion" sx={{ position: 'absolute', left: -1.5, top: -1.5, width: 5, height: 5, borderRadius: '50%', bgcolor: 'var(--voice-accent)', animation: playing ? `voiceHelix 1.5s ease-in-out ${index * 0.085}s infinite` : 'none' }} /><Box className="voice-playback-motion" sx={{ position: 'absolute', left: -1.5, bottom: -1.5, width: 5, height: 5, borderRadius: '50%', bgcolor: 'var(--voice-secondary)', animation: playing ? `voiceHelix 1.5s ease-in-out ${index * 0.085 + 0.75}s infinite reverse` : 'none' }} /></Box>)}
        </Box>
      ) : waveformStyle === 'comet' ? (
        <svg viewBox="0 0 260 38" preserveAspectRatio="none" aria-hidden="true" style={{ width: '100%', height: '100%', display: 'block', overflow: 'visible' }}>
          {waveformPathValue ? <><path d={waveformPathValue} fill="none" stroke="var(--voice-accent)" strokeWidth="1.5" opacity=".2" vectorEffect="non-scaling-stroke" /><path className="voice-playback-motion" d={waveformPathValue} fill="none" stroke="var(--voice-secondary)" strokeWidth="3" strokeLinecap="round" strokeDasharray="3 275" vectorEffect="non-scaling-stroke" style={{ animation: playing ? 'voiceComet 2.1s linear infinite' : 'none', filter: 'drop-shadow(0 0 4px var(--voice-secondary))' }} /></> : null}
        </svg>
      ) : waveformStyle === 'orbit' ? (
        <Box aria-hidden="true" sx={{ height: '100%', position: 'relative', overflow: 'hidden' }}>
          {visibleBars.filter((_, index) => index % 2 === 0).map((peak, index) => <Box key={index} sx={{ position: 'absolute', left: `${index * 8.7}%`, top: `${50 - peak * 0.25}%`, width: 4 + peak * 0.03, height: 4 + peak * 0.03, borderRadius: '50%', bgcolor: index % 2 ? 'var(--voice-secondary)' : 'var(--voice-accent)', opacity: 0.46 + peak / 190, boxShadow: '0 0 8px color-mix(in srgb, var(--voice-accent) 65%, transparent)', animation: playing ? `voiceOrbit ${1.1 + (index % 4) * 0.2}s ease-in-out ${-index * 0.13}s infinite alternate` : 'none', '@keyframes voiceOrbit': { from: { transform: 'translateY(-4px) scale(.84)' }, to: { transform: 'translateY(4px) scale(1.12)' } }, '@media (prefers-reduced-motion: reduce)': { animation: 'none' } }} />)}
        </Box>
      ) : (
        <svg viewBox="0 0 260 38" preserveAspectRatio="none" aria-hidden="true" style={{ width: '100%', height: '100%', display: 'block', overflow: 'visible' }}>
          <defs><linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="0"><stop stopColor="var(--voice-accent)" /><stop offset="1" stopColor="var(--voice-secondary)" /></linearGradient></defs>
          {waveformPathValue ? <path d={waveformPathValue} fill="none" stroke={waveformStyle === 'ribbon' ? `url(#${gradientId})` : waveformStyle === 'neon' ? 'var(--voice-secondary)' : 'var(--voice-accent)'} strokeWidth={waveformStyle === 'ribbon' ? '3.2' : waveformStyle === 'neon' ? '2.1' : '2'} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" style={waveformStyle === 'neon' ? { filter: 'drop-shadow(0 0 4px color-mix(in srgb, var(--voice-secondary) 90%, transparent)) drop-shadow(0 0 9px color-mix(in srgb, var(--voice-accent) 62%, transparent))' } : undefined} /> : null}
        </svg>
      )}
    </Box>
  );
});
