import type { StateStorage } from 'zustand/middleware';
import { scopedStorageKey, storageKey } from '../constants/brand';
import { getLocalDataUserId } from '../services/authStorageScope';
import { isWorkspaceActive } from '../services/workspaceLifecycle';
import { createScopedStorage } from './storePersistenceScope';
import { DEFAULT_CHAT_APPEARANCE_SETTINGS, isShortSendAnimation, type ChatAppearanceSettings, type SendAnimationStyle } from '../types/settings';

export const SETTINGS_STORAGE_NAME = scopedStorageKey('settings');
export const getSettingsStorageKey = () => scopedStorageKey(`settings-${getLocalDataUserId()}`);

const sendAnimationKey = () => scopedStorageKey(`chat-send-animation-${getLocalDataUserId()}`);
const sendAnimationEvent = 'pneumata-chat-send-animation-changed';
type SendAnimationPreference = Required<Pick<ChatAppearanceSettings, 'sendAnimation' | 'sendAnimationUpdatedAt'>>;

function isSendAnimation(value: unknown): value is SendAnimationStyle {
  return value === 'lift' || value === 'jelly' || value === 'off' || isShortSendAnimation(value);
}

export function readSendAnimationPreference(): SendAnimationPreference | undefined {
  if (typeof localStorage === 'undefined' || !isWorkspaceActive()) return;
  const raw = localStorage.getItem(sendAnimationKey());
  if (!raw) return;
  const [sendAnimation, timestamp] = raw.split(':');
  const sendAnimationUpdatedAt = Number(timestamp);
  if (isSendAnimation(sendAnimation) && Number.isSafeInteger(sendAnimationUpdatedAt) && sendAnimationUpdatedAt > 0) {
    return { sendAnimation, sendAnimationUpdatedAt };
  }
}

export function saveSendAnimationPreference(sendAnimation: SendAnimationStyle, updatedAt = Date.now()): SendAnimationPreference {
  const sendAnimationUpdatedAt = Math.max(updatedAt, (readSendAnimationPreference()?.sendAnimationUpdatedAt ?? 0) + 1);
  if (typeof localStorage !== 'undefined' && isWorkspaceActive()) {
    localStorage.setItem(sendAnimationKey(), `${sendAnimation}:${sendAnimationUpdatedAt}`);
    if (typeof window !== 'undefined') window.dispatchEvent?.(new Event(sendAnimationEvent));
  }
  return { sendAnimation, sendAnimationUpdatedAt };
}

export function subscribeSendAnimationPreference(notify: () => void) {
  if (typeof window === 'undefined') return () => undefined;
  const onStorage = (event: StorageEvent) => {
    if (event.key === sendAnimationKey() || event.key === null) notify();
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener(sendAnimationEvent, notify);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener(sendAnimationEvent, notify);
  };
}

export function reconcileSendAnimation(appearance?: ChatAppearanceSettings): ChatAppearanceSettings | undefined {
  const local = readSendAnimationPreference();
  const remoteTime = appearance?.sendAnimationUpdatedAt;
  if (appearance && isSendAnimation(appearance.sendAnimation) && typeof remoteTime === 'number'
    && Number.isSafeInteger(remoteTime) && remoteTime > (local?.sendAnimationUpdatedAt ?? 0)) {
    return { ...appearance, ...saveSendAnimationPreference(appearance.sendAnimation, remoteTime) };
  }
  return local ? { ...(appearance ?? DEFAULT_CHAT_APPEARANCE_SETTINGS), ...local } : appearance;
}

export function createSettingsStorage(): StateStorage {
  const ownerKey = storageKey('settings-legacy-owner');
  // Bind the old device-wide snapshot once, before any account switch.
  if (typeof localStorage !== 'undefined' && isWorkspaceActive() && !localStorage.getItem(ownerKey)) {
    const owner = getLocalDataUserId() === 'guest'
      ? localStorage.getItem(storageKey('last-cloud-user-id')) || 'guest'
      : getLocalDataUserId();
    localStorage.setItem(ownerKey, owner);
  }
  const storage = createScopedStorage({ getScopedKey: getSettingsStorageKey, storageName: SETTINGS_STORAGE_NAME });
  return {
    ...storage,
    getItem: (name) => {
      if (name === SETTINGS_STORAGE_NAME && typeof localStorage !== 'undefined' && isWorkspaceActive()
        && localStorage.getItem(ownerKey) === getLocalDataUserId()
        && localStorage.getItem(getSettingsStorageKey()) === null) {
        const legacy = localStorage.getItem(SETTINGS_STORAGE_NAME);
        if (legacy !== null) storage.setItem(name, legacy);
      }
      return storage.getItem(name);
    },
  };
}
