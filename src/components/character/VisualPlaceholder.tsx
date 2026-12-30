import { Box } from '@mui/material';
import { buildCardAvatarReducedMotionSx } from '../../styles/avatarHoverMotion';

export default function VisualPlaceholder({ name }: { name: string }) {
  return (
    <Box
      aria-label={`${name} 暂无形象图`}
      role="img"
      sx={{
        height: '100%',
        display: 'grid',
        placeItems: 'center',
        color: 'primary.main',
        bgcolor: (theme) => theme.palette.mode === 'light' ? 'rgba(49,90,156,0.045)' : 'rgba(120,156,220,0.08)',
        overflow: 'hidden',
        '& svg': {
          width: '100%',
          height: '100%',
          display: 'block',
          opacity: 0.72,
        },
        '@media (hover: hover)': {
          '& .placeholder-orbit': {
            animation: 'character-showcase-placeholder-orbit 5.8s linear infinite',
            animationPlayState: 'paused',
          },
          '& .placeholder-scan': {
            animation: 'character-showcase-placeholder-scan 3.2s linear infinite',
            animationPlayState: 'paused',
          },
          '& .placeholder-latitude': {
            animation: 'character-showcase-placeholder-latitude 4.2s ease-in-out infinite',
            animationPlayState: 'paused',
          },
          '& .placeholder-core': {
            animation: 'character-showcase-placeholder-core 2.6s ease-in-out infinite',
            animationPlayState: 'paused',
          },
          '& .placeholder-trace-a': {
            animation: 'character-showcase-placeholder-trace-a 3.6s ease-in-out infinite',
            animationPlayState: 'paused',
          },
          '& .placeholder-trace-b': {
            animation: 'character-showcase-placeholder-trace-b 2.9s ease-in-out infinite',
            animationPlayState: 'paused',
          },
          '&:hover .placeholder-orbit, &:hover .placeholder-scan, &:hover .placeholder-latitude, &:hover .placeholder-core, &:hover .placeholder-trace-a, &:hover .placeholder-trace-b': {
            animationPlayState: 'running',
          },
        },
        '@keyframes character-showcase-placeholder-orbit': {
          from: { transform: 'rotate(0deg)' },
          to: { transform: 'rotate(360deg)' },
        },
        '@keyframes character-showcase-placeholder-scan': {
          from: { strokeDashoffset: 24, opacity: 0.3 },
          '45%': { opacity: 0.72 },
          to: { strokeDashoffset: 0, opacity: 0.3 },
        },
        '@keyframes character-showcase-placeholder-latitude': {
          '0%, 100%': { opacity: 0.54, transform: 'scaleX(0.9)' },
          '50%': { opacity: 0.9, transform: 'scaleX(1.04)' },
        },
        '@keyframes character-showcase-placeholder-core': {
          '0%, 100%': { opacity: 0.56, transform: 'scale(0.86)' },
          '50%': { opacity: 1, transform: 'scale(1.12)' },
        },
        '@keyframes character-showcase-placeholder-trace-a': {
          '0%, 100%': { opacity: 0.42, transform: 'scaleX(0.62)' },
          '46%': { opacity: 0.72, transform: 'scaleX(1)' },
          '72%': { opacity: 0.52, transform: 'scaleX(0.82)' },
        },
        '@keyframes character-showcase-placeholder-trace-b': {
          '0%, 100%': { opacity: 0.34, transform: 'scaleX(0.74)' },
          '38%': { opacity: 0.58, transform: 'scaleX(1)' },
          '68%': { opacity: 0.42, transform: 'scaleX(0.54)' },
        },
        '@media (prefers-reduced-motion: reduce)': {
          transition: 'none',
          animation: 'none',
          transform: 'none',
          ...buildCardAvatarReducedMotionSx('.character-showcase-avatar'),
          '& .character-showcase-visual, & .character-showcase-focus': {
            transition: 'none !important',
            transform: 'none !important',
          },
        },
      }}
    >
      <svg viewBox="0 0 180 220" fill="none" aria-hidden="true">
        <rect x="30" y="22" width="120" height="174" rx="22" stroke="currentColor" strokeWidth="1.5" opacity="0.38" />
        <path d="M30 58V44c0-12 10-22 22-22h14M150 58V44c0-12-10-22-22-22h-14M30 160v14c0 12 10 22 22 22h14M150 160v14c0 12-10 22-22 22h-14" stroke="currentColor" strokeWidth="3" strokeLinecap="round" opacity="0.72" />
        <g className="placeholder-orbit" style={{ transformOrigin: '90px 104px' }}>
          <circle cx="90" cy="104" r="42" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2 8" opacity="0.62" />
          <circle cx="90" cy="62" r="3" fill="currentColor" opacity="0.72" />
          <circle cx="132" cy="104" r="3" fill="currentColor" opacity="0.72" />
        </g>
        <ellipse className="placeholder-latitude" cx="90" cy="104" rx="21" ry="42" stroke="currentColor" strokeWidth="2" opacity="0.82" style={{ transformOrigin: '90px 104px' }} />
        <path className="placeholder-scan" d="M48 104h84M90 62v84" stroke="currentColor" strokeWidth="1" strokeDasharray="4 8" strokeDashoffset="24" opacity="0.38" />
        <circle className="placeholder-core" cx="90" cy="104" r="5" fill="currentColor" style={{ transformOrigin: '90px 104px' }} />
        <path className="placeholder-trace-a" d="M57 169h66" stroke="currentColor" strokeWidth="2" strokeLinecap="round" opacity="0.58" style={{ transformOrigin: '90px 169px' }} />
        <path className="placeholder-trace-b" d="M69 181h42" stroke="currentColor" strokeWidth="2" strokeLinecap="round" opacity="0.48" style={{ transformOrigin: '90px 181px' }} />
      </svg>
    </Box>
  );
}
