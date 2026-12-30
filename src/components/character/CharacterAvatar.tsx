import { Avatar, type AvatarProps } from '@mui/material';
import { useState } from 'react';
import { resolveCharacterAvatar, type AvatarCharacter } from '../../utils/avatar';

type Props = Pick<AvatarProps, 'sx' | 'style' | 'className' | 'onClick' | 'onMouseEnter' | 'onMouseLeave' | 'alt'> & {
  character: AvatarCharacter | null | undefined;
};

// A failed display image must never replace the character's saved avatar.
export default function CharacterAvatar({ character, alt = character?.name, ...props }: Props) {
  const [failed, setFailed] = useState<string[]>([]);
  const { src, text } = resolveCharacterAvatar(character, failed, alt);
  return (
    <Avatar {...props}>
      {src ? <img key={src} src={src} alt={alt ?? ''} loading="lazy" decoding="async"
        style={{ width: '100%', height: '100%', objectFit: 'cover' }}
        onError={() => setFailed(previous => [...previous, src])} /> : text}
    </Avatar>
  );
}
