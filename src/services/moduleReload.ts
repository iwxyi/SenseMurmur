const reloadParam = '__app_reload';
const lastRetryKey = 'pneumata:module-retry';

export function isModuleVersionMismatch(message: string) {
  return /the requested module ['"][^'"]+['"] does not provide an export named ['"][^'"]+['"]|importing binding name ['"][^'"]+['"] is not found/i.test(message);
}

export function isModuleLoadError(error: Error) {
  if (isModuleVersionMismatch(error?.message)) return true;
  return /failed to fetch dynamically imported module|importing a module script failed|error loading dynamically imported module|unable to preload css/i.test(error?.message);
}

export function clearReloadParam() {
  const url = new URL(window.location.href);
  if (!url.searchParams.has(reloadParam)) return;
  url.searchParams.delete(reloadParam);
  window.history.replaceState(window.history.state, '', url);
}

export function reloadLatest() {
  if (!/^https?:$/.test(window.location.protocol)) {
    window.location.reload();
    return;
  }
  const url = new URL(window.location.href);
  url.searchParams.set(reloadParam, String(Date.now()));
  window.location.replace(url.href);
}

export function tryModuleReload() {
  if (!import.meta.env.PROD || !navigator.onLine || !/^https?:$/.test(window.location.protocol)) return false;
  // A broken release must not create a reload loop, even if the failing chunk changes.
  try {
    const lastRetry = sessionStorage.getItem(lastRetryKey);
    if (lastRetry && Date.now() - Number(lastRetry) < 60_000) return false;
    sessionStorage.setItem(lastRetryKey, String(Date.now()));
  } catch (error) {
    console.warn('无法记录页面重试状态，已停止自动刷新', error);
    return false;
  }
  reloadLatest();
  return true;
}
