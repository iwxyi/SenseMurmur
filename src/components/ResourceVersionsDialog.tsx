import { useState } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, TextField, Typography } from '@mui/material';
import { downloadResourceFile, importWorkspaceVersion, libraryOwner, resourceBlob, updateLibraryResource, type LibraryFile } from '../services/resourceFiles';
import { isTextResource } from '../services/resourceFormats';

export function ResourceVersionsDialog({ file, close }: { file: LibraryFile; close: () => void }) {
  const [owner] = useState(libraryOwner);
  const [name, setName] = useState(file.name);
  const [text, setText] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function run(action: () => Promise<unknown>, finish = true) {
    setBusy(true);
    setError('');
    try {
      await action();
      if (finish) close();
    } catch (cause) {
      setError(cause instanceof Error && cause.constructor === Error && /^[\u4e00-\u9fff]/.test(cause.message)
        ? cause.message : '文件操作失败，请检查存储空间、文件权限和网络连接。');
    } finally { setBusy(false); }
  }
  const versions = file.versions ?? [];
  const save = (blob?: Blob) => run(() => updateLibraryResource(owner, file, { name, blob }));
  return <Dialog open fullWidth maxWidth="sm" onClose={busy ? undefined : close}>
    <DialogTitle>文件版本</DialogTitle>
    <DialogContent>
      <Stack spacing={1.5} sx={{ pt: 1 }}>
        {error && <Alert severity="error">{error}</Alert>}
        <TextField size="small" label="文件名" value={name} disabled={busy} onChange={e => setName(e.target.value)} />
        {file.workspace && <Typography variant="body2">导入可读取磁盘上的修改。替换内容或恢复版本会保留磁盘原件，并解除工作区关联。</Typography>}
        {text !== undefined ? <TextField multiline minRows={5} maxRows={14} label="编辑文本" value={text}
          disabled={busy} onChange={e => setText(e.target.value)} /> :
          <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 1 }}>
            {isTextResource(file.name, file.mimeType) && <Button disabled={busy} onClick={() => void run(async () => {
              const blob = await resourceBlob(owner, file.key);
              setText(new TextDecoder('utf-8', { fatal: true }).decode(await blob.arrayBuffer()));
            }, false)}>编辑文本</Button>}
            <Button component="label" disabled={busy}>替换内容<input hidden type="file" disabled={busy} onChange={e => {
              const blob = e.target.files?.[0];
              e.target.value = '';
              if (blob) void save(blob);
            }} /></Button>
            <Button disabled={busy} onClick={() => void run(() => updateLibraryResource(owner, file,
              { copy: true, name: name === file.name ? '副本-' + name : name }))}>另存副本</Button>
            {file.workspace && <Button disabled={busy} onClick={() => void run(() => importWorkspaceVersion(owner, file))}>导入工作区修改</Button>}
          </Stack>}
        {versions.slice().reverse().map((version, i) => <Stack key={version.versionId} direction="row" sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
          <Typography variant="body2" sx={{ flex: '1 1 150px' }}>第 {versions.length - i} 版{i === 0 && '（当前）'}<br />
            {new Date(version.createdAt).toLocaleString()}</Typography>
          <Button disabled={busy} onClick={() => void run(() => downloadResourceFile(owner, version.checksum, file.name), false)}>下载</Button>
          {version.checksum !== file.key && <Button disabled={busy || text !== undefined} onClick={() => void run(async () =>
            updateLibraryResource(owner, file, { name, blob: await resourceBlob(owner, version.checksum) }))}>恢复为新版</Button>}
        </Stack>)}
      </Stack>
    </DialogContent>
    <DialogActions>
      <Button disabled={busy} onClick={close}>关闭</Button>
      <Button disabled={busy || !name.trim() || (name === file.name && text === undefined)}
        onClick={() => void save(text === undefined ? undefined : new Blob([text], { type: file.mimeType || 'text/plain' }))}>
        {busy ? '处理中…' : '保存'}
      </Button>
    </DialogActions>
  </Dialog>;
}
