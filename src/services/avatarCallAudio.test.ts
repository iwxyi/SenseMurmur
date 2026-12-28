import { afterEach, describe, expect, it, vi } from 'vitest';
import { avatarCallVoiceGain, readAvatarCallPerformance } from './avatarCall';
import { applyAvatarVoiceGain, avatarCallSpeechSpeed, encodeAvatarPcm, playAvatarCallAudio, synthesizeAvatarAudio } from './avatarCallAudio';
import type { AICharacter } from '../types/character';
import type { AIModelProfile } from '../types/settings';

afterEach(() => vi.unstubAllGlobals());

function samplesFromPcm(pcm: string) {
  const bytes = Uint8Array.from(atob(pcm), (value) => value.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  return Array.from({ length: bytes.length / 2 }, (_, index) => view.getInt16(index * 2, true));
}

describe('video call voice delivery', () => {
  it('plays the decoded buffer directly and stops immediately when interrupted', async () => {
    const buffer = { duration: 0.5 } as AudioBuffer;
    const source = { connect: vi.fn(), start: vi.fn(), stop: vi.fn(), disconnect: vi.fn(), onended: null as (() => void) | null };
    const context = { createBufferSource: () => source };
    const output = {} as AudioNode;
    const abort = new AbortController();
    const playback = playAvatarCallAudio(context as unknown as AudioContext, output, buffer, abort.signal);
    expect(source).toHaveProperty('buffer', buffer);
    expect(source.connect).toHaveBeenCalledWith(output);
    expect(source.start).toHaveBeenCalledOnce();
    abort.abort();
    expect(source.stop).toHaveBeenCalledOnce();
    await expect(playback).rejects.toMatchObject({ name: 'AbortError' });
    source.onended?.();
    expect(source.disconnect).toHaveBeenCalledOnce();
  });

  it('keeps the authored voice rate and validates the model choice', () => {
    expect(readAvatarCallPerformance({ voiceDelivery: { pace: 'slow', loudness: 0 } }).voiceDelivery).toEqual({ pace: 'slow' });
    expect(readAvatarCallPerformance({ voiceDelivery: { pace: 'maximum', loudness: 'shout' } }).voiceDelivery).toBeUndefined();
    expect(avatarCallSpeechSpeed()).toBeUndefined();
    expect(avatarCallSpeechSpeed('+10%', 'slow')).toBeCloseTo(0.935, 4);
    expect(avatarCallSpeechSpeed('90%', 'fast')).toBeCloseTo(1.035, 4);
    expect(avatarCallSpeechSpeed('1.2')).toBe(1.2);
    expect(avatarCallSpeechSpeed('-100%', 'fast')).toBe(1.15);
    expect(avatarCallSpeechSpeed('2', 'fast')).toBe(1.45);
  });

  it('encodes a quieter or firmer PCM from the same samples without changing its length or clipping the louder signal', () => {
    const samples = new Float32Array([0.5, -0.5, 0, 0.95, -0.95]);
    const convert = (gain: number) => {
      const clip = samples.slice();
      applyAvatarVoiceGain(clip, gain);
      return samplesFromPcm(encodeAvatarPcm(clip));
    };
    const normal = convert(avatarCallVoiceGain());
    const soft = convert(avatarCallVoiceGain({ loudness: 'soft' }));
    const firm = convert(avatarCallVoiceGain({ loudness: 'firm' }));
    expect(soft).toHaveLength(normal.length);
    expect(firm).toHaveLength(normal.length);
    expect(soft[0] / normal[0]).toBeCloseTo(0.72, 3);
    expect(firm[0] / normal[0]).toBeGreaterThan(1);
    expect(firm[0] / normal[0]).toBeCloseTo(firm[3] / normal[3], 3);
    expect(firm[3]).toBeLessThanOrEqual(32767);
    expect(firm[4]).toBeGreaterThanOrEqual(-32768);
  });

  it('forwards Gemini raw PCM with its signed samples and abort signal intact', async () => {
    const raw = 'AAD/fwCA';
    const mimeType = 'audio/L16;codec=pcm;rate=24000';
    const nativeFetch = globalThis.fetch;
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation((url, options) => {
      if (String(url).startsWith('data:')) return nativeFetch(url, options);
      return Promise.resolve(Response.json({
        candidates: [{ content: { parts: [{ inlineData: { mimeType, data: raw } }] } }],
      }));
    });
    vi.stubGlobal('fetch', fetch);
    const decodeAudioData = vi.fn();
    vi.stubGlobal('OfflineAudioContext', class {
      decodeAudioData = decodeAudioData;
      createBuffer(channels: number, length: number, rate: number) {
        const mono = new Float32Array(length);
        return { numberOfChannels: channels, sampleRate: rate, duration: length / rate, getChannelData: () => mono };
      }
    });
    const controller = new AbortController();
    const profile = { type: 'tts', provider: 'google', baseUrl: 'https://example.test/v1beta',
      model: 'gemini-tts', apiKey: 'fixture' } as AIModelProfile;
    const result = await synthesizeAvatarAudio(profile, {} as AICharacter, '晚点见。', 'zh', controller.signal, {});
    expect([...result.getChannelData(0)]).toEqual([0, 1, -1]);
    expect(samplesFromPcm(encodeAvatarPcm(result.getChannelData(0)))).toEqual([0, 32767, -32768]);
    expect(decodeAudioData).not.toHaveBeenCalled();
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body)).contents[0].parts[0].text).toBe('晚点见。');
    controller.abort();
    expect(fetch.mock.calls.map(([, options]) => options?.signal?.aborted)).toEqual([true, true]);
  });
});
