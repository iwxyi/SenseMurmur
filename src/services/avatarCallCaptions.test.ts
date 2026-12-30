import { expect, it } from 'vitest';
import { captionLines, captionTimeline } from './avatarCallCaptions';

it('takes only the current sentence of a growing transcript', () => {
  expect(captionLines('你好！你在做什么？我刚').at(-1)).toBe('我刚');
  expect(captionLines('他说：“等一下！”\n现在出发。')).toEqual(['他说：“等一下！”', '现在出发。']);
  expect(captionLines('It is 3.5. Ready?')).toEqual(['It is 3.5.', 'Ready?']);
  expect(captionLines('  ')).toEqual([]);
});

it('advances through one cue at a time and expires at the end of audio', () => {
  const cues = captionTimeline('好呀。走吧！', 3000);
  const at = (time: number) => cues.find(cue => cue.end > time)?.line;
  expect(at(0)).toBe('好呀。');
  expect(at(1500)).toBe('走吧！');
  expect(at(3000)).toBeUndefined();
  const long = '轻轻走过那一条很长的街道，'.repeat(5);
  const parts = captionLines(long);
  expect(parts.join('')).toBe(long);
  expect(parts.every(line => line.length <= 30)).toBe(true);
});
