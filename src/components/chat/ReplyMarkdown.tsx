import { blockKey } from '../../services/replyCache';
import { Children, createContext, isValidElement, useContext, useState, type ReactNode, type ReactElement } from 'react';
import { Box, Button, Checkbox, LinearProgress, Stack, Typography } from '@mui/material';
import type { ExtraProps } from 'react-markdown';
import { taskFeedback } from '../../services/replyData';
import { ReplyContext, ReplySource } from './replyContext';
import ReplyOutline from './ReplyOutline';
import type { OutlineNode } from '../../services/replyOutline';
import ReplyChoices from './ReplyChoices';
import ReplyTable from './ReplyTable';

type Part = ReactElement<{ children?: ReactNode; checked?: boolean; type?: string }>;
function elements(children: ReactNode) {
  return Children.toArray(children).filter((child): child is Part => isValidElement(child));
}
function plain(children: ReactNode): string {
  return Children.toArray(children).map(child => isValidElement<Part['props']>(child)
    ? plain(child.props.children) : String(child)).join('').trim();
}

type BlockProps = ExtraProps & { children?: ReactNode; className?: string; start?: number };

export function MarkdownTable({ children, node }: BlockProps) {
  const context = useContext(ReplyContext);
  const source = useContext(ReplySource);
  const standard = <Box sx={{ width: '100%', minWidth: 0, maxWidth: '100%', overflowX: 'auto', WebkitOverflowScrolling: 'touch' }}>
    <table>{children}</table>
  </Box>;
  if (!source || !context?.enabled('tables', source.actor)) return standard;
  const cells = elements(children).flatMap(section => elements(section.props.children)).map(row =>
    elements(row.props.children).map(cell => cell.props.children));
  if (cells.length < 2 || !cells[0].length || cells.some(row => row.length !== cells[0].length)) return standard;
  const [headers, ...original] = cells.map(row => row.map(plain));
  const storageKey = blockKey(source.block, node?.position?.start.offset, JSON.stringify([headers, original]));
  return <ReplyTable key={storageKey} storageKey={storageKey} headers={headers} original={original} cells={cells} />;
}

function readOutline(items: Part[], parent: number, nodes: OutlineNode[]): boolean {
  for (const item of items) {
    const parts = Children.toArray(item.props.children);
    const nested = elements(parts).filter(el => el.type === MarkdownList);
    if (nested.length > 1 || elements(parts).some(el => el.type === 'input')) return false;
    const label = plain(parts.filter(part => !isValidElement(part) || part.type !== MarkdownList)).replace(/\s+/g, ' ');
    if (!label || label.length > 240 || nodes.length >= 64) return false;
    const id = nodes.push({ label, parent }) - 1;
    if (nested.length && !readOutline(elements(nested[0].props.children), id, nodes)) return false;
  }
  return true;
}

const InList = createContext(false);

export function MarkdownList({ children, node, ...props }: BlockProps) {
  const context = useContext(ReplyContext);
  const source = useContext(ReplySource);
  const Tag = node?.tagName === 'ol' ? 'ol' : 'ul';
  const nested = useContext(InList);
  const standard = <InList.Provider value><Tag {...props}>{children}</Tag></InList.Provider>;
  if (!source || !context) return standard;
  if (!props.className?.includes('contains-task-list')) {
    if (nested || (!context.enabled('choices', source.actor) && !context.enabled('outline', source.actor))) return standard;
    const childrenList = elements(children);
    if (childrenList.some(item => elements(item.props.children).some(child => child.type === MarkdownList))) {
      const nodes: OutlineNode[] = [];
      if (!context.enabled('outline', source.actor) || !readOutline(childrenList, -1, nodes)) return standard;
      const key = blockKey(source.block, node?.position?.start.offset, JSON.stringify(nodes));
      return <>{standard}<ReplyOutline key={key} initial={nodes} /></>;
    }
    if (!context.enabled('choices', source.actor) || childrenList.length < 2 || childrenList.length > 20) return standard;
    const choices = childrenList.map(item => plain(item.props.children));
    if (choices.some(label => !label || label.length > 240)) return standard;
    const key = blockKey(source.block, node?.position?.start.offset, JSON.stringify(['choices', choices]));
    return <>{standard}<ReplyChoices key={key} labels={choices} storageKey={key} /></>;
  }
  if (!context.enabled('tasks', source.actor)) return standard;
  const items = elements(children).map(item => Children.toArray(item.props.children));
  if (!items.length || items.some(parts => !isValidElement<Part['props']>(parts[0]) || parts[0].type !== 'input'
      || parts[0].props.type !== 'checkbox' || elements(parts).some(el => el.type === MarkdownList))) return standard;
  const initial = items.map(parts => Boolean((parts[0] as Part).props.checked));
  const labels = items.map(parts => parts.slice(1));
  const storageKey = blockKey(source.block, node?.position?.start.offset, JSON.stringify([labels.map(plain), initial]));
  return <TaskList key={storageKey} storageKey={storageKey} labels={labels} initial={initial} />;
}

function TaskList({ labels, initial, storageKey }: { labels: ReactNode[]; initial: boolean[]; storageKey: string }) {
  const context = useContext(ReplyContext)!;
  const [saved] = useState(() => context.cache.tasks(storageKey, initial));
  const [checks, setChecks] = useState(saved.checks);
  const [notice, setNotice] = useState(saved.notice);
  const done = checks.filter(Boolean).length;
  function update(next: boolean[]) {
    setNotice('');
    setChecks(next);
    if (!context.cache.saveTasks(storageKey, initial, next)) setNotice('进度仅保留到离开会话。');
  }
  return <Box sx={{ my: 1, minWidth: 0 }} onClick={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}>
    <Stack direction="row" sx={{ alignItems: 'center', gap: 1, mb: 0.5 }}>
      <LinearProgress aria-label="清单进度" variant="determinate" value={100 * done / checks.length}
        sx={{ flex: 1, height: 5, borderRadius: 5 }} />
      <Typography variant="caption">{done} / {checks.length}</Typography>
    </Stack>
    {labels.map((label, i) => <Box key={i} component="label" sx={{ display: 'flex', alignItems: 'flex-start', cursor: 'pointer', gap: 0.5 }}>
      <Checkbox size="small" sx={{ p: 0.5 }} checked={checks[i]} onChange={() => update(checks.map((v, j) => j === i ? !v : v))} />
      <Box component="span" sx={{ color: checks[i] ? 'text.secondary' : 'inherit', textDecoration: checks[i] ? 'line-through' : 'none' }}>{label}</Box>
    </Box>)}
    <Stack direction="row" sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
      <Button size="small" disabled={checks.every((v, i) => v === initial[i])} onClick={() => update(initial)}>重置</Button>
      <Button size="small" sx={{ ml: 'auto' }} onClick={() => setNotice(context.composer.current?.addFeedback(taskFeedback(labels.map(plain), checks)) ? '' : '输入框暂不可用')}>进度加入草稿</Button>
    </Stack>
    {notice && <Typography variant="caption" role="status">{notice}</Typography>}
  </Box>;
}
