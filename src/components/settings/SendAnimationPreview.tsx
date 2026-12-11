import { keyframes, styled } from '@mui/material/styles';
import { ToggleButton } from '@mui/material';
import { useReducer, type CSSProperties, type ReactNode } from 'react';
import type { SendAnimationStyle } from '../../types/settings';

const lift = keyframes({
  '0%': { transform: 'translateY(8px)', opacity: .25 },
  '70%, 100%': { transform: 'translateY(0)', opacity: 1 },
});
const jelly = keyframes({
  '0%': { transform: 'translateY(5px) scale(.52)', opacity: .45 },
  '42%': { transform: 'translateY(-3px) scale(.88,1.12)', opacity: 1 },
  '65%': { transform: 'scale(1.14,.83)' },
  '80%': { transform: 'scale(.98,1.06)' },
  '100%': { transform: 'scale(1)' },
});
const drop = keyframes({
  '0%': { transform: 'translateY(-8px) scale(.76)', opacity: .5 },
  '54%': { transform: 'translateY(1px) scale(.96,1.09)', opacity: 1 },
  '75%': { transform: 'translateY(2px) scale(1.2,.68)' },
  '100%': { transform: 'translateY(0) scale(1)', opacity: 1 },
});
const ripple = keyframes({
  '0%, 51%': { transform: 'scale(.2)', opacity: 0 },
  '70%': { transform: 'scale(.78)', opacity: .84 },
  '100%': { transform: 'scale(1)', opacity: .46 },
});
const paper = keyframes({
  '0%': { transform: 'translate(-7px,4px) rotate(-16deg) scale(.72,.62)', opacity: .6 },
  '46%': { transform: 'translate(3px,-3px) rotate(12deg) scale(.93,.81)', opacity: 1 },
  '78%': { transform: 'rotate(-3deg) scale(1.02)' },
  '100%': { transform: 'none' },
});
const fold = keyframes({
  '0%, 38%': { transform: 'scaleY(.3)', opacity: .25 },
  '78%, 100%': { transform: 'scaleY(1)', opacity: 1 },
});
const lights = keyframes({
  '0%': { transform: 'translate(calc(-1 * var(--light-x)), calc(-1 * var(--light-y)))', opacity: .38 },
  '45%': { opacity: 1 },
  '72%': { transform: 'translate(var(--light-x), var(--light-y)) scale(.52)', opacity: .8 },
  '78%': { opacity: 0 },
  '100%': { transform: 'none', opacity: .8 },
});
const outline = keyframes({
  '0%, 24%': { strokeDashoffset: 1, opacity: 0 },
  '36%': { opacity: 1 },
  '82%, 100%': { strokeDashoffset: 0, opacity: 1 },
});

const PreviewSvg = styled('svg')(({ theme }) => ({
  width: 60,
  height: 32,
  color: theme.palette.text.secondary,
  display: 'block',
  flexShrink: 0,
  '& [data-motion-part]': { transformBox: 'fill-box', transformOrigin: 'center' },
  '& [data-motion-part="ripple"]': { opacity: .46 },
  '& .send-preview-outline': { strokeDasharray: '1 1', strokeDashoffset: 0 },
  '.MuiToggleButton-root.Mui-selected &': { color: theme.palette.primary.main },
  '@media (prefers-reduced-motion: no-preference)': {
    '.MuiToggleButton-root:is(:hover, .Mui-focusVisible, .Mui-selected) &': {
      '& [data-motion-part="lift"]': { animation: `${lift} 560ms cubic-bezier(.16,1,.3,1)` },
      '& [data-motion-part="jelly"]': { animation: `${jelly} 720ms ease-in-out` },
      '& [data-motion-part="drop"]': { animation: `${drop} 690ms ease-in-out` },
      '& [data-motion-part="ripple"]': { animation: `${ripple} 690ms ease-out` },
      '& [data-motion-part="paper"]': { animation: `${paper} 710ms ease-in-out` },
      '& [data-motion-part="fold"]': { animation: `${fold} 710ms ease-out` },
      '& [data-motion-part="light"]': { animation: `${lights} 740ms ease-in-out` },
      '& .send-preview-outline': { animation: `${outline} 740ms ease-in-out` },
    },
  },
}));

