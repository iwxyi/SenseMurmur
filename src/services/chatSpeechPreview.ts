// Never put transient audio data into a message, the sync outbox or the developer log.
const previews = new Map<string, string | Mp3Preview>();
const listeners = new Set<() => void>();

export function subscribeSpeechPreview(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function speechPreview(job?: string) {
  return job ? previews.get(job) : undefined;
}

export function setSpeechPreview(job: string, data?: string | Mp3Preview) {
  if (data) previews.set(job, data);
  else if (!previews.delete(job)) return;
  listeners.forEach(listener => listener());
}

// One queue per generation. Each mounted bubble owns its MediaSource and cursor.
// A remount after completion can use the full file directly.
export class Mp3Preview {
  private chunks: Uint8Array<ArrayBuffer>[] = [];
  private readers = new Set<() => void>();
  private closed = false;
  append(bytes: Uint8Array<ArrayBuffer>) {
    this.chunks.push(bytes);
    this.readers.forEach(read => read());
  }
  finish() {
    this.closed = true;
    this.readers.forEach(read => read());
  }
  attach(publish: (src?: string) => void) {
    let source: MediaSource;
    let url: string;
    let buffer: SourceBuffer | undefined;
    let cursor = 0;
    let stopped = false;
    const fail = () => {
      if (stopped) return;
      stopped = true;
      this.readers.delete(pump);
      publish(undefined);
    };
    const pump = () => {
      if (!buffer || stopped || buffer.updating || source.readyState !== 'open') return;
      try {
        if (cursor < this.chunks.length) buffer.appendBuffer(this.chunks[cursor++]);
        else if (this.closed) {
          this.readers.delete(pump);
          source.endOfStream();
        }
      } catch { fail(); }
    };
    const open = () => {
      try {
        buffer = source.addSourceBuffer('audio/mpeg');
        buffer.addEventListener('updateend', pump);
        buffer.addEventListener('error', fail);
        pump();
      } catch { fail(); }
    };
    try {
      source = new MediaSource();
      url = URL.createObjectURL(source);
    } catch { fail(); return; }
    this.readers.add(pump);
    source.addEventListener('sourceopen', open, { once: true });
    publish(url);
    return () => {
      stopped = true;
      this.readers.delete(pump);
      source.removeEventListener('sourceopen', open);
      buffer?.removeEventListener('updateend', pump);
      buffer?.removeEventListener('error', fail);
      URL.revokeObjectURL(url);
    };
  }
}
