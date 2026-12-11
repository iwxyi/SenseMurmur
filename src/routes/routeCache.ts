import { matchPath, type Location, type NavigationType } from 'react-router-dom';

export const AI_MODELS_REDIRECT_PATH = '/ai-models';

function isRedirect(location: Location) {
  return matchPath(AI_MODELS_REDIRECT_PATH, location.pathname) !== null;
}

export interface CachedRoute {
  id: string;
  location: Location;
  navigationType: NavigationType;
}

export interface RouteCacheState {
  accountScope: string;
  location: Location;
  activeId: string;
  entries: CachedRoute[];
}

function chatCallSearch(location: Pick<Location, 'pathname' | 'search'>) {
  if (!matchPath('/chats/:id', location.pathname)) return location.search;
  const params = new URLSearchParams(location.search);
  if (params.get('call') !== '1') return location.search;
  params.delete('call');
  const search = params.toString();
  return search ? `?${search}` : '';
}

function routeUrl(location: Pick<Location, 'pathname' | 'search' | 'hash'>) {
  const params = new URLSearchParams(chatCallSearch(location));
  params.delete('restoreDraft');
  if (location.pathname === '/chats') params.delete('tab');
  const search = params.toString();
  return `${location.pathname}${search ? `?${search}` : ''}${location.hash}`;
}

export function getRouteScrollKey(location: Pick<Location, 'pathname' | 'search'>) {
  return routeUrl({ ...location, hash: '' });
}

export function createRouteCache(location: Location, navigationType: NavigationType, accountScope: string): RouteCacheState {
  return { accountScope, location, activeId: location.key, entries: [{ id: location.key, location, navigationType }] };
}

export function advanceRouteCache(
  current: RouteCacheState,
  location: Location,
  navigationType: NavigationType,
  accountScope: string,
): RouteCacheState {
  if (current.accountScope !== accountScope) return createRouteCache(location, navigationType, accountScope);
  if (current.location === location) return current;

  const retained = isRedirect(current.location) ? current.entries.slice(0, -1) : current.entries.map((entry) => {
    if (entry.id !== current.activeId) return entry;
    const search = chatCallSearch(entry.location);
    return search === entry.location.search ? entry : { ...entry, location: { ...entry.location, search } };
  });
  if (isRedirect(location)) {
    return { accountScope, location, activeId: location.key, entries: [...retained, { id: location.key, location, navigationType }] };
  }

  const targetUrl = routeUrl(location);
  const existing = retained.find((entry) => entry.location.key === location.key)
    ?? retained.find((entry) => routeUrl(entry.location) === targetUrl)
    ?? (navigationType === 'REPLACE'
      ? retained.find((entry) => entry.id === current.activeId && entry.location.pathname === location.pathname)
      : undefined);
  const nextEntry: CachedRoute = existing
    ? { ...existing, location, navigationType }
    : { id: location.key, location, navigationType };
  const entries = [...retained.filter((entry) => entry.id !== nextEntry.id), nextEntry].slice(-16);
  return { accountScope, location, activeId: nextEntry.id, entries };
}
