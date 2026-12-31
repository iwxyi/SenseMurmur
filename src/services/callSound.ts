import bundle from 'call-audio-lib/audio_bundle.mjs?url';
import loader from 'call-audio-lib/wasm/audio_wasm_internal.js?url';
import wasm from 'call-audio-lib/wasm/audio_wasm_internal.wasm?url';
import model from './yamnet.tflite?url';
import type { CallExpression } from './callExpression';

export function observeCallSound(update: (value: CallExpression) => void, failed: () => void) {
  const absolute = (path: string) => new URL(path, document.baseURI).href;
  const worker = new Worker(absolute(import.meta.env.BASE_URL + 'call-audio-worker.js'));
  let turn = 0;
  worker.onmessage = ({ data }) => {
    if (data.failed) return failed();
    if (data.turn !== turn) return;
    if (data.sound) update({ sound: data.sound });
    else if (data.pitchSpan != null || data.volumeSpan != null) update({ pitchSpan: data.pitchSpan, volumeSpan: data.volumeSpan });
  };
  worker.onerror = () => { worker.terminate(); failed(); };
  worker.postMessage({ urls: { bundle: absolute(bundle), loader: absolute(loader), wasm: absolute(wasm), model: absolute(model) } });
  return {
    reset() { turn++; },
    push(samples: Float32Array, rate: number, end: boolean) { worker.postMessage({ turn, samples, rate, end }); },
    close() { worker.terminate(); },
  };
}
