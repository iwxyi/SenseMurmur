import type { Message, MessageMetadata } from '../types/message';
import { isSharedAvatarCallMessage, readAvatarCallPerformance } from './avatarCall';
import { sanitizeUserFacingText } from './displayTextSanitizer';

export type CallExpression = NonNullable<MessageMetadata['callExpression']>;
const emotions = ['happy', 'angry', 'sad', 'neutral', 'surprise'];
export function performanceTags(value: unknown): CallExpression | undefined {
  const { voiceStyle, voiceDelivery, action, actionTiming } = readAvatarCallPerformance(value);
  if (voiceStyle || voiceDelivery || action) return { voiceStyle, voiceDelivery, action, actionTiming };
}

export function expressionLabel(message: Message, current = false) {
  if (!isSharedAvatarCallMessage(message)) return '';
  const cues = message.metadata?.callExpression;
  const clean = (value: unknown) => typeof value === 'string'
    ? sanitizeUserFacingText(value).replace(/[\r\n]+/g, ' ').slice(0, 240) : '';
  if (message.type === 'user') return [
    cues?.emotion && !(current && cues.emotion === 'neutral') && emotions.includes(cues.emotion) && cues.emotion,
    clean(cues?.sound), Number.isFinite(cues?.pitchSpan) && '音高跨度约' + cues?.pitchSpan + '半音',
    Number.isFinite(cues?.volumeSpan) && '音量跨度约' + cues?.volumeSpan + 'dB',
  ].filter(Boolean).join('，');
  const tags = performanceTags(cues);
  const fallback = message.metadata?.attachments?.find(item => item.status === 'ready' && item.ttsStyle);
  return [clean(tags?.voiceStyle || fallback?.ttsStyle), tags?.voiceDelivery?.pace, tags?.voiceDelivery?.loudness,
    tags?.action && (tags.actionTiming === 'listening' ? '倾听动作意图 ' : '动作意图 ') + clean(tags.action)].filter(Boolean).join('，');
}

// The caller supplies only branch-visible messages. Never mutate text used for captions or evidence.
export function expressionHistory(messages: Message[]) {
  const entries = messages.slice(-12).flatMap(message => {
    const current = message === messages.at(-1) && message.type === 'user';
    const label = expressionLabel(message, current);
    if (!label) return [];
    const then = new Date(message.timestamp);
    const time = current ? '本轮'
      : Number.isFinite(then.getTime()) ? then.toISOString().slice(0, 16) + ' UTC' : '此前';
    return [[time, message.type === 'user' ? '来电者' : '角色', message.content.slice(0, 60), label]];
  }).slice(-5);
  return entries.length ? '演绎线索（仅供理解，不照读）。声音识别可能误判，动作意图不证明已经发生。结合时间、性格、关系和上下文自主理解，允许情绪自然延续或转变。' + JSON.stringify(entries) : '';
}
