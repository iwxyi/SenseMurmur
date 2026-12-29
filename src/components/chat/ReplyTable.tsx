import { useContext, useMemo, useState, type ReactNode } from 'react';
import { Box, Button, Checkbox, Dialog, DialogActions, DialogContent, DialogTitle, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { chartSeries, tableCsv, tableFeedback } from '../../services/replyData';
import { downloadChatFile } from '../../services/chatFileTransfer';
import { ReplyContext, ReplySource } from './replyContext';
import { planColumns } from '../../services/replyPlanning';
import { ReplyCalendar, StatusBoard } from './ReplyPlan';

const modes = ['表格', '卡片', '对比', '时间轴', '图表', '看板', '日历'] as const;
type Mode = typeof modes[number];

export default function ReplyTable({ headers, original, cells, storageKey, imported, onAdded }: {
  imported?: boolean; onAdded?: () => void;
  headers: string[]; original: string[][]; cells: ReactNode[][]; storageKey: string;
}) {
  const context = useContext(ReplyContext)!;
  const source = useContext(ReplySource);
  const office = imported || context.enabled('office', source?.actor);
  const [exporting, setExporting] = useState(false);
  const [data, setData] = useState(() => context.cache.table(storageKey, original));
  const { rows, selected } = data;
  const [view, setView] = useState<Mode>('表格');
  const [dateColumn, setDateColumn] = useState(-1);
  const [previous, setPrevious] = useState<typeof data>();
  const { status, dates } = useMemo(() => planColumns(headers, rows), [headers, rows]);
  const dateField = dates.includes(dateColumn) ? dateColumn : dates[0];
  const [column, setColumn] = useState(1);
  const [edit, setEdit] = useState<{ index: number; cells: string[] }>();
  const [notice, setNotice] = useState(data.notice);
  const series = useMemo(() => headers.map((_, i) => i ? chartSeries(rows, i) : null), [headers, rows]);
  const numeric = series.findIndex(Boolean);
  const available = modes.filter(item => {
    if (item === '日历') return dates.length > 0;
    if (item === '看板') return status >= 0 && headers.length > 1 && rows.length > 0;
    if (item === '图表') return numeric > 0;
    return true;
  });
  const mode = available.includes(view) ? view : '表格';
  const field = series[column] ? column : numeric;
  const shown = rows.map((_, index) => index).filter(i => !selected.length || selected.includes(i));
  const output = [headers, ...shown.map(i => rows[i])];
  const feedback = imported ? output.map(row => row.join('\t')).join('\n') : tableFeedback(headers, original, rows, selected);

  function update(next: Pick<typeof data, 'rows' | 'selected'>, undo = false) {
    setPrevious(undo ? undefined : data);
    const saved = context.cache.saveTable(storageKey, original, next.rows, next.selected);
    setData({ ...next, notice: '' });
    setNotice(saved ? '' : '改动仅保留到离开会话。');
  }
  function replaceRow(index: number, values: string[]) {
    if (values.every((v, j) => v === rows[index][j])) return;
    const next = rows.map((row, i) => i === index ? values : row);
    if (mode === '图表' && !chartSeries(next, field)) setView('卡片');
    update({ rows: next, selected: selected.length && !selected.includes(index) ? [...selected, index] : selected });
  }
  function move(index: number, value: string) {
    const target = mode === '看板' ? status : dateField;
    replaceRow(index, rows[index].map((v, j) => j === target ? value : v));
  }
  function actions(i: number) { return <>{check(i)}{editRow(i)}</>; }
  function select(i: number) {
    update({ rows, selected: selected.includes(i) ? selected.filter(id => id !== i) : [...selected, i] });
  }
  function check(i: number) {
    return <Checkbox size="small" sx={{ p: 0.5 }} checked={selected.includes(i)} onChange={() => select(i)}
      slotProps={{ input: { 'aria-label': '选择第 ' + (i + 1) + ' 行' } }} />;
  }
  function editRow(i: number) {
    return <Button size="small" sx={{ minWidth: 42 }} aria-label={'编辑第 ' + (i + 1) + ' 行'}
      onClick={() => setEdit({ index: i, cells: rows[i] })}>编辑</Button>;
  }
  return <Box onClick={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()}
    sx={{ minWidth: 0, my: 1, '& td, & th': { verticalAlign: 'middle' } }}>
    <Stack direction="row" sx={{ alignItems: 'center', flexWrap: 'wrap', gap: 0.5, mb: 0.5 }}>
      <TextField select size="small" variant="standard" value={mode} onChange={e => setView(e.target.value as Mode)}
        slotProps={{ select: { inputProps: { 'aria-label': '切换表格视图' } } }}>
        {available.map(item => <MenuItem key={item} value={item}>{item}</MenuItem>)}
      </TextField>
      {mode === '日历' && dates.length > 1 && <TextField select variant="standard" size="small" value={dateField}
        slotProps={{ select: { inputProps: { 'aria-label': '日期列' } } }} sx={{ maxWidth: '48%' }}
        onChange={e => setDateColumn(Number(e.target.value))}>
        {dates.map(i => <MenuItem key={i} value={i}>{headers[i]}</MenuItem>)}
      </TextField>}
      {mode === '图表' && <TextField select size="small" variant="standard" value={field} sx={{ maxWidth: '48%' }}
        slotProps={{ select: { inputProps: { 'aria-label': '图表指标' } } }} onChange={e => setColumn(Number(e.target.value))}>
        {headers.map((header, i) => series[i] && <MenuItem key={i} value={i}>{header}</MenuItem>)}
      </TextField>}
      <Typography variant="caption" color="text.secondary" sx={{ ml: 'auto' }}>{selected.length ? '已选 ' + selected.length + ' 行' : rows.length + ' 行'}</Typography>
      <Button size="small" onClick={() => downloadChatFile({ name: '表格.csv', mimeType: 'text/csv;charset=utf-8',
        textContent: tableCsv(output) }, true)}>{selected.length ? '已选 CSV' : '导出 CSV'}</Button>
      {office && <Button size="small" disabled={exporting} onClick={async () => {
        setExporting(true);
        try {
          (await import('../../services/replyOffice')).downloadOffice(output);
          setNotice('已请求下载 Excel 文件');
        } catch { setNotice('导出失败，请检查单元格长度和下载权限。'); }
        finally { setExporting(false); }
      }}>{selected.length ? '已选 Excel' : '导出 Excel'}</Button>}
    </Stack>
    <Box sx={{ overflowX: 'auto', maxWidth: '100%', '& table': { minWidth: 'max-content', m: 0 }, '& td, & th': { maxWidth: '16em', whiteSpace: 'normal', overflowWrap: 'anywhere' } }}>
      {mode === '看板' ? <StatusBoard rows={rows} original={original} column={status} move={move} actions={actions} />
        : mode === '日历' ? <ReplyCalendar key={dateField} rows={rows} column={dateField} move={move} actions={actions} />
        : mode === '表格' ? <table>
        <thead><tr><th aria-label="选择" />{cells[0].map((title, j) => <th key={j}>{title}</th>)}<th>操作</th></tr></thead>
        <tbody>{rows.map((row, i) => <tr key={i} style={{ background: selected.includes(i) ? 'var(--mui-palette-action-selected)' : undefined }}>
          <td>{check(i)}</td>
          {row.map((value, j) => <td key={j}>{value === original[i][j] ? cells[i + 1][j] : <Box component="strong" color="primary.main">{value || '空'}</Box>}</td>)}
          <td>{editRow(i)}</td>
        </tr>)}</tbody>
      </table> : mode === '对比' ?
        <table><tbody>{headers.map((title, j) => <tr key={j}><th scope="row">{title}</th>{shown.map(i => <td key={i}>{rows[i][j]}</td>)}</tr>)}</tbody></table>
        : rows.map((row, i) => <Box key={i} sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.5, my: 0.5, p: 0.5,
          borderLeft: mode === '时间轴' ? 3 : 0, borderColor: 'primary.main', borderRadius: mode === '时间轴' ? 0 : 1,
          bgcolor: selected.includes(i) ? 'action.selected' : 'action.hover' }}>
          {check(i)}
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography variant="subtitle2">{row[0]}</Typography>
            {mode === '图表' ? <>
              <Box sx={{ height: 9, position: 'relative', bgcolor: 'action.hover', borderRadius: 1 }}>
                <Box sx={{ position: 'absolute', height: '100%', borderRadius: 1, bgcolor: 'primary.main',
                  left: series[field]![i].left + '%', width: series[field]![i].width + '%' }} />
              </Box>
              <Typography variant="caption">{row[field]}</Typography>
            </> : row.slice(1).map((v, j) => <Typography key={j} variant="body2"><Box component="span" sx={{ color: 'text.secondary' }}>{headers[j + 1]} · </Box>{v}</Typography>)}
          </Box>
          {editRow(i)}
        </Box>)}
    </Box>
    <Stack direction="row" sx={{ alignItems: 'center', flexWrap: 'wrap' }}>

      {previous && <Button size="small" onClick={() => update(previous, true)}>撤销</Button>}
      {selected.length > 0 && <Button size="small" onClick={() => update({ rows, selected: [] })}>清空选择</Button>}
      {feedback && <Button size="small" sx={{ ml: 'auto' }} onClick={() => {
        if (!context.composer.current?.addFeedback(feedback)) { setNotice('输入框暂不可用'); return; }
        setNotice('');
        onAdded?.();
      }}>{imported ? (selected.length ? '已选加入草稿' : '整表加入草稿') : '加入草稿'}</Button>}
    </Stack>
    {notice && <Typography role="status" variant="caption">{notice}</Typography>}
    <Dialog open={!!edit} fullWidth maxWidth="xs" onClose={() => setEdit(undefined)}>
      <DialogTitle>编辑第 {(edit?.index ?? 0) + 1} 行</DialogTitle>
      <DialogContent sx={{ display: 'grid', gap: 1, pt: 1 }}>
        {edit?.cells.map((value, j) => <TextField key={j} label={headers[j]} value={value} size="small" multiline margin="dense"
          onChange={e => setEdit({ ...edit, cells: edit.cells.map((v, k) => k === j ? e.target.value : v) })} />)}
      </DialogContent>
      <DialogActions>
        <Button onClick={() => edit && setEdit({ ...edit, cells: original[edit.index] })}>恢复原值</Button>
        <Button onClick={() => setEdit(undefined)}>取消</Button>
        <Button onClick={() => {
          if (!edit) return;
          replaceRow(edit.index, edit.cells);
          setEdit(undefined);
        }}>应用</Button>
      </DialogActions>
    </Dialog>
  </Box>;
}
