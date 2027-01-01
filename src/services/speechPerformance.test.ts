import { describe, expect, it } from 'vitest';
import { createTestCharacter, createTestChat } from '../test/fixtures';
import type { Message } from '../types/message';
import type { AIModelProfile } from '../types/settings';
import { expressionHistory, expressionLabel } from './callExpression';
import { buildInlineInteractionContract } from './inlineInteractionHint';
import { readAloudPerformance, readingContext } from './readAloudPerformance';
import { messagePerformance, speechPerformance, speechRequest } from './speechPerformance';
import { cacheSpeechPlayback, cachedReading, clearCachedSpeechPlayback } from './speechPlaybackCache';

const character = createTestCharacter({ voiceConfig: { enabled: true, style: '清亮' } });
const line = '等等，我想起来了。';
const style = '逐渐放松；在「我想起来」前：轻笑';
const delivery = { pace: 'slow', loudness: 'soft' } as const;
const message: Message = { id: 'm', chatId: 'chat', type: 'ai', senderId: character.id, senderName: character.name,
  content: line, emotion: 0, timestamp: 1, isDeleted: false };
const chatVoice: Message = { ...message, metadata: { attachments: [
  { id: 'a', kind: 'audio', status: 'ready', altText: '语音', createdAt: 1, updatedAt: 1, ttsStyle: style, ttsDelivery: delivery, promptText: line },
] } };
const call: Message = { ...message, metadata: { avatarCall: { id: 'call', startedAt: 1 },
  callExpression: { voiceStyle: style, voiceDelivery: delivery, action: '抬头' } } };

describe('shared speech performance', () => {
  it('uses the same delivery after a call or chat attachment without rewriting the words', async () => {
    const profile = { provider: 'managed:volcengine', model: 'tts-volcengine:seed3' } as AIModelProfile;
    for (const source of [chatVoice, call]) {
      const plan = await readAloudPerformance(source, line, character, [], new AbortController().signal);
      expect(plan).toEqual({ voiceStyle: style, voiceDelivery: delivery });
      expect(speechRequest(profile, character, line, 'zh', plan).request).toMatchObject({
        text: line, style: '清亮；' + style, speed: 0.85,
      });
      expect(expressionHistory([source])).toContain('轻笑');
      expect(expressionLabel(source)).toContain('soft');
    }
    expect(speechPerformance({ voiceStyle: false, voiceDelivery: { pace: 'wrong' } }).voiceDelivery).toBeUndefined();
  });

  it('uses a prepared direction without treating it as previously spoken history', async () => {
    const text = { ...message, metadata: { readingStyle: style } };
    expect(messagePerformance(text).voiceStyle).toBeUndefined();
    expect(await readAloudPerformance(text, line, character, [], new AbortController().signal))
      .toEqual({ voiceStyle: style });
    expect(await readAloudPerformance({ ...text, isDeleted: true }, line, character, [], new AbortController().signal))
      .not.toHaveProperty('voiceStyle', style);
  });

  it('references delivery across channels but excludes hidden, future and withdrawn turns', () => {
    const history = [call, { ...message, id: 'deleted', isDeleted: true }, { ...message, id: 'other', chatId: 'other' },
      { ...message, id: 'gone', metadata: { withdrawal: { withdrawn: true } } }, { ...message, id: 'target' }, chatVoice] as Message[];
    expect(readingContext(history[4], history)).toEqual([{ speaker: '本人', text: line, delivery: expressionLabel(call) }]);
    expect(readingContext({ ...message, id: 'unknown' }, history)).toEqual([]);
    const hidden = { ...chatVoice, metadata: { attachments: chatVoice.metadata?.attachments?.map(a => ({ ...a, transcriptVisibility: 'hidden' as const })) } };
    expect(messagePerformance(hidden).voiceStyle).toBeUndefined();
    for (const avatarCall of ['voice', undefined] as const) {
      const prompt = buildInlineInteractionContract({ chat: createTestChat({ type: 'direct', memberIds: [character.id] }),
        speaker: character, characters: [character], recentMessages: [avatarCall ? chatVoice : call],
        mediaCapabilities: { image: false, audio: true }, avatarCall });
      expect(prompt).toContain('逐渐放松');
      expect(prompt).toContain('voiceDelivery');
      expect(prompt).not.toContain('我想起来');
    }
  });

  it('clears manual delivery when the corresponding audio is removed', () => {
    cacheSpeechPlayback('read-test', 'data:audio/wav;base64,AAA=', 2, undefined, { voiceStyle: style });
    expect(cachedReading('read-test')?.voiceStyle).toBe(style);
    clearCachedSpeechPlayback('read-test');
    expect(cachedReading('read-test')).toBeUndefined();
  });
});
