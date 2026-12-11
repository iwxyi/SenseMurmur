import type { ShortSendAnimationStyle } from '../../types/settings';

interface ShortSendMotion {
  takeOff: number;
  duration: number;
  reduced: number;
  press: number;
  pull: number;
  shell: Keyframe[];
  ink: Keyframe[];
}

const SMOOTH = 'cubic-bezier(.24,.7,.25,1)';
const SETTLE = 'cubic-bezier(.34,0,.27,1)';
const PAPER_FOLD = 'polygon(0 23%, 85% 23%, 100% 34%, 100% 77%, 0 77%, 0 23%)';
const PAPER_OPEN = 'polygon(0 0, 100% 0, 100% 0, 100% 100%, 0 100%, 0 0)';
export const SHORT_SEND_LATEST_TAKEOFF_MS = 525;

export const SHORT_SEND_MOTIONS: Record<ShortSendAnimationStyle, ShortSendMotion> = {
  ink: {
    takeOff: 200, duration: 690, reduced: 160, press: .94, pull: .44,
    shell: [
      { opacity: 0, transform: 'scale(.16,.70)', borderRadius: '50%', easing: SMOOTH },
      { opacity: .9, transform: 'scale(.28,.92)', borderRadius: '46%', offset: .2, easing: SMOOTH },
      { opacity: 1, transform: 'scale(1.08,.92)', offset: .68, easing: SMOOTH },
      { opacity: 1, transform: 'scale(1.02,1.025)', offset: .85, easing: SETTLE },
      { opacity: 1, transform: 'scale(1)' },
    ],
    ink: [
      { opacity: .3, clipPath: 'inset(0 42% 0 42%)', filter: 'blur(1px)', easing: SMOOTH },
      { opacity: 1, clipPath: 'inset(0 0% 0 0%)', filter: 'blur(0px)', offset: .38 },
      { opacity: 1, clipPath: 'inset(0 0% 0 0%)' },
    ],
  },
  paper: {
    takeOff: 212, duration: 750, reduced: 170, press: .93, pull: .59,
    shell: [
      { opacity: .28, transform: 'rotate(-8deg) scale(.65,.56)', clipPath: PAPER_FOLD, easing: SMOOTH },
      { opacity: 1, transform: 'rotate(-3deg) scale(.82,.65)', clipPath: PAPER_FOLD, offset: .31, easing: SMOOTH },
      { opacity: 1, transform: 'rotate(0deg) scale(.94,.94)', clipPath: PAPER_OPEN, offset: .68, easing: SMOOTH },
      { opacity: 1, transform: 'scale(1.02)', clipPath: PAPER_OPEN, offset: .85, easing: SETTLE },
      { opacity: 1, transform: 'scale(1)', clipPath: PAPER_OPEN },
    ],
    ink: [
      { opacity: .44, clipPath: 'inset(0 42% 0 0)', easing: SMOOTH },
      { opacity: 1, clipPath: 'inset(0 0% 0 0)', offset: .38 },
      { opacity: 1, clipPath: 'inset(0 0% 0 0)' },
    ],
  },
  glow: {
    takeOff: 206, duration: 700, reduced: 180, press: .94, pull: .54,
    shell: [
      { opacity: 0, transform: 'scale(.85)', easing: SMOOTH },
      { opacity: .12, transform: 'scale(.94,1.04)', offset: .26, easing: SMOOTH },
      { opacity: .93, transform: 'scale(1,1.03)', offset: .52, easing: SMOOTH },
      { opacity: 1, transform: 'scale(1.01,.94)', offset: .68, easing: SMOOTH },
      { opacity: 1, transform: 'scale(1.018,1.025)', offset: .85, easing: SETTLE },
      { opacity: 1, transform: 'scale(1)' },
    ],
    ink: [
      { opacity: .25, clipPath: 'inset(0 44% 0 44%)', easing: SMOOTH },
      { opacity: 1, clipPath: 'inset(0 0% 0 0%)', offset: .32 },
      { opacity: 1, clipPath: 'inset(0 0% 0 0%)' },
    ],
  },
};

/** Distant landings use a brief handoff at each end instead of crossing the viewport. */
export function needsLocalSendLanding(x: number, y: number, layerWidth: number) {
  return Math.abs(y) > 144 || Math.abs(x) > Math.min(176, layerWidth * .54);
}

