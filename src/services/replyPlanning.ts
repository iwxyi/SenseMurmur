const two = (n: number) => String(n).padStart(2, '0');

export function dayKey(value: string) {
  const match = /^(\d{4})([-/.年])(\d{1,2})([-/.月])(\d{1,2})(日?)$/.exec(value.trim());
  if (!match) return '';
  const [, year, sep, month, end, day, suffix] = match;
  if (sep === '年' ? end !== '月' : sep !== end || suffix) return '';
  const iso = year + '-' + two(+month) + '-' + two(+day);
  const date = new Date(iso + 'T00:00:00Z');
  return +year >= 1000 && Number.isFinite(date.getTime()) && date.toISOString().startsWith(iso) ? iso : '';
}

export function changeDay(value: string, iso: string) {
  if (!dayKey(iso)) return value;
  const [year, month, day] = iso.split('-');
  const source = value.trim();
  const sep = source[4] ?? '-';
  if (sep === '年') return year + '年' + Number(month) + '月' + Number(day) + '日';
  return [year, month, day].join(sep);
}

export function monthDays(month: string) {
  const first = new Date(month + '-01T00:00:00Z');
  const offset = (first.getUTCDay() + 6) % 7;
  first.setUTCMonth(first.getUTCMonth() + 1, 0);
  return Array.from({ length: offset + first.getUTCDate() }, (_, i) =>
    i < offset ? '' : month + '-' + two(i - offset + 1));
}

export function planColumns(headers: string[], rows: string[][]) {
  const status = headers.findIndex(header => /^(?:任务状态|当前状态|状态|阶段|进度|status|stage|phase)$/i.test(header.trim()));
  const dates = headers.flatMap((_, i) =>
    rows.some(row => dayKey(row[i])) && rows.every(row => !row[i].trim() || dayKey(row[i])) ? [i] : []);
  // Each card offers the same destinations. Avoid a quadratic menu for
  // columns containing free-form notes or percentages instead of stages.
  const stages = new Set(rows.map(row => row[status]));
  return { status: stages.size <= 12 ? status : -1, dates };
}

export function lanes(original: string[][], rows: string[][], column: number) {
  const values = [...new Set([...original, ...rows].map(row => row[column]))];
  for (const defaults of [['待办', '进行中', '已完成'], ['To do', 'In progress', 'Done']]) {
    if (values.every(value => !value || defaults.includes(value))) return values.includes('') ? [...defaults, ''] : defaults;
  }
  return values;
}

export function choiceFeedback(labels: string[], selected: number[], scores: number[]) {
  const lines: string[] = [];
  if (selected.length) {
    lines.push(selected.length === 1 ? '我的选择' : '我的选择（按优先级排列）');
    selected.forEach((index, order) => lines.push((order + 1) + '. ' + labels[index]));
  }
  if (scores.some(Boolean)) {
    lines.push('我的评分（满分 5 分）');
    scores.forEach((score, i) => { if (score) lines.push(labels[i] + '：' + score + ' 分'); });
  }
  return lines.join('\n');
}
