import { readAvatarCallPerformance, type AvatarCallPerformance } from './avatarCall';

export type PrepareCallVoice = (text: string, expression: AvatarCallPerformance) => void;

// Only the ordered, single-message reaction prefix is eligible. Never infer a
// missing style from an incomplete string or search inside the spoken content.
const speechPrefix = /^\s*\{\s*"messages"\s*:\s*\[\s*\{\s*"content"\s*:\s*"(?:[^"\\]|\\.)*"\s*\}\s*\]\s*,\s*"reactionOnly"\s*:\s*true\s*,\s*"avatarPerformance"\s*:\s*\{\s*"voiceStyle"\s*:\s*(?:null|"(?:[^"\\]|\\.)*")\s*,\s*"voiceDelivery"\s*:\s*(?:null|\{[^{}]*\})\s*(?=[,}])/u;

export function readCallSpeechPrefix(raw: string) {
  if (raw.length > 2400 || !raw.includes('"voiceDelivery"')) return;
  const prefix = speechPrefix.exec(raw)?.[0];
  if (!prefix) return;
  try {
    const parsed = JSON.parse(prefix + '}}') as { messages: [{ content: string }]; avatarPerformance: unknown };
    const text = parsed.messages[0].content.trim();
    if (text && text.length <= 1600) return { text, expression: readAvatarCallPerformance(parsed.avatarPerformance) };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    // Invalid JSON is handled by the normal complete-response validator.
  }
}

export function callVoiceKey(text: string, expression: AvatarCallPerformance) {
  return JSON.stringify([text, expression.voiceStyle, expression.voiceDelivery?.pace, expression.voiceDelivery?.loudness]);
}
