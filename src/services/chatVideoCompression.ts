import { FFmpeg, FFFSType } from '@ffmpeg/ffmpeg';
import { loadLocalMediaEngine } from './localMediaEngine';

const audioKbps = 80;
class VideoCompressionError extends Error {}

export function chatVideoEncoding(seconds: number, maxBytes: number) {
  if (!Number.isFinite(seconds) || seconds <= 0) throw new VideoCompressionError('无法读取视频时长，请换一个视频');
  // Leave room for the MP4 container and encoder rate control.
  const kbps = Math.min(2000, Math.floor(maxBytes * 8 * 0.86 / seconds / 1000) - audioKbps);
  if (kbps < 150) throw new VideoCompressionError('视频过长，请剪短后重试');
  const [long, short] = kbps >= 800 ? [1280, 720] : kbps >= 400 ? [854, 480] : [640, 360];
  const scale = `scale=w='min(iw,if(gte(iw,ih),${long},${short}))':h='min(ih,if(gte(iw,ih),${short},${long}))':force_original_aspect_ratio=decrease:force_divisible_by=2`;
  return { kbps, scale };
}

export async function compressChatVideo(file: File, maxBytes: number, signal: AbortSignal, progress: (percent: number) => void) {
  signal.throwIfAborted();
  if (typeof Worker === 'undefined' || typeof WebAssembly === 'undefined') throw new VideoCompressionError('此设备无法压缩视频，请选择 12 MB 以内的视频');
  const engine = new FFmpeg();
  const abort = () => engine.terminate();
  signal.addEventListener('abort', abort, { once: true });
  try {
    await loadLocalMediaEngine(engine);
    signal.throwIfAborted();
    // WORKERFS reads the original file on demand without copying it into WASM memory.
    await engine.createDir('/source');
    if (!await engine.mount(FFFSType.WORKERFS, { blobs: [{ name: 'clip', data: file }] }, '/source')) {
      throw new VideoCompressionError('无法加载本地视频，请换一个视频');
    }
    const input = '/source/clip';
    const code = await engine.ffprobe(['-v', 'error', '-show_entries', 'format=duration', '-of', 'json', input, '-o', 'info.json'], 30_000);
    // Core 0.12.10 also returns -1 on success. Check the probe output.
    if (code !== 0 && code !== -1) throw new VideoCompressionError('无法识别视频，请检查文件格式');
    const info = await engine.readFile('info.json', 'utf8');
    if (typeof info !== 'string') throw new VideoCompressionError('无法读取视频信息');
    const seconds = Number(JSON.parse(info).format?.duration);
    const { kbps, scale } = chatVideoEncoding(seconds, maxBytes);
    let previous = 0;
    engine.on('progress', ({ time }) => {
      const percent = Math.min(99, Math.floor(time / 10000 / seconds));
      if (!signal.aborted && percent > previous) {
        previous = percent;
        progress(percent);
      }
    });
    const result = await engine.exec(['-xerror', '-i', input, '-map', '0:v:0', '-map', '0:a:0?', '-vf', scale,
      '-fpsmax', '30', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-b:v', kbps + 'k', '-maxrate', kbps + 'k', '-bufsize', kbps + 'k',
      '-c:a', 'aac', '-b:a', audioKbps + 'k', '-ac', '2', '-map_metadata', '-1', 'clip.mp4'], 600_000);
    if (result !== 0) throw new VideoCompressionError('本机压缩失败，请剪短视频或降低分辨率后重试');
    const data = await engine.readFile('clip.mp4');
    signal.throwIfAborted();
    if (typeof data === 'string' || !data.length) throw new VideoCompressionError('视频压缩未生成有效文件');
    if (data.length > maxBytes) throw new VideoCompressionError('压缩后仍超过 12 MB，请剪短视频后重试');
    return new File([new Uint8Array(data)], 'clip.mp4', { type: 'video/mp4' });
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof VideoCompressionError) throw error;
    throw new Error('无法在本机压缩视频，请检查文件或选择较小的视频', { cause: error });
  } finally {
    signal.removeEventListener('abort', abort);
    engine.terminate();
  }
}
