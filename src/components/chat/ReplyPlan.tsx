import { useRef, useState, type ReactNode } from 'react';
import { Box, Button, ButtonBase, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { changeDay, dayKey, lanes, monthDays } from '../../services/replyPlanning';

type PlanProps = {
  rows: string[][];
  column: number;
  move: (index: number, value: string) => void;
  actions: (index: number) => ReactNode;
};

export function StatusBoard({ rows, original, column, move, actions }: PlanProps & { original: string[][] }) {
  const dragging = useRef<number | null>(null);
  const [over, setOver] = useState<string>();
  const groups = lanes(original, rows, column);
  return <Stack direction="row" sx={{ gap: 1, alignItems: 'flex-start', pb: 1 }}>
    {groups.map(group => {
      const items = rows.flatMap((row, index) => row[column] === group ? [index] : []);
      return <Box key={group}
        onDragOver={e => {
          if (dragging.current === null) return;
          e.preventDefault();
          setOver(group);
        }}
        onDrop={e => {
          if (dragging.current === null) return;
          e.preventDefault();
          e.stopPropagation();
          move(dragging.current, group);
          dragging.current = null;
          setOver(undefined);
        }}
        sx={{ flex: '1 0 12rem', maxWidth: '18rem', bgcolor: over === group ? 'action.selected' : 'action.hover',
          borderRadius: 1.5, minHeight: 112, p: 1, overflowWrap: 'anywhere' }}>
        <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
          <Typography variant="subtitle2" sx={{ flex: 1 }}>{group || '未设置'}</Typography>
          <Typography variant="caption" color="text.secondary">{items.length}</Typography>
        </Stack>
        {items.map(i => <Box key={i} draggable onDragStart={event => {
          dragging.current = i;
          event.dataTransfer.setData('application/x-reply-card', 'move');
          event.dataTransfer.effectAllowed = 'move';
        }} onDragEnd={() => { dragging.current = null; setOver(undefined); }}
          sx={{ mt: 1, borderRadius: 1, p: 1, bgcolor: 'background.paper', color: 'text.primary', cursor: 'grab' }}>
          <Typography variant="body2" sx={{ fontWeight: 600 }}>{rows[i][column === 0 ? 1 : 0] || '第 ' + (i + 1) + ' 行'}</Typography>
          <Stack direction="row" sx={{ mt: 0.5, alignItems: 'center', flexWrap: 'wrap', gap: 0.25 }}>
            {actions(i)}
            <TextField select size="small" variant="standard" value={group} sx={{ flex: 1, minWidth: 70, maxWidth: '100%' }}
              slotProps={{ select: { displayEmpty: true, inputProps: { 'aria-label': '移动第 ' + (i + 1) + ' 行' } } }}
              onChange={e => move(i, e.target.value)}>
              {groups.map(value => <MenuItem key={value} value={value}>{value || '未设置'}</MenuItem>)}
            </TextField>
          </Stack>
        </Box>)}
        {!items.length && <Typography variant="caption" color="text.secondary">可拖入任务</Typography>}
      </Box>;
    })}
  </Stack>;
}

export function ReplyCalendar({ rows, column, move, actions }: PlanProps) {
  const days = rows.map(row => dayKey(row[column]));
  const months = [...new Set(days.filter(Boolean).map(day => day.slice(0, 7)))].sort();
  const [focus, setFocus] = useState<string | null>(null);
  const [changing, setChanging] = useState<number>();
  const current = focus === '' && days.includes('') ? '' : focus && days.includes(focus) ? focus : days.filter(Boolean).sort()[0];
  const month = current?.slice(0, 7) || months[0];
  if (!month) return <Typography variant="body2">没有完整日期，请在表格中填写日期。</Typography>;
  const choose = (day: string) => {
    if (changing !== undefined) {
      move(changing, changeDay(rows[changing][column], day));
      setChanging(undefined);
    }
    setFocus(day);
  };
  return <Box sx={{ maxWidth: 420, mx: 'auto', py: 0.5 }}>
    <Stack direction="row" sx={{ alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
      <TextField select variant="standard" size="small" value={month}
        slotProps={{ select: { inputProps: { 'aria-label': '查看月份' } } }}
        onChange={e => setFocus(days.filter(day => day.startsWith(e.target.value)).sort()[0])}>
        {months.map(m => <MenuItem key={m} value={m}>{m}</MenuItem>)}
      </TextField>
      {changing === undefined && days.includes('') && <Button size="small" onClick={() => choose('')}>未排期</Button>}
      {changing !== undefined && <Button size="small" onClick={() => setChanging(undefined)}>取消改期</Button>}
    </Stack>
    {changing !== undefined && <Typography variant="caption" color="primary">点击新日期，或在下方输入日期</Typography>}
    <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0,1fr))', my: 1, rowGap: 0.25 }}>
      {[...'一二三四五六日'].map(d => <Typography key={d} variant="caption" align="center" color="text.secondary">{d}</Typography>)}
      {monthDays(month).map((day, i) => {
        if (!day) return <span key={i} />;
        const count = days.filter(value => value === day).length;
        return <ButtonBase key={day} aria-label={day + '，' + count + ' 项'} aria-pressed={day === current}
          disabled={!count && changing === undefined} onClick={() => choose(day)}
          sx={{ minHeight: 34, fontSize: 13, borderRadius: 1, flexDirection: 'column',
            color: day === current ? 'primary.contrastText' : count ? 'primary.main' : 'text.secondary',
            bgcolor: day === current ? 'primary.main' : count ? 'action.selected' : 'transparent',
            '&.Mui-disabled': { opacity: 0.65 }, '&:hover, &:focus-visible': { outline: '1px solid currentColor' } }}>
          {Number(day.slice(-2))}
          <Box sx={{ height: 4, width: 4, borderRadius: '50%', bgcolor: count ? 'currentColor' : 'transparent' }} />
        </ButtonBase>;
      })}
    </Box>
    {rows.map((row, i) => (changing === undefined ? days[i] === current : i === changing) && <Box key={i} sx={{ borderTop: 1, borderColor: 'divider', py: 0.75 }}>
      <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{row.filter((v,j) => j !== column && v).join(' · ') || '第 ' + (i + 1) + ' 行'}</Typography>
      <Stack direction="row" sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
        {changing === undefined ? <>{actions(i)}<Button size="small" sx={{ ml: 'auto' }} onClick={() => setChanging(i)}>改期</Button></>
          : <ChangeDate key={i} initial={days[i]} choose={choose} />}
      </Stack>
    </Box>)}
  </Box>;
}

function ChangeDate({ initial, choose }: { initial: string; choose: (day: string) => void }) {
  const [date, setDate] = useState(initial);
  return <>
    <TextField type="date" size="small" value={date} onChange={e => setDate(e.target.value)}
      slotProps={{ htmlInput: { 'aria-label': '新日期' } }} />
    <Button disabled={!dayKey(date) || date === initial} size="small" onClick={() => choose(date)}>确定</Button>
  </>;
}
