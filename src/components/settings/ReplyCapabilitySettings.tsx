import { useShallow } from 'zustand/react/shallow';
import { useId, useState } from 'react';
import { Box, Button, Dialog, DialogContent, DialogTitle, IconButton, InputAdornment, ListItemButton, MenuItem, Stack, Tab, Tabs, TextField, Typography } from '@mui/material';
import { useChatStore } from '../../stores/useChatStore';
import { useCharacterStore } from '../../stores/useCharacterStore';
import {
  CheckIcon,
  XIcon as CloseIcon,
  ChevronDownIcon as KeyboardArrowDownIcon,
  SearchIcon,
} from '../../icons';
import { useAuthStore } from '../../stores/useAuthStore';
import { useSettingsStore } from '../../stores/useSettingsStore';
import { replyScopeModes } from '../../services/replyScopeModes';
import { replyCapabilities, replyMode, resolveReplyCapability, setPreference, type Capability, type ReplyPreferences } from '../../services/replyCapabilities';
import SectionHeader from '../common/SectionHeader';

type ScopeTab = 'global' | 'mode' | 'chat' | 'role';
type Target = { key: string; name: string; detail?: string; planned?: boolean };

function centerSelectedRow(row: HTMLDivElement | null) {
  row?.scrollIntoView({ block: 'center', inline: 'nearest' });
}

