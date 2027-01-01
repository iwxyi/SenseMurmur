import { extractPart, resourceParts, type Locator } from '../services/resourceParts';
import { useState } from 'react';
import { Box, Button, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel,
  MenuItem, Stack, Switch, TextField, Typography } from '@mui/material';
import { analysisSettings, nextPart, type AnalysisSettings, type Insight } from '../services/resourceInsights';
import { libraryOwner, resourceBlob, notifyLibrary, queueDeepAnalysis, type LibraryFile } from '../services/resourceFiles';

export function AnalysisControls({ owner, refresh }: { owner: string; refresh: () => void }) {
  const settings = analysisSettings(owner);
  const [error, setError] = useState(false);
  function update(patch: Partial<AnalysisSettings>) {
    try {
      localStorage.setItem('resource-insights:' + owner, JSON.stringify({ ...settings, ...patch }));
      setError(false);
      notifyLibrary();
      refresh();
    } catch { setError(true); }
  }
  const limits = [
    ['daily', '本机每日输出 Token', [0,3000,10000,30000,100000]],
    ['units', '页数或分段数', [1, 2, 4, 8, 16, 32]],
    ['images', '页面图片数', [0, 1, 2, 4, 8, 16, 32]],
    ['tokens', '输出 Token 上限', [600, 1200, 2400, 4800, 9600, 19200]],
  ] as const;
  return <Stack spacing={1} sx={{ py: 1 }}>
    <Typography variant="subtitle2">资源分析</Typography>
    <FormControlLabel label="自动分析新上传的文件" control={<Switch size="small" checked={settings.basic}
      onChange={(_, basic) => update({ basic })} />} />
    <FormControlLabel label="按模型建议自动深读文档" control={<Switch size="small" checked={settings.smart}
      onChange={(_, smart) => update({ smart })} />} />
    <FormControlLabel label="仅通过 Wi-Fi 深读和补全" control={<Switch size="small" checked={settings.wifi} onChange={(_,wifi) => update({ wifi })} />} />
    <FormControlLabel label="低电量时暂停深读和补全" control={<Switch size="small" checked={settings.power} onChange={(_,power) => update({ power })} />} />
    <Typography color="text.secondary" variant="caption">分析会把摘录或画面发送给已配置的模型，可能产生费用。每日上限涵盖本机资源分析，其余为每份文档的深读上限，调高后可继续未完成的分析。</Typography>
    <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(138px,100%),1fr))', gap: 1, pt: 1 }}>
      {limits.map(([key,label,options]) => <TextField key={key} select size="small" label={label} value={settings[key]}
        onChange={event => update({ [key]: Number(event.target.value) })}>
        {options.map(n => <MenuItem key={n} value={n}>{key === 'daily' && !n ? '不限' : n}</MenuItem>)}
      </TextField>)}
    </Box>
    {error && <Typography color="error">无法保存分析设置，请检查本机存储。</Typography>}
  </Stack>;
}

function Details({ value }: { value: Insight }) {
  const tags = [...new Set([value.category, value.subject, value.style, ...value.colors ?? [], ...value.materials ?? [], ...value.tags].filter(Boolean))];
  return <Stack spacing={1}>
    <Typography variant="body2">{value.summary}</Typography>
    {tags.length > 0 && <Stack direction="row" sx={{ gap: .6, flexWrap: 'wrap' }}>
      {tags.map(tag => <Chip key={tag} size="small" label={tag} sx={{ maxWidth: '100%' }} />)}
    </Stack>}
    {value.story && <><Typography variant="subtitle2">故事梗概</Typography><Typography variant="body2">{value.story}</Typography></>}
    {!!value.timeline?.length && <Typography variant="subtitle2">时间线</Typography>}
    {value.timeline?.map((segment, i) => <Typography variant="body2" key={i}>
      <Box component="span" sx={{ color: 'text.secondary', mr: 1 }}>{segment.start == null ? '片段 ' + (i + 1) : segment.start + '–' + segment.end + ' 秒'}</Box>
      {segment.event}
    </Typography>)}
    {value.interpretation && <><Typography variant="subtitle2">可能的解读</Typography><Typography variant="body2">{value.interpretation}</Typography></>}
  </Stack>;
}

