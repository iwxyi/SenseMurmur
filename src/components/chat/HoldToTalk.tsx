import { memo, useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { Box, Fade, Typography } from '@mui/material';
import { TypeIcon, XIcon } from '../../icons';
import { useSpeechInput } from '../../hooks/useSpeechInput';
import { usesMiniMaxSpeechInput } from '../../services/speech';
import { motion, prefersReducedMotion, transition } from '../../styles/motion';
import type { AIModelProfile } from '../../types/settings';
import { voiceAction, type VoiceAction } from './voiceHoldGesture';

export type VoicePreview = { text: string; placeholder: string; finishing: boolean; action: VoiceAction | null };

function vibrate(ms: number) {
  navigator.vibrate?.(ms);
}

interface Props {
  onPreview: (preview: VoicePreview | null) => void;
  profile?: AIModelProfile;
  onLevel: (level: number) => void;
  onTap: () => void;
  source: 'button' | 'editor';
  onResult: (text: string, send: boolean) => void;
  onError?: (message: string) => void;
}

type Point = { x: number; y: number };
type Press = Point & { id: number | 'keyboard'; timer: number; held: boolean; action: VoiceAction };

export default function HoldToTalk({ profile, onTap, source, onLevel, onPreview, onResult, onError }: Props) {
  const press = useRef<Press | null>(null);
  const release = useRef<VoiceAction | null>(null);
  const [origin, setOrigin] = useState<'keyboard' | 'pointer' | null>(null);
  const target = useRef<HTMLDivElement>(null);
  const [action, setAction] = useState<VoiceAction>('send');
  const partial = useRef('');
  const [transcript, setTranscript] = useState('');
  const [fallback, setFallback] = useState(false);
  const clear = useCallback(() => {
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = null;
    release.current = null;
    setOrigin(null);
    partial.current = '';
    setTranscript('');
    setAction('send');
    setFallback(false);
  }, []);
  const recover = (message: string) => {
    const draft = partial.current;
    clear();
    if (draft) {
      onResult(draft, false);
      onError?.('转写未完成，已将识别到的文字保留在草稿中');
    } else onError?.(message);
  };
  const { startRecording, stopRecording, cancelRecording, isStarting, isRecording, isTranscribing, prepareAudioFromGesture } = useSpeechInput({
    profile,
    getBaseText: () => '',
    onLevel,
    onTranscript: text => {
      // 失败回调前识别服务可能清空临时结果。保留最后一段可供编辑的文字。
      if (!text.trim()) return;
      partial.current = text.trim();
      setTranscript(partial.current);
    },
    onFallbackNotice: notice => setFallback(Boolean(notice)),
    onError: message => recover(release.current ? '语音转写失败，请重新录音或使用键盘输入' : message),
    onFinalized: result => {
      const intent = release.current;
      if (!intent) return;
      if (!result.trim()) return recover('没有听清，请再说一次');
      clear();
      onResult(result.trim(), intent === 'send');
    },
  });
  useEffect(() => {
    if (isRecording) vibrate(10);
  }, [isRecording]);
  const cancel = useCallback(() => {
    if (!press.current && !release.current) return;
    if (press.current?.held || release.current) vibrate(22);
    clear();
    cancelRecording();
  }, [cancelRecording, clear]);

  const begin = (point: Point, id: Press['id']) => {
    const timer = window.setTimeout(() => {
      if (!press.current) return;
      press.current.held = true;
      setOrigin(id === 'keyboard' ? 'keyboard' : 'pointer');
      if (profile) prepareAudioFromGesture();
      void startRecording();
    }, 320);
    press.current = { ...point, timer, id, held: false, action: 'send' };
  };
  const finish = (intent: VoiceAction) => {
    if (!isRecording || intent === 'cancel') return cancel();
    press.current = null;
    release.current = intent;
    setAction(intent);
    stopRecording();
  };

  const handleKey = useEffectEvent((event: KeyboardEvent) => {
    const down = event.type === 'keydown';
    if (down && event.key === 'Escape' && (press.current || release.current)) {
      event.preventDefault();
      event.stopPropagation();
      cancel();
      return;
    }
    if (source !== 'button') return;
    const space = event.code === 'Space' || event.key === ' ';
    if (press.current?.id === 'keyboard') {
      if (space || (down && event.key === 'Enter')) {
        event.preventDefault();
        event.stopPropagation();
        if (!down) finish('draft');
        else if (!space && !event.repeat) finish('send');
      } else if (down && event.key === 'Tab') cancel();
      return;
    }
    if (!down || !space || event.defaultPrevented || event.isComposing || event.altKey
      || event.ctrlKey || event.metaKey || event.shiftKey || document.hidden) return;
    const node = target.current;
    if (!node?.getClientRects().length || node.parentElement?.closest('[inert], [aria-hidden="true"]')
      || document.querySelector('[data-voice-session], .MuiModal-root:not(.MuiModal-hidden), dialog[open]')
      || (event.target instanceof Element && event.target.closest(
        'input, textarea, select, button, a[href], [contenteditable]:not([contenteditable="false"]), [role="button"], [role="textbox"], [role="slider"], [role="menuitem"], audio, video'
      ))) return;
    event.preventDefault();
    if (event.repeat || press.current || release.current || isStarting || isRecording || isTranscribing) return;
    begin({ x: window.innerWidth / 2, y: window.innerHeight - 30 }, 'keyboard');
  });

  useEffect(() => {
    const interrupt = () => { if (press.current) cancel(); };
    const hide = () => { if (document.hidden) cancel(); };
    const key = (event: KeyboardEvent) => handleKey(event);
    window.addEventListener('pointerdown', interrupt, true);
    window.addEventListener('blur', interrupt);
    window.addEventListener('pagehide', cancel);
    window.addEventListener('keydown', key, true);
    window.addEventListener('keyup', key, true);
    document.addEventListener('visibilitychange', hide);
    return () => {
      if (press.current) window.clearTimeout(press.current.timer);
      window.removeEventListener('pointerdown', interrupt, true);
      window.removeEventListener('blur', interrupt);
      window.removeEventListener('pagehide', cancel);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('keyup', key, true);
      document.removeEventListener('visibilitychange', hide);
    };
  }, [cancel]);

  const deferred = fallback || (profile && usesMiniMaxSpeechInput(profile));
  const placeholder = isTranscribing ? '正在转写…' : isStarting ? '正在开启麦克风…'
    : deferred ? '录音结束后转写' : '正在听…';
  useLayoutEffect(() => {
    if (origin) onPreview({ text: transcript, placeholder, finishing: isTranscribing,
      action: origin === 'pointer' && !isTranscribing ? action : null });
  }, [origin, transcript, placeholder, isTranscribing, action, onPreview]);
  useLayoutEffect(() => {
    if (origin) return () => onPreview(null);
  }, [origin, onPreview]);

  return (
    <Box
      ref={target}
      data-voice-hold={source}
      aria-hidden
      sx={{ position: 'absolute', inset: 0, zIndex: 2, cursor: source === 'button' ? 'pointer' : 'text', touchAction: 'none', userSelect: 'none', WebkitTouchCallout: 'none' }}
      onPointerDown={event => {
        if (!event.isPrimary) return cancel();
        if (event.button !== 0 || press.current || isRecording || isTranscribing
          || event.currentTarget.closest('[data-voice-session]')) return;
        if (isStarting) {
          onTap();
          return;
        }
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        const point = { x: event.clientX, y: event.clientY };
        begin(point, event.pointerId);
      }}
      onPointerMove={event => {
        const p = press.current;
        if (!p || p.id !== event.pointerId) return;
        const dx = event.clientX - p.x;
        const dy = event.clientY - p.y;
        if (!p.held) {
          if (Math.hypot(dx, dy) > 12) cancel();
          return;
        }
        const next = voiceAction(dx, dy, p.action);
        if (p.action === next) return;
        p.action = next;
        setAction(next);
        vibrate(8);
      }}
      onPointerUp={event => {
        const p = press.current;
        if (!p || p.id !== event.pointerId) return;
        window.clearTimeout(p.timer);
        if (!p.held) {
          press.current = null;
          onTap();
          return;
        }
        finish(p.action);
      }}
      onLostPointerCapture={event => { if (press.current?.id === event.pointerId) cancel(); }}
      onPointerCancel={event => { if (press.current?.id === event.pointerId) cancel(); }}
      onClick={event => event.stopPropagation()}
      onContextMenu={event => { if (press.current || origin) event.preventDefault(); }}
    />
  );
}

export const VoiceArcs = memo(function VoiceArcs({ action }: { action: VoiceAction | null }) {
  return (
    <Fade in={!!action} mountOnEnter unmountOnExit timeout={prefersReducedMotion() ? 0 : motion.durations.instant}>
      <Box data-voice-arcs aria-hidden sx={{
        position: 'absolute', bottom: 'calc(100% + 12px)', left: '50%', width: 264, height: 96,
        ml: '-132px', pointerEvents: 'none', userSelect: 'none', zIndex: 5,
      }}>
        <Box sx={{ position: 'absolute', inset: 0,
          '@media (prefers-reduced-motion: no-preference)': {
            '@keyframes voiceArcEnter': { from: { transform: 'translateY(6px)' }, to: { transform: 'translateY(0)' } },
            animation: `voiceArcEnter ${motion.durations.fast}ms ${motion.softOut}`,
          } }}>
          {(['cancel', 'draft'] as const).map(side => {
            const left = side === 'cancel';
            const selected = action === side;
            const Icon = left ? XIcon : TypeIcon;
            return <Box key={side} data-selected={selected} sx={{
              position: 'absolute', inset: 0, color: selected ? (left ? 'error.main' : 'primary.main') : 'background.paper',
              opacity: action && action !== 'send' && !selected ? 0.78 : 1,
              '@media (prefers-reduced-motion: no-preference)': {
                transformOrigin: left ? '25% 50%' : '75% 50%',
                transform: selected ? 'scale(1.04)' : 'scale(1)',
                transition: transition(['transform', 'opacity'], motion.durations.instant),
              },
            }}>
              <svg width="264" height="96" aria-hidden style={{ position: 'absolute', filter: 'drop-shadow(0 3px 7px rgba(12,22,44,.16))' }}>
                <path d="M 33 65 Q 59 39 98 31" fill="none" stroke="currentColor" strokeWidth="58" strokeLinecap="round"
                  transform={left ? undefined : 'translate(264 0) scale(-1 1)'} />
              </svg>
              <Box sx={{ position: 'absolute', left: left ? 34 : 170, top: 26, width: 60, textAlign: 'center',
                color: selected ? (left ? 'error.contrastText' : 'primary.contrastText') : 'text.primary' }}>
                <Icon sx={{ display: 'block', mx: 'auto', fontSize: 19 }} />
                <Typography sx={{ fontSize: 12, fontWeight: 650 }}>{left ? '取消' : '转文字'}</Typography>
              </Box>
            </Box>;
          })}
        </Box>
      </Box>
    </Fade>
  );
});
