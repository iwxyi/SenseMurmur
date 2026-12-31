import { useEffect, useRef, useState } from 'react';
import Button from '@mui/material/Button';
import { registerSW } from 'virtual:pwa-register';
import AppSnackbar from './AppSnackbar';
import { useSettingsStore } from '../../stores/useSettingsStore';

export default function PwaUpdatePrompt({ ready, defer = false }: { ready: boolean; defer?: boolean }) {
  const [needRefresh, setNeedRefresh] = useState(false);
  const updateSWRef = useRef<ReturnType<typeof registerSW> | null>(null);
  const autoApplyUpdates = useSettingsStore((state) => !state.developerMode || state.developerUI.autoApplyCodeUpdates);

  useEffect(() => {
    if (!ready) return;
    if (import.meta.env.DEV) {
      if ('serviceWorker' in navigator) {
        void navigator.serviceWorker.getRegistrations()
          .then((registrations) => {
            registrations.forEach((registration) => {
              void registration.unregister();
            });
          })
          .catch((error) => {
            console.warn('Failed to unregister service workers in dev mode:', error);
          });
      }
      return;
    }
    let registration: ServiceWorkerRegistration | undefined;
    let checked = 0;
    const check = () => {
      if (!registration || document.visibilityState !== 'visible' || !navigator.onLine) return;
      if (registration.waiting) { setNeedRefresh(true); return; }
      if (registration.installing || Date.now() - checked < 60_000) return;
      checked = Date.now();
      void registration.update().catch(() => console.warn('暂时无法检查页面更新'));
    };
    updateSWRef.current = registerSW({
      immediate: true,
      onRegisteredSW(_url, current) { registration = current; check(); },
      onNeedRefresh() {
        setNeedRefresh(true);
      },
    });
    if (typeof document === 'undefined') return;
    document.addEventListener('visibilitychange', check);
    window.addEventListener('online', check);
    return () => {
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('online', check);
    };
  }, [ready]);

  useEffect(() => {
    if (!defer && needRefresh && autoApplyUpdates) void updateSWRef.current?.(true);
  }, [defer, needRefresh, autoApplyUpdates]);

  const handleRefresh = () => {
    void updateSWRef.current?.(true);
  };

  if (import.meta.env.DEV) return null;

  return (
    <AppSnackbar
      open={!defer && needRefresh && !autoApplyUpdates}
      message="页面已更新，刷新后生效"
      severity="info"
      autoHideDuration={null}
      onClose={() => setNeedRefresh(false)}
      offset="none"
      action={
        <Button color="inherit" size="small" onClick={handleRefresh}>
          刷新
        </Button>
      }
    />
  );
}
