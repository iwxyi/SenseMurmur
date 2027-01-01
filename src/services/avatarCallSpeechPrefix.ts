import { readAvatarCallPerformance, type AvatarCallPerformance } from './avatarCall';

export type PrepareCallVoice = (text: string, expression: AvatarCallPerformance) => void;

// Require one complete reaction and both delivery fields. Providers may
// swap the two voice keys. Never infer missing fields from partial JSON.
// Some compatible providers put delivery first or after messages. Accept
// only an explicit send there, never skip unknown state or tool fields.
const send = /"delivery"\s*:\s*"send"\s*,\s*/u;
const message = /"messages"\s*:\s*\[\s*\{\s*"content"\s*:\s*"(?:[^"\\]|\\.)*"\s*\}\s*\]\s*,\s*/u;
const reaction = /"reactionOnly"\s*:\s*true\s*,\s*/u;
const performanceStart = /"avatarPerformance"\s*:\s*\{\s*/u;
const head = new RegExp('^\\s*\\{\\s*(?:' + [
  [message, reaction], [send, message, reaction], [message, send, reaction], [message, reaction, send],
  [reaction, message],
].map(fields => fields.map(field => field.source).join('')).join('|') + ')' + performanceStart.source, 'u');
const style = /"voiceStyle"\s*:\s*(?:null|"(?:[^"\\]|\\.)*")/u;
const delivery = /"voiceDelivery"\s*:\s*(?:null|\{[^{}]*\})/u;
// A model can interleave a gesture with the two voice keys. Skip only
// complete gesture fields, never scene references or arbitrary JSON.
const gesture = /(?:"action"\s*:\s*(?:null|"(?:[^"\\]|\\.)*")|"actionScope"\s*:\s*(?:null|"self")|"actionTiming"\s*:\s*(?:null|"listening"|"speaking")|"actionSeconds"\s*:\s*(?:null|\d+))/u;
const gestures = '(?:' + gesture.source + '\\s*,\\s*){0,4}';
const between = '\\s*,\\s*' + gestures;
const speechPrefix = new RegExp(head.source + gestures + '(?:' +
  style.source + between + delivery.source + '|' +
  delivery.source + between + style.source + ')\\s*(?=[,}])', 'u');

export function readCallSpeechPrefix(raw: string) {
  if (raw.length > 2400 || !raw.includes('"voiceDelivery"')) return;
  const prefix = speechPrefix.exec(raw)?.[0];
  if (!prefix) return;
  try {
    const parsed = JSON.parse(prefix + '}}') as { messages: [{ content: string }]; avatarPerformance: Pick<AvatarCallPerformance, 'voiceStyle' | 'voiceDelivery'> };
    const text = parsed.messages[0].content.trim();
    if (text && text.length <= 1600) return { text, expression: readAvatarCallPerformance({
      voiceStyle: parsed.avatarPerformance.voiceStyle, voiceDelivery: parsed.avatarPerformance.voiceDelivery,
    }) };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    // Invalid JSON is handled by the normal complete-response validator.
  }
}

export function callVoiceKey(text: string, expression: AvatarCallPerformance) {
  return JSON.stringify([text, expression.voiceStyle, expression.voiceDelivery?.pace, expression.voiceDelivery?.loudness]);
}
