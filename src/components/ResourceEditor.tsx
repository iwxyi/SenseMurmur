import { useState } from 'react';
import { StarIcon, StarFilledIcon } from '../icons';
import { motion, transition } from '../styles/motion';
import { Button, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, MenuItem, Stack, Switch, TextField, Typography } from '@mui/material';
import { useCharacterStore } from '../stores/useCharacterStore';
import { useChatStore } from '../stores/useChatStore';
import { libraryOwner, notifyLibrary, patchLibraryFile, updateLibraryResource, type LibraryFile } from '../services/resourceFiles';
import type { ResourceAccess } from '../services/resourcePolicy';

export function ResourceEditor({ file, close }: { file: LibraryFile; close: () => void }) {
  const characters = useCharacterStore(s => s.characters);
  const chats = useChatStore(s => s.chats);
  const [owner] = useState(libraryOwner);
  const [title,setTitle] = useState(file.edits?.title || file.name.split('/').pop() || '');
  const [description,setDescription] = useState(file.edits?.description ?? file.insight?.summary ?? file.semanticSummary ?? '');
  const [tags,setTags] = useState((file.edits?.tags ?? file.insight?.tags ?? []).join('、'));
  const [note,setNote] = useState(file.edits?.note ?? '');
  const [favorite,setFavorite] = useState(!!file.edits?.favorite);
  const [locked,setLocked] = useState(file.edits?.locked ?? true);
  const [scope,setScope] = useState<ResourceAccess['scope']>(file.edits?.access?.scope ?? (file.chatId ? 'chat' : file.source === 'upload' ? 'all' : 'manual'));
  const [id,setId] = useState(file.edits?.access && 'id' in file.edits.access ? file.edits.access.id : file.chatId ?? '');
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const targets = scope === 'character' ? characters : chats;
  const specific = scope === 'character' || scope === 'chat';
  async function save() {
    setBusy(true);
    try {
      if (owner !== libraryOwner()) throw new Error('账号已切换');
      const access: ResourceAccess = scope === 'chat' || scope === 'character' ? { scope,id } : { scope };
      const editedAt = Date.now();
      if (title.trim() !== (file.edits?.title || file.name)) await updateLibraryResource(owner, file, { name: title.trim() });
      const edits = { title: file.edits?.title === title.trim() ? title.trim() : undefined, description: description.trim(), note: note.trim(), favorite, locked, access, editedAt,
        tags: [...new Set(tags.split(/[、,，]/).map(t => t.trim().slice(0,32)).filter(Boolean))].slice(0,12) };
      await patchLibraryFile(owner,file.key,{ edits,sharedAt:editedAt },file);
      notifyLibrary();
      close();
    } catch { setBusy(false); setError('保存失败，请检查账号和本机存储'); }
  }
  return <Dialog open onClose={close} maxWidth="xs" fullWidth>
    <DialogTitle>编辑与权限</DialogTitle>
    <DialogContent dividers><Stack spacing={1.5} sx={{ pt:.5 }}>
      <TextField size="small" label="显示名称" value={title} onChange={e => setTitle(e.target.value.slice(0,255))} />
      <TextField size="small" label="描述" multiline maxRows={4} value={description} onChange={e => setDescription(e.target.value.slice(0,3000))} />
      <TextField size="small" label="标签（用顿号分隔，最多 12 个）" value={tags} onChange={e => setTags(e.target.value)} />
      <TextField size="small" label="备注（不参与模型检索）" multiline maxRows={3} value={note} onChange={e => setNote(e.target.value.slice(0,500))} />
      <TextField select size="small" label="视频通话素材权限" value={scope}
        onChange={e => { setScope(e.target.value as ResourceAccess['scope']); setId(''); }}>
        <MenuItem value="all">全部会话</MenuItem><MenuItem value="character">指定角色</MenuItem>
        <MenuItem value="chat">指定会话</MenuItem><MenuItem value="manual">仅手动选择</MenuItem>
        <MenuItem value="blocked">禁止 AI 使用</MenuItem>
      </TextField>
      {specific && <TextField select size="small" label={scope === 'character' ? '角色' : '会话'} value={id} onChange={e => setId(e.target.value)}>
        {targets.map(t => <MenuItem key={t.id} value={t.id}>{t.name}</MenuItem>)}
      </TextField>}
      <FormControlLabel control={<Switch disabled={busy} checked={favorite} onChange={(_,v) => setFavorite(v)} />}
        label={<Stack component="span" direction="row" spacing={0.75} sx={{ alignItems: 'center' }}>
          <span>收藏</span>
          <Stack component="span" aria-hidden sx={{
            color: favorite ? 'warning.main' : 'text.secondary',
            '@media (prefers-reduced-motion: no-preference)': {
              scale: favorite ? '1' : '0.86',
              transition: transition(['color', 'scale'], motion.durations.fast, motion.softOut),
            },
          }}>
            {favorite ? <StarFilledIcon fontSize="small" /> : <StarIcon fontSize="small" />}
          </Stack>
        </Stack>} />
      <FormControlLabel label="重新分析时保留手动描述和标签" control={<Switch checked={locked} onChange={(_,v) => setLocked(v)} />} />
      {file.callUses && <Typography variant="caption">通话选用 {file.callUses.count} 次 · 最近 {new Date(file.callUses.last).toLocaleString()}</Typography>}
      {error && <Typography color="error">{error}</Typography>}
    </Stack></DialogContent>
    <DialogActions><Button onClick={close}>取消</Button><Button disabled={busy || !title.trim() || (specific && !id)} onClick={() => void save()}>保存</Button></DialogActions>
  </Dialog>;
}
