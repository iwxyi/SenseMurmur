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

it('accepts reversed complete voice keys without guessing an unfinished style', () => {
  const prefix = JSON.stringify({ messages: [{ content: text }], reactionOnly: true,
    avatarPerformance: { voiceDelivery: voice.voiceDelivery, voiceStyle: voice.voiceStyle, action: '抬头' } });
  const boundary = prefix.indexOf('"action"');
  expect(readCallSpeechPrefix(prefix.slice(0, boundary))).toMatchObject({ text, expression: voice });
  expect(readCallSpeechPrefix(prefix.slice(0, boundary - 2))).toBeUndefined();
  expect(readCallSpeechPrefix(prefix.replace('true', 'false'))).toBeUndefined();
  expect(readCallSpeechPrefix(prefix.replace('voiceStyle', 'voiceDelivery'))).toBeUndefined();
});

it('overlaps speech with the unfinished action even when send or the reaction flag arrives first', () => {
  const messages = [{ content: text }];
  const reactionOnly = true;
  for (const fields of [
    { delivery: 'send', messages, reactionOnly }, { messages, delivery: 'send', reactionOnly },
    { messages, reactionOnly, delivery: 'send' }, { reactionOnly, messages },
  ]) {
    const chunk = JSON.stringify({ ...fields, avatarPerformance: { ...voice, action: '点头' } }).split('"action"')[0];
    expect(readCallSpeechPrefix(chunk)).toMatchObject({ text, expression: voice });
    expect(readCallSpeechPrefix(chunk.replace('true', 'false'))).toBeUndefined();
    if ('delivery' in fields) expect(readCallSpeechPrefix(chunk.replace('"send"', '"no_send"'))).toBeUndefined();
  }
  expect(readCallSpeechPrefix('{"activityUpdate":{},' + raw.slice(1))).toBeUndefined();
});

it('does not send interleaved gesture text to synthesis or mistake it for a voice field', () => {
  const prefix = JSON.stringify({ messages: [{ content: text }], reactionOnly: true,
    avatarPerformance: { action: '指向写着 "voiceStyle" 的纸条', voiceStyle: voice.voiceStyle,
      actionScope: 'self', voiceDelivery: voice.voiceDelivery, actionSeconds: 3 } }).split('"actionSeconds"')[0];
  expect(readCallSpeechPrefix(prefix)?.expression).toEqual(readCallSpeechPrefix(raw)?.expression);
  expect(readCallSpeechPrefix(prefix.replace('"actionScope"', '"scene"'))).toBeUndefined();
  expect(readCallSpeechPrefix(prefix.slice(0, -1))).toBeUndefined();
});
