import type { ReactNode } from 'react';
import Alert from '@mui/material/Alert';
import type { AlertColor, AlertProps } from '@mui/material/Alert';
import Fade from '@mui/material/Fade';
import { motion } from '../../styles/motion';
import Portal from '@mui/material/Portal';
import Snackbar from '@mui/material/Snackbar';

type SnackbarOffset = 'navigation' | 'composer' | 'none';

interface AppSnackbarProps {
  open: boolean;
  message: ReactNode;
  severity?: AlertColor;
  action?: ReactNode;
  autoHideDuration?: number | null;
  onClose: () => void;
  offset?: SnackbarOffset | 'call';
  alertVariant?: AlertProps['variant'];
}

const bottomOffsets: Record<SnackbarOffset, { xs: string; sm: number }> = {
  none: { xs: 'calc(env(safe-area-inset-bottom, 0px) + 20px)', sm: 28 },
  navigation: { xs: 'calc(env(safe-area-inset-bottom, 0px) + 92px)', sm: 28 },
  composer: { xs: 'calc(env(safe-area-inset-bottom, 0px) + 116px)', sm: 104 },
};

export default function AppSnackbar({
  open,
  message,
  severity = 'success',
  action,
  autoHideDuration = 3000,
  onClose,
  offset = 'navigation',
  alertVariant,
}: AppSnackbarProps) {
  const handleSnackbarClose = () => {
    onClose();
  };

  const handleAlertClose = () => {
    onClose();
  };

  return (
    <Portal>
      <Snackbar
        open={open}
        slots={{ transition: Fade }}
        transitionDuration={{ enter: motion.durations.base, exit: motion.durations.fast }}
        autoHideDuration={autoHideDuration}
        onClose={handleSnackbarClose}
        anchorOrigin={{ vertical: offset === 'call' ? 'top' : 'bottom', horizontal: 'center' }}
        sx={{
          zIndex: (theme) => theme.zIndex.snackbar + 1000,
          pointerEvents: 'none',
          '&.MuiSnackbar-root': {
            ...(offset === 'call'
              ? { top: 'calc(env(safe-area-inset-top, 0px) + 76px)' }
              : { bottom: bottomOffsets[offset] }),
            left: { xs: 16, sm: '50%' },
            right: { xs: 16, sm: 'auto' },
            transform: { xs: 'none', sm: 'translateX(-50%)' },
            maxWidth: { xs: 'calc(100vw - 32px)', sm: 'min(560px, calc(100vw - 48px))' },
          },
          '& .MuiAlert-root': {
            pointerEvents: 'auto',
            '@media (prefers-reduced-motion: no-preference)': {
              '@keyframes noticeEnter': { from: { translate: '0 var(--notice-offset)' }, to: { translate: 'none' } },
              '--notice-offset': offset === 'call' ? '-8px' : '8px',
              animation: open ? `noticeEnter ${motion.durations.base}ms ${motion.softOut}` : 'none',
            },
            width: '100%',
            borderRadius: 2,
            boxShadow: (theme) => theme.palette.mode === 'light'
              ? '0 18px 42px rgba(15,23,42,0.16)'
              : '0 18px 42px rgba(0,0,0,0.42)',
          },
        }}
      >
        <Alert severity={severity} variant={alertVariant} onClose={handleAlertClose} action={action}>
          {message}
        </Alert>
      </Snackbar>
    </Portal>
  );
}
