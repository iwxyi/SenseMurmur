import CloseIcon from '@mui/icons-material/Close';
import { modelLabels } from '../../services/modelLabels';
import { filterProviders, groupProviders, providerTypes } from './providerFilters';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { IconButton, Tab, Tabs, Box, Button, Chip, Dialog, DialogContent, DialogTitle, FormControlLabel, Paper, Stack, Switch, Table, TableBody, TableCell, TableHead, TableRow, TextField, Tooltip, Typography } from '@mui/material';
import AdminAIProviderPage from './AdminAIProviderPage';
import AdminRequestState, { getAdminErrorMessage } from '../../components/admin/AdminRequestState';
import { AdminMetricGrid, AdminSection, AdminTableFrame, type AdminMetricItem } from '../../components/admin/AdminSurface';
import { adminApi } from '../../services/adminApi';

const labels = modelLabels(true);

type BalanceState = {
  loading: boolean;
  value: string;
  error: string | null;
};

function providerSortWeight(item: Record<string, unknown>) {
  const code = String(item.code || '');
  if (code === 'api2d') return 100;
  if (String(item.status || '') === 'active') return 0;
  return 50;
}

function sortProviders(items: Array<Record<string, unknown>>) {
  return items.slice().sort((left, right) => {
    const leftWeight = providerSortWeight(left);
    const rightWeight = providerSortWeight(right);
    if (leftWeight !== rightWeight) return leftWeight - rightWeight;
    return String(left.code || '').localeCompare(String(right.code || ''), 'zh-CN');
  });
}

function formatBalanceNumber(value: number, maximumFractionDigits: number) {
  const rounded = Number(value.toFixed(maximumFractionDigits));
  const displayValue = Object.is(rounded, -0) ? 0 : rounded;
  return new Intl.NumberFormat('zh-CN', {
    maximumFractionDigits,
    minimumFractionDigits: 0,
    useGrouping: false,
  }).format(displayValue);
}

function formatBalance(result: Record<string, unknown>, providerCode: string) {
  const value = Number(result.availableBalance ?? result.available_balance ?? result.balance);
  if (!Number.isFinite(value)) return '未知';
  const normalizedProviderCode = providerCode.trim().toLowerCase();
  const unit = String(result.currencyUnit ?? result.currency_unit ?? '').trim().toLowerCase();
  if (normalizedProviderCode === 'moacode' || normalizedProviderCode === 'moacode-team' || unit === 'moacode_balance' || unit === 'usd') return `$${formatBalanceNumber(value, 2)}`;
  if (normalizedProviderCode === 'acedata') return `${formatBalanceNumber(value, 4)} ${unit === 'ace_point' ? 'ACE 积分' : unit}`;
  if (normalizedProviderCode === 'api2d') return `${formatBalanceNumber(value, 0)}P`;
  if (normalizedProviderCode === 'deepseek' || unit === 'cny' || unit === 'rmb') return `￥${formatBalanceNumber(value, 2)}`;
  const text = formatBalanceNumber(value, 4);
  return unit ? `${text} ${unit}` : text;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function asArray(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value) ? value.filter((item) => item && typeof item === 'object' && !Array.isArray(item)) as Array<Record<string, unknown>> : [];
}

function formatOpsNumber(value: unknown, digits = 2) {
  const parsed = Number(value || 0);
  if (!Number.isFinite(parsed)) return '0';
  return new Intl.NumberFormat('zh-CN', {
    maximumFractionDigits: digits,
    minimumFractionDigits: 0,
  }).format(parsed);
}

function formatOpsPoints(value: unknown) {
  return `${formatOpsNumber(value, 2)}P`;
}

function formatConfigPoints(value: string) {
  if (value.trim() === '') return '0P';
  return `${formatOpsNumber(Number(value), 2)}P`;
}

function formatOpsPercent(value: unknown) {
  const parsed = Number(value || 0);
  if (!Number.isFinite(parsed)) return '0%';
  return `${formatOpsNumber(parsed * 100, 1)}%`;
}

