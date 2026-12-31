export const audioKbps = 80;
export class VideoCompressionError extends Error {}

export function chatVideoEncoding(seconds: number, maxBytes: number) {
  if (!Number.isFinite(seconds) || seconds <= 0) throw new VideoCompressionError('无法读取视频时长，请换一个视频');
  // Leave room for the MP4 container and encoder rate control.
  const kbps = Math.min(2000, Math.floor(maxBytes * 8 * 0.86 / seconds / 1000) - audioKbps);
  if (kbps < 150) throw new VideoCompressionError('视频过长，请剪短后重试');
  const [long, short] = kbps >= 800 ? [1280, 720] : kbps >= 400 ? [854, 480] : [640, 360];
  const scale = `scale=w='min(iw,if(gte(iw,ih),${long},${short}))':h='min(ih,if(gte(iw,ih),${short},${long}))':force_original_aspect_ratio=decrease:force_divisible_by=2`;
  return { kbps, scale, long, short, fps: kbps >= 800 ? 24 : kbps >= 400 ? 18 : 12 };
}
