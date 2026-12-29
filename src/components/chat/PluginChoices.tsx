import { useContext, useState, type ReactNode } from 'react';
import { Alert, Button, Chip, Stack, Typography } from '@mui/material';
import { pluginChoices } from '../../services/chatExtensions';
import { ReplyContext, ReplySource } from './replyContext';

export default function PluginChoices({ language, source, children }: { language: string; source: string; children: ReactNode }) {
  const context = useContext(ReplyContext);
  const message = useContext(ReplySource);
  const [selected, setSelected] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  const plugin = context?.plugins?.find(item => item.enabled && item.language === language);
  const options = plugin && message && pluginChoices(source);
  if (!options || !plugin || !context) return <pre>{children}</pre>;
  return <Stack spacing={1} sx={{ my: 1, alignItems: 'flex-start', overflowWrap: 'anywhere' }}>
    <Typography variant="subtitle2">{plugin.name}</Typography>
    <Stack direction="row" sx={{ gap: 0.75, flexWrap: 'wrap', maxWidth: '100%' }}>
      {options.map(option => {
        const checked = selected.includes(option);
        return <Chip key={option} label={option} aria-pressed={checked} color={checked ? 'primary' : 'default'}
          sx={{ height: 'auto', '& .MuiChip-label': { whiteSpace: 'normal', py: 0.75 } }}
          onClick={() => {
            setFailed(false);
            setSelected(checked ? selected.filter(item => item !== option) : plugin.multiple ? [...selected, option] : [option]);
          }} />;
      })}
    </Stack>
    <Button size="small" disabled={!selected.length} onClick={() => {
      const added = context.composer.current?.addFeedback(plugin.prefix + ' ' + selected.join('、'));
      setFailed(!added);
      if (added) setSelected([]);
    }}>加入草稿</Button>
    {failed && <Alert severity="warning">暂时无法加入草稿，请稍后重试。</Alert>}
  </Stack>;
}