function buildOpsMetricItem({
  label,
  value,
  subValue,
  tone = 'primary',
}: {
  label: string;
  value: string;
  subValue?: string;
  tone?: AdminMetricItem['tone'];
}): AdminMetricItem {
  return {
    key: label,
    label,
    value,
    helper: subValue,
    tone,
  };
}

function OpsRankingTable({
  title,
  rows,
  labelBuilder,
}: {
  title: string;
  rows: Array<Record<string, unknown>>;
  labelBuilder?: (row: Record<string, unknown>) => string;
}) {
  const displayRows = rows.slice(0, 5);
  return (
    <AdminSection title={title} sx={{ flex: { xs: '0 0 auto', lg: '1 1 360px' }, minWidth: 0 }} bodySx={{ p: 0 }}>
      <AdminTableFrame minWidth={520}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>对象</TableCell>
              <TableCell align="right">请求</TableCell>
              <TableCell align="right">收入</TableCell>
              <TableCell align="right">成本</TableCell>
              <TableCell align="right">毛利</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {displayRows.length ? displayRows.map((row) => (
              <TableRow key={`${String(row.key || '')}-${String(row.providerCode || '')}-${String(row.model || '')}`}>
                <TableCell>
                  <Typography variant="body2" sx={{ fontWeight: 800, lineHeight: 1.3 }}>{labelBuilder ? labelBuilder(row) : String(row.label || row.key || '-')}</Typography>
                </TableCell>
                <TableCell align="right">{formatOpsNumber(row.requestCount, 0)}</TableCell>
                <TableCell align="right">{formatOpsPoints(row.revenuePoints)}</TableCell>
                <TableCell align="right">{formatOpsPoints(row.estimatedCostPoints)}</TableCell>
                <TableCell align="right">
                  <Typography variant="body2" color={Number(row.grossProfitPoints || 0) >= 0 ? 'success.main' : 'error.main'} sx={{ fontWeight: 800 }}>
                    {formatOpsPoints(row.grossProfitPoints)}
                  </Typography>
                </TableCell>
              </TableRow>
            )) : (
              <TableRow>
                <TableCell colSpan={5}>
                  <Typography variant="body2" color="text.secondary" sx={{ py: 0.5 }}>暂无数据</Typography>
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </AdminTableFrame>
    </AdminSection>
  );
}

function OpsSummaryPanel({
  summary,
  loading,
  error,
  onRetry,
}: {
  summary: Record<string, unknown> | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}) {
  const today = asRecord(summary?.today);
  const month = asRecord(summary?.month);
  const metricItems = [
    buildOpsMetricItem({ label: '今日收入', value: formatOpsPoints(today.revenuePoints), subValue: `请求 ${formatOpsNumber(today.requestCount, 0)} 次`, tone: 'primary' }),
    buildOpsMetricItem({ label: '今日成本', value: formatOpsPoints(today.estimatedCostPoints), subValue: `毛利 ${formatOpsPoints(today.grossProfitPoints)}`, tone: 'warning' }),
    buildOpsMetricItem({ label: '本月收入', value: formatOpsPoints(month.revenuePoints), subValue: `用户 ${formatOpsNumber(month.activeUsers, 0)} 个`, tone: 'success' }),
    buildOpsMetricItem({ label: '本月毛利率', value: formatOpsPercent(month.grossMargin), subValue: `成本 ${formatOpsPoints(month.estimatedCostPoints)}`, tone: 'info' }),
  ];
  return (
    <AdminSection
      title="AI 成本利润"
      subtitle="按调用收入、估算成本和用途排行查看运营质量"
      action={<Button size="small" variant="outlined" onClick={onRetry} disabled={loading}>刷新看板</Button>}
    >
      <Stack spacing={1.25}>
        <AdminRequestState loading={loading} error={error} onRetry={onRetry} />
        <AdminMetricGrid items={metricItems} minWidth={140} compact />
        <Stack direction={{ xs: 'column', lg: 'row' }} spacing={1} sx={{ alignItems: 'stretch' }}>
          <OpsRankingTable title="Provider 排行" rows={asArray(summary?.providers)} />
          <OpsRankingTable title="模型排行" rows={asArray(summary?.models)} labelBuilder={(row) => [row.providerCode, row.model || row.label].filter(Boolean).join(' / ')} />
        </Stack>
        <Stack direction={{ xs: 'column', lg: 'row' }} spacing={1} sx={{ alignItems: 'stretch' }}>
          <OpsRankingTable title="用途排行" rows={asArray(summary?.usages)} />
          <OpsRankingTable title="高消耗用户" rows={asArray(summary?.users)} labelBuilder={(row) => String(row.userNickname || row.userPhone || row.userId || row.label || '-')} />
        </Stack>
      </Stack>
    </AdminSection>
  );
}

function GlobalPointConfigPanel({
  form,
  loading,
  error,
  onOpen,
  onRetry,
}: {
  form: {
    aiEnabled: boolean;
    defaultProvisionEnabled: boolean;
    defaultGrantAmount: string;
  };
  loading: boolean;
  error: string | null;
  onOpen: () => void;
  onRetry: () => void;
}) {
  const metricItems: AdminMetricItem[] = [
    buildOpsMetricItem({ label: 'AI 平台', value: form.aiEnabled ? '开启' : '关闭', tone: form.aiEnabled ? 'success' : 'warning' }),
    buildOpsMetricItem({
      label: '注册默认点数',
      value: formatConfigPoints(form.defaultGrantAmount),
      subValue: form.defaultProvisionEnabled ? '自动发放' : '未启用',
      tone: form.defaultProvisionEnabled ? 'success' : 'warning',
    }),
    buildOpsMetricItem({
      label: '自动发放',
      value: form.defaultProvisionEnabled ? '开启' : '关闭',
      tone: 'default',
    }),
  ];
  return (
    <AdminSection
      title="AI 全局配置"
      action={<Button variant="outlined" size="small" onClick={onOpen}>编辑全局配置</Button>}
    >
      <Stack spacing={1.25}>
        <AdminRequestState loading={loading} error={error} onRetry={onRetry} />
        <AdminMetricGrid items={metricItems} minWidth={132} compact />
      </Stack>
    </AdminSection>
  );
}

function ProviderTable({
  items,
  balances,
  onOpen,
}: {
  items: Array<Record<string, unknown>>;
  balances: Record<string, BalanceState>;
  onOpen: (providerCode: string) => void;
}) {
  return (
    <AdminTableFrame minWidth={480}>
      <Table size="small">
        <TableHead>
          <TableRow>
            <TableCell>供应商</TableCell>
            <TableCell>AI 调用地址</TableCell>
            <TableCell>余额</TableCell>
            <TableCell>状态</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {items.map((item) => {
            const code = String(item.code || '');
            const balance = balances[code];
            return (
              <TableRow
                key={code}
                hover
                onClick={() => onOpen(code)}
                sx={{ cursor: 'pointer' }}
              >
                <TableCell>
                  {String(item.name || '')}

                </TableCell>
                <TableCell sx={{ overflowWrap: 'anywhere' }}>{String(item.base_url || '—')}</TableCell>
                <TableCell>
                  {balance?.loading ? (
                    <Typography variant="body2" color="text.secondary">查询中</Typography>
                  ) : balance?.error ? (
                    <Tooltip title={balance.error} arrow placement="top">
                      <Typography
                        variant="body2"
                        color="text.secondary"
                        sx={{ display: 'inline-flex', fontWeight: 800, cursor: 'help' }}
                      >
                        —
                      </Typography>
                    </Tooltip>
                  ) : (
                    <Typography variant="body2" sx={{ fontWeight: 800 }}>{balance?.value || '-'}</Typography>
                  )}
                </TableCell>
                <TableCell>
                  <Chip
                    size="small"
                    label={String(item.status || '') === 'active' ? '启用' : '停用'}
                    color={String(item.status || '') === 'active' ? 'success' : 'default'}
                    sx={{ height: 22 }}
                  />
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </AdminTableFrame>
  );
}

export default function AdminAIPage({ speechItems = [], onSpeech, canReadAi = true, speechKind, speechProvider, speechEditor, speechBusy, speechActions }: {
  speechItems?: Record<string, unknown>[];
  onSpeech?: (kind: 'tts' | 'stt' | null, code: string) => void;
  canReadAi?: boolean;
  speechKind?: 'tts' | 'stt' | null;
  speechProvider?: string | null;
  speechEditor?: ReactNode;
  speechActions?: ReactNode;
  speechBusy?: boolean;
} = {}) {
  const [aiCode, setAiCode] = useState('');
  const [filter, setFilter] = useState('all');
  const editingCode = speechKind ? speechProvider || '' : aiCode;
  const [aiItems, setItems] = useState<Array<Record<string, unknown>>>([]);
  const speech = speechItems.filter(row => row.category === 'tts' || row.category === 'stt');
  const [actionSlot, setActionSlot] = useState<HTMLDivElement | null>(null);
  const [aiSaving, setAiSaving] = useState(false);
  const items = useMemo(() => groupProviders(canReadAi ? aiItems : [], speechItems), [aiItems, canReadAi, speechItems]);
  const filteredItems = filterProviders(items, filter);
  const hasAi = canReadAi && aiItems.some(row => row.code === editingCode);
  const available = speech.filter(row => row.providerCode === editingCode);
  const openProvider = (code: string) => {
    const key = code === 'ace-nanobanana' ? 'acedata' : code;
    const kind = speech.find(row => row.providerCode === key && (!['tts', 'stt'].includes(filter) || row.category === filter))?.category;
    if (kind && (['tts', 'stt'].includes(filter) || !canReadAi || !aiItems.some(row => row.code === key))) {
      setAiCode('');
      onSpeech?.(kind === 'tts' ? 'tts' : 'stt', key);
    } else setAiCode(key);
  };
  const [balances, setBalances] = useState<Record<string, BalanceState>>({});

  const [opsSummary, setOpsSummary] = useState<Record<string, unknown> | null>(null);
  const [globalDialogOpen, setGlobalDialogOpen] = useState(false);
  const [globalForm, setGlobalForm] = useState({
    aiEnabled: true,
    defaultProvisionEnabled: true,
    defaultGrantAmount: '',
    defaultDailyQuota: '',
    defaultMonthlyQuota: '',
    defaultPlanCode: 'default',
  });
  const [loading, setLoading] = useState(false);

  const [opsLoading, setOpsLoading] = useState(false);
  const [globalLoading, setGlobalLoading] = useState(false);
  const [globalSaving, setGlobalSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [opsError, setOpsError] = useState<string | null>(null);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const loadProviders = async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await adminApi.getAiProviders();
      const nextItems = sortProviders(result.items || []);
      const runtime = new Map(result.runtime?.map(row => [row.code, row]));

      setItems(nextItems.map(item => ({ ...item, types: providerTypes(String(item.code), runtime.get(item.code)) })));
      setBalances(Object.fromEntries(nextItems.map((item) => [String(item.code || ''), {
        loading: item.status === 'active' && item.accountBalanceSupported !== false,
        value: item.accountBalanceSupported === false ? '不支持查询' : '',
        error: null,
      }])));
      void Promise.all(nextItems.map(async (item) => {
        const code = String(item.code || '');
        if (!code || item.status !== 'active' || item.accountBalanceSupported === false) return;
        try {
          const balance = await adminApi.getAiProviderAccountBalance(code);
          setBalances((prev) => ({ ...prev, [code]: { loading: false, value: formatBalance(balance, code), error: null } }));
        } catch (balanceError) {
          setBalances((prev) => ({ ...prev, [code]: { loading: false, value: '', error: getAdminErrorMessage(balanceError) } }));
        }
      }));
    } catch (loadError) {
      setError(getAdminErrorMessage(loadError));
    } finally {
      setLoading(false);
    }
  };



  const loadOpsSummary = async () => {
    setOpsLoading(true);
    setOpsError(null);
    try {
      const result = await adminApi.getAiOpsSummary();
      setOpsSummary(result);
    } catch (loadError) {
      setOpsError(getAdminErrorMessage(loadError));
    } finally {
      setOpsLoading(false);
    }
  };

  const loadGlobalConfig = async () => {
    setGlobalLoading(true);
    setGlobalError(null);
    try {
      const result = await adminApi.getPlatformGlobalConfig();
      const ai = result.ai || {};
      setGlobalForm({
        aiEnabled: ai.aiEnabled !== false,
        defaultProvisionEnabled: ai.defaultProvisionEnabled == null ? true : Boolean(ai.defaultProvisionEnabled),
        defaultGrantAmount: ai.defaultGrantAmount == null ? '' : String(ai.defaultGrantAmount),
        defaultDailyQuota: ai.defaultDailyQuota == null ? '' : String(ai.defaultDailyQuota),
        defaultMonthlyQuota: ai.defaultMonthlyQuota == null ? '' : String(ai.defaultMonthlyQuota),
        defaultPlanCode: ai.defaultPlanCode == null ? '' : String(ai.defaultPlanCode),
      });
    } catch (loadError) {
      setGlobalError(getAdminErrorMessage(loadError));
    } finally {
      setGlobalLoading(false);
    }
  };

  const openGlobalDialog = () => {
    setGlobalDialogOpen(true);
    void loadGlobalConfig();
  };

  const saveGlobalConfig = async () => {
    setGlobalSaving(true);
    setGlobalError(null);
    try {
      await adminApi.updatePlatformGlobalConfig({
        ai: {
          aiEnabled: globalForm.aiEnabled,
          defaultProvisionEnabled: globalForm.defaultProvisionEnabled,
          defaultGrantAmount: globalForm.defaultGrantAmount ? Number(globalForm.defaultGrantAmount) : 0,
          defaultDailyQuota: globalForm.defaultDailyQuota ? Number(globalForm.defaultDailyQuota) : 0,
          defaultMonthlyQuota: globalForm.defaultMonthlyQuota ? Number(globalForm.defaultMonthlyQuota) : 0,
          defaultPlanCode: globalForm.defaultPlanCode.trim() || null,
        },
      });
      setGlobalDialogOpen(false);
      await loadGlobalConfig();
    } catch (saveError) {
      setGlobalError(getAdminErrorMessage(saveError));
    } finally {
      setGlobalSaving(false);
    }
  };

  useEffect(() => {
    if (!canReadAi) return;
    void loadProviders();
    void loadOpsSummary();
    void loadGlobalConfig();
  }, [canReadAi]);

  const closeProvider = () => {
    if (speechBusy || aiSaving) return;
    setAiCode('');
    onSpeech?.(null, '');
    if (canReadAi) void loadProviders();
  };

  return (
    <Stack spacing={1}>
      {canReadAi && <GlobalPointConfigPanel
        form={globalForm}
        loading={globalLoading}
        error={globalError}
        onOpen={openGlobalDialog}
        onRetry={() => void loadGlobalConfig()}
      />}

      <AdminSection
        title="供应商列表"
        action={canReadAi && <Button size="small" onClick={() => void loadProviders()} disabled={loading}>刷新</Button>}
        bodySx={{ p: 0 }}
      >
        <Box sx={{ '&:empty': { display: 'none' }, '& .MuiAlert-root': { mx: 1.5, my: 0.75 } }}>
          <AdminRequestState loading={canReadAi && loading} error={canReadAi ? error : null} onRetry={() => void loadProviders()} />
        </Box>
        <Tabs value={filter} onChange={(_, value: string) => setFilter(value)} variant="scrollable" allowScrollButtonsMobile
          sx={{ minHeight: 40, '& .MuiTab-root': { minWidth: 0, minHeight: 40, px: 1.25, py: 0.75 } }}>
          <Tab value="all" label={`全部 (${filterProviders(items, 'all').length})`} />
          {Object.entries(labels).map(([kind, label]) => (canReadAi || kind === 'tts' || kind === 'stt') &&
            <Tab key={kind} value={kind} label={label} />)}
          <Tab value="inactive" label={`未启用 (${filterProviders(items, 'inactive').length})`} />
        </Tabs>
        {filteredItems.length ? <ProviderTable items={filteredItems} balances={balances} onOpen={openProvider} />
          : !loading && !error && <Typography align="center" color="text.secondary" sx={{ py: 3 }}>
            {filter === 'inactive' ? '暂无未启用的供应商' : '该分类暂无已启用的供应商'}
          </Typography>}
      </AdminSection>
      <Dialog open={Boolean(editingCode)} maxWidth="sm" fullWidth onClose={closeProvider}>
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 2, py: 1 }}>
          <Typography component="span" variant="h6" noWrap sx={{ flex: 1 }}>
            {String(items.find(row => row.code === editingCode)?.name || '供应商配置')}
          </Typography>
          <div ref={setActionSlot} />
          {speechKind && speechActions}
          <IconButton size="small" aria-label="关闭" disabled={speechBusy || aiSaving} onClick={closeProvider}><CloseIcon /></IconButton>
        </DialogTitle>
        {hasAi ? (
          <AdminAIProviderPage key={editingCode} embeddedCode={editingCode} actionSlot={actionSlot} onSaving={setAiSaving}
            speechKinds={(['tts', 'stt'] as const).filter(kind => available.some(row => row.category === kind))}
            speechKind={speechKind} speechBusy={speechBusy}
            onSpeechChange={kind => {
              setAiCode(kind ? '' : editingCode);
              onSpeech?.(kind, editingCode);
            }} />
        ) : available.length > 1 && (
          <Tabs variant="scrollable" allowScrollButtonsMobile value={speechKind}
            onChange={(_, kind: 'tts' | 'stt') => onSpeech?.(kind, editingCode)}>
            {available.map(row => <Tab key={String(row.category)} disabled={speechBusy} value={String(row.category)}
              label={row.category === 'tts' ? '语音合成' : '语音识别'} />)}
          </Tabs>
        )}
        {speechKind && speechEditor}
      </Dialog>

      {canReadAi && <OpsSummaryPanel summary={opsSummary} loading={opsLoading} error={opsError} onRetry={() => void loadOpsSummary()} />}

      <Dialog open={globalDialogOpen} onClose={() => setGlobalDialogOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1, py: 1 }}>
          <Box component="span" sx={{ flex: 1 }}>AI 全局配置</Box>
          <Button size="small" variant="contained" disabled={globalSaving || globalLoading} onClick={() => void saveGlobalConfig()}>保存</Button>
          <IconButton aria-label="关闭" disabled={globalSaving} onClick={() => setGlobalDialogOpen(false)}><CloseIcon /></IconButton>
        </DialogTitle>
        <DialogContent>
          <Stack spacing={1.5} sx={{ pt: 1 }}>
            <AdminRequestState loading={globalLoading} error={globalError} onRetry={() => void loadGlobalConfig()} />
            <FormControlLabel
              control={<Switch checked={globalForm.aiEnabled} disabled={globalLoading || globalSaving} onChange={(event) => setGlobalForm((prev) => ({ ...prev, aiEnabled: event.target.checked }))} />}
              label="启用 AI 平台"
            />
            <Paper variant="outlined" sx={{ p: 1.5, borderRadius: 2 }}>
              <Stack spacing={1.25}>
                <Typography variant="subtitle2" sx={{ fontWeight: 800 }}>新用户默认发放</Typography>
                <FormControlLabel
                  control={<Switch checked={globalForm.defaultProvisionEnabled} onChange={(event) => setGlobalForm((prev) => ({ ...prev, defaultProvisionEnabled: event.target.checked }))} />}
                  label="新用户注册后自动开通默认 AI 权益并分配额度"
                />
                <TextField label="默认点数" value={globalForm.defaultGrantAmount} onChange={(event) => setGlobalForm((prev) => ({ ...prev, defaultGrantAmount: event.target.value }))} fullWidth />
              </Stack>
            </Paper>

          </Stack>
        </DialogContent>
      </Dialog>
    </Stack>
  );
}
