import { useEffect, useEffectEvent, useState, type RefObject } from 'react';
import { imageBlob } from '../../utils/downloadImage';

// Scope drops to the composer’s own chat, including its header and history.
// Never fetch a URL supplied by an external drag.
export function useChatFileDrop(composer: RefObject<HTMLElement | null>, enabled: boolean,
  addFiles: (files: File[]) => Promise<void>, onError?: (message: string) => void) {
  const [active, setActive] = useState(false);
  const canDrop = useEffectEvent(() => enabled);
  const accept = useEffectEvent((files: File[]) => {
    if (enabled) void addFiles(files);
  });
  const failed = useEffectEvent(() => onError?.('无法读取拖入的图片，请先保存后上传'));

  useEffect(() => {
    const root = composer.current?.closest<HTMLElement>('[data-chat-drop-zone]') ?? composer.current;
    if (!root) return;
    const controller = new AbortController();
    const { signal } = controller;
    let source: HTMLImageElement | null = null;
    const reset = () => {
      source = null;
      setActive(false);
    };
    root.addEventListener('dragstart', event => {
      source = event.target instanceof HTMLImageElement && event.target.matches('[data-prompt-attachment]') ? event.target : null;
    }, { signal });
    root.addEventListener('dragend', reset, { signal });
    root.addEventListener('dragover', event => {
      const transfer = event.dataTransfer;
      if (!transfer || (!source && !transfer.types.includes('Files'))) return;
      event.preventDefault();
      const allowed = canDrop();
      transfer.dropEffect = allowed ? 'copy' : 'none';
      setActive(allowed);
    }, { signal });
    root.addEventListener('dragleave', event => {
      if (!(event.relatedTarget instanceof Node && root.contains(event.relatedTarget))) setActive(false);
    }, { signal });
    root.addEventListener('drop', event => {
      const transfer = event.dataTransfer;
      const image = source;
      reset();
      if (!transfer || (!image && !transfer.types.includes('Files'))) return;
      event.preventDefault();
      if (!canDrop()) return;
      if (!image) {
        accept(Array.from(transfer.files));
        return;
      }
      void imageBlob(image.currentSrc || image.src, signal).then(blob => {
        if (!signal.aborted) accept([new File([blob], image.alt || '聊天图片', { type: blob.type })]);
      }).catch(() => { if (!signal.aborted) failed(); });
    }, { signal });
    return () => controller.abort();
  }, [composer]);
  return active;
}
