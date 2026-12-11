import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOutgoingMessageMotion, isMessageTailVisible, type ComposerSendOrigin } from './outgoingMessageMotion';
import { jellyFlightFrames } from './jellySendMotion';
import { buildShortSendCarrier, needsLocalSendLanding, shortSendCarrierPath, shortSendComposerFrames, SHORT_SEND_MOTIONS } from './shortSendMotion';

const origin = { top: 600, time: 100 };
const draft: NonNullable<ComposerSendOrigin['draft']> = {
  text: '发送测试',
  left: 170,
  top: 580,
  inkTop: 583,
  width: 100,
  wrapWidth: 200,
  typography: { fontFamily: 'sans-serif', fontSize: '16px', fontWeight: '400', lineHeight: '23px', letterSpacing: '0', color: 'black' },
};

function mockBrowser(reduced = false) {
  const browser = Object.assign(new EventTarget(), {
    matchMedia: () => ({ matches: reduced }),
  });
  vi.stubGlobal('window', browser);
  vi.stubGlobal('Node', { TEXT_NODE: 3 });
  return browser;
}

function mockBubble(top = 548, height = 40, media = false) {
  const createAnimation = () => Object.assign(new EventTarget(), { cancel: vi.fn(), effect: { setKeyframes: vi.fn() }, playState: 'running', startTime: null });
  const animation = createAnimation();
  const animate = vi.fn<(...args: [Keyframe[]]) => typeof animation>(() => animation);
  const copyAnimation = createAnimation();
  const copy = { animate: vi.fn(() => copyAnimation), style: {}, textContent: '' };
  const flight = { animate, style: {}, append: vi.fn(), inert: false };
  const shellAnimation = createAnimation();
  const shell = { animate: vi.fn(() => shellAnimation), style: {} };
  const fade = vi.fn(createAnimation);
  const draftAnimation = createAnimation();
  const draftCopy = { animate: vi.fn(() => draftAnimation), style: {}, remove: vi.fn(), inert: false, textContent: '' };
  const track = { style: { transform: '' }, append: vi.fn(), remove: vi.fn() };
  const layer = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 700 }), append: vi.fn() };
  const editor = { dataset: {} as { draftInFlight?: string } };
  const list = Object.assign(new EventTarget(), {
    getBoundingClientRect: () => ({ top: 0 }),
    scrollTop: 50,
    scrollHeight: 600,
    clientHeight: 500,
  });
  const layers = [track, flight, shell];
  const bounds = { left: 180, right: 300, top, height, width: 120, bottom: top + height };
  const textNode = { nodeType: 3 };
  const paragraph = { firstChild: textNode, childNodes: [textNode], getBoundingClientRect: () => ({ left: 190, top: top + 8 }) };
  vi.stubGlobal('getComputedStyle', (node: unknown) => ({
    paddingLeft: '10px',
    fontSize: '14px',
    color: node === paragraph ? 'black' : 'white',
  }));
  const element = {
    animate: fade,
    closest: (selector: string) => selector === '[data-chat-message-list]' ? list : {
      querySelector: (query: string) => query === '[data-chat-draft-editor]' ? editor
        : layer,
    },
    querySelector: (selector: string) => selector === 'p' ? paragraph : media ? {} : null,
    getBoundingClientRect: () => ({ ...bounds }),
    style: { opacity: '' },
    textContent: draft.text,
    ownerDocument: {
      timeline: { currentTime: 150 },
      createElement: vi.fn((tag: string) => tag === 'span' ? draftCopy : tag === 'p' ? copy : layers.shift()),
      createRange: () => ({ selectNodeContents: vi.fn(), getBoundingClientRect: () => ({ left: 190, top: top + 11 }) }),
    },
  } as unknown as HTMLElement;
  return { animate, animation, bounds, bubble: element, copy, copyAnimation, draftAnimation, draftCopy, editor, fade, flight, layer, list, shell, shellAnimation, track };
}

