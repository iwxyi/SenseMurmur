import { expect, it } from 'vitest';
import { voicePreviewSource } from './useVoicePreview';

it('uses official Doubao samples and disables preview without one', () => {
  const url = 'https://lf3-static.bytednsdoc.com/fixture.wav';
  expect(voicePreviewSource('volcengine', url)).toBe(url);
  expect(voicePreviewSource('volcengine')).toBeNull();
  expect(voicePreviewSource('volcengine', '  ')).toBeNull();
});

it('keeps the synthesis preview for other providers', () => {
  expect(voicePreviewSource('minimax', 'https://example.org/fixture.wav')).toBeUndefined();
});