export function InsightDialog({ file, close }: { file: Pick<LibraryFile, 'name' | 'key' | 'mimeType' | 'stamp' | 'documentIndex' | 'deepAnalysis' | 'semanticSummary' | 'insight'>; close: () => void }) {
  const doc = file.documentIndex;
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<{ page: number; url: string }>();
  const settings = analysisSettings(libraryOwner());
  const canContinue = doc && nextPart({ ...doc, manual: true }, settings);
  const running = doc && file.deepAnalysis !== 'failed' && nextPart(doc, settings);
  const [controller] = useState(() => new AbortController());
  const parts = ('sizeBytes' in file ? resourceParts(file) : []).filter(p => p.locator.kind !== 'page');
  async function show(number: number, locator: Locator = {kind:'page',number}) {
    setBusy(true);
    setError('');
    try {
      const data = await resourceBlob(libraryOwner(), file.key, file.mimeType);
      const url = await extractPart(data,locator,controller.signal);
      setPreview({ page: number, url });
    } catch { if (!controller.signal.aborted) setError('预览读取失败，请检查原文件。'); }
    finally { setBusy(false); }
  }
  function dismiss() { controller.abort(); close(); }
  return <Dialog open onClose={dismiss} maxWidth="sm" fullWidth>
    <DialogTitle sx={{ overflowWrap: 'anywhere' }}>{file.name}</DialogTitle>
    <DialogContent dividers sx={{ overflowWrap: 'anywhere' }}>
      {file.insight ? <Details value={file.insight} /> : file.semanticSummary}
      {file.stamp && <Typography variant="caption" color="text.secondary">分析版本 {file.stamp.version} · {file.stamp.model} · {new Date(file.stamp.time).toLocaleString()}</Typography>}
      {parts.map(({label,locator},i) => <Box key={i}>
        <Button size="small" disabled={busy} onClick={() => void show(-i-1,locator)}>
          {locator.kind === 'clip' ? '查看片段画面' : '查看物体'} · {label}
        </Button>
        {preview?.page === -i-1 && <Box component="img" alt={label} src={preview.url} sx={{ width:'100%' }} />}
      </Box>)}
      {doc && <Stack spacing={1} sx={{ mt: 2 }}>
        <Typography variant="subtitle2">已深读 {doc.parts.length} / {doc.total} {doc.pdf ? '页' : '段'}</Typography>
        {doc.reason && <Typography variant="body2" color="text.secondary">{doc.reason}</Typography>}
        <Typography variant="caption" color="text.secondary">
          {file.deepAnalysis === 'failed' ? '深读失败，已保留完成的内容' : file.deepAnalysis === 'model'
            ? doc.visual ? '需要图片理解模型' : '需要文本模型' : running ? '已加入分析队列' :
              !canContinue && doc.parts.length < doc.total ? '已达到深读上限，可在资源分析设置中调整' : ''}
        </Typography>
        {doc.parts.slice().sort((a,b) => a.number - b.number).map(part => <Box key={part.number} sx={{ borderTop: 1, borderColor: 'divider', py: 1 }}>
          <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
            <Typography variant="subtitle2">第 {part.number} {doc.pdf ? '页' : '段'}</Typography>
            {doc.pdf && <Button disabled={busy} size="small" onClick={() => void show(part.number)}>查看原页</Button>}
          </Stack>
          <Details value={part} />
          {preview?.page === part.number && <Box component="img" src={preview.url} alt={'第 ' + part.number + ' 页'} sx={{ width: '100%' }} />}
        </Box>)}
      </Stack>}
      {error && <Typography color="error">{error}</Typography>}
    </DialogContent>
    <DialogActions>
      {busy && <CircularProgress size={18} />}
      {doc && canContinue && !running && <Button disabled={busy} onClick={() => {
        setBusy(true);
        void queueDeepAnalysis(libraryOwner(), file.key).then(dismiss, () => { setBusy(false); setError('未能加入分析队列'); });
      }}>{file.deepAnalysis === 'failed' ? '重试深读' : '继续深读'}</Button>}
      <Button onClick={dismiss}>关闭</Button>
    </DialogActions>
  </Dialog>;
}
