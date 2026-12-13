import { describe, expect, it } from 'vitest';
import { normalizeLive2DModelUrl } from '../../types/character';
import { createLive2DVoice, measureLive2DVoice } from './live2dVoice';

describe('Live2D model URLs', () => {
  it('accepts same-origin paths and HTTPS model entries', () => {
    expect(normalizeLive2DModelUrl(' /models/role.model3.json ')).toBe('/models/role.model3.json');
    expect(normalizeLive2DModelUrl('https://example.com/models/role.model3.json')).toBe('https://example.com/models/role.model3.json');
  });

  it.each([
    '//example.com/model.model3.json',
    '/folder/..//example.com/model.model3.json',
    '/\\example.com/model.model3.json',
    'http://example.com/model.model3.json',
    'https://user:secret@example.com/model.model3.json',
    '/model.model3.json?token=private',
    '/model.json',
  ])('rejects an unsupported entry %s', (url) => {
    expect(normalizeLive2DModelUrl(url)).toBeNull();
  });
});

describe('Live2D voice playback', () => {
  it('reads actual playback time and stops using detached or paused sources', () => {
    const audio = { readyState: 4, paused: false, ended: false, muted: false, seeking: false, currentTime: 0, volume: 1 };
    const voice = createLive2DVoice();
    const levels = measureLive2DVoice(Float32Array.from([0, 0, 0.3, -0.3, 0, 0]), 100);
    const remove = voice.add({ audio, levels });
    expect(voice.level()).toBe(0);
    audio.currentTime = 0.02;
    expect(voice.level()).toBe(1);
    audio.volume = 0.5;
    expect(voice.level()).toBe(0.5);
    audio.paused = true;
    expect(voice.level()).toBe(0);
    audio.paused = false;
    remove();
    expect(voice.level()).toBe(0);
  });
});
