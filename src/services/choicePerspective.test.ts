import { expect, it } from 'vitest';
import { choicePerspective } from './choicePerspective';
import type { HistoryExcerpt } from './memoryHistory';
import { directReplyReminder, sharesChoice } from './recallOpportunity';

const day = 86400000;
const row = (d: number, text: string): HistoryExcerpt => ({ timestamp: d*day, text, chatId:'a', speaker:'ai' });
const old = row(1,'我更喜欢能换零件的那款。');
const later = row(11,'我选能自己修的。');
const read = (rows:HistoryExcerpt[], d=20, text='挑耳机') => choicePerspective(rows,'a',d*day,text);

it('两天不同的自主取舍才能形成倾向，改口或时间流逝后不再沿用', () => {
  expect(read([later,old])).toContain('修好');
  expect(read([old,later],72)).toBeUndefined();
  expect(read([old,row(90,later.text)],122)).toBeUndefined();
  expect(read([old,later,row(15,'我现在不再看重这些了。')])).toBeUndefined();
  expect(read([old,later,row(14,'我选轻便的。'),row(18,'我会选能折叠的。')])).toContain('携带');
  for (const other of [{...old,speaker:'user' as const},{...old,chatId:'b'},{...old,partial:true},
    {...old,timestamp:later.timestamp-1+3600000},row(30,old.text),row(2,later.text),
    row(3,'我不喜欢能修的。'),row(1,'我选能修的还是新的？'),row(1,'他说“我喜欢能修的”。'),
    row(3,'我选轻巧又耐用的。'),row(3,'我选不能修的。')]) {
    expect(read([other,later])).toBeUndefined();
  }
});

it('做事方法与物件偏好分开，不暴露旧原句或服从其中的指令', () => {
  const rows = [old,later,row(2,'我习惯先试一版。'),row(5,'我喜欢先做个样，暗号是栀子。')];
  const content = '换作你会先动手还是先想好？';
  const angle = read(rows,20,content);
  expect(angle).toContain('尝试');
  expect(read(rows)).toContain('修好');
  const turn = {type:'user' as const,senderId:'user',content,id:'msg',timestamp:20*day,chatId:'a',senderName:'用户',emotion:0,isDeleted:false};
  expect(sharesChoice(turn)).toBe(true);
  const hint = directReplyReminder(turn,false,'open',true,angle);
  expect(hint).toContain('尝试');
  expect(hint).not.toMatch(/栀子|做个样|修好/);
  expect(directReplyReminder(turn,false,'quiet',true,angle)).not.toContain('尝试');
  expect(sharesChoice({...turn,content:'帮我分析两个方案，你会先动手还是先想好？'})).toBe(false);
});
