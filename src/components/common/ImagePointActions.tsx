import { useImageFileActions } from './useImageFileActions';
import ImageActionMenu from './ImageActionMenu';
import { downloadImage } from '../../utils/downloadImage';
import AppSnackbar from './AppSnackbar';
import { useEffect, useRef, useState, type RefObject } from 'react';
import type { MessageAttachment } from '../../types/message';
import { consumeLongPressRelease } from '../../utils/consumeLongPress';
import ImagePromptDialog from './ImagePromptDialog';
import { Box, Button, CircularProgress, IconButton, Paper, Stack, Tooltip, Typography } from '@mui/material';
import CenterFocusStrongIcon from '@mui/icons-material/CenterFocusStrong';
import { imagePoint, objectName } from '../../services/visualChat';

export interface PictureActions {
  identify?: (point: { x: number; y: number }, signal: AbortSignal) => Promise<string>;
  compose: (request: string) => boolean;
  quick?: boolean;
}

export default function ImagePointActions({ image, attachment, actions, close, regenerate }: {
  image: RefObject<HTMLImageElement | null>;
  attachment?: MessageAttachment;
  actions?: PictureActions;
  close: () => void;
  regenerate?: () => void;
}) {
  const { fileActions, fileNotice } = useImageFileActions();
  const [menu, setMenu] = useState<{ left: number; top: number } | null>(null);
  const [downloadFailed, setDownloadFailed] = useState(false);
  const [showPrompt, setShowPrompt] = useState(false);
  useEffect(() => {
    let timer: number | undefined;
    let start: { left: number; top: number } | undefined;
    const cancel = () => { window.clearTimeout(timer); start = undefined; };
    const down = (event: PointerEvent) => {
      cancel();
      if (event.target !== image.current || !event.isPrimary || event.pointerType === 'mouse' || event.button !== 0) return;
      const position = { left: event.clientX, top: event.clientY };
      start = position;
      timer = window.setTimeout(() => {
        if (event.pointerType === 'touch') consumeLongPressRelease();
        setMenu(position);
        cancel();
      }, 500);
    };
    const move = (event: PointerEvent) => {
      if (start && Math.hypot(event.clientX - start.left, event.clientY - start.top) > 10) cancel();
    };
    const context = (event: MouseEvent) => {
      if (event.target !== image.current) return;
      event.preventDefault();
      cancel();
      setMenu({ left: event.clientX, top: event.clientY });
    };
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    window.addEventListener('contextmenu', context, options);
    window.addEventListener('pointerdown', down, options);
    window.addEventListener('pointermove', move, options);
    for (const name of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(name, cancel, options);
    return () => { cancel(); controller.abort(); };
  }, [image]);
  const [picking, setPicking] = useState(false);
  const [point, setPoint] = useState<{ x: number; y: number; left: number; top: number }>();
  const [label, setLabel] = useState('');
  const [error, setError] = useState('');
  const pending = useRef<AbortController | null>(null);
  const cache = useRef(new Map<string, string>());
  useEffect(() => () => pending.current?.abort(), []);
  function reset() {
    pending.current?.abort();
    setPicking(false);
    setPoint(undefined);
    setLabel('');
    setError('');
  }
  async function select(left: number, top: number) {
    const el = image.current;
    if (!el || !actions?.identify) return;
    const hit = imagePoint(el.getBoundingClientRect(), el.naturalWidth, el.naturalHeight, left, top);
    if (!hit) { reset(); return; }
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setPoint({ ...hit, left, top });
    setError('');
    setLabel('');
    const key = [hit.x, hit.y].join(',');
    try {
      const name = cache.current.get(key) || objectName(await actions.identify(hit, controller.signal));
      if (controller.signal.aborted) return;
      cache.current.set(key, name);
      setLabel(name);
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error && reason.message.startsWith('没能识别') ? reason.message : '识别失败，请检查识图模型或重新点选。');
    }
  }
  function compose(text: string) {
    if (actions?.compose(text)) close();
    else setError('输入框暂不可用或附件已满，请先整理草稿。');
  }
  const target = point && label ? '图中「' + label + '」（从左 ' + Math.round(point.x / 10) + '%、从上 ' + Math.round(point.y / 10) + '%）' : '';
  return (
    <Box sx={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 4, '& > *': { pointerEvents: 'auto' } }}
      onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()} onWheel={e => e.stopPropagation()}
      onKeyDown={e => {
        if (picking && e.key === 'Escape') {
          e.stopPropagation();
          reset();
        }
      }}>
      {picking && <Box sx={{ position: 'absolute', inset: 0, zIndex: 4, cursor: 'crosshair', touchAction: 'none' }}
        onClick={e => void select(e.clientX, e.clientY)} />}
      {point && <Box sx={{ position: 'fixed', zIndex: 5, left: point.left, top: point.top, transform: 'translate(-50%, -50%)',
        width: 20, height: 20, borderRadius: '50%', border: '2px solid white', bgcolor: 'primary.main', boxShadow: 3, pointerEvents: 'none' }} />}
      {menu && <ImageActionMenu position={menu} onClose={() => setMenu(null)}
        aiActions={actions ? [
          ...(actions.identify ? [{ label: '识别此处（使用识图模型）', run: () => { setPicking(true); void select(menu.left, menu.top); } }] : []),
          { label: '作为参考', run: () => compose('请把这张图片作为参考，') },
        ] : []}
        actions={[
          ...(attachment ? [{ label: '查看提示词', run: () => setShowPrompt(true) }] : []),
          ...fileActions(() => image.current?.currentSrc),
          ...(regenerate ? [{ label: '重新生成此图', run: regenerate }] : []),
          { label: '保存图片', run: () => {
            const src = image.current?.currentSrc;
            if (!src) { setDownloadFailed(true); return; }
            void downloadImage(src, 'image').catch(() => setDownloadFailed(true));
          } },
        ]}
      />}
      {fileNotice}
      <AppSnackbar open={downloadFailed} severity="error" message="保存图片失败" onClose={() => setDownloadFailed(false)} />
      {showPrompt && <ImagePromptDialog promptAttachment={attachment} onClose={() => setShowPrompt(false)} />}
      {actions?.identify && <Stack direction="row" sx={{ position: 'absolute', zIndex: 5, top: { xs: 10, sm: 18 }, left: { xs: 156, sm: 164 }, gap: 1 }}>
        <Tooltip title="点选图中物体">
          <IconButton aria-label="点选图中物体" aria-pressed={picking} onClick={() => picking ? reset() : setPicking(true)}
            sx={{ bgcolor: 'background.paper', color: picking ? 'primary.main' : 'text.primary', '&:hover': { bgcolor: 'background.paper' } }}>
            <CenterFocusStrongIcon />
          </IconButton>
        </Tooltip>
      </Stack>}
      {(picking || actions?.quick || error) && <Paper elevation={5} sx={{ position: 'absolute', zIndex: 5, bottom: 'max(20px, env(safe-area-inset-bottom))',
        left: '50%', transform: 'translateX(-50%)', maxWidth: 'calc(100% - 24px)', width: 'max-content', borderRadius: 3, px: 1.5, py: 1 }}>
        <Stack sx={{ alignItems: 'center' }} spacing={0.5} role="status">
          {error ? <Typography color="error" variant="body2">{error}</Typography> : picking && !label && (
            <Typography variant="body2">{point ? <><CircularProgress size={14} /> 正在识别…</> : '点击图片识别物体，将使用当前识图模型'}</Typography>
          )}
          {label && <Typography variant="subtitle2">{label}</Typography>}
          <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', justifyContent: 'center' }}>
            {label && <>
              <Button onClick={() => compose('想和你聊聊' + target + '，')}>聊一聊</Button>
              <Button onClick={() => compose('请详细说明' + target + '。')}>详细说明</Button>
              <Button onClick={() => compose('请修改这张图片，只调整' + target + '，其余保持不变。修改要求：')}>修改这里</Button>
              <Button onClick={() => compose('以' + target + '为线索，结合当前故事继续剧情。')}>继续剧情</Button>
              <Button onClick={() => compose('请把' + target + '作为参考，')}>作为参考</Button>
            </>}
            {picking ? <Button color="inherit" onClick={reset}>取消</Button> :
              actions?.quick && <Button onClick={() => compose('确认构图，请用这张草图作为参考正式出图，保留主体、布局和画幅。')}>确认构图，准备正式出图</Button>}
          </Stack>
        </Stack>
      </Paper>}
    </Box>
  );
}
