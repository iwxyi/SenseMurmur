import { ArrowRightIcon as ArrowForwardRoundedIcon } from '../../icons';
import { useNavigate } from 'react-router-dom';
import CharacterPortraitTile from '../../components/character/CharacterPortraitTile';
import type { AICharacter } from '../../types/character';
import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Box, Typography } from '@mui/material';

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
  return <Box component="section" ref={railRef ?? grid} aria-label="最近角色"
    sx={{ display: 'grid', gap: { xs: 1.5, sm: 2 },
      ...(rail ? {
        gridAutoFlow: 'column', gridAutoColumns: 'clamp(136px, 42%, 182px)', overflowX: 'auto',
        pb: 0.5, scrollbarWidth: 'thin', overscrollBehaviorX: 'contain',
        '&::-webkit-scrollbar': { height: 6 }, '&::-webkit-scrollbar-thumb': { borderRadius: 999, bgcolor: 'action.disabledBackground' },
      } : { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }),
    }}>
    {visible.map(character => (
      <CharacterPortraitTile key={character.id} character={character} rail={rail} zoomOnHover={false} aria-label={`查看角色${character.name}`}
        onClick={event => onPreview(character.id, event.currentTarget)} />
    ))}
    {showLibrary && <CharacterPortraitTile character={cover} aria-label="全部角色" onClick={() => navigate('/characters')}>
      <Box sx={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center',
        justifyContent: 'center', gap: 1, bgcolor: 'rgba(10, 14, 25, 0.55)', backdropFilter: 'blur(3px)' }}>
        <ArrowForwardRoundedIcon sx={{ fontSize: 32 }} />
        <Typography variant="body2" sx={{ fontWeight: 650 }}>全部角色</Typography>
      </Box>
    </CharacterPortraitTile>}
  </Box>;
}
