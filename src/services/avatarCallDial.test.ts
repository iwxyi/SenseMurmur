import { expect, it } from 'vitest';
import { consumeVoiceCallRequest, hasVoiceCallRequest, requestVoiceCall } from './avatarCallDial';

it('starts once for the selected chat, never from a URL or a replayed history entry', () => {
  expect(consumeVoiceCallRequest('a', undefined)).toBe(false);
  const { dialRequest } = requestVoiceCall('a');
  expect(consumeVoiceCallRequest('b', dialRequest)).toBe(false);
  expect(hasVoiceCallRequest('a', dialRequest)).toBe(true);
  expect(consumeVoiceCallRequest('a', dialRequest)).toBe(true);
  expect(consumeVoiceCallRequest('a', dialRequest)).toBe(false);
});

it('ignores stale navigation when another call is requested', () => {
  const first = requestVoiceCall('a');
  const second = requestVoiceCall('a');
  expect(consumeVoiceCallRequest('a', first.dialRequest)).toBe(false);
  expect(consumeVoiceCallRequest('a', second.dialRequest)).toBe(true);
});
