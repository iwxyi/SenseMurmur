import { useMemo, useSyncExternalStore } from 'react';
import { extensionStorageKey, readExtensions, type ChatExtensions } from '../services/chatExtensions';

const changed = 'chat-extensions-changed';
function subscribe(callback: () => void) {
  window.addEventListener(changed, callback);
  window.addEventListener('storage', callback);
  return () => {
    window.removeEventListener(changed, callback);
    window.removeEventListener('storage', callback);
  };
}

function snapshot(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return undefined;
  }
}

export function useChatExtensions(owner: string) {
  const key = extensionStorageKey(owner);
  const raw = useSyncExternalStore(subscribe, () => snapshot(key));
  const settings = useMemo(() => {
    try {
      return raw === undefined ? null : readExtensions(raw);
    } catch {
      return null;
    }
  }, [raw]);
  function save(value: ChatExtensions) {
    if (!settings || localStorage.getItem(key) !== raw) throw new Error('Settings unavailable or changed');
    localStorage.setItem(key, JSON.stringify(value));
    window.dispatchEvent(new Event(changed));
  }
  return { settings, save };
}