export function shortSendComposerFrames(variant: ShortSendAnimationStyle, lead: number): Keyframe[] {
  const start = { transform: 'none', opacity: 1, easing: SMOOTH };
  if (variant === 'ink') return [
    start,
    { transform: 'translateY(-3px) scaleX(.8)', opacity: .92, offset: .18, easing: SMOOTH },
    { transform: `translate(${lead * .4}px,-7px) scale(.26,.93)`, opacity: .16, offset: .40 },
    { transform: `translate(${lead * .4}px,-7px) scale(.26,.93)`, opacity: 0, offset: .47 },
    { opacity: 0 },
  ];
  if (variant === 'paper') return [
    start,
    { transform: `translateX(${lead * .54}px) rotate(-8deg) scale(.68,.9)`, opacity: .91, offset: .20, easing: SMOOTH },
    { transform: `translateX(${lead}px) rotate(-15deg) scale(.33,.68)`, opacity: .36, offset: .39 },
    { opacity: 0, offset: .48 },
    { opacity: 0 },
  ];
  return [
    start,
    { transform: 'scaleX(.96)', opacity: .82, offset: .13, easing: SETTLE },
    { transform: 'scaleX(.93)', opacity: 0, offset: .37 },
    { opacity: 0 },
  ];
}

interface SendPoint { x: number; y: number }

export function shortSendCarrierPath(variant: ShortSendAnimationStyle, from: SendPoint, limit: { min: number; max: number }, local: boolean): Keyframe[] {
  const translate = (x: number, y: number) => `translate(${Math.min(limit.max, Math.max(limit.min, x))}px, ${y}px)`;
  if (variant === 'ink') {
    const x = local ? 0 : Math.max(-48, Math.min(48, from.x));
    const y = local ? -30 : Math.min(-20, from.y);
    return [
      { transform: translate(x, y), easing: 'cubic-bezier(.55,0,.82,.7)' },
      { transform: translate(x * .35, y * .64), offset: .35, easing: 'cubic-bezier(.58,.23,.82,.64)' },
      { transform: translate(0, 0), offset: .58 },
      { transform: translate(0, 0) },
    ];
  }
  if (variant === 'paper') {
    const x = local ? -38 : from.x;
    const y = local ? 20 : from.y;
    return [
      { transform: translate(x, y), easing: SMOOTH },
      { transform: translate(x * .72 + 8, y * .4 - 13), offset: .23, easing: SETTLE },
      { transform: translate(x * .17 + 3, -6), offset: .49, easing: SMOOTH },
      { transform: translate(0, 0), offset: .67 },
      { transform: translate(0, 0) },
    ];
  }
  const x = local ? 24 : Math.max(-100, Math.min(100, from.x));
  const y = local ? 8 : Math.max(-12, Math.min(22, from.y));
  return [
    { transform: translate(x, y), easing: 'ease-out' },
    { transform: translate(x * .63, y * .8 - 3), offset: .36, easing: SMOOTH },
    { transform: translate(0, 0), offset: .72 },
    { transform: translate(0, 0) },
  ];
}

const PRIMARY = 'var(--chat-send-primary, var(--mui-palette-primary-main))';
const PAPER = 'var(--chat-send-paper, var(--mui-palette-background-paper))';

const SHORT_ARRIVALS: Record<ShortSendAnimationStyle, Keyframe[]> = {
  ink: [
    { opacity: .32, transform: 'translateY(8px) scale(.78,.90)', borderRadius: '48%' },
    { opacity: 1, transform: 'scale(1.035,.96)', offset: .58 },
    { opacity: 1, transform: 'scale(1)' },
  ],
  paper: [
    { opacity: .48, transform: 'rotate(-4deg) scaleY(.92)', clipPath: PAPER_FOLD },
    { opacity: 1, transform: 'rotate(0) scaleY(1.015)', clipPath: PAPER_OPEN, offset: .68 },
    { opacity: 1, transform: 'scale(1)', clipPath: PAPER_OPEN },
  ],
  glow: [
    { opacity: .38, transform: 'translateY(4px)', outline: `2px solid ${PRIMARY}`, outlineOffset: '-2px' },
    { opacity: .82, transform: 'translateY(1px)', outline: `2px solid ${PRIMARY}`, outlineOffset: '-2px', offset: .35 },
    { opacity: 1, transform: 'translateY(0)', outline: '2px solid transparent', outlineOffset: '-2px' },
  ],
};

export function animateShortSendArrival(bubble: HTMLElement, variant: ShortSendAnimationStyle) {
  const animation = bubble.animate(SHORT_ARRIVALS[variant], {
    id: `${variant}-send-arrival`,
    duration: 360,
    easing: SMOOTH,
  });
  return () => animation.cancel();
}

export interface SendMotionAccent {
  node: HTMLElement;
  animation: Animation;
}

