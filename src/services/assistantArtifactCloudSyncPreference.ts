import { readAuthSnapshot } from './authSnapshot';
import { storageKey } from '../constants/brand';

const ASSISTANT_ARTIFACT_CLOUD_SYNC_ENABLED_KEY = storageKey('assistant-artifact-cloud-sync-enabled');

function accountKey() {
  const session = readAuthSnapshot();
  const owner = session.mode === 'cloud' && session.user?.id;
  const key = ASSISTANT_ARTIFACT_CLOUD_SYNC_ENABLED_KEY + ':' + (owner || 'local');
  const legacy = localStorage.getItem(ASSISTANT_ARTIFACT_CLOUD_SYNC_ENABLED_KEY);
  if (owner && legacy !== null) {
    if (localStorage.getItem(key) === null) localStorage.setItem(key, legacy);
    localStorage.removeItem(ASSISTANT_ARTIFACT_CLOUD_SYNC_ENABLED_KEY);
  }
  return key;
}

export function isAssistantArtifactCloudSyncEnabled() {
  if (typeof localStorage === 'undefined') return false;
  return localStorage.getItem(accountKey()) === '1';
}

export function setAssistantArtifactCloudSyncEnabled(enabled: boolean) {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(accountKey(), enabled ? '1' : '0');
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('pneumata-assistant-artifact-cloud-sync-preference-changed', { detail: { enabled } }));
  }
}
