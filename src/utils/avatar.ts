import { getCharacterAvatar } from '../types/character';

export function isImageAvatar(value?: string | null) {
  if (!value) return false;
  return value.startsWith('data:image/')
    || value.startsWith('blob:')
    || value.startsWith('http://')
    || value.startsWith('https://')
    || value.startsWith('/uploads/')
    || value.startsWith('uploads/');
}

export type AvatarCharacter = NonNullable<Parameters<typeof getCharacterAvatar>[0]> & { name?: string };

export function resolveCharacterAvatar(character: AvatarCharacter | null | undefined, failed: readonly string[] = [], fallbackName?: string) {
  const initial = Array.from(character?.name?.trim() || fallbackName?.trim() || '?')[0];
  const preferred = getCharacterAvatar(character).trim();
  const custom = character?.avatar?.trim();
  for (const value of [preferred, custom]) {
    if (!value || failed.includes(value)) continue;
    if (isImageAvatar(value)) return { src: value, text: initial };
    if (value === custom) return { src: undefined, text: value };
  }
  return { src: undefined, text: initial };
}
