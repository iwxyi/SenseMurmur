function relativeDay(dateText: string, invitedAt: number) {
  const date = new Date(invitedAt);
  if (!Number.isFinite(date.getTime())) return;
  const weekday = /周|星期/.test(dateText) ? '一二三四五六日'.indexOf(dateText.slice(-1).replace('天','日')) : -1;
  const offset = weekday < 0 ? ['今天','明天','后天'].indexOf(dateText)
    : weekday - (date.getDay()+6)%7 + (dateText.startsWith('下') ? 7 : 0);
  if (offset < 0) return;
  date.setDate(date.getDate()+offset);
  return date;
}

// Resolve only an explicit day + part of day from an already committed
// invitation. No estimated duration or elapsed time proves attendance.
export const outingDay = /(今天|明天|后天|[这本下]?(?:周|星期)[一二三四五六日天])\s*(早上|上午|中午|下午|傍晚|晚上)|([今明后])([早晚])(?!些|点|到|退|了)/;
export function outingWindow(quote: string, invitedAt: number) {
  const time = quote.match(outingDay);
  if (time && outingDay.test(quote.slice((time.index || 0)+time[0].length))) return;
  if (!time || /改天|或者|再说|取消|等.{0,10}(?:到货|收到|到了)|如果|要是|[一二三四五六七八九十两0-9]点|\d[:：]\d/.test(quote)) return;
  const date = relativeDay(time[1] || time[3] + '天', invitedAt);
  if (!date) return;
  const period = time[2] || (time[4] === '早' ? '早上' : '晚上');
  const hours: Record<string,number[]> = {早上:[6,10],上午:[8,12],中午:[11,14],下午:[13,18],傍晚:[17,20],晚上:[18,23]};
  const [start,end] = hours[period];
  return { from:date.setHours(start,0,0,0), until:date.setHours(end,0,0,0) };
}

// A review is a chance to reconsider, never an inferred appointment or arrival.
export function personalReviewAt(quote: string, sentAt: number) {
  const window = outingWindow(quote, sentAt);
  if (window) return window.from;
  const day = quote.match(/(?:这|本|下)(?:周|星期)[一二三四五六日天]/g);
  if (day?.length !== 1 || /今天|明|后天|改天|或|再说|取消|等|如果|要是|早|午|晚|点|[:：]/.test(quote)) return;
  return relativeDay(day[0], sentAt)?.setHours(8, 0, 0, 0);
}
