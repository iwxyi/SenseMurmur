import { useEffect, useState } from 'react';
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, IconButton, MenuItem, Switch, TextField, Tooltip, Typography } from '@mui/material';
import SettingsOutlinedIcon from '@mui/icons-material/SettingsOutlined';
import { getAssistantSkillConfig, importAssistantSkill, isAssistantSkillActive, listAssistantSkills, saveAssistantSkills, skillLibraryEvent, type AssistantSkill } from '../../services/assistantSkills';
import { normalizeSkillConfigField, type SkillConfigValue } from '../../services/assistantSkillConfig';
import { assistantSkillOwner } from '../../services/assistantSkillTurn';
import SectionHeader from '../common/SectionHeader';

export default function AssistantSkillsSection({ isZh }: { isZh: boolean }) {
  const owner = assistantSkillOwner();
  const [, refresh] = useState(0);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<Record<string, SkillConfigValue>>({});
  const [preview, setPreview] = useState<AssistantSkill | null>(null);
  const [error, setError] = useState('');
  const [importOpen, setImportOpen] = useState(false);
  const [url, setUrl] = useState('');
  const [importing, setImporting] = useState(false);
  const skills = listAssistantSkills(owner);
  const selected = skills.find((skill) => skill.name === editing);

  useEffect(() => {
    const update = () => refresh((current) => current + 1);
    window.addEventListener(skillLibraryEvent, update);
    window.addEventListener('storage', update);
    return () => {
      window.removeEventListener(skillLibraryEvent, update);
      window.removeEventListener('storage', update);
    };
  }, []);

  const updateSkill = (name: string, update: (skill: AssistantSkill) => AssistantSkill) => {
    try {
      saveAssistantSkills(owner, listAssistantSkills(owner).map((skill) => skill.name === name ? update(skill) : skill));
      setError('');
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to save skill');
      return false;
    }
  };
  const importSkill = async () => {
    setImporting(true);
    setError('');
    try {
      if (!preview) {
        setPreview(await importAssistantSkill(url.trim()));
        return;
      }
      const skill = preview;
      if (assistantSkillOwner() !== owner) return;
      const current = listAssistantSkills(owner);
      if (current.some((entry) => entry.name === skill.name)) throw new Error(isZh ? '已安装同名技能' : 'A skill with this name is already installed');
      if (current.length >= 40) throw new Error(isZh ? '最多可安装 40 个技能' : 'The skill library is full');
      saveAssistantSkills(owner, [...current, skill]);
      setImportOpen(false);
      setUrl('');
      setPreview(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to import skill');
    } finally {
      setImporting(false);
    }
  };

  return (
    <Box sx={{ display: 'grid', gap: 1.25 }}>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 1 }}>
        <SectionHeader title={isZh ? '技能' : 'Skills'} />
        <Button size="small" onClick={() => { setError(''); setImportOpen(true); }}>{isZh ? '导入' : 'Import'}</Button>
      </Box>
      <Typography variant="body2" color="text.secondary">{isZh
        ? '所有聊天中的 AI 角色都可以按需选用已启用的技能。也可以在聊天框输入 / 指定技能。脚本和外部工具仍需 Agent 权限。'
        : 'AI characters can choose enabled skills in any chat. Type / to pick one. Scripts and external tools still require Agent permissions.'}</Typography>
      {error && !importOpen && !editing ? <Alert severity="error">{error}</Alert> : null}
      {!skills.length ? <Typography variant="body2" color="text.secondary">{isZh ? '暂无已安装的技能' : 'No skills installed'}</Typography> : null}
      {skills.map((skill) => (
        <Box key={skill.name} sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
          <Box sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>{skill.name}</Typography>
            <Typography variant="caption" color="text.secondary" sx={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{skill.description}</Typography>
          </Box>
          {Object.keys(skill.configFields || {}).length > 0 ? (
            <Tooltip title={isZh ? '技能设置' : 'Skill settings'}>
              <IconButton size="small" aria-label={isZh ? `设置 ${skill.name}` : `Configure ${skill.name}`} onClick={() => {
                setDraft(getAssistantSkillConfig(skill));
                setEditing(skill.name);
                setError('');
              }}><SettingsOutlinedIcon fontSize="small" /></IconButton>
            </Tooltip>
          ) : null}
          <Switch size="small" checked={isAssistantSkillActive(skill)}
            slotProps={{ input: { 'aria-label': isZh ? `启用 ${skill.name}` : `Enable ${skill.name}` } }}
            onChange={(_, enabled) => updateSkill(skill.name, (current) => ({ ...current, enabled }))} />
        </Box>
      ))}
      <Dialog open={Boolean(selected)} fullWidth maxWidth="xs" onClose={() => { setEditing(null); setError(''); }}>
        <DialogTitle>{selected?.name}</DialogTitle>
        <DialogContent sx={{ display: 'grid', gap: 1.5 }}>
          {error && editing ? <Alert severity="error">{error}</Alert> : null}
          {Object.entries(selected?.configFields || {}).map(([key, definition]) => {
            const field = normalizeSkillConfigField(definition);
            if (!field) return null;
            if (field.type === 'boolean') return <FormControlLabel key={key} label={field.label} control={
              <Switch checked={draft[key] === true} onChange={(_, checked) => setDraft({ ...draft, [key]: checked })} />
            } />;
            return <TextField key={key} label={field.label} size="small" margin="dense" fullWidth
              type={field.type === 'number' ? 'number' : 'text'} select={field.type === 'select'} value={draft[key] ?? ''}
              slotProps={{ htmlInput: { maxLength: 1000 } }}
              onChange={(event) => setDraft({ ...draft, [key]: field.type === 'number' && event.target.value !== '' ? Number(event.target.value) : event.target.value })}>
              {field.options?.map((option) => <MenuItem key={option} value={option}>{option}</MenuItem>)}
            </TextField>;
          })}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => { setEditing(null); setError(''); }}>{isZh ? '取消' : 'Cancel'}</Button>
          <Button onClick={() => {
            if (selected && updateSkill(selected.name, (current) => ({
              ...current, config: getAssistantSkillConfig(current, draft),
            }))) setEditing(null);
          }}>{isZh ? '保存' : 'Save'}</Button>
        </DialogActions>
      </Dialog>
      <Dialog open={importOpen} fullWidth maxWidth="xs" onClose={() => { if (!importing) { setImportOpen(false); setError(''); } }}>
        <DialogTitle>{isZh ? '导入技能' : 'Import skill'}</DialogTitle>
        <DialogContent>
          {error ? <Alert severity="error">{error}</Alert> : null}
          <TextField autoFocus margin="dense" fullWidth label={isZh ? 'SKILL.md 或 ZIP 链接' : 'SKILL.md or ZIP URL'}
            value={url} disabled={importing} onChange={(event) => { setUrl(event.target.value); setPreview(null); }} />
          {preview ? <Box sx={{ mt: 1, overflowWrap: 'anywhere' }}>
            <Typography variant="subtitle2">{preview.name}</Typography>
            <Typography variant="body2">{preview.description}</Typography>
            {Object.entries(preview.configFields || {}).map(([key, field]) => (
              <Typography key={key} variant="body2" color="text.secondary">{normalizeSkillConfigField(field)?.label}</Typography>
            ))}
          </Box> : null}
        </DialogContent>
        <DialogActions>
          <Button disabled={importing} onClick={() => { setImportOpen(false); setError(''); }}>{isZh ? '取消' : 'Cancel'}</Button>
          <Button disabled={!url.trim() || importing} onClick={() => void importSkill()}>{importing ? (isZh ? '加载中…' : 'Loading…') : preview ? (isZh ? '导入' : 'Import') : (isZh ? '预览' : 'Preview')}</Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
