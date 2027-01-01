import { BlobSource, BufferTarget, Conversion, Input, MP4, WEBM, QTFF, MATROSKA, Mp4OutputFormat, Output } from 'mediabunny';
import { audioKbps, chatVideoEncoding, VideoCompressionError } from './chatVideoEncoding';

export async function prepareNativeVideo(file: File, limit: number, signal: AbortSignal, progress: (n: number) => void) {
  const input = new Input({ source: new BlobSource(file), formats: [MP4, WEBM, QTFF, MATROSKA] });
  try {
    signal.throwIfAborted();
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new VideoCompressionError('文件里没有视频画面');
    const [width, height, codec, duration] = await Promise.all([
      track.getDisplayWidth(), track.getDisplayHeight(), track.getCodec(), input.getDurationFromMetadata(),
    ]);
    const seconds = duration || await input.computeDuration();
    signal.throwIfAborted();
    const { kbps, long, short, fps } = chatVideoEncoding(seconds, limit);
    const fits = file.size <= limit && Math.max(width, height) <= 1920 && Math.min(width, height) <= 1080;
    if (fits && (file.type === 'video/mp4' || file.type === 'video/webm')
      && codec && ['avc', 'vp8', 'vp9'].includes(codec)) return file;
    // AVC + AAC can move from MOV/MKV into MP4 without decoding a single frame.
    const audio = fits && codec === 'avc' ? await input.getPrimaryAudioTrack() : null;
    const remux = fits && codec === 'avc' && (!audio || await audio.getCodec() === 'aac');
    if (!remux && (typeof VideoEncoder === 'undefined' || typeof VideoDecoder === 'undefined')) return;
    const scale = Math.min(1, long / Math.max(width, height), short / Math.min(width, height));
    const even = (n: number) => Math.max(2, Math.floor(n * scale / 2) * 2);
    const output = new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() });
    const conversion = await Conversion.init({
      input, output, tracks: 'primary', tags: {}, showWarnings: false,
      video: remux ? undefined : { codec: 'avc', width: even(width), height: even(height), fit: 'contain', frameRate: fps,
        bitrate: kbps * 1000, hardwareAcceleration: 'prefer-hardware', forceTranscode: true },
      audio: remux ? undefined : { codec: 'aac', bitrate: audioKbps * 1000, numberOfChannels: 2 },
    });
    if (!conversion.isValid || conversion.discardedTracks.length) return;
    signal.throwIfAborted();
    const cancel = () => void conversion.cancel().catch(() => console.warn('本地视频编码中止失败'));
    signal.addEventListener('abort', cancel, { once: true });
    let percent = 0;
    conversion.onProgress = fraction => {
      const next = Math.min(99, Math.floor(fraction * 100));
      if (next > percent && !signal.aborted) progress(percent = next);
    };
    try {
      progress(0);
      await conversion.execute();
      signal.throwIfAborted();
      const bytes = output.target.buffer;
      if (bytes?.byteLength && bytes.byteLength <= limit) return new File([bytes], 'clip.mp4', { type: 'video/mp4' });
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  } finally {
    input.dispose();
  }
}
