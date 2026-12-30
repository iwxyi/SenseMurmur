import ArrowForwardRoundedIcon from '@mui/icons-material/ArrowForwardRounded';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { formatExpertiseList } from '../../utils/expertise';
import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Box, ButtonBase, Typography } from '@mui/material';
import VisualPlaceholder from '../../components/character/VisualPlaceholder';
import { getPrimaryVisualReferenceImage, type AICharacter } from '../../types/character';
import { isImageAvatar } from '../../utils/avatar';
import { resolveSafeAvatarSrc } from '../../utils/avatarFallback';

function Portrait({ character }: { character: AICharacter }) {
  const [failed, setFailed] = useState<string[]>([]);
  const portrait = getPrimaryVisualReferenceImage(character)?.url;
  const avatar = character.avatar;
  const src = [portrait, avatar].find((url): url is string =>
    !!url && isImageAvatar(url) && !!resolveSafeAvatarSrc(url) && !failed.includes(url));
  if (src) return <Box component="img" src={src} data-profile-part={src === portrait ? "portrait" : "avatar"} alt="" loading="lazy" decoding="async"
    onError={() => setFailed(previous => [...previous, src])}
    sx={{ position: 'absolute', inset: 0, display: 'block', width: '100%', height: '100%', objectFit: 'cover', objectPosition: src === portrait ? 'center top' : 'center' }} />;
  if (avatar && !isImageAvatar(avatar)) return <Typography data-profile-part="avatar" sx={{ fontSize: 'clamp(26px, 5vw, 52px)' }}>{avatar}</Typography>;
  return <VisualPlaceholder name={character.name} />;
}

function columnsFor(width: number) {
  // Keep eight tiles balanced across two rows until they fit on one.
  if (width >= 1248) return 8;
  return Math.max(2, Math.min(4, Math.floor((width + 12) / 180)));
}

export default function HomeCharacterGrid({ characters, onPreview, railRef, searching }: {
  characters: AICharacter[];
  onPreview: (id: string, anchor: HTMLElement) => void;
  railRef?: RefObject<HTMLElement | null>;
  searching?: boolean;
}) {
  const navigate = useNavigate();
  const { i18n } = useTranslation();
  const grid = useRef<HTMLElement>(null);
  const [columns, setColumns] = useState(2);
  const rail = !!railRef;
  const emptySearch = searching && !characters.length;

  useLayoutEffect(() => {
    const element = grid.current;
    if (rail || !element) return;
    setColumns(columnsFor(element.clientWidth));
    const observer = new ResizeObserver(([entry]) => setColumns(columnsFor(entry.contentRect.width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, [rail, emptySearch]);

  if (emptySearch) return null;
  const capacity = Math.min(8, columns * 2);
  const showLibrary = !rail && (!searching || characters.length > capacity);
  const visible = rail ? characters : characters.slice(0, capacity - Number(showLibrary));
  const cover = characters[visible.length] ?? visible.at(-1);
  const tile = {
    position: 'relative', display: 'grid', placeItems: 'center', minWidth: 0,
    width: '100%', aspectRatio: '3 / 4', overflow: 'hidden', borderRadius: '16px',
    bgcolor: 'action.hover', color: 'common.white', textAlign: 'left', maxHeight: rail ? undefined : 312,
    '& > *': { minWidth: 0, minHeight: 0 },
    '&.Mui-focusVisible': { outline: '3px solid', outlineColor: 'primary.main', outlineOffset: -3 },
    '@media (hover: hover) and (prefers-reduced-motion: no-preference)': {
      '& > img': { transition: 'transform 250ms ease' },
      '&:hover > img': { transform: 'scale(1.035)' },
    },
  } as const;

  return <Box component="section" ref={railRef ?? grid} aria-label="最近角色"
    sx={{ display: 'grid', gap: { xs: 1.5, sm: 2 },
      ...(rail ? {
        gridAutoFlow: 'column', gridAutoColumns: 'clamp(136px, 42%, 182px)', overflowX: 'auto',
        pb: 0.5, scrollbarWidth: 'thin', overscrollBehaviorX: 'contain',
        '&::-webkit-scrollbar': { height: 6 }, '&::-webkit-scrollbar-thumb': { borderRadius: 999, bgcolor: 'action.disabledBackground' },
      } : { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }),
    }}>
    {visible.map(character => {
      const introPart = character.background?.trim() ? 'background' : character.speakingStyle?.trim() ? 'speakingStyle' : 'expertise';
      const intro = !rail && (introPart !== 'expertise' ? character[introPart]?.trim() : formatExpertiseList(character.expertise ?? [], i18n.language).slice(0, 3).join(' · '));
      return <ButtonBase disableRipple data-profile-card="" key={character.id} aria-label={`查看角色${character.name}`} title={character.name}
        onClick={event => onPreview(character.id, event.currentTarget)} sx={tile}>
        <Portrait character={character} />
        <Box sx={{ position: 'absolute', inset: 'auto 0 0', px: { xs: 1.5, sm: 1.75 }, pb: 1.5, pt: 4,
          background: 'linear-gradient(transparent, rgba(7, 10, 19, 0.58) 52%, rgba(7, 10, 19, 0.84))' }}>
          <Typography data-profile-part="name" noWrap sx={{ fontWeight: 700, fontSize: '1rem', lineHeight: 1.4 }}>{character.name}</Typography>
          {intro && <Typography data-profile-part={introPart} variant="caption" noWrap
            sx={{ display: 'block', mt: 0.375, lineHeight: 1.45, color: 'rgba(255,255,255,0.9)' }}>
            {intro}
          </Typography>}
        </Box>
      </ButtonBase>;
    })}
    {showLibrary && <ButtonBase disableRipple aria-label="全部角色" onClick={() => navigate('/characters')} sx={tile}>
      {cover ? <Portrait character={cover} /> : <VisualPlaceholder name="全部角色" />}
      <Box sx={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center',
        justifyContent: 'center', gap: 1, bgcolor: 'rgba(10, 14, 25, 0.55)', backdropFilter: 'blur(3px)' }}>
        <ArrowForwardRoundedIcon sx={{ fontSize: 32 }} />
        <Typography variant="body2" sx={{ fontWeight: 650 }}>全部角色</Typography>
      </Box>
    </ButtonBase>}
  </Box>;
}
