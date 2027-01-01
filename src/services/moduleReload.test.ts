import { afterEach, expect, it, vi } from 'vitest';
import { clearReloadParam, isModuleLoadError, isModuleVersionMismatch, tryModuleReload } from './moduleReload';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('recognizes module fetch failures without retrying unrelated render errors', () => {
  expect(isModuleLoadError(new TypeError('Failed to fetch dynamically imported module: /assets/page.js'))).toBe(true);
  expect(isModuleLoadError(new TypeError('Importing a module script failed.'))).toBe(true);
  expect(isModuleLoadError(new Error('Failed to fetch'))).toBe(false);
});

it('bypasses stale HTML once and keeps the call route and history state', () => {
  vi.stubEnv('PROD', true);
  vi.stubGlobal('navigator', { onLine: true });
  const storage = new Map<string, string>();
  vi.stubGlobal('sessionStorage', { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage) });
  const href = 'https://example.org/chats/test?call=1#here';
  const location = { href, protocol: 'https:', replace: vi.fn() };
  const history = { state: { idx: 2 }, replaceState: vi.fn() };
  vi.stubGlobal('window', { location, history });
  expect(tryModuleReload()).toBe(true);
  location.href = location.replace.mock.calls[0][0];
  expect(new URL(location.href).searchParams.has('__app_reload')).toBe(true);
  clearReloadParam();
  expect(history.replaceState).toHaveBeenCalledWith(history.state, '', new URL(href));
  expect(tryModuleReload()).toBe(false);
  expect(location.replace).toHaveBeenCalledTimes(1);
});

it('does not reload while offline', () => {
  vi.stubEnv('PROD', true);
  vi.stubGlobal('navigator', { onLine: false });
  expect(tryModuleReload()).toBe(false);
});

it('recognizes an incompatible lazy import separately from a network failure', () => {
  const error = new SyntaxError("The requested module '/src/services/callTiming.ts' does not provide an export named 'resourceTiming'");
  expect(isModuleVersionMismatch(error.message)).toBe(true);
  expect(isModuleLoadError(error)).toBe(true);
  expect(isModuleVersionMismatch("Importing binding name 'resourceTiming' is not found.")).toBe(true);
  expect(isModuleVersionMismatch('Failed to fetch')).toBe(false);
  expect(isModuleVersionMismatch('Unexpected token')).toBe(false);
});
