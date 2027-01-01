// Never put transient audio data into a message, the sync outbox or the developer log.
const previews = new Map<string, string>();
const listeners = new Set<() => void>();

export function subscribeSpeechPreview(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function speechPreview(job?: string) {
  return job ? previews.get(job) : undefined;
}

export function setSpeechPreview(job: string, data?: string) {
  if (data) previews.set(job, data);
  else if (!previews.delete(job)) return;
  listeners.forEach(listener => listener());
}
