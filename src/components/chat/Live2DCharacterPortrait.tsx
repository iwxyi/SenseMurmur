import { useEffect, useRef, useState } from 'react';
import { Avatar, Box, CircularProgress, Typography } from '@mui/material';
import { Application } from 'pixi.js';
import type { Live2DModel } from 'pixi-live2d-display/cubism4';
import { isImageAvatar } from '../../utils/avatar';

let coreReady: Promise<void> | undefined;

function loadCubismCore() {
  const coreWindow = window as Window & { Live2DCubismCore?: unknown };
  if (coreWindow.Live2DCubismCore) return Promise.resolve();
  if (coreReady) return coreReady;
  const configured = import.meta.env.VITE_LIVE2D_CORE_URL;
  if (!configured) return Promise.reject(new Error('Cubism Core is not configured'));
  const url = new URL(configured, window.location.href);
  if (url.origin !== window.location.origin || !/^https?:$/.test(url.protocol)) {
    return Promise.reject(new Error('Cubism Core must be served by the app origin'));
  }
  coreReady = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = url.href;
    const timer = window.setTimeout(() => finish(), 10_000);
    function finish() {
      window.clearTimeout(timer);
      script.onload = null;
      script.onerror = null;
      if (coreWindow.Live2DCubismCore) resolve();
      else {
        script.remove();
        reject(new Error('Cubism Core could not be loaded'));
      }
    }
    script.onload = finish;
    script.onerror = finish;
    document.head.append(script);
  }).catch((error: unknown) => {
    coreReady = undefined;
    throw error;
  });
  return coreReady;
}

export default function Live2DCharacterPortrait({ modelUrl, name, avatar, active, level, language }: {
  modelUrl: string;
  name: string;
  avatar: string;
  active: boolean;
  level: () => number;
  language: string;
}) {
  const canvasRef = useRef<HTMLDivElement>(null);
  const appRef = useRef<Application | null>(null);
  const activeRef = useRef(active);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  useEffect(() => {
    activeRef.current = active;
    if (active) appRef.current?.start();
    else appRef.current?.stop();
  }, [active]);

  useEffect(() => {
    const host = canvasRef.current;
    if (!host) return;
    let disposed = false;
    let app: Application | undefined;
    let model: Live2DModel | undefined;
    let sizeObserver: ResizeObserver | undefined;
    const destroy = () => {
      sizeObserver?.disconnect();
      // Model textures can be shared by the loader while switching chats.
      model?.destroy();
      app?.destroy(true);
      appRef.current = null;
      model = undefined;
      app = undefined;
    };
    async function mount(target: HTMLDivElement) {
      await loadCubismCore();
      const { Live2DModel, Cubism4InternalModel, config } = await import('pixi-live2d-display/cubism4');
      if (disposed) return;
      config.sound = false;
      model = await Live2DModel.from(new URL(modelUrl, window.location.href).href, { autoUpdate: false, autoInteract: false });
      if (disposed) {
        model.destroy();
        return;
      }
      const loaded = model;
      const renderer = new Application({ autoStart: false, backgroundAlpha: 0, antialias: true, autoDensity: true, resolution: Math.min(2, window.devicePixelRatio || 1) });
      app = renderer;
      appRef.current = renderer;
      target.appendChild(renderer.view);
      renderer.stage.addChild(loaded);
      loaded.anchor.set(0.5);
      const internal = loaded.internalModel;
      if (internal instanceof Cubism4InternalModel) {
        const ids = internal.settings.json.Groups?.find((group) => group.Name === 'LipSync')?.Ids;
        const parameters = (ids?.length ? ids : ['ParamMouthOpenY'])
          .map((id) => internal.coreModel.getParameterIndex(id))
          .filter((index) => index >= 0 && index < internal.coreModel.getParameterCount());
        let mouth = 0;
        internal.on('beforeModelUpdate', () => {
          const next = level();
          mouth += (next - mouth) * (next > mouth ? 0.68 : 0.45);
          for (const index of parameters) internal.coreModel.setParameterValueByIndex(index, mouth);
        });
      }
      renderer.ticker.add(() => loaded.update(Math.min(renderer.ticker.elapsedMS, 50)));
      const fit = () => {
        const { clientWidth: width, clientHeight: height } = target;
        if (!width || !height) return;
        renderer.renderer.resize(width, height);
        loaded.scale.set(Math.min(width / internal.width, height / internal.height));
        loaded.position.set(width / 2, height / 2);
      };
      sizeObserver = new ResizeObserver(fit);
      sizeObserver.observe(target);
      fit();
      if (activeRef.current) renderer.start();
      setStatus('ready');
    }
    setStatus('loading');
    void mount(host).catch(() => {
      if (!disposed) {
        destroy();
        setStatus('error');
      }
    });
    return () => {
      disposed = true;
      destroy();
    };
  }, [level, modelUrl]);

  const chinese = language.startsWith('zh');
  return (
    <Box sx={{ position: 'relative', height: '100%', overflow: 'hidden', bgcolor: 'background.paper', borderRadius: 2, border: '1px solid', borderColor: 'divider' }}>
      <Box ref={canvasRef} role={status === 'ready' ? 'img' : undefined} aria-label={status === 'ready' ? name : undefined} sx={{ position: 'absolute', inset: 0, '& canvas': { display: 'block' } }} />
      {status !== 'ready' ? (
        <Box role="status" sx={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 1, px: 1, textAlign: 'center' }}>
          <Avatar src={isImageAvatar(avatar) ? avatar : undefined} alt={name} sx={{ width: 48, height: 48 }}>{isImageAvatar(avatar) ? undefined : avatar || name.slice(0, 1)}</Avatar>
          {status === 'loading'
            ? <CircularProgress size={14} aria-label={chinese ? '加载 Live2D' : 'Loading Live2D'} />
            : <Typography variant="caption" color="text.secondary">{chinese ? 'Live2D 暂时无法显示' : 'Live2D is unavailable'}</Typography>}
        </Box>
      ) : null}
    </Box>
  );
}
