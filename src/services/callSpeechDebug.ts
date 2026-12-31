import { useSettingsStore } from '../stores/useSettingsStore';
import { redactAiDiagnosticText } from './aiDiagnosticText';

// Keep provider payloads out of synced messages, logs and AI context.
const requests = new Map<string, string[]>();
export function newSpeechTrace() {
  return useSettingsStore.getState().developerMode ? crypto.randomUUID() : undefined;
}
export function captureSpeechText(key: string | undefined, text: unknown) {
  if (!key || typeof text !== 'string' || !text || !useSettingsStore.getState().developerMode) return;
  const values = requests.get(key) ?? [];
  values.push(redactAiDiagnosticText(text));
  requests.set(key, values.slice(-6));
  if (requests.size > 100) requests.delete(requests.keys().next().value!);
}
export function readSpeechTrace(key?: string) {
  return key && useSettingsStore.getState().developerMode ? requests.get(key)?.join('\n') : undefined;
}
