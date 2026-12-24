import type { CompanionshipPhase, UserProfileMemoryEventItem } from '../types/companionship';
import type { Message } from '../types/message';

const forms = {
  playful: ['喜欢轻松打趣', /打趣|玩笑|调侃|吐槽|逗我|接梗|贫嘴/],
  sincere: ['希望认真回应', /认真|正经|真诚|感受|打趣|玩笑|调侃|逗我/],
  brief: ['偏好简短接话', /简短|短短|一句|短句|精简|言简意赅/],
  vivid: ['喜欢形象的表达', /比喻|画面感|形象|生动/],
  plain: ['喜欢直白表达', /直说|直接|直白|别绕|不绕/],
} as const;
type Form = keyof typeof forms;

export function mayGiveReplyFeedback(text: string) {
  return /喜欢|习惯|以后|往后|希望|就好|更爱|别再/.test(text)
    && Object.values(forms).some(([,pattern]) => pattern.test(text));
}

export function replyFeedback(raw: unknown, message: Message): UserProfileMemoryEventItem | undefined {
  if (message.type !== 'user' || message.senderId !== 'user' || !raw || typeof raw !== 'object') return;
  const { form, evidence, confidence } = raw as Record<string, unknown>;
  if (typeof form !== 'string' || !Object.hasOwn(forms, form) || typeof confidence !== 'number'
    || !(confidence >= .8 && confidence <= 1) || typeof evidence !== 'string' || evidence.length > 140
    || !message.content.replace(/“[^”]*”|「[^」]*」|"[^"]*"/gu, '').includes(evidence)
    || /如果|假如|要是|转述|他说|她说|这次先|今天先|[?？]/.test(message.content)) return;
  const key = form as Form;
  const [text, pattern] = forms[key];
  if (!pattern.test(evidence) || !mayGiveReplyFeedback(evidence)
    || /(?:生气|难过|开心|报喜|工作|求助|讲故事|开会|上课)(?:的时候|时)|仅限|只有|这次|这回|今天就/.test(evidence)
    || !/你|咱俩|跟我|逗我|拿我|回我/.test(message.content)) return;
  if (/不喜欢|别|不要|不想|不爱/.test(message.content) &&
    !(key === 'sincere' && /(?:别|不喜欢|不要|不想).{0,8}(?:打趣|玩笑|调侃|逗我)/.test(evidence))) return;
  return { kind: 'preference', text, evidence, confidence, replyStyle: key };
}

// Only the current run of compatible feedback counts. A reversal or revocation
// cuts the run, so an older style cannot reappear when the new one fades.
export function pairVoice(samples: UserProfileMemoryEventItem[], phase: CompanionshipPhase, turn: Message) {
  if (!samples.length || /以后|往后|不喜欢|不要|别再|别拿|认真点|难过|难受|失落|心烦|害怕|不舒服|没劲|生病|去世|受伤/.test(turn.content)
    || ['cooling','crisis','reconciling'].includes(phase)) return '';
  const latest = samples.findLast(sample => (sample.observedAt ?? 0) < turn.timestamp);
  if (!latest?.replyStyle || !Object.hasOwn(forms, latest.replyStyle)) return '';
  const days = new Set<string>();
  let requested = false;
  for (let i = samples.length - 1; i >= 0; --i) {
    const sample = samples[i];
    const age = turn.timestamp - (sample.observedAt ?? 0);
    if (age <= 0) continue;
    if (sample.replyStyle !== latest.replyStyle || age >= 90 * 86400000) break;
    days.add(new Date(sample.observedAt!).toDateString());
    requested ||= /以后|往后|平时|每次|咱俩闲聊/.test(sample.evidence);
  }
  if (!requested && days.size < 2) return '';
  switch (latest.replyStyle) {
    case 'playful':
      return requested || !['stranger','curious'].includes(phase)
        ? '轻松时顺手接个梗，逗趣落在事上，不笑人，不替对方编动机。' : '';
    case 'sincere': return '认真接话，不打趣。说自己的想法，省掉听后感套话，不替人找补。';
    case 'brief': return '沿用你俩简短的节奏，省去铺垫和解释。';
    case 'vivid': return '合适时用你自己的小比喻，不补写现场。';
    case 'plain': return '照你俩的习惯直说想法，不绕弯或代下结论。';
  }
}
