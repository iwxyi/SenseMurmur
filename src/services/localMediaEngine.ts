import type { FFmpeg } from '@ffmpeg/ffmpeg';
import coreURL from '@ffmpeg/core?url';
import wasmURL from '@ffmpeg/core/wasm?url';
import classWorkerURL from '../workers/mediaComposition.worker?worker&url';

const ENGINE_LOAD_TIMEOUT_MS = 60_000;

export async function loadLocalMediaEngine(ffmpeg: FFmpeg) {
  let engineLoadTimedOut = false;
  const loadTimer = setTimeout(() => {
    engineLoadTimedOut = true;
    ffmpeg.terminate();
  }, ENGINE_LOAD_TIMEOUT_MS);
  try {
    await ffmpeg.load({ coreURL: new URL(coreURL, document.baseURI).href, wasmURL: new URL(wasmURL, document.baseURI).href,
      classWorkerURL: new URL(classWorkerURL, document.baseURI).href });
  } catch (error) {
    if (engineLoadTimedOut) throw new Error('本地合成引擎加载超时，请重试', { cause: error });
    throw error;
  } finally {
    clearTimeout(loadTimer);
  }
}
