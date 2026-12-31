function normalizeBackendOrigin(value: string | undefined) {
  return (value || '').trim().replace(/\/+$/, '');
}

const BACKEND_ORIGIN = normalizeBackendOrigin(
  import.meta.env.VITE_BACKEND_ORIGIN || import.meta.env.VITE_API_BASE_URL,
);

export function getBackendOrigin() {
  return BACKEND_ORIGIN;
}

export function backendUrl(path: string) {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return BACKEND_ORIGIN ? `${BACKEND_ORIGIN}${normalizedPath}` : normalizedPath;
}

export function characterImageContentUrl(url: string) {
  const src = url.startsWith('/') || url.startsWith('uploads/') ? backendUrl(url) : url;
  const root = backendUrl('/uploads/');
  const localRoot = globalThis.location && new URL(root, globalThis.location.href).href;
  const prefix = src.startsWith(root) ? root : localRoot && src.startsWith(localRoot) ? localRoot : null;
  if (!prefix || !/^(avatars|visual-identity)\//.test(src.slice(prefix.length))) return src;
  const [path, query] = src.split('#')[0].split('?');
  const params = new URLSearchParams(query);
  params.set('content', '1');
  return path + '?' + params;
}
