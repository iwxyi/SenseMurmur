import { storageKey } from '../constants/brand';
import { AUTH_SNAPSHOT_KEY, readAuthSnapshot } from './authSnapshot';

const AUTH_KEYS = new Set([AUTH_SNAPSHOT_KEY, ...['user', 'auth-mode', 'token', 'workspace-generation'].map(storageKey)]);

interface WorkspaceIdentity {
  generation: string | null;
  userId: string | null;
  mode: string | null;
  hasToken: boolean;
  dataUserId: string;
}

let identity: WorkspaceIdentity | null = null;
let controller = new AbortController();
let retired = false;
let navigateToLogin: ((path?: string) => void) | null = null;
const shutdownListeners = new Set<() => void>();
const responseSignals = new WeakMap<Response, AbortSignal>();

export function getResponseWorkspaceSignal(response: Response) {
  return responseSignals.get(response) ?? getWorkspaceSignal();
}

function readIdentity(): WorkspaceIdentity {
  const session = readAuthSnapshot();
  const userId = session.user?.id || null;
  const mode = session.mode;
  const hasToken = Boolean(session.token);
  return {
    generation: session.generation, userId, mode, hasToken,
    dataUserId: userId || ((hasToken || mode === 'cloud') && typeof localStorage !== 'undefined'
      ? localStorage.getItem(storageKey('last-cloud-user-id')) : null) || 'guest',
  };
}

export function onWorkspaceShutdown(listener: () => void) {
  shutdownListeners.add(listener);
  return () => { shutdownListeners.delete(listener); };
}

export function stopWorkspace() {
  if (retired) return;
  retired = true;
  controller.abort(new DOMException('账号已退出或切换', 'AbortError'));
  for (const listener of shutdownListeners) {
    try {
      listener();
    } catch (error) {
      console.error('[workspace] shutdown failed', { error });
    }
  }
}

export function isWorkspaceActive() {
  if (!identity) return !retired;
  if (retired) return false;
  const current = readIdentity();
  if (current.generation !== identity.generation || current.userId !== identity.userId
    || current.mode !== identity.mode || current.hasToken !== identity.hasToken) {
    stopWorkspace();
    navigateToLogin?.();
    return false;
  }
  return true;
}

export function getWorkspaceSignal() {
  isWorkspaceActive();
  return controller.signal;
}

export function assertWorkspaceActive(signal = getWorkspaceSignal()) {
  isWorkspaceActive();
  signal.throwIfAborted();
}

export function getWorkspaceDataUserId() {
  if (!identity) return undefined;
  isWorkspaceActive();
  return identity.dataUserId;
}

/** Called only by this tab's successful login, after all credentials are stored. */
export function adoptWorkspaceSession() {
  stopWorkspace();
  controller = new AbortController();
  retired = false;
  if (identity) identity = readIdentity();
}

export function reloadWorkspaceAtLogin(path = '/login') {
  if (navigateToLogin) navigateToLogin(path);
  else if (typeof window !== 'undefined') window.location.reload();
}

export function initializeWorkspaceLifecycle(onAccountChange: (path?: string) => void) {
  identity = readIdentity();
  retired = false;
  controller = new AbortController();
  navigateToLogin = onAccountChange;
  const check = () => { isWorkspaceActive(); };
  const onStorage = (event: StorageEvent) => {
    if (event.storageArea && event.storageArea !== localStorage) return;
    if (event.key === null || AUTH_KEYS.has(event.key)) check();
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener('focus', check);
  window.addEventListener('pageshow', check);
  document.addEventListener('visibilitychange', check);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener('focus', check);
    window.removeEventListener('pageshow', check);
    document.removeEventListener('visibilitychange', check);
    identity = null;
    navigateToLogin = null;
    retired = false;
    controller = new AbortController();
  };
}

export type WorkspaceRequestInit = RequestInit & { onUploadProgress?: (percent: number) => void };

// Fetch has no upload progress event. Only opt in for non-streaming video JSON requests.
function uploadJson(url: string, init: WorkspaceRequestInit, signal: AbortSignal, progress: (percent: number) => void) {
  return new Promise<Response>((resolve, reject) => {
    signal.throwIfAborted();
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    new Headers(init.headers).forEach((value, name) => xhr.setRequestHeader(name, value));
    const abort = () => xhr.abort();
    xhr.upload.onprogress = event => {
      if (event.lengthComputable && event.total) progress(Math.min(99, Math.floor(event.loaded * 100 / event.total)));
    };
    xhr.upload.onload = () => progress(100);
    xhr.onload = () => {
      if (!xhr.status) return reject(new TypeError('视频上传失败'));
      const headers = new Headers();
      for (const line of xhr.getAllResponseHeaders().split(/\r?\n/)) {
        const split = line.indexOf(':');
        if (split > 0) headers.append(line.slice(0, split), line.slice(split + 1).trim());
      }
      resolve(new Response([204, 205, 304].includes(xhr.status) ? null : xhr.responseText, { status: xhr.status, headers }));
    };
    xhr.onerror = () => reject(new TypeError('视频上传失败'));
    xhr.onabort = () => reject(signal.reason ?? new DOMException('已取消', 'AbortError'));
    xhr.onloadend = () => signal.removeEventListener('abort', abort);
    signal.addEventListener('abort', abort, { once: true });
    progress(0);
    xhr.send(String(init.body));
  });
}

/** One abort signal covers backend requests, third-party AI and response streams. */
export async function workspaceFetch(input: RequestInfo | URL, init: WorkspaceRequestInit = {}) {
  const signal = getWorkspaceSignal();
  assertWorkspaceActive(signal);
  const callerSignal = init.signal || (input instanceof Request ? input.signal : null);
  const requestSignal = callerSignal ? AbortSignal.any([signal, callerSignal]) : signal;
  const response = init.onUploadProgress && typeof input === 'string' && init.method === 'POST' && typeof init.body === 'string'
    && typeof XMLHttpRequest !== 'undefined'
    ? await uploadJson(input, init, requestSignal, init.onUploadProgress)
    : await globalThis.fetch(input, { ...init, signal: requestSignal });
  assertWorkspaceActive(signal);
  responseSignals.set(response, signal);
  return response;
}
