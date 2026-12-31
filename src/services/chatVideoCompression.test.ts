import { expect, it } from 'vitest';
import { chatVideoEncoding } from './chatVideoCompression';

const limit = 12 * 1024 * 1024;

it('caps short clips and reduces bitrate and dimensions for longer ones', () => {
  expect(chatVideoEncoding(10, limit)).toMatchObject({ kbps: 2000 });
  expect(chatVideoEncoding(10, limit).scale).toContain('1280,720');
  expect(chatVideoEncoding(120, limit).scale).toContain('854,480');
  expect(chatVideoEncoding(240, limit).scale).toContain('640,360');
  for (const seconds of [10, 60, 120, 240, 360]) {
    const { kbps } = chatVideoEncoding(seconds, limit);
    expect((kbps + 80) * 1000 * seconds / 8).toBeLessThan(limit);
  }
});

it('rejects missing or impractically long durations without trimming', () => {
  for (const seconds of [0, NaN, Infinity, -1]) expect(() => chatVideoEncoding(seconds, limit)).toThrow('时长');
  expect(() => chatVideoEncoding(900, limit)).toThrow('剪短');
});