export default function ReplyCapabilitySettings({ prefs, save, isZh }: {
  prefs: ReplyPreferences; save: (value: ReplyPreferences) => void; isZh: boolean;
}) {
  const [scope, setScope] = useState('global');
  const [tab, setTab] = useState<ScopeTab>();
  const [query, setQuery] = useState('');
  const id = useId();
  const developerMode = useSettingsStore(state => state.developerMode);
  const agentEntitled = useAuthStore(state => state.authMode === 'cloud' && state.isLoggedIn && state.user?.agentEntitled === true);
  const chats = useChatStore(state => state.chats);
  const actors = useCharacterStore(useShallow(state => new Map(
    state.characters.filter(item => !item.deletedAt).map(item => [item.id, item.name] as const),
  )));
  const lang = isZh ? 0 : 1;
  const t = (cn: string, en: string) => isZh ? cn : en;
  const labels = { global: t('全局', 'Global'), mode: t('玩法', 'Modes'), chat: t('会话', 'Chats'), role: t('角色', 'Roles') };
  const tabs = Object.keys(labels) as ScopeTab[];
  const groups: Record<ScopeTab, Target[]> = {
    global: [{ key: 'global', name: t('全局默认设置', 'Global defaults'), detail: t('适用于没有单独设置的玩法、会话和角色', 'Used when no more specific setting applies') }],
    mode: replyScopeModes({ developerMode, agentEntitled, isZh }).map(item => ({
      key: 'mode:' + item.id, name: item.name, planned: item.planned,
      detail: item.aliases.length ? t('共用设置 · ', 'Shared with · ') + item.aliases.join(isZh ? '、' : ', ') : undefined,
    })),
    chat: chats.filter(item => !item.deletedAt && item.type !== 'direct').map(item => ({ key: 'chat:' + item.id, name: item.name })),
    role: Array.from(actors, ([id, name]) => ({ key: 'role:' + id, name })),
  };
  const active = tabs.find(key => groups[key].some(target => target.key === scope)) ?? 'global';
  const current = groups[active].find(target => target.key === scope) ?? groups.global[0];
  const currentLabel = active === 'global' ? labels.global : labels[active] + ' · ' + current.name;
  const section = tab ?? active;
  const searchable = (section === 'chat' || section === 'role') && groups[section].length > 6;
  const rows = searchable ? groups[section].filter(item => item.name.toLowerCase().includes(query.trim().toLowerCase())) : groups[section];
  const chooseTab = (next?: ScopeTab) => { setQuery(''); setTab(next); };
  const chat = chats.find(item => 'chat:' + item.id === current.key);
  const mode = chat ? replyMode(chat) : current.key.startsWith('mode:') ? current.key.slice(5) : '';
  const modeName = groups.mode.find(item => item.key === 'mode:' + mode)?.name
    ?? (mode === 'agent' ? 'Agent' : t('玩法', 'mode settings'));
  return <Box>
    <SectionHeader title={t('内置交互', 'Built-in interactions')} action={<Button size="small" endIcon={<KeyboardArrowDownIcon />}
      aria-haspopup="dialog" onClick={() => chooseTab(active)} sx={{ maxWidth: '62%', minWidth: 0, textTransform: 'none' }}>
      <Box component="span" sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{currentLabel}</Box>
    </Button>} />
    {(Object.keys(replyCapabilities) as Capability[]).map(key => {
      if (key === 'board' && current.key.startsWith('role:')) return null;
      const setting = prefs[current.key]?.[key];
      const inherited = resolveReplyCapability(prefs, key, { mode, chatId: chat?.id || '' });
      const state = inherited.enabled ? t('开启', 'On') : t('关闭', 'Off');
      const hint = active === 'global' ? t('按玩法默认设置', 'Use mode defaults')
        : active === 'role' ? t('跟随所在会话', 'From the current chat')
        : inherited.source === 'global' ? t('跟随全局：', 'From global settings: ') + state
        : active === 'chat' ? t('跟随' + (modeName === 'Agent' ? ' Agent' : modeName) + '：', 'From ' + modeName + ': ') + state
        : t('默认' + state, state + ' by default');
      return <Stack key={key} direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between', gap: 1, py: 0.5 }}>
        <Box sx={{ minWidth: 0 }}>
          <Typography variant="body2">{replyCapabilities[key][lang]}</Typography>
          {setting === undefined && <Typography variant="caption" sx={{ color: theme => theme.palette.mode === 'dark' ? theme.palette.grey[400] : theme.palette.grey[600] }}>{hint}</Typography>}
        </Box>
        <TextField select size="small" value={String(setting)} sx={{ minWidth: 94, flexShrink: 0 }}
          slotProps={{ select: { inputProps: { 'aria-label': replyCapabilities[key][lang] } } }}
          onChange={e => save(setPreference(prefs, current.key, key, e.target.value === 'undefined' ? undefined : e.target.value === 'true'))}>
          <MenuItem value="undefined">{t('默认', 'Default')}</MenuItem>
          <MenuItem value="true">{t('开启', 'On')}</MenuItem>
          <MenuItem value="false">{t('关闭', 'Off')}</MenuItem>
        </TextField>
      </Stack>;
    })}
    <Dialog open={!!tab} onClose={() => chooseTab()} fullWidth maxWidth="xs" aria-labelledby={id + '-title'}
      slotProps={{
        container: { sx: { alignItems: 'flex-start' } },
        paper: { sx: { m: 2, mt: 'clamp(16px, 50dvh - 260px, 24dvh)', width: 'calc(100% - 32px)', maxHeight: 'min(76dvh, 580px)', borderRadius: 2 } },
      }}>
      <DialogTitle id={id + '-title'} sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', px: 2.5, pt: 2, pb: 1 }}>
        {t('选择设置范围', 'Choose scope')}
        <IconButton size="small" aria-label={t('关闭', 'Close')} onClick={() => chooseTab()}><CloseIcon fontSize="small" /></IconButton>
      </DialogTitle>
      <Tabs value={section} onChange={(_, next: ScopeTab) => chooseTab(next)} variant="fullWidth"
        aria-label={t('范围类型', 'Scope type')} sx={{ px: 1, minHeight: 42, borderBottom: 1, borderColor: 'divider' }}>
        {tabs.map(key => <Tab key={key} value={key} label={labels[key]} id={id + '-' + key} aria-controls={id + '-panel'}
          sx={{ minWidth: 0, minHeight: 42, px: 0.5, textTransform: 'none' }} />)}
      </Tabs>
      {searchable && <Box sx={{ px: 2, pt: 1.5 }}>
        <TextField fullWidth size="small" placeholder={section === 'chat' ? t('搜索会话', 'Search chats') : t('搜索角色', 'Search roles')}
          value={query} onChange={e => setQuery(e.target.value)}
          slotProps={{ input: { startAdornment: <InputAdornment position="start"><SearchIcon fontSize="small" /></InputAdornment> } }} />
      </Box>}
      <DialogContent key={section} role="tabpanel" id={id + '-panel'} aria-labelledby={id + '-' + section}
        sx={{ p: 1.25 }}>
        {rows.map(target => {
          const selected = current.key === target.key;
          return <ListItemButton key={target.key} ref={tab && selected && !query.trim() ? centerSelectedRow : undefined} selected={selected} aria-current={selected ? 'true' : undefined}
            sx={{ px: 1.25, py: 1.25, borderRadius: 1.25, gap: 1.25, minHeight: 46 }}
            onClick={() => { setScope(target.key); chooseTab(); }}>
            <Box sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
              <Typography variant="body2" sx={{ fontWeight: selected ? 600 : 400, color: selected ? 'primary.main' : 'text.primary' }}>{target.name}</Typography>
              {target.detail && <Typography variant="caption" sx={{ color: theme => theme.palette.mode === 'dark' ? theme.palette.grey[400] : theme.palette.grey[600] }}>{target.detail}</Typography>}
            </Box>
            {target.planned && <Typography variant="caption" sx={{ flexShrink: 0, color: 'text.secondary' }}>{t('开发中', 'In development')}</Typography>}
            {selected && <CheckIcon color="primary" fontSize="small" />}
          </ListItemButton>;
        })}
        {!rows.length && <Typography variant="body2" color="text.secondary" sx={{ textAlign: 'center', py: 4 }}>
          {query.trim() ? t('没有匹配的结果', 'No matches') : section === 'chat' ? t('暂无会话', 'No chats yet') : t('暂无角色', 'No roles yet')}
        </Typography>}
      </DialogContent>
    </Dialog>
  </Box>;
}
