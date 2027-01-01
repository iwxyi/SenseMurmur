export type MasterDetailSection = 'chats' | 'characters';

export function getMasterDetailSection(pathname: string): MasterDetailSection | null {
  if (pathname === '/chats' || pathname === '/direct/create' || /^\/chats\/(create|[^/]+|[^/]+\/edit)$/.test(pathname)) return 'chats';
  if (pathname === '/characters' || /^\/characters\/(create|[^/]+\/edit)$/.test(pathname)) return 'characters';
  return null;
}

export function detailListPath(path: string) {
  if (/^\/chats\/[^/]+$/.test(path) && path !== '/chats/create') return '/chats';
  if (/^\/characters\/[^/]+\/edit$/.test(path)) return '/characters';
}

export function routeMotionKind(from: string, to: string, split: boolean) {
  if (from === to || to === '/intro') return null;
  const previousList = detailListPath(from);
  if (previousList === to) return 'return';
  const list = detailListPath(to);
  if (list && (from === list || (split && previousList === list))) return 'open';
  // Creation forms and direct links into a detail keep their own entrance.
  const section = getMasterDetailSection(to);
  return section && to !== `/${section}` ? null : 'page';
}
