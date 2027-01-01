import { afterEach, expect, it, vi } from 'vitest';
import { Mp3Preview } from './chatSpeechPreview';

class BufferStub extends EventTarget {
  updating = false;
  chunks: number[][] = [];
  appendBuffer(bytes: Uint8Array) {
    if (this.updating) throw new Error('concurrent append');
    this.chunks.push(Array.from(bytes));
    this.updating = true;
  }
  flush() {
    this.updating = false;
    this.dispatchEvent(new Event('updateend'));
  }
}

class SourceStub extends EventTarget {
  readyState = 'open';
  buffer = new BufferStub();
  addSourceBuffer = vi.fn(() => this.buffer);
  endOfStream = vi.fn();
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function mount(voice: Mp3Preview) {
  const source = new SourceStub();
  vi.stubGlobal('MediaSource', class { constructor() { return source; } });
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:voice');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  const show = vi.fn();
  const detach = voice.attach(show);
  source.dispatchEvent(new Event('sourceopen'));
  return { source, revoke, show, detach };
}

it('appends in order, drains before ending and releases the same URL', () => {
  const voice = new Mp3Preview();
  voice.append(new Uint8Array([1]));
  const { source, revoke, show, detach } = mount(voice);
  voice.append(new Uint8Array([2]));
  voice.finish();
  expect(source.buffer.chunks).toEqual([[1]]);
  source.buffer.flush();
  expect(source.buffer.chunks).toEqual([[1], [2]]);
  expect(source.endOfStream).not.toHaveBeenCalled();
  source.buffer.flush();
  expect(source.endOfStream).toHaveBeenCalledOnce();
  expect(show.mock.calls).toEqual([['blob:voice']]);
  detach?.();
  expect(revoke).toHaveBeenCalledWith('blob:voice');
});

it('drops a broken streaming source and leaves complete-file playback available', () => {
  const voice = new Mp3Preview();
  const { source, show, detach } = mount(voice);
  source.buffer.dispatchEvent(new Event('error'));
  voice.append(new Uint8Array([1]));
  expect(show).toHaveBeenLastCalledWith(undefined);
  expect(source.buffer.chunks).toEqual([]);
  detach?.();
});
