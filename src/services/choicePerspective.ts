import type { HistoryExcerpt } from './memoryHistory';

// Never inject an old choice or its object. Only the consideration behind it
// may carry across topics, and only inside the pair that expressed it.
const objects = [
  ['坏了能否修好、长久用下去', /能修|好修|可以修|自己修|能换|修得好|耐用|用得久|容易修/],
  ['出门携带是否省事', /便携|轻便|轻巧|能折叠|随身带|方便带|好携带|不占地方/],
  ['长期用着是否舒适', /舒服|舒适|不累|不硌|不夹|不刺眼|不磨脚/],
  ['有没有自己动手调整的余地', /可调|自己改|自己动手|自由搭配|能定制/],
  ['日常维护是否省心', /好清洗|方便打理|好打理|好清理|容易清洗|省心/],
  ['日常花费是否值得', /性价比|省钱|省电|实惠|划算/],
] as const;

const approaches = [
  ['能否先做个小尝试再决定', /先试|小步试|试一小步|先做个样|试一版/],
  ['准备工作是否做足', /先弄清|先查清|先规划|先列计划|先做计划|准备充分/],
  ['以后还有没有调整的余地', /留点余地|留条退路|能回头|可以反悔|可逆/],
  ['别人是否也愿意参与', /先问问|先征求|对方愿意|别人愿意/],
] as const;

export type ChoicePerspective = typeof objects[number][0] | typeof approaches[number][0];

export function weighingPlans(text: string) {
  return /先.{1,22}还是|要不要先|怎么安排|两种做法|两个方案|两种办法|两条路/.test(text);
}

export function choicePerspective(rows: HistoryExcerpt[], room: string, now: number, current: string): ChoicePerspective | undefined {
  if (/分手|辞职|离婚|择校|结婚|看病|就医|治疗|手术|贷款|投资/.test(current)) return;
  const considerations = weighingPlans(current) ? approaches : objects;
  const day = 86400000;
  const days = new Map<ChoicePerspective, Set<string>>();
  const seen = new Set<string>();
  const recent = rows.filter(r => r.chatId === room && r.speaker === 'ai' && !r.partial
    && r.timestamp < now && now - r.timestamp <= 120 * day && r.text.length <= 180)
    .sort((a,b) => b.timestamp - a.timestamp).slice(0,64);
  for (const row of recent) {
    const line = row.text.trim();
    if (/[“”「」『』"？?]|假如|如果|要是|听说|你说|他说|她说|开玩笑|我喜欢你|我看你/.test(line)) continue;
    if (/^我(?:现在|后来|最近)?(?:不再(?:看重|喜欢|优先|在意|选)|改主意了|换了想法)/.test(line)) break;
    if (!/^我(?:自己|倒是|还是|更|会|比较|宁可|宁愿|最|优先|只){0,2}(?:选|挑|喜欢|在意|看重|看|重视|倾向|习惯|偏向|愿意)/.test(line)
      || /不(?:要|在意|喜欢|看重|选|考虑|倾向|能|愿意|觉得)|没必要|不要紧|并非|无所谓|不重要|谈不上|而不是/.test(line)) continue;
    const hits = considerations.filter(([,pattern]) => pattern.test(line));
    if (hits.length !== 1 || seen.has(line)) continue;
    seen.add(line);
    const label = hits[0][0];
    const dates = days.get(label) ?? new Set<string>();
    if (!dates.size && now - row.timestamp > 60 * day) continue;
    dates.add(new Date(row.timestamp).toDateString());
    days.set(label, dates);
    if (dates.size >= 2) return label;
  }
}
