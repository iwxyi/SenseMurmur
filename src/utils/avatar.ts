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

type CharacterAvatar = Parameters<typeof getCharacterAvatar>[0];

export function characterAvatarSrc(character: CharacterAvatar) {
  const value = getCharacterAvatar(character);
  return isImageAvatar(value) ? value : undefined;
}

export function characterAvatarProps(character: CharacterAvatar, fallback?: string) {
  const value = getCharacterAvatar(character);
  return isImageAvatar(value) ? { src: value } : { children: value || fallback };
}