function accent(parent: HTMLElement, name: string, style: Partial<CSSStyleDeclaration>, frames: Keyframe[], timing: KeyframeAnimationOptions): SendMotionAccent {
  const node = parent.ownerDocument.createElement('span');
  node.inert = true;
  node.dataset.sendMotionAccent = name;
  Object.assign(node.style, { position: 'absolute', pointerEvents: 'none', ...style });
  parent.append(node);
  return { node, animation: node.animate(frames, { fill: 'both', ...timing }) };
}

export function buildShortSendCarrier(variant: ShortSendAnimationStyle, flight: HTMLElement, duration: number): SendMotionAccent {
  if (variant === 'ink') return accent(flight, 'ink-carrier', {
    left: '50%', top: '50%', width: '22px', height: '22px', margin: '-11px',
    borderRadius: '52% 48% 58% 42%',
    background: `radial-gradient(circle at 34% 28%, color-mix(in srgb, ${PRIMARY} 63%, white), ${PRIMARY} 69%, color-mix(in srgb, ${PRIMARY} 76%, ${PAPER}))`,
  }, [
    { opacity: .95, transform: 'scale(.7)', easing: SMOOTH },
    { opacity: 1, transform: 'scale(1.08)', offset: .19, easing: SETTLE },
    { opacity: 1, transform: 'scale(1)', offset: .69 },
    { opacity: 0, transform: 'scale(1.15,.85)' },
  ], { duration: duration * .7 });

  if (variant === 'paper') return accent(flight, 'paper-carrier', {
    left: '50%', top: '50%', width: '34px', height: '22px', margin: '-11px -17px',
    clipPath: 'polygon(0 12%, 77% 0, 100% 29%, 100% 100%, 0 100%)',
    background: `linear-gradient(145deg, color-mix(in srgb, white 76%, ${PRIMARY}) 30%, ${PRIMARY} 31%, ${PRIMARY} 63%, color-mix(in srgb, ${PRIMARY} 70%, ${PAPER}) 64%)`,
    border: `1px solid ${PRIMARY}`,
  }, [
    { opacity: .95, transform: 'rotate(-17deg) scale(.84)', easing: SMOOTH },
    { opacity: 1, transform: 'rotate(8deg) scale(.97,1.05)', offset: .45, easing: SETTLE },
    { opacity: 1, transform: 'rotate(-4deg) scale(1)', offset: .8 },
    { opacity: 0, transform: 'rotate(0) scaleX(1.34)' },
  ], { duration: duration * .72 });

  return accent(flight, 'glow-carrier', {
    inset: '2px', boxSizing: 'border-box', borderRadius: '999px',
    border: `2px solid color-mix(in srgb, ${PRIMARY} 78%, white)`,
    boxShadow: `0 0 7px color-mix(in srgb, ${PRIMARY} 47%, transparent)`,
  }, [
    { opacity: .8, clipPath: 'inset(90% -5px -5px)', transform: 'scale(.85)', easing: SMOOTH },
    { opacity: 1, clipPath: 'inset(-5px)', transform: 'scale(1.05,1.04)', offset: .36, easing: SETTLE },
    { opacity: .86, clipPath: 'inset(-5px)', transform: 'scale(1)', offset: .72 },
    { opacity: 0, clipPath: 'inset(-5px)', transform: 'scale(1)' },
  ], { duration: duration * .87 });
}

