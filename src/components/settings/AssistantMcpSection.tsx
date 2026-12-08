import { useState } from 'react';
import { Alert, Box, Button, Collapse, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, IconButton, Menu, MenuItem, Switch, TextField, Typography } from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import MoreHorizIcon from '@mui/icons-material/MoreHoriz';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import SectionHeader from '../common/SectionHeader';
import { assistantSkillOwner } from '../../services/assistantSkillTurn';
import { getAssistantMcpUrl, getDesktopMcpBridge, hasAssistantMcpLocalCredential, inspectAssistantMcp, isAssistantMcpLoopback, listAssistantMcpServers, saveAssistantMcpServers, saveAssistantMcpWebCredential, setAssistantMcpLocalCredential, type AssistantMcpServer, type DesktopMcpConfig } from '../../services/assistantMcp';
import { useAuthStore } from '../../stores/useAuthStore';

export default function AssistantMcpSection({ isZh }: { isZh: boolean }) {
  const owner = assistantSkillOwner();
  const [servers, setServers] = useState(() => listAssistantMcpServers(owner));
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const desktop = getDesktopMcpBridge();
  const cloud = useAuthStore((state) => state.authMode === 'cloud' && !!state.user);
  const [editing, setEditing] = useState<AssistantMcpServer>();
  const [formOpen, setFormOpen] = useState(false);
  const [auth, setAuth] = useState('none');
  const [expanded, setExpanded] = useState<string>();
  const [menu, setMenu] = useState<{ anchor: HTMLElement; server: AssistantMcpServer }>();
  const [removing, setRemoving] = useState<AssistantMcpServer>();
  const [checks, setChecks] = useState<Record<string, { error?: string }>>({});
  const [transport, setTransport] = useState('http');
  const [secret, setSecret] = useState('');
  const [header, setHeader] = useState('');
  const [command, setCommand] = useState('');
  const [args, setArgs] = useState('[]');
  const [cwd, setCwd] = useState('');
  const [env, setEnv] = useState('{}');
  const [adding, setAdding] = useState(false);
  const [testing, setTesting] = useState('');
  const [discovered, setDiscovered] = useState<Record<string, string[]>>({});
  const [status, setStatus] = useState<{ error: boolean; text: string }>();

  const openForm = (server?: AssistantMcpServer) => {
    setEditing(server);
    setName(server?.name || '');
    setUrl(server?.url || '');
    setTransport('http');
    setAuth(server && (server.webCredential || hasAssistantMcpLocalCredential(owner, server.url)) ? 'keep' : 'none');
    setSecret(''); setHeader('X-API-Key'); setCommand(''); setArgs('[]'); setCwd(''); setEnv('{}');
    setStatus(undefined);
    setFormOpen(true);
  };

  const save = (next: AssistantMcpServer[]) => {
    try {
      saveAssistantMcpServers(owner, next);
      setServers(next);
      setStatus(undefined);
      return true;
    } catch (error) {
      setStatus({ error: true, text: error instanceof Error ? error.message : 'Unable to save MCP server' });
      return false;
    }
  };
  const add = async () => {
    setAdding(true);
    try {
      const endpoint = transport === 'http' ? getAssistantMcpUrl(url.trim()) : '';
      const current = listAssistantMcpServers(owner);
      if (endpoint && current.some((server) => server.url === endpoint && server.url !== editing?.url)) throw new Error(isZh ? '此地址已添加' : 'This endpoint already exists');
      const config: DesktopMcpConfig | undefined = transport === 'stdio'
        ? { transport: 'stdio', command: command.trim(), args: JSON.parse(args), cwd: cwd.trim(), env: JSON.parse(env) }
        : auth === 'bearer' || auth === 'key' ? { transport: 'http', url: endpoint, secret: secret.trim(), header: auth === 'key' ? header.trim() : undefined } : undefined;
      const localCredential = config?.transport === 'http' && !desktop && isAssistantMcpLoopback(new URL(endpoint)) ? config : undefined;
      if (config && !desktop && !cloud && !localCredential) throw new Error(isZh ? '请登录后配置 MCP 凭据' : 'Sign in to configure MCP credentials');
      const desktopId = config && desktop ? await desktop.save(config) : undefined;
      if (config && desktop && !desktopId) return;
      const webCredential = config?.transport === 'http' && !desktop && !localCredential ? await saveAssistantMcpWebCredential(config) :
        (auth === 'keep' && editing?.url === endpoint ? editing?.webCredential : undefined);
      const existing = listAssistantMcpServers(owner);
      if (localCredential && assistantSkillOwner() === owner) setAssistantMcpLocalCredential(owner, endpoint, localCredential);
      const next = { name: name.trim(), url: endpoint, desktopId: desktopId || undefined, webCredential,
        allowedTools: editing?.url === endpoint ? existing.find((server) => server.url === endpoint)?.allowedTools : undefined };
      if (assistantSkillOwner() !== owner || !save([...existing.filter((server) => server.url !== editing?.url), next])) {
        if (desktopId) await desktop?.remove(desktopId);
        return;
      }
      if (editing?.url && (editing.url !== endpoint || (auth !== 'keep' && !localCredential))) {
        setAssistantMcpLocalCredential(owner, editing.url);
      }
      setChecks((previous) => {
        const nextChecks = { ...previous };
        delete nextChecks[endpoint];
        return nextChecks;
      });
      setDiscovered((previous) => {
        const nextDiscovered = { ...previous };
        delete nextDiscovered[endpoint];
        return nextDiscovered;
      });
      setSecret(''); setEnv('{}');
      setFormOpen(false);
    } catch (error) {
      setStatus({ error: true, text: error instanceof Error ? error.message : 'Invalid MCP endpoint' });
    } finally {
      setAdding(false);
    }
  };
  const test = async (server: AssistantMcpServer) => {
    const key = server.desktopId || server.url;
    setTesting(key);
    setStatus(undefined);
    try {
      const tools = await inspectAssistantMcp(server, owner);
      setDiscovered((current) => ({ ...current, [key]: tools }));
      setChecks((current) => ({ ...current, [key]: {} }));
    } catch (error) {
      setChecks((current) => ({ ...current, [key]: { error: error instanceof Error ? error.message : 'Connection failed' } }));
    } finally {
      setTesting('');
    }
  };
  const remove = async (server: AssistantMcpServer) => {
    try {
      if (server.desktopId) await desktop?.remove(server.desktopId);
      if (save(listAssistantMcpServers(owner).filter((entry) => (entry.desktopId || entry.url) !== (server.desktopId || server.url))) && server.url) {
        setAssistantMcpLocalCredential(owner, server.url);
      }
    } catch (error) {
      setStatus({ error: true, text: error instanceof Error ? error.message : 'Unable to remove MCP server' });
    }
  };

  return <Box sx={{ display: 'grid', gap: 1.25 }}>
    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1 }}>
      <SectionHeader title="MCP" />
      <Button variant="contained" size="small" startIcon={<AddIcon />} onClick={() => openForm()}>{isZh ? '添加服务器' : 'Add server'}</Button>
    </Box>
    {!servers.length ? <Typography color="text.secondary" variant="body2" sx={{ py: 1.5 }}>{isZh ? '暂无服务器' : 'No servers'}</Typography> : null}
    {servers.map((server) => {
      const key = server.desktopId || server.url;
      const check = checks[key];
      const tools = [...new Set([...(discovered[key] || []), ...(server.allowedTools || [])])];
      const open = expanded === key;
      return <Box key={key} sx={{ borderTop: 1, borderColor: 'divider', pt: 1.5 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
      <Box sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
        <Typography variant="body2" sx={{ fontWeight: 600 }}>{server.name}</Typography>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', overflowWrap: 'anywhere' }}>
          {server.url || 'stdio'}
        </Typography>
      </Box>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flexWrap: 'wrap' }}>
      <Typography variant="caption" color={check?.error ? 'error.main' : check ? 'success.main' : 'text.secondary'}>
        {testing === key ? (isZh ? '测试中' : 'Testing') : check?.error ? (isZh ? '连接失败' : 'Failed') : check ? (isZh ? '已连接' : 'Connected') : (isZh ? '未测试' : 'Untested')}
      </Typography>
      <Button size="small" disabled={!!testing} onClick={() => void test(server)}>{testing === key ? (isZh ? '测试中…' : 'Testing…') : (isZh ? '测试' : 'Test')}</Button>
      <IconButton size="small" disabled={!!testing || adding} aria-label={isZh ? `${server.name} 的更多操作` : `More actions for ${server.name}`}
        aria-haspopup="menu" onClick={(event) => setMenu({ anchor: event.currentTarget, server })}><MoreHorizIcon fontSize="small" /></IconButton>
      </Box>
      </Box>
      {check?.error ? <Alert severity="error" sx={{ mt: 1, overflowWrap: 'anywhere' }}>{check.error}</Alert> : null}
      {tools.length ? <Button size="small" color="inherit" aria-expanded={open} onClick={() => setExpanded(open ? undefined : key)}
        endIcon={<ExpandMoreIcon sx={{ transform: open ? 'rotate(180deg)' : undefined }} />}>
        {isZh ? '已启用' : 'Enabled'} {server.allowedTools?.length || 0}{discovered[key] ? ` / ${tools.length}` : ''}
      </Button> : null}
      <Collapse in={open} unmountOnExit>
      {tools.map((tool) => (
        <FormControlLabel key={tool} labelPlacement="start" sx={{ mx: 0, display: 'flex', justifyContent: 'space-between', gap: 1, overflowWrap: 'anywhere' }} label={tool}
          control={<Switch size="small" checked={server.allowedTools?.includes(tool) ?? false}
            onChange={(_, checked) => save(listAssistantMcpServers(owner).map((entry) => (entry.desktopId || entry.url) === key ? {
              ...entry,
              allowedTools: checked ? [...new Set([...(entry.allowedTools || []), tool])] : (entry.allowedTools || []).filter((name) => name !== tool),
            } : entry))} />} />
      ))}
      </Collapse>
    </Box>; })}
    {!formOpen && status ? <Alert severity="error">{status.text}</Alert> : null}
    <Menu anchorEl={menu?.anchor} open={!!menu} onClose={() => setMenu(undefined)}>
      {menu?.server.url && !menu.server.desktopId ? <MenuItem onClick={() => { openForm(menu.server); setMenu(undefined); }}>{isZh ? '编辑' : 'Edit'}</MenuItem> : null}
      <MenuItem onClick={() => { setRemoving(menu?.server); setMenu(undefined); }}>{isZh ? '移除' : 'Remove'}</MenuItem>
    </Menu>
    <Dialog open={!!removing} onClose={() => setRemoving(undefined)} fullWidth maxWidth="xs">
      <DialogTitle>{isZh ? '移除 MCP 服务器' : 'Remove MCP server'}</DialogTitle>
      <DialogContent sx={{ overflowWrap: 'anywhere' }}>{removing?.name}</DialogContent>
      <DialogActions>
        <Button onClick={() => setRemoving(undefined)}>{isZh ? '取消' : 'Cancel'}</Button>
        <Button color="error" onClick={() => { if (removing) void remove(removing); setRemoving(undefined); }}>{isZh ? '移除' : 'Remove'}</Button>
      </DialogActions>
    </Dialog>
    <Dialog open={formOpen} onClose={() => { if (!adding) { setFormOpen(false); setSecret(''); setEnv('{}'); } }} fullWidth maxWidth="sm">
    <Box component="form" onSubmit={(event) => { event.preventDefault(); if (!adding) void add(); }}>
      <DialogTitle>{editing ? (isZh ? '编辑服务器' : 'Edit server') : (isZh ? '添加 MCP 服务器' : 'Add MCP server')}</DialogTitle>
      <DialogContent sx={{ display: 'grid', gap: 1.5, pt: '8px !important' }}>
      {status ? <Alert severity="error">{status.text}</Alert> : null}
      <TextField size="small" label={isZh ? '名称' : 'Name'} value={name} slotProps={{ htmlInput: { maxLength: 100 } }} onChange={(event) => setName(event.target.value)} sx={{ flex: '1 1 120px' }} />
      {desktop ? <TextField select size="small" label={isZh ? '连接方式' : 'Transport'} value={transport} onChange={(event) => setTransport(event.target.value)}>
        <MenuItem value="http">Streamable HTTP</MenuItem><MenuItem value="stdio">stdio</MenuItem>
      </TextField> : null}
      {transport === 'http' ? <>
        <TextField size="small" label="URL" value={url} onChange={(event) => {
          setUrl(event.target.value);
          if (auth === 'keep' && event.target.value.trim() !== editing?.url) setAuth('none');
        }} />
        <TextField select size="small" label={isZh ? '认证方式' : 'Authentication'} value={auth}
          onChange={(event) => { setAuth(event.target.value); setSecret(''); }}>
          {editing && editing.url === url.trim() && (editing.webCredential || hasAssistantMcpLocalCredential(owner, editing.url))
            ? <MenuItem value="keep">{isZh ? '保留已保存凭据' : 'Keep saved credential'}</MenuItem> : null}
          <MenuItem value="none">{isZh ? '无认证' : 'None'}</MenuItem>
          <MenuItem value="bearer">Bearer Token</MenuItem>
          <MenuItem value="key">API Key</MenuItem>
        </TextField>
        {auth === 'bearer' || auth === 'key' ? <TextField required size="small" type="password" autoComplete="new-password" label={auth === 'key' ? 'API Key' : 'Bearer Token'} value={secret} onChange={(event) => setSecret(event.target.value)} /> : null}
        {auth === 'key' ? <TextField required size="small" label={isZh ? 'API Key 请求头' : 'API key header'} value={header} onChange={(event) => setHeader(event.target.value)} /> : null}
      </> : <>
        <TextField size="small" label={isZh ? '可执行文件绝对路径' : 'Executable absolute path'} value={command} onChange={(event) => setCommand(event.target.value)} sx={{ flex: '3 1 240px' }} />
        <TextField size="small" label={isZh ? '参数（JSON 数组）' : 'Arguments (JSON array)'} value={args} onChange={(event) => setArgs(event.target.value)} />
        <TextField size="small" label={isZh ? '工作目录（可选）' : 'Working directory (optional)'} value={cwd} onChange={(event) => setCwd(event.target.value)} />
        <TextField size="small" type="password" label={isZh ? '环境变量（JSON 对象）' : 'Environment variables (JSON object)'} value={env} onChange={(event) => setEnv(event.target.value)} />
      </>}
      </DialogContent>
      <DialogActions>
      <Button disabled={adding} onClick={() => { setFormOpen(false); setSecret(''); setEnv('{}'); }}>{isZh ? '取消' : 'Cancel'}</Button>
      <Button variant="contained" type="submit" disabled={adding || !name.trim() || !(transport === 'http' ? url.trim() : command.trim())}>
        {editing ? (isZh ? '保存' : 'Save') : (isZh ? '添加' : 'Add')}
      </Button>
      </DialogActions>
    </Box>
    </Dialog>
  </Box>;
}
