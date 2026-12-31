import { expect, it } from 'vitest';
import { callVoiceKey, readCallSpeechPrefix } from './avatarCallSpeechPrefix';

const text = '“嗯”，你说。';
const voice = { voiceStyle: '很轻', voiceDelivery: { pace: 'slow' as const } };
const raw = JSON.stringify({ messages: [{ content: text }], reactionOnly: true, avatarPerformance: { ...voice, action: '放松肩膀' } });

it('only accepts complete single-reaction text and delivery fields, before a trailing gesture', () => {
  const beforeAction = raw.slice(0, raw.indexOf('"action"'));
  expect(readCallSpeechPrefix(beforeAction)).toMatchObject({ text, expression: voice });
  expect(readCallSpeechPrefix(beforeAction.slice(0, -1))).toBeUndefined();
  expect(readCallSpeechPrefix(raw.replace('true', 'false'))).toBeUndefined();
  expect(readCallSpeechPrefix(raw.replace('true', '"true"'))).toBeUndefined();
  expect(readCallSpeechPrefix(raw.replace('}]', '},{"content":"另一句"}]'))).toBeUndefined();
  expect(readCallSpeechPrefix(JSON.stringify({ content: raw }))).toBeUndefined();
  expect(readCallSpeechPrefix(raw.replace(text, '含有\\"引号'))?.text).toBe('含有"引号');
});

it('never reuses audio after a line or tone change, but gestures do not invalidate speech', () => {
  const key = callVoiceKey(text, voice);
  expect(callVoiceKey(text, { ...voice, action: '点头' })).toBe(key);
  expect(callVoiceKey(text + '啊', voice)).not.toBe(key);
  expect(callVoiceKey(text, { ...voice, voiceStyle: '低声' })).not.toBe(key);
  expect(callVoiceKey(text, { ...voice, voiceDelivery: { pace: 'fast' } })).not.toBe(key);
});
