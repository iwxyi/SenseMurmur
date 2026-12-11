import { describe, expect, it } from 'vitest';
import type { Location, NavigationType } from 'react-router-dom';
import { advanceRouteCache, createRouteCache, getRouteScrollKey } from './routeCache';

function location(path: string, key: string): Location {
  const url = new URL(path, 'https://example.test');
  return { pathname: url.pathname, search: url.search, hash: url.hash, state: null, key };
}

function visit(paths: Array<[string, string, NavigationType]>) {
  const [first, ...rest] = paths;
  return rest.reduce(
    (cache, [path, key, action]) => advanceRouteCache(cache, location(path, key), action, 'guest'),
    createRouteCache(location(first[0], first[1]), first[2], 'guest'),
  );
}

describe('route cache', () => {
  it('opens and closes a call in the existing chat page', () => {
    const cache = visit([
      ['/chats/chat-a?fromTab=1', 'chat', 'POP'],
      ['/chats/chat-a?fromTab=1&call=1', 'call', 'PUSH'],
    ]);
    expect(cache.activeId).toBe('chat');
    expect(cache.entries).toHaveLength(1);
    expect(cache.entries[0].location.search).toContain('call=1');
    expect(getRouteScrollKey(cache.location)).toBe('/chats/chat-a?fromTab=1');

    const returned = advanceRouteCache(cache, location('/chats/chat-a?fromTab=1', 'chat'), 'POP', 'guest');
    expect(returned.activeId).toBe('chat');
    expect(returned.entries).toHaveLength(1);
    expect(returned.entries[0].location.search).toBe('?fromTab=1');
  });

  it('removes the call overlay from the cached chat when leaving for a different page', () => {
    const cache = visit([
      ['/characters', 'characters', 'POP'],
      ['/chats/chat-a?fromTab=1&call=1', 'call', 'PUSH'],
      ['/characters', 'characters', 'POP'],
    ]);
    const cachedChat = cache.entries.find(({ id }) => id === 'call');
    expect(cachedChat?.location.search).toBe('?fromTab=1');
    const forward = advanceRouteCache(cache, location('/chats/chat-a?fromTab=1&call=1', 'call'), 'POP', 'guest');
    expect(forward.activeId).toBe('call');
    expect(forward.entries.at(-1)?.location.search).toContain('call=1');
  });

  it('reuses the chat list and its scroll position from both navigation paths', () => {
    const cache = visit([
      ['/chats?tab=1', 'chat-list', 'POP'],
      ['/settings', 'settings', 'PUSH'],
      ['/chats', 'bottom-navigation', 'PUSH'],
      ['/chats?tab=2', 'list-filter', 'REPLACE'],
      ['/characters', 'characters', 'PUSH'],
      ['/chats', 'bottom-navigation-again', 'PUSH'],
    ]);
    expect(cache.activeId).toBe('chat-list');
    expect(cache.entries).toHaveLength(3);
    expect(getRouteScrollKey(location('/chats?tab=2', 'list-filter'))).toBe(getRouteScrollKey(cache.location));
    expect(getRouteScrollKey(location('/settings', 'settings'))).not.toBe(getRouteScrollKey(cache.location));
  });

  it('reuses a list after detail returns through a push navigation', () => {
    const cache = visit([
      ['/chats?tab=1', 'list', 'POP'],
      ['/chats/chat-a?fromTab=1', 'detail', 'PUSH'],
      ['/chats?tab=1', 'return', 'PUSH'],
    ]);
    expect(cache.activeId).toBe('list');
    expect(cache.entries).toHaveLength(2);
  });

  it('preserves the original page through same-path query replacement and editor return', () => {
    const cache = visit([
      ['/chats', 'list', 'POP'],
      ['/chats?tab=1', 'tab', 'REPLACE'],
      ['/characters/char-a/edit?returnTo=%2Fchats%3Ftab%3D1', 'editor', 'PUSH'],
      ['/chats?tab=1&restoreDraft=1', 'return', 'REPLACE'],
    ]);
    expect(cache.activeId).toBe('list');
    expect(cache.entries).toHaveLength(2);
  });

  it('keeps consecutive page instances and clears them on account switch', () => {
    const cache = visit([
      ['/chats', 'list', 'POP'],
      ['/chats/chat-a', 'chat', 'PUSH'],
      ['/characters/char-a/edit', 'editor', 'PUSH'],
      ['/chats/chat-a', 'return', 'PUSH'],
    ]);
    expect(cache.activeId).toBe('chat');
    expect(cache.entries).toHaveLength(3);
    const switched = advanceRouteCache(cache, location('/chats', 'new-account'), 'PUSH', 'cloud:new-user');
    expect(switched.entries).toHaveLength(1);
    expect(switched.activeId).toBe('new-account');
  });

  it('evicts the least recently visited page, keeping the identity of a revisited page', () => {
    const cache = visit([
      ['/chats', 'list', 'POP'],
      ...Array.from({ length: 15 }, (_, index): [string, string, NavigationType] => [`/chats/${index}`, `chat-${index}`, 'PUSH']),
      ['/chats', 'return', 'PUSH'],
      ['/settings', 'settings', 'PUSH'],
    ]);
    expect(cache.entries).toHaveLength(16);
    expect(cache.entries.some(({ id }) => id === 'list')).toBe(true);
    expect(cache.entries.some(({ id }) => id === 'chat-0')).toBe(false);
  });

  it('renders the legacy model redirect without evicting the oldest page or retaining the redirect', () => {
    const before = visit([
      ['/chats?tab=1', 'list', 'POP'],
      ...Array.from({ length: 14 }, (_, index): [string, string, NavigationType] => [`/chats/${index}`, `chat-${index}`, 'PUSH']),
      ['/settings?tab=models', 'settings', 'PUSH'],
    ]);
    const redirect = advanceRouteCache(before, location('/AI-MODELS/', 'redirect'), 'PUSH', 'guest');
    expect(redirect.activeId).toBe('redirect');
    expect(redirect.entries.at(-1)?.id).toBe('redirect');

    const settings = advanceRouteCache(redirect, location('/settings?tab=models', 'replacement'), 'REPLACE', 'guest');
    expect(settings.activeId).toBe('settings');
    expect(settings.entries.map(({ id }) => id)).toEqual(before.entries.map(({ id }) => id));
    const back = advanceRouteCache(settings, location('/chats?tab=1', 'list'), 'POP', 'guest');
    expect(back.activeId).toBe('list');
  });
});
