import { describe, expect, it } from 'vitest';
import { detailListPath, getMasterDetailSection, routeMotionKind } from './masterDetailRoutes';

describe('master/detail route ownership', () => {
  it.each(['/chats', '/chats/room-a', '/chats/room-b/edit', '/chats/create', '/direct/create'])('keeps %s in the shared chat shell', (path) => {
    expect(getMasterDetailSection(path)).toBe('chats');
  });

  it.each(['/characters', '/characters/role-a/edit', '/characters/role-b/edit', '/characters/create'])('keeps %s in the shared character shell', (path) => {
    expect(getMasterDetailSection(path)).toBe('characters');
  });

  it.each(['/characters/batch-generate', '/characters/role-a', '/chats/room-a/unknown', '/calendar'])('does not capture the standalone route %s', (path) => {
    expect(getMasterDetailSection(path)).toBeNull();
  });
});

describe('detail motion routes', () => {
  it('pairs a conversation or character editor with its own list', () => {
    expect(detailListPath('/chats/room-a')).toBe('/chats');
    expect(detailListPath('/characters/role-a/edit')).toBe('/characters');
  });

  it.each(['/chats/create', '/chats/room-a/edit', '/characters/create', '/characters/batch-generate', '/chats', '/characters'])('skips %s', (path) => {
    expect(detailListPath(path)).toBeUndefined();
  });
});

describe('route motion selection', () => {
  it.each(['/files', '/letters', '/calendar', '/moments', '/market', '/settings', '/account', '/chats', '/characters'])('fades in %s only on a path change', (path) => {
    expect(routeMotionKind('/', path, false)).toBe('page');
    expect(routeMotionKind(path, path, false)).toBeNull();
  });

  it('preserves detail and return motion, including switching split panes', () => {
    expect(routeMotionKind('/chats', '/chats/a', false)).toBe('open');
    expect(routeMotionKind('/chats/a', '/chats/b', true)).toBe('open');
    expect(routeMotionKind('/characters/a/edit', '/characters', false)).toBe('return');
    expect(routeMotionKind('/chats/a', '/chats', true)).toBe('return');
  });

  it.each(['/intro', '/characters/create', '/chats/create', '/direct/create', '/chats/a/edit'])('does not double animate %s', (path) => {
    expect(routeMotionKind('/', path, false)).toBeNull();
  });
});
