import { useContext, useState, type ChangeEvent } from 'react';
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { ReplyCache } from '../../services/replyCache';
import { ReplyContext } from './replyContext';
import type { OfficePart } from '../../services/replyOffice';
import ReplyTable from './ReplyTable';

function printText(text: string) {
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0';
  document.body.append(frame);
  const win = frame.contentWindow;
  if (!win) { frame.remove(); throw new Error('打印不可用'); }
  const body = win.document.body;
  body.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.6';
  body.textContent = text;
  win.onafterprint = () => frame.remove();
  try { win.print(); }
  catch (error) { frame.remove(); throw error; }
}

export default function OfficeDialog({ draft, close, exportOnly }: { draft: string; close: () => void; exportOnly?: boolean }) {
  const context = useContext(ReplyContext);
  const [parts, setParts] = useState<OfficePart[]>([{ title: '草稿', text: draft }]);
  const [revision, setRevision] = useState(0);
  const [part, setPart] = useState(0);
  const [cache, setCache] = useState<ReplyCache>(() => new ReplyCache());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fileName, setFileName] = useState('');
  const current = parts[part];
  async function read(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setBusy(true);
    setError('');
    try {
      const { readOffice, OfficeReadError } = await import('../../services/replyOffice');
      const next = await readOffice(file).catch(reason => {
        if (!(reason instanceof OfficeReadError)) throw reason;
        setError(reason.message);
        return null;
      });
      if (!next) return;
      setCache(new ReplyCache());
      setRevision(n => n + 1);
      setPart(0);
      setParts(next);
      setFileName(file.name);
    } catch {
      setError('读取失败，请检查文件格式和大小。');
    } finally { setBusy(false); }
  }
  async function output(text: string, print: boolean) {
    setBusy(true);
    setError('');
    try {
      if (print) printText(text);
      else (await import('../../services/replyOffice')).downloadOffice(text);
    } catch { setError('导出失败，请检查当前设备是否支持下载或打印。'); }
    finally { setBusy(false); }
  }
  if (!context) return null;
  return <Dialog open fullWidth maxWidth="md" onClose={() => !busy && close()}>
    <DialogTitle>{exportOnly ? '导出文档' : '办公文件'}</DialogTitle>
    <DialogContent dividers>
      {!exportOnly && <Stack direction="row" sx={{ alignItems: 'center', flexWrap: 'wrap', gap: 1, mb: 1 }}>
        <Button variant="outlined" component="label" disabled={busy}>{busy ? '处理中…' : fileName ? '更换文件' : '打开本地文件'}
          <input type="file" hidden disabled={busy} accept=".docx,.xlsx,.csv,.tsv,.pdf,.txt,.md" onChange={read} />
        </Button>
        <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{fileName || '也可以直接编辑下方草稿并导出'}</Typography>
        {parts.length > 1 && <TextField size="small" select label="查看" value={part} disabled={busy}
          sx={{ minWidth: 120, maxWidth: '100%' }} onChange={e => setPart(Number(e.target.value))}>
          {parts.map((item, i) => <MenuItem key={i} value={i}>{item.title}</MenuItem>)}
        </TextField>}
      </Stack>}
      <Typography variant="caption" color="text.secondary" component="p" sx={{ mb: 1 }}>
        {exportOnly ? '可先编辑正文，再导出纯文字文档。不会改动原消息。' : '本机读取 DOCX、PDF、TXT、Markdown、XLSX、CSV、TSV。仅提取文字或单元格值，不保留排版、公式和图片。限 10 MB、20 万字、PDF 100 页，每张表最多 500 行、100 列、5000 格。'}
      </Typography>
      {error && <Alert severity="error">{error}</Alert>}
      {'text' in current ? <>
        <TextField fullWidth multiline minRows={6} maxRows={14} value={current.text} disabled={busy} placeholder="输入正文或打开文件"
          onChange={e => setParts(parts.map((item, i) => i === part ? { title: item.title, text: e.target.value } : item))} />
        <Stack direction="row" sx={{ gap: 1, flexWrap: 'wrap', mt: 1 }}>
          <Button disabled={busy || !current.text.trim()} onClick={() => void output(current.text, false)}>导出 Word</Button>
          <Button disabled={busy || !current.text.trim()} onClick={() => void output(current.text, true)}>打印 / 存为 PDF</Button>
          {!exportOnly && <Button variant="contained" sx={{ ml: 'auto' }} disabled={busy || !current.text.trim() || (!fileName && current.text === draft)}
            onClick={() => {
              if (context.composer.current?.addFeedback(current.text)) close();
              else setError('输入框暂不可用，请稍后再试。');
            }}>{parts.length > 1 ? '本页加入草稿' : '追加到草稿'}</Button>}
        </Stack>
      </> : <Box sx={{ '& table': { borderCollapse: 'collapse' }, '& td, & th': { p: 0.75, border: '1px solid', borderColor: 'divider' } }}>
        <ReplyContext.Provider value={{ ...context, cache }}>
          <ReplyTable key={part + ':' + revision} storageKey={String(part)} headers={current.rows[0]}
            original={current.rows.slice(1)} cells={current.rows} imported onAdded={close} />
        </ReplyContext.Provider>
      </Box>}
    </DialogContent>
    <DialogActions sx={{ flexWrap: 'wrap' }}>
      {!exportOnly && <Typography variant="caption" sx={{ flex: 1, pl: 1 }}>更换文件或关闭会清除临时编辑。原文件不会被修改。</Typography>}
      <Button disabled={busy} onClick={close}>关闭</Button>
    </DialogActions>
  </Dialog>;
}