beforeEach(() => { mockBrowser(); });

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('outgoing message motion', () => {
  it.each(['ink', 'paper', 'glow'] as const)('uses a short reduced-motion arrival for %s', (variant) => {
    vi.spyOn(performance, 'now').mockReturnValue(150);
    mockBrowser(true);
    const { bubble, fade, layer } = mockBubble();
    createOutgoingMessageMotion(variant, { ...origin, animation: variant, wasAtTail: true }).play(bubble);
    expect(fade).toHaveBeenCalledExactlyOnceWith(expect.any(Array), expect.objectContaining({
      id: `${variant}-send-reduced`, duration: SHORT_SEND_MOTIONS[variant].reduced,
    }));
    expect(layer.append).not.toHaveBeenCalled();
  });

  it.each([
    ['ink', { borderRadius: '48%' }],
    ['paper', { clipPath: expect.stringContaining('polygon(') }],
    ['glow', { outline: expect.stringContaining('solid') }],
  ] as const)('preserves the %s visual on an arrival without a full flight', (animation, signature) => {
    const { bubble, fade, layer } = mockBubble(548, 100, true);
    createOutgoingMessageMotion('rich-message', {
      ...origin, time: performance.now(), animation, wasAtTail: true,
    }).play(bubble);
    expect(fade).toHaveBeenCalledExactlyOnceWith(
      expect.arrayContaining([expect.objectContaining(signature)]),
      expect.objectContaining({ id: `${animation}-send-arrival` }),
    );
    expect(layer.append).not.toHaveBeenCalled();
  });

  it('uses separate carriers and paths for ink, paper, and glow before the bubble forms', () => {
    const styles = ['ink', 'paper', 'glow'] as const;
    const paths = styles.map((variant) => shortSendCarrierPath(variant, { x: -40, y: 70 }, { min: -144, max: 144 }, true));
    expect(paths.map((path) => path[0].transform)).toEqual(['translate(0px, -30px)', 'translate(-38px, 20px)', 'translate(24px, 8px)']);
    expect(paths.map((path) => path[1].offset)).toEqual([.35, .23, .36]);
    expect(paths.every((path) => path.at(-1)?.transform === 'translate(0px, 0px)')).toBe(true);
    const draftFrames = styles.map((variant) => shortSendComposerFrames(variant, 50));
    expect(draftFrames.map((frames) => frames[1].transform)).toEqual([
      'translateY(-3px) scaleX(.8)', 'translateX(27px) rotate(-8deg) scale(.68,.9)', 'scaleX(.96)',
    ]);

    const nodes = styles.map((variant) => {
      const node = { dataset: {}, style: {}, animate: vi.fn() };
      const flight = { ownerDocument: { createElement: () => node }, append: vi.fn() } as unknown as HTMLElement;
      buildShortSendCarrier(variant, flight, 460);
      return node;
    });
    expect(nodes.map((node) => node.dataset)).toEqual([
      { sendMotionAccent: 'ink-carrier' }, { sendMotionAccent: 'paper-carrier' }, { sendMotionAccent: 'glow-carrier' },
    ]);
    expect(nodes[0].style).toMatchObject({ width: '22px', height: '22px' });
    expect(nodes[1].style).toMatchObject({ width: '34px', clipPath: expect.stringContaining('polygon') });
    expect(nodes[2].style).toMatchObject({ border: expect.stringContaining('solid'), boxShadow: expect.stringContaining('0 0 7px') });
  });

  it('leaves the viewport to the reader and uses a local landing for distant bubbles', () => {
    vi.spyOn(performance, 'now').mockReturnValue(150);
    const { bubble, fade, layer } = mockBubble();
    const action = createOutgoingMessageMotion('reading', { ...origin, animation: 'ink', wasAtTail: false });
    expect(action.notifyWhileReading).toBe(true);
    action.play(bubble);
    expect(fade).not.toHaveBeenCalled();
    expect(layer.append).not.toHaveBeenCalled();
    expect(needsLocalSendLanding(80, 60, 390)).toBe(false);
    expect(needsLocalSendLanding(40, 260, 390)).toBe(true);
    expect(needsLocalSendLanding(230, 40, 700)).toBe(true);
  });

  it('checks the actual tail above the composer when scroll height includes empty space', () => {
    const tail = { getBoundingClientRect: vi.fn(() => ({ top: 460 })) };
    const list = {
      hasAttribute: vi.fn(() => false),
      scrollHeight: 655, clientHeight: 570, scrollTop: 0,
      querySelector: () => tail,
      getBoundingClientRect: () => ({ bottom: 570 }),
      closest: () => ({ querySelector: () => ({ getBoundingClientRect: () => ({ top: 500 }) }) }),
    };
    const scrollport = list as unknown as HTMLElement;
    expect(isMessageTailVisible(scrollport)).toBe(true);
    tail.getBoundingClientRect.mockReturnValue({ top: 550 });
    expect(isMessageTailVisible(scrollport)).toBe(false);
    list.hasAttribute.mockReturnValue(true);
    tail.getBoundingClientRect.mockReturnValue({ top: 460 });
    expect(isMessageTailVisible(scrollport)).toBe(false);
  });

  it('allows a late handoff for short presets while the composer overlay is still moving', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(548);
    const { bubble } = mockBubble();
    const launch = { takeOffAt: 300, cancel: vi.fn(), accents: false, compact: false, button: { x: 0, y: 0 }, liftOff: vi.fn() };
    const shortOrigin = { ...origin, animation: 'ink' as const, draft, jelly: launch, wasAtTail: true };
    createOutgoingMessageMotion('late', shortOrigin).play(bubble);
    expect(launch.liftOff).toHaveBeenCalledTimes(1);

    now.mockReturnValue(626);
    createOutgoingMessageMotion('expired', shortOrigin).play(bubble);
    expect(launch.liftOff).toHaveBeenCalledTimes(1);
  });

  it('uses a curved jelly flight with one overshoot after contact', () => {
    const frames = jellyFlightFrames({ x: -150, y: 150 }, { x: 40, y: -40 }, { min: -160, max: 20 });
    expect(frames[0].transform).toBe('translate(-150px, 150px)');
    const approach = frames.slice(0, -2).map((frame) => (String(frame.transform).match(/-?[\d.]+(?=px)/g) ?? []).map(Number));
    const [middleX, middleY] = approach[6];
    expect(Math.abs(middleX + middleY)).toBeGreaterThan(20);
    expect(approach.every(([x, y], index) => x <= 20 && y >= 0 && (!index || y <= approach[index - 1][1]))).toBe(true);
    expect(frames.find((frame) => frame.offset === 0.68)?.transform).toBe('translate(0px, 0px)');
    expect(frames.slice(-2).map((frame) => frame.transform)).toEqual(['translate(0px, -3px)', 'translate(0px, 0px)']);
  });

  it('respects animation off and gives the jelly preset a short reduced-motion arrival', () => {
    vi.spyOn(performance, 'now').mockReturnValue(150);
    const { bubble, fade, layer } = mockBubble();
    createOutgoingMessageMotion('off', { ...origin, animation: 'off' }).play(bubble);
    expect(fade).not.toHaveBeenCalled();

    mockBrowser(true);
    const cancel = vi.fn();
    const jelly = { takeOffAt: 250, cancel, accents: true, compact: false, button: { x: 0, y: 0 }, liftOff: vi.fn() };
    createOutgoingMessageMotion('reduced-jelly', { ...origin, animation: 'jelly', jelly }).play(bubble);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(jelly.liftOff).not.toHaveBeenCalled();
    expect(fade).toHaveBeenCalledExactlyOnceWith([
      { opacity: 0.7, transform: 'scale(.985)' },
      { opacity: 1, transform: 'scale(1)' },
    ], expect.objectContaining({ duration: 150 }));
    expect(layer.append).not.toHaveBeenCalled();
  });

  it('does not play a queued animation after its preset is switched off', () => {
    const { bubble, fade, layer } = mockBubble();
    const launch = { takeOffAt: 300, cancel: vi.fn(), accents: false, compact: false, button: { x: 0, y: 0 }, liftOff: vi.fn() };
    const motion = createOutgoingMessageMotion('queued', { ...origin, animation: 'jelly', draft, jelly: launch }, () => false);
    motion.play(bubble);
    expect(launch.cancel).toHaveBeenCalledTimes(1);
    expect(fade).not.toHaveBeenCalled();
    expect(layer.append).not.toHaveBeenCalled();
  });

  it('uses a local entrance once even if the message row remounts', () => {
    vi.spyOn(performance, 'now').mockReturnValue(150);
    const motion = createOutgoingMessageMotion('local-message', origin);
    const { bubble, fade, layer } = mockBubble();
    motion.play(bubble);
    motion.play(bubble);
    expect(fade).toHaveBeenCalledExactlyOnceWith([{ opacity: 0.65 }, { opacity: 1 }], { duration: 180, easing: 'ease-out' });
    expect(layer.append).not.toHaveBeenCalled();
  });

  it('uses a short lift at the composer and a local entrance for the first message far above it', () => {
    vi.spyOn(performance, 'now').mockReturnValue(150);
    const { bubble, animate, draftCopy, layer } = mockBubble(80);
    createOutgoingMessageMotion('first', { ...origin, draft }).play(bubble);
    expect(animate).toHaveBeenCalledExactlyOnceWith(
      expect.arrayContaining([expect.objectContaining({
        transform: 'translateY(14px)',
        opacity: 0,
        offset: 0.23,
      }), expect.objectContaining({ transform: 'translateY(-3px)', offset: 0.78 })]),
      { id: 'outgoing-message-flight', duration: 370 },
    );
    expect(layer.append).toHaveBeenLastCalledWith(draftCopy);
    expect(draftCopy.animate).toHaveBeenCalledExactlyOnceWith([
      { opacity: 1, transform: 'translateY(0)' },
      { opacity: 0, transform: 'translateY(-20px)' },
    ], expect.objectContaining({ duration: 170 }));
  });

  it('hands off text, forms the shell and lands on one timeline', () => {
    vi.spyOn(performance, 'now').mockReturnValue(150);
    const { animate, animation, bubble, copy, copyAnimation, draftCopy, editor, flight, shell, shellAnimation } = mockBubble();
    createOutgoingMessageMotion('morph', { ...origin, draft }).play(bubble);
    expect(flight.append).toHaveBeenCalledExactlyOnceWith(shell, copy);
    expect(draftCopy.animate).not.toHaveBeenCalled();
    expect(editor.dataset.draftInFlight).toBe('morph');
    expect(animate.mock.calls[0][0][0].transform).toMatch(/^translate\(-20px,/);
    expect(animate.mock.calls[0][0].every(frame => !String(frame.transform).includes('scale'))).toBe(true);
    expect(animate.mock.calls[0][0]).toEqual([
      expect.objectContaining({ transform: expect.stringMatching(/^translate\(-20px,/) }),
      expect.objectContaining({ transform: 'translateY(-3px)', offset: 0.73 }),
      expect.objectContaining({ transform: 'translateY(0)' }),
    ]);
    expect(shell.animate).toHaveBeenCalledExactlyOnceWith(expect.arrayContaining([
      expect.objectContaining({ transform: 'scale(.99, 1.025)', offset: 0.24 }),
      expect.objectContaining({ transform: 'scale(1)', offset: 0.52 }),
    ]), expect.objectContaining({ id: 'outgoing-message-shell', duration: 420 }));
    expect(copy.animate).toHaveBeenCalledExactlyOnceWith(expect.arrayContaining([
      expect.objectContaining({ color: 'black', transform: `scale(${16 / 14})` }),
      expect.objectContaining({ color: 'color-mix(in srgb, black, white)', textShadow: expect.stringContaining('black 82%'), offset: 0.28 }),
      expect.objectContaining({ color: 'white', transform: 'scale(1)', textShadow: 'none', offset: 0.4 }),
    ]), expect.objectContaining({ id: 'outgoing-message-text', duration: 420 }));
    expect(copy.style).toMatchObject({ color: 'white', webkitTextFillColor: 'currentColor' });
    expect([animation, copyAnimation, shellAnimation].map(part => part.startTime)).toEqual([150, 150, 150]);
  });

  it('uses local feedback for wrapped text and keeps media in the real row', () => {
    vi.spyOn(performance, 'now').mockReturnValue(150);
    const wrapped = mockBubble(525, 72);
    createOutgoingMessageMotion('wrapped', { ...origin, draft }).play(wrapped.bubble);
    expect(wrapped.fade).toHaveBeenCalledWith([{ opacity: 0.65 }, { opacity: 1 }], expect.objectContaining({ duration: 180 }));
    expect(wrapped.layer.append).not.toHaveBeenCalled();
    expect(wrapped.shell.animate).not.toHaveBeenCalled();
    const media = mockBubble(525, 72, true);
    createOutgoingMessageMotion('media', { ...origin, draft }).play(media.bubble);
    expect(media.fade).toHaveBeenCalledTimes(1);
    expect(media.layer.append).not.toHaveBeenCalled();
  });

  it('leaves scroll position to the list even when a wrapped message settles', () => {
    vi.spyOn(performance, 'now').mockReturnValue(150);
    const wrapped = mockBubble(548, 72);
    const scrollWrites = vi.spyOn(wrapped.list, 'scrollTop', 'set');
    createOutgoingMessageMotion('wrapped', { ...origin, draft }).play(wrapped.bubble);
    wrapped.fade.mock.results[0].value.dispatchEvent(new Event('finish'));
    expect(scrollWrites).not.toHaveBeenCalled();
  });

  it('keeps the moving copy outside the scrollport and restores the real row on landing', () => {
    vi.spyOn(performance, 'now').mockReturnValue(150);
    const { bubble, copy, shell, flight, animation, bounds, layer, list, track } = mockBubble();
    const stop = createOutgoingMessageMotion('overlay', { ...origin, draft }).play(bubble);
    expect(flight.append).toHaveBeenNthCalledWith(1, shell, copy);
    expect(track.append).toHaveBeenCalledExactlyOnceWith(flight);
    expect(layer.append).toHaveBeenCalledExactlyOnceWith(track);
    expect(flight.inert).toBe(true);
    expect(bubble.style.opacity).toBe('0');

    bounds.top -= 25;
    list.dispatchEvent(new Event('scroll'));
    list.dispatchEvent(new Event('scroll'));
    expect(track.style.transform).toBe('translate(0px, -25px)');
    expect(animation.effect.setKeyframes).toHaveBeenCalledTimes(1);
    expect(animation.effect.setKeyframes).toHaveBeenCalledWith(expect.arrayContaining([
      expect.objectContaining({ transform: 'translate(-20px, 49px)' }),
      expect.objectContaining({ transform: 'translateY(-3px)', offset: 0.73 }),
      expect.objectContaining({ transform: 'translateY(0)' }),
    ]));

    const scrollWrites = vi.spyOn(list, 'scrollTop', 'set');
    animation.dispatchEvent(new Event('finish'));
    stop?.();
    expect(scrollWrites).not.toHaveBeenCalled();
    expect(track.remove).toHaveBeenCalledTimes(1);
    expect(bubble.style.opacity).toBe('');
  });

  it('cancels the overlay and restores the real bubble when the viewport changes', () => {
    vi.spyOn(performance, 'now').mockReturnValue(150);
    const browser = mockBrowser();
    const { bubble, track } = mockBubble();
    createOutgoingMessageMotion('resize', { ...origin, draft }).play(bubble);
    browser.dispatchEvent(new Event('resize'));
    expect(track.remove).toHaveBeenCalledTimes(1);
    expect(bubble.style.opacity).toBe('');
  });

  it('skips reduced motion, stale sends, and rows far from the composer', () => {
    vi.spyOn(performance, 'now').mockReturnValue(150);
    mockBrowser(true);
    const { bubble, fade } = mockBubble();
    createOutgoingMessageMotion('reduced', origin).play(bubble);
    expect(fade).not.toHaveBeenCalled();

    mockBrowser();
    createOutgoingMessageMotion('stale', { ...origin, time: -700 }).play(bubble);
    expect(fade).not.toHaveBeenCalled();

    const offscreen = mockBubble(-80);
    createOutgoingMessageMotion('offscreen', origin).play(offscreen.bubble);
    expect(offscreen.fade).not.toHaveBeenCalled();
  });
});
