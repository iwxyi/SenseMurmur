// A rejection applies to this transport only. Re-probe after a provider upgrade.
const unavailable = new Map<string, number>();

export function preferComplete(key: string) {
  return (unavailable.get(key) ?? 0) > Date.now();
}

export function rememberComplete(key: string) {
  if (unavailable.size >= 128) unavailable.delete(unavailable.keys().next().value!);
  unavailable.set(key, Date.now() + 10 * 60_000);
}

export function isCompleteJson(response: Response) {
  return response.ok && /^application\/json\b/i.test(response.headers.get('content-type') || '');
}

export async function rejectsStreaming(response: Response) {
  if (![400, 422, 501].includes(response.status)) return false;
  const raw = await response.clone().text();
  let message = raw;
  if (raw.trimStart().startsWith('{')) {
    let body;
    try { body = JSON.parse(raw); } catch { return false; }
    const error = body.detail?.upstreamMessage ? body.detail : body.error && typeof body.error === 'object' ? body.error : body;
    if (['stream_not_supported', 'streaming_not_supported', 'unsupported_streaming', 'unsupported_stream'].includes(error.upstreamCode ?? error.code)) return true;
    if (error.param === 'stream' && error.code === 'unsupported_parameter') return true;
    message = error.upstreamMessage ?? error.message ?? error.error;
  }
  return typeof message === 'string' && /(?:does not support|doesn't support|unsupported|not support)\s+['"]?stream(?:ing|Pcm)?\b|\bstream(?:ing|Pcm)?\b['"]?(?: mode)? (?:is )?(?:not supported|unsupported)|不支持流式|流式(?:输出|响应|调用)?不支持/i.test(message);
}