export function buildComposerAccents(variant: ShortSendAnimationStyle, layer: HTMLElement, editor: DOMRect, button: DOMRect, viewport: DOMRect, textWidth: number, textLength: number, fullEffects: boolean) {
  const buttonX = button.left + button.width * .5;
  const destinationX = Math.max(editor.left + 12, Math.min(editor.right - 4, buttonX - 19));
  const destinationY = editor.top - 20;
  if (variant !== 'glow') {
    const ink = variant === 'ink';
    return [accent(layer, ink ? 'ink-bead' : 'paper-ribbon', {
      left: `${destinationX - viewport.left - (ink ? 9 : 15)}px`,
      top: `${destinationY - viewport.top - 6}px`,
      width: ink ? '18px' : '30px', height: ink ? '17px' : '10px',
      borderRadius: ink ? '52% 48% 58% 42%' : '2px 4px 4px 2px',
      background: ink ? `radial-gradient(circle at 36% 29%, color-mix(in srgb, white 52%, ${PRIMARY}), ${PRIMARY} 76%)`
        : `linear-gradient(100deg, ${PAPER} 60%, color-mix(in srgb, ${PRIMARY} 36%, ${PAPER}))`,
      border: ink ? 'none' : `1px solid color-mix(in srgb, ${PRIMARY} 48%, transparent)`,
    }, [
      { opacity: 0, transform: ink ? 'translate(-13px,9px) scale(.7)' : 'translate(-21px,8px) rotate(-14deg) scaleX(.6)' },
      { opacity: .8, transform: ink ? 'translate(-5px,1px) scale(1.08)' : 'translate(-5px,0px) rotate(-7deg) scaleX(1)', offset: .55 },
      { opacity: 0, transform: ink ? 'translate(0px,-3px) scale(1)' : 'translate(0px,-2px) rotate(0deg) scaleX(.82)' },
    ], { delay: 72, duration: 168, easing: SMOOTH })];
  }
  const count = Math.min(fullEffects ? 8 : 4, textLength);
  const lights = Array.from({ length: count }, (_, index) => {
    const x = editor.left + Math.min(textWidth, editor.width - 4) * (index + .4) / count;
    const offset = (index % 3 - 1) * 3;
    const radius = index % 3 === 0 ? 4 : 3;
    return accent(layer, 'collected-light', {
      left: `${x - viewport.left}px`,
      top: `${editor.top + editor.height / 2 - viewport.top}px`,
      width: `${radius}px`, height: `${radius}px`, borderRadius: '50%',
      background: PRIMARY, boxShadow: `0 0 5px color-mix(in srgb, ${PRIMARY} 59%, transparent)`,
    }, [
      { opacity: 0, transform: 'translate(0,0) scale(.5)' },
      { opacity: .8, transform: `translate(${(destinationX - x) * .38}px,-8px)`, offset: .43 },
      { opacity: 0, transform: `translate(${destinationX - x + offset}px,${destinationY - editor.top - editor.height / 2}px) scale(.5)` },
    ], { delay: 62 + index * 11, duration: 135, easing: SMOOTH });
  });
  lights.push(accent(layer, 'send-button-ring', {
    left: `${button.left - viewport.left + 2}px`,
    top: `${button.top - viewport.top + 2}px`,
    width: `${button.width - 4}px`, height: `${button.height - 4}px`, borderRadius: '50%',
    boxSizing: 'border-box', border: `1px solid color-mix(in srgb, ${PRIMARY} 78%, white)`,
  }, [
    { opacity: 0, transform: 'scale(.92)' },
    { opacity: .74, transform: 'scale(1.02)', offset: .28 },
    { opacity: 0, transform: 'scale(1.075)' },
  ], { duration: 153, easing: SMOOTH }));
  return lights;
}

export function buildLandingAccent(variant: 'ink' | 'paper', flight: HTMLElement, duration: number) {
  const ink = variant === 'ink';
  return accent(flight, ink ? 'ink-ripple' : 'paper-corners', {
    inset: ink ? '1px' : '0',
    borderRadius: ink ? 'inherit' : '5px',
    border: ink ? `2px solid color-mix(in srgb, ${PRIMARY} 82%, transparent)` : 'none',
    background: ink ? 'transparent' : `linear-gradient(135deg, color-mix(in srgb, white 62%, ${PRIMARY}) 9px, transparent 9px) top left / 16px 14px no-repeat, linear-gradient(315deg, color-mix(in srgb, white 53%, ${PRIMARY}) 8px, transparent 8px) bottom right / 14px 12px no-repeat`,
  }, [
    { opacity: 0, transform: ink ? 'scale(1)' : 'scale(.86)' },
    { opacity: .72, transform: ink ? 'scale(1.035,1.12)' : 'scale(1)', offset: .46 },
    { opacity: 0, transform: ink ? 'scale(1.09,1.25)' : 'scale(1.035)' },
  ], { delay: duration * (ink ? .68 : .55), duration: Math.min(135, duration * (ink ? .30 : .40)), easing: SMOOTH });
}

export function buildSendTrail(variant: 'paper' | 'glow', flight: HTMLElement, duration: number) {
  const paper = variant === 'paper';
  return accent(flight, paper ? 'paper-trail' : 'light-trail', {
    right: '0',
    top: '46%',
    width: paper ? '15px' : '12px',
    height: paper ? '5px' : '12px',
    background: paper
      ? `linear-gradient(90deg, ${PRIMARY}, transparent) top left / 15px 1px no-repeat, linear-gradient(90deg, ${PRIMARY}, transparent) bottom left / 9px 1px no-repeat`
      : `radial-gradient(ellipse, color-mix(in srgb, ${PRIMARY} 32%, transparent), transparent 70%)`,
  }, [
    { opacity: 0, transform: 'translate(0,0)' },
    { opacity: .5, transform: paper ? 'translate(6px,3px) rotate(16deg)' : 'translate(4px,3px)', offset: .22 },
    { opacity: 0, transform: paper ? 'translate(13px,6px) rotate(16deg)' : 'translate(7px,6px)' },
  ], { delay: duration * .32, duration: Math.min(paper ? 180 : 200, duration * .40), easing: SMOOTH });
}
