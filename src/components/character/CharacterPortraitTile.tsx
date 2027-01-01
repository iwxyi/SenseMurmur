import { useState } from 'react';
import { Box, ButtonBase, Typography, type ButtonBaseProps } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { formatExpertiseList } from '../../utils/expertise';
import VisualPlaceholder from './VisualPlaceholder';
import { getPrimaryVisualReferenceImage, type AICharacter } from '../../types/character';
import { isImageAvatar } from '../../utils/avatar';
import { resolveSafeAvatarSrc } from '../../utils/avatarFallback';

function Portrait({ character }: { character: AICharacter }) {
  const [failed, setFailed] = useState<string[]>([]);
  const portrait = getPrimaryVisualReferenceImage(character)?.url;
  const avatar = character.avatar;
  const src = [portrait, avatar].find((url): url is string =>
    !!url && isImageAvatar(url) && !!resolveSafeAvatarSrc(url) && !failed.includes(url));
  if (src) return <Box component="img" src={src} data-route-hero={src === portrait ? 'portrait' : 'avatar'} data-profile-part={src === portrait ? "portrait" : "avatar"} alt="" loading="lazy" decoding="async"
    onError={() => setFailed(previous => [...previous, src])}
    sx={{ position: 'absolute', inset: 0, display: 'block', width: '100%', height: '100%', objectFit: 'cover', objectPosition: src === portrait ? 'center top' : 'center' }} />;
  if (avatar && !isImageAvatar(avatar)) return <Typography data-profile-part="avatar" sx={{ fontSize: 'clamp(26px, 5vw, 52px)' }}>{avatar}</Typography>;
  return <VisualPlaceholder name={character.name} />;
}

type PortraitTileProps = Pick<ButtonBaseProps, 'onClick' | 'onPointerDown' | 'onPointerUp' | 'onPointerLeave' | 'onPointerCancel' | 'onContextMenu' | 'disabled' | 'children' | 'aria-label'> & {
  character?: AICharacter;
  rail?: boolean;
  zoomOnHover?: boolean;
};

export default function CharacterPortraitTile({ character, rail, zoomOnHover = true, children, ...events }: PortraitTileProps) {
  const { i18n } = useTranslation();
  const introPart = character?.background?.trim() ? 'background' : character?.speakingStyle?.trim() ? 'speakingStyle' : 'expertise';
  const intro = character && !rail && !children && (introPart !== 'expertise' ? character[introPart]?.trim() : formatExpertiseList(character.expertise ?? [], i18n.language).slice(0, 3).join(' · '));
  const tile = {
    position: 'relative', display: 'grid', placeItems: 'center', minWidth: 0,
    width: '100%', aspectRatio: '3 / 4', overflow: 'hidden', borderRadius: '16px',
    bgcolor: 'action.hover', color: 'common.white', textAlign: 'left', maxHeight: rail ? undefined : 312,
    '& > *': { minWidth: 0, minHeight: 0 },
    '&.Mui-focusVisible': { outline: '3px solid', outlineColor: 'primary.main', outlineOffset: -3 },
    '@media (hover: hover) and (prefers-reduced-motion: no-preference)': zoomOnHover ? {
      '& > img': { transition: 'transform 250ms ease' },
      '&:hover > img': { transform: 'scale(1.035)' },
    } : {},
  } as const;

  return (
    <ButtonBase disableRipple data-profile-card="" title={children ? undefined : character?.name} sx={tile} {...events}>
      {character ? <Portrait character={character} /> : <VisualPlaceholder name="全部角色" />}
      {children ?? (character && (
        <Box data-profile-caption="" sx={{ position: 'absolute', inset: 'auto 0 0', px: { xs: 1.5, sm: 1.75 }, pb: 1.5, pt: 4,
          background: 'linear-gradient(transparent, rgba(7, 10, 19, 0.58) 52%, rgba(7, 10, 19, 0.84))' }}>
          <Typography data-profile-part="name" noWrap sx={{ fontWeight: 700, fontSize: '1rem', lineHeight: 1.4 }}>{character.name}</Typography>
          {intro && <Typography data-profile-part={introPart} variant="caption" noWrap
            sx={{ display: 'block', mt: 0.375, lineHeight: 1.45, color: 'rgba(255,255,255,0.9)' }}>
            {intro}
          </Typography>}
        </Box>
      ))}
    </ButtonBase>
  );
}
