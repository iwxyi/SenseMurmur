const NETWORK_ERROR_PATTERNS = [
  'failed to fetch',
  'networkerror',
  'network error',
  'load failed',
  'fetch failed',
  'err_connection_refused',
  'err_network',
];

export function isNetworkError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error || '');
  const normalized = message.toLowerCase();
  return NETWORK_ERROR_PATTERNS.some((pattern) => normalized.includes(pattern));
}

// Only translate raw transport errors. A service message may mention a network
// error while also providing a more specific reason.
export function isFetchFailure(error: unknown) {
  const text = error instanceof Error ? error.message : String(error ?? '');
  const normalized = text.trim().toLowerCase();
  return NETWORK_ERROR_PATTERNS.includes(normalized)
    || normalized.startsWith('networkerror when attempting to fetch resource')
    || normalized.startsWith('failed to fetch ');
}
