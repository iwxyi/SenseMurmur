import { useRef, type ReactNode } from 'react';
import { CircularProgress, IconButton, Tooltip } from '@mui/material';
import { MicIcon as MicNoneIcon } from '../../icons';

type VoiceInputButtonProps = { gesture?: ReactNode; preparing?: boolean; isRecording: boolean; isTranscribing: boolean; disabled?: boolean; onStart: () => void | Promise<void>; onStop: () => void; sx?: object };

export default function VoiceInputButton({ gesture: holdGesture, preparing, isRecording, isTranscribing, disabled, onStart, onStop, sx }: VoiceInputButtonProps) {
  const gesture = useRef<{ timer: number | null; longPress: boolean; suppressClick: boolean }>({ timer: null, longPress: false, suppressClick: false });
  const clearTimer = () => { if (gesture.current.timer !== null) window.clearTimeout(gesture.current.timer); gesture.current.timer = null; };
  const title = isTranscribing ? '语音识别中' : isRecording ? '点击结束录音' : preparing ? '' : holdGesture
    ? <>点击语音输入，长按说话<br />空格按住说话 · Enter 发送 · Esc 取消</>
    : '点击切换录音；长按说话、松开结束';
  return (
    <Tooltip disableTouchListener title={title} arrow>
      <span style={holdGesture ? { position: 'relative', display: 'inline-flex' } : undefined}>
        <IconButton
          type="button" color={isRecording ? 'error' : preparing ? 'primary' : 'default'} aria-label="语音输入"
          disabled={disabled || isTranscribing || preparing}
          onMouseDown={event => event.preventDefault()}
          onPointerDown={event => {
            if (!event.isPrimary || event.button !== 0) return;
            clearTimer();
            // A cancelled long press may never dispatch click. A fresh tap is independent.
            gesture.current.suppressClick = false;
            gesture.current.longPress = false;
            gesture.current.timer = window.setTimeout(() => {
              gesture.current.longPress = true;
              gesture.current.suppressClick = true;
              if (!isRecording) void onStart();
            }, 260);
          }}
          onPointerUp={() => { clearTimer(); if (gesture.current.longPress) onStop(); }}
          onPointerCancel={() => { clearTimer(); if (gesture.current.longPress && isRecording) onStop(); }}
          onPointerLeave={() => { clearTimer(); if (gesture.current.longPress && isRecording) onStop(); }}
          onClick={event => {
            if (gesture.current.suppressClick && event.detail !== 0) {
              gesture.current.suppressClick = false;
              return;
            }
            if (isRecording) onStop();
            else void onStart();
          }}
          sx={{ flexShrink: 0, width: 42, height: 42, ...(preparing ? { '&.Mui-disabled': { color: 'primary.main' } } : {}), ...(isRecording ? { bgcolor: 'error.main', color: 'error.contrastText', '&:hover': { bgcolor: 'error.dark' } } : {}), ...sx }}
        >
          {isTranscribing ? <CircularProgress size={20} /> : <MicNoneIcon />}
        </IconButton>
        {holdGesture}
      </span>
    </Tooltip>
  );
}
