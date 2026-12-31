import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';

const source = readFileSync(new URL('../../public/call-audio-worker.js', import.meta.url), 'utf8');
type Category = { index: number; score: number };

function worker() {
  const messages: { turn: number; sound?: string }[] = [];
  const windows: Category[][] = [];
  const scope = { postMessage: (data: { turn: number; sound?: string }) => messages.push(data) };
  const send = runInNewContext(source + '\nclassifier = model; self.onmessage;', {
    self: scope,
    model: { classify: () => [{ classifications: [{ categories: windows.shift() ?? [] }] }] },
  }) as (event: { data: { samples: Float32Array; rate: number; end: boolean; turn: number } }) => void;
  return {
    window(turn: number, ms: number, categories: Category[]) {
      windows.push(categories);
      send({ data: { samples: new Float32Array(ms * 16).fill(.1), rate: 16000, turn, end: false } });
    },
    sounds: () => messages.filter(m => m.sound),
  };
}

it('requires sustained evidence for weak events and resets it on a new turn', () => {
  const w = worker();
  const laughter = [{ index: 0, score: .4 }, { index: 13, score: .06 }, { index: 15, score: .03 }];
  w.window(1, 480, laughter);
  w.window(1, 240, laughter);
  w.window(2, 480, laughter);
  w.window(2, 240, laughter);
  expect(w.sounds()).toEqual([]);
  w.window(2, 255, laughter);
  expect(w.sounds()).toEqual([{ turn: 2, sound: '笑声' }]);
});

it('reports a clear sound early and resists one conflicting frame', () => {
  const w = worker();
  w.window(1, 480, [{ index: 23, score: .5 }]);
  expect(w.sounds()).toEqual([{ turn: 1, sound: '叹气声' }]);
  w.window(1, 240, [{ index: 39, score: .6 }]);
  w.window(1, 255, [{ index: 23, score: .5 }]);
  expect(w.sounds()).toHaveLength(1);
  w.window(1, 240, [{ index: 24, score: .6 }]);
  w.window(1, 240, [{ index: 24, score: .5 }]);
  expect(w.sounds().at(-1)).toEqual({ turn: 1, sound: '歌声' });
});
