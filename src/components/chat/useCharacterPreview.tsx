import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { reportRecoverableError } from '../../services/diagnostics';
import { useCharacterStore } from '../../stores/useCharacterStore';
import type { AICharacter } from '../../types/character';
import ProfilePreviewOverlay from './ProfilePreviewOverlay';

export function useCharacterPreview(characters: AICharacter[], returnTo: string) {
  const navigate = useNavigate();
  const [preview, setPreview] = useState<{ id: string; anchorRect: DOMRect; anchorElement: HTMLElement }>();
  const openPreview = (id: string, target: HTMLElement) => {
    const anchorElement = target.querySelector<HTMLElement>('.MuiAvatar-root') ?? target;
    setPreview({ id, anchorRect: anchorElement.getBoundingClientRect(), anchorElement });
  };
  const character = preview && characters.find(item => item.id === preview.id);
  useEffect(() => {
    if (character?.characterDetailLoaded !== false || character.deletedAt != null) return;
    void useCharacterStore.getState().loadCharacter(character.id).catch(error => {
      reportRecoverableError({ location: 'character-preview', error, userMessage: '暂时无法加载完整的角色信息' });
    });
  }, [character?.id, character?.characterDetailLoaded, character?.deletedAt]);

  const previewOverlay = preview && character && (
    <ProfilePreviewOverlay open kind="character" character={character}
      anchorRect={preview.anchorRect} anchorElement={preview.anchorElement}
      actionTiming="immediate" onClose={() => setPreview(undefined)}
      onAction={character.deletedAt != null ? undefined
        : () => navigate(`/characters/${character.id}/edit?returnTo=${encodeURIComponent(returnTo)}`)} />
  );
  return { openPreview, previewOverlay };
}