const previews = {
  lift: (
    <>
      <path d="M15 24V11m-4 4 4-4 4 4" opacity=".55" />
      <g data-motion-part="lift">
        <rect x="26" y="6" width="29" height="15" rx="7.5" fill="currentColor" fillOpacity=".12" />
        <path d="M33 13.5h14" />
      </g>
    </>
  ),
  jelly: (
    <>
      <path d="M13 25h10m-7-5h5" opacity=".45" />
      <g data-motion-part="jelly">
        <path d="M28 9q14-7 24 1c5 4 5 11-1 15-7 4-23 5-28-1-4-6-1-12 5-15Z" fill="currentColor" fillOpacity=".12" />
        <path d="M31 16q6-3 13 0" />
      </g>
    </>
  ),
  ink: (
    <>
      <g data-motion-part="ripple">
        <ellipse cx="34" cy="25" rx="19" ry="4" />
        <ellipse cx="34" cy="25" rx="10" ry="2" />
      </g>
      <path data-motion-part="drop" d="M34 5c-3 6-8 9-8 14a8 8 0 0 0 16 0c0-5-5-8-8-14Z" fill="currentColor" fillOpacity=".24" />
    </>
  ),
  paper: (
    <>
      <path d="m12 25 7-2m-4-4 4-1" opacity=".45" />
      <g data-motion-part="paper">
        <path d="m23 9 20-4 12 8-4 12-27 2-1-18Z" fill="currentColor" fillOpacity=".10" />
        <path data-motion-part="fold" d="m23 9 16 9 16-5M43 5l-4 13-5 8" />
      </g>
    </>
  ),
  glow: (
    <>
      <path className="send-preview-outline" pathLength="1" d="M32 8h16a8 8 0 0 1 0 16H32a8 8 0 0 1 0-16Z" fill="currentColor" fillOpacity=".08" />
      <circle data-motion-part="light" cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" style={{ '--light-x': '11px', '--light-y': '3px' } as CSSProperties} />
      <circle data-motion-part="light" cx="7" cy="19" r="1.3" fill="currentColor" stroke="none" style={{ '--light-x': '16px', '--light-y': '-3px' } as CSSProperties} />
      <circle data-motion-part="light" cx="16" cy="23" r="1.5" fill="currentColor" stroke="none" style={{ '--light-x': '8px', '--light-y': '-5px' } as CSSProperties} />
      <path d="M34 16h11" opacity=".62" />
    </>
  ),
  off: (
    <>
      <rect x="18" y="7" width="30" height="18" rx="9" opacity=".65" />
      <path d="M30 12v8m6-8v8" strokeWidth="2.2" />
    </>
  ),
} satisfies Record<SendAnimationStyle, ReactNode>;

export default function SendAnimationPreviewOption({ preset, children }: { preset: SendAnimationStyle; children: ReactNode }) {
  const [previewRun, replay] = useReducer((run: number) => run + 1, 0);
  const replayPreview = () => {
    if (preset !== 'off') replay();
  };
  return (
    <ToggleButton
      value={preset}
      onMouseEnter={replayPreview}
      onFocus={(event) => {
        if (event.currentTarget.matches(':focus-visible')) replayPreview();
      }}
      onClick={replayPreview}
    >
      {/* Remount only the illustration to restart a finished animation on a selected tile. */}
      <PreviewSvg key={previewRun} viewBox="0 0 64 32" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
        {previews[preset]}
      </PreviewSvg>
      <span>{children}</span>
    </ToggleButton>
  );
}
