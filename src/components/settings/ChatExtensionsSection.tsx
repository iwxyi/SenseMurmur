import SurfaceCard from '../common/SurfaceCard';
import ReplyCapabilitySettings from './ReplyCapabilitySettings';
import { useState } from 'react';
import { Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, type CardContentProps, IconButton, Stack, Switch, Typography } from '@mui/material';
import DeleteOutline from '@mui/icons-material/DeleteOutlineOutlined';
import Add from '@mui/icons-material/Add';
import SectionHeader from '../common/SectionHeader';
import { useChatExtensions } from '../../hooks/useChatExtensions';
import { installPlugin, parsePlugin, type ChatExtensions, type UserPlugin } from '../../services/chatExtensions';

export default function ChatExtensionsSection({ owner, isZh, contentSx }: { owner: string; isZh: boolean; contentSx: CardContentProps['sx'] }) {
  const { settings, save } = useChatExtensions(owner);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState<UserPlugin>();
  const [remove, setRemove] = useState<string>();
  const t = (zh: string, en: string) => isZh ? zh : en;
  if (!settings) return <Alert severity="error">{t('无法读取本机扩展设置，请检查浏览器存储。', 'Cannot read extension settings. Check browser storage.')}</Alert>;

  function update(next: ChatExtensions) {
    try {
      save(next);
      setError('');
      setRemove(undefined);
      setPreview(undefined);
    } catch {
      setError(t('未能保存，请检查存储空间或刷新后重试。', 'Unable to save. Check storage or refresh and retry.'));
    }
  }
  async function inspect(file: File) {
    setError('');
    if (file.size > 65536) {
      setError(t('插件文件不能超过 64 KB。', 'The plugin file must be 64 KB or smaller.'));
      return;
    }
    setLoading(true);
    try {
      setPreview(parsePlugin(JSON.parse(await file.text())));
    } catch {
      setError(t('无法读取消息插件，请对照示例检查文件格式。', 'Invalid message plugin. Check the example file for the expected format.'));
    } finally {
      setLoading(false);
    }
  }
  const close = () => { setPreview(undefined); setRemove(undefined); setError(''); };
  const feedback = error && <Alert severity="error">{error}</Alert>;
  return <>
    <SurfaceCard id="settings-card-plugins" contentSx={contentSx}>
      <ReplyCapabilitySettings prefs={settings.preferences ?? {}} isZh={isZh} save={preferences => update({ ...settings, preferences })} />
    </SurfaceCard>
    <SurfaceCard id="settings-card-message-plugins" contentSx={contentSx}>
      <Stack spacing={1.5} sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
        <SectionHeader title={t('消息插件', 'Message plugins')}
          action={<Button component="label" size="small" disabled={loading} startIcon={loading ? <CircularProgress size={14} /> : <Add />}>
            {t('导入', 'Import')}
            <input type="file" hidden accept=".json,application/json" disabled={loading} onChange={event => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void inspect(file);
            }} />
          </Button>} />
        <Box>
          <Typography variant="body2" color="text.secondary">{t('让 AI 用指定的代码块逐行列出选项。点选后可加入草稿。插件仅保存在本机当前账号。', 'Ask AI to list one option per line in the specified code block. Pick options to add to your draft. Plugins are local to this account and device.')}</Typography>
          <Button size="small" download="chat-plugin.json" href={import.meta.env.BASE_URL + 'examples/chat-plugin.json'}>{t('下载示例 · 行程备选', 'Download example · Trip options')}</Button>
        </Box>
        {!preview && !remove && feedback}
        {settings.plugins.map(plugin => <Stack key={plugin.name} direction="row" sx={{ alignItems: 'center', gap: 0.5 }}>
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography variant="body2">{plugin.name}</Typography>
            <Typography variant="caption" color="text.secondary">{plugin.language + ' · ' + (plugin.multiple ? t('多选', 'Multiple') : t('单选', 'Single'))}</Typography>
          </Box>
          <Switch size="small" checked={plugin.enabled} slotProps={{ input: { 'aria-label': plugin.name } }}
            onChange={(_, enabled) => update({ ...settings, plugins: settings.plugins.map(item => item === plugin ? { ...item, enabled } : item) })} />
          <IconButton size="small" aria-label={t('移除 ', 'Remove ') + plugin.name} onClick={() => { setError(''); setRemove(plugin.name); }}><DeleteOutline fontSize="small" /></IconButton>
        </Stack>)}
        <Dialog open={!!(preview || remove)} onClose={close} fullWidth maxWidth="xs" slotProps={{ paper: { sx: { overflowWrap: 'anywhere' } } }}>
          <DialogTitle>{preview ? preview.name : t('移除插件', 'Remove plugin')}</DialogTitle>
          <DialogContent>
            {feedback}
            {preview ? <Box>
              <Typography variant="body2">{t('让 AI 用 ' + preview.language + ' 代码块列出选项，每行一个。', 'Ask AI for a ' + preview.language + ' code block with one option per line.')}</Typography>
              <Typography variant="caption" color="text.secondary">{preview.multiple ? t('多选', 'Multiple') : t('单选', 'Single')} · {preview.prefix} …</Typography>
            </Box> : t('确认移除「' + remove + '」？', 'Remove ' + remove + '?')}
          </DialogContent>
          <DialogActions>
            <Button onClick={close}>{t('取消', 'Cancel')}</Button>
            {preview ? <Button onClick={() => {
              try { update(installPlugin(settings, preview)); }
              catch { setError(t('插件名称或代码块标记重复，请修改后重新导入。', 'Duplicate name or code block tag. Rename it and import again.')); }
            }}>{t('安装并启用', 'Install and enable')}</Button> : <Button color="error" onClick={() => update({ ...settings, plugins: settings.plugins.filter(item => item.name !== remove) })}>{t('移除', 'Remove')}</Button>}
          </DialogActions>
        </Dialog>
      </Stack>
    </SurfaceCard>
  </>;
}
