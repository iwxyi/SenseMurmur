export function taskFeedback(labels: string[], checked: boolean[]) {
  return ['清单进度（已完成 ' + checked.filter(Boolean).length + '/' + labels.length + '）',
    ...labels.map((label, index) => (checked[index] ? '- [x] ' : '- [ ] ') + label)].join('\n');
}

export function tableFeedback(headers: string[], original: string[][], rows: string[][], selected: number[]) {
  const lines = rows.flatMap((row, index) => {
    if (selected.length && !selected.includes(index)) return [];
    const fields = row.flatMap((value, column) => {
      const before = original[index][column];
      if (before !== value) return [headers[column] + '：' + (before || '空') + ' → ' + (value || '空')];
      return selected.length ? [headers[column] + '：' + value] : [];
    });
    if (!fields.length) return [];
    const label = !selected.length && row[0] && row[0] === original[index][0] ? '（' + row[0] + '）' : '';
    return ['第 ' + (index + 1) + ' 行' + label + ' ' + fields.join('，')];
  });
  return lines.length ? [selected.length ? '我选择了以下内容' : '我修改了以下内容', ...lines].join('\n') : '';
}

export function chartSeries(rows: string[][], column: number) {
  const values = rows.map(row => row[column].trim());
  const unit = values[0]?.endsWith('%') ? '%' : '';
  if (!values.length || !values.every(value => /^[-+]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?%?$/.test(value)
    && value.endsWith('%') === Boolean(unit))) return null;
  const numbers = values.map(value => Number(value.replace(/[,%]/g, '')));
  if (!numbers.every(Number.isFinite)) return null;
  const min = Math.min(0, ...numbers), max = Math.max(0, ...numbers);
  const range = max - min || 1;
  if (!Number.isFinite(range)) return null;
  return numbers.map(value => ({
    left: (Math.min(value, 0) - min) / range * 100,
    width: Math.abs(value) / range * 100,
  }));
}

export function tableCsv(rows: string[][]) {
  return '\uFEFF' + rows.map(row => row.map(cell => {
    const value = /^\s*[=+@-]/.test(cell) && !/^-?\d+(?:\.\d+)?$/.test(cell) ? "'" + cell : cell;
    return '"' + value.replaceAll('"', '""') + '"';
  }).join(',')).join('\r\n');
}
