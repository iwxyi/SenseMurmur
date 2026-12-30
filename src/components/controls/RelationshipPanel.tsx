import { alpha, useTheme } from '@mui/material/styles';
import { Box, Chip, Dialog, DialogContent, DialogTitle, Divider, IconButton, Stack, Tooltip, Typography } from '@mui/material';
import { ArrowLeftRightIcon as SwapHorizRoundedIcon, ChevronDownIcon as ExpandMoreRoundedIcon, ChevronRightIcon as ChevronRightRoundedIcon } from '../../icons';
import SurfaceCard from '../common/SurfaceCard';
import SectionHeader from '../common/SectionHeader';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { AICharacter } from '../../types/character';
import type { GroupChat } from '../../types/chat';
import type { Message } from '../../types/message';
import type { CompanionshipProjection, UserBondState } from '../../types/companionship';
import type { RelationshipAxisReason, RelationshipLedgerEntry } from '../../types/runtimeEvent';
import { buildRelationshipDisplaySummary, formatSignedRelationshipNumber, isMeaningfulRelationshipLedgerEntry, normalizeRelationshipLedgerEntry, toRelationshipDisplayDelta } from '../../services/relationshipLedger';
import { buildPresentedRelationshipLedger } from '../../services/relationshipPresentation';
import { projectRelationshipPanelData, type RelationshipPanelDiagnosticItem } from '../../services/relationshipPanelProjection';
import { compactPillChipSx } from '../../styles/interaction';
import { useSettingsStore } from '../../stores/useSettingsStore';
import { relationshipAxisDeltaColor, relationshipAxisValueColor } from '../../styles/relationshipAxisColor';

interface RelationshipPanelProps {
  chat: GroupChat;
  members: AICharacter[];
  messages?: Message[];
}

const METRIC_META = [
  { key: 'warmth', label: '亲和', hint: '表示接纳度、情感温度与靠近倾向。', color: '#22a06b' },
  { key: 'competence', label: '能力判断', hint: '表示对对方判断力、能力与专业性的评估。', color: '#3b82f6' },
  { key: 'trust', label: '信任', hint: '表示对可靠性、可预期性与合作安全感的判断。', color: '#14b8a6' },
  { key: 'threat', label: '威胁感', hint: '表示对风险、攻击性与压迫感的知觉。', color: '#ef4444' },
  { key: 'attachment', label: '在意', hint: '表示惦记、牵挂和把对方放进自己行动考量的程度。', color: '#ec4899' },
  { key: 'deference', label: '让位', hint: '表示是否会为对方让步、服从或承认其位置；负值表示更不愿让位。', color: '#f59e0b' },
] as const;

type AxisKey = typeof METRIC_META[number]['key'];

function buildMetricPolygon(values: number[], size = 84) {
  const center = size / 2;
  const radius = size / 2 - 8;
  return values.map((value, index) => {
    const angle = (Math.PI * 2 * index) / values.length - Math.PI / 2;
    const scaledRadius = radius * (Math.max(0, Math.min(100, value)) / 100);
    const x = center + Math.cos(angle) * scaledRadius;
    const y = center + Math.sin(angle) * scaledRadius;
    return `${x},${y}`;
  }).join(' ');
}

function buildHexRing(size = 84, scale = 1) {
  const center = size / 2;
  const radius = (size / 2 - 8) * scale;
  return METRIC_META.map((_, index) => {
    const angle = (Math.PI * 2 * index) / METRIC_META.length - Math.PI / 2;
    const x = center + Math.cos(angle) * radius;
    const y = center + Math.sin(angle) * radius;
    return `${x},${y}`;
  }).join(' ');
}

function trendLabel(trend: RelationshipLedgerEntry['trend']) {
  if (trend === 'volatile') return '震荡';
  if (trend === 'up') return '升温';
  if (trend === 'down') return '走低';
  return '持平';
}

function trendHint(trend: RelationshipLedgerEntry['trend']) {
  if (trend === 'volatile') return '最近变化方向反复，关系仍不稳定。';
  if (trend === 'up') return '最近证据整体推动关系升温。';
  if (trend === 'down') return '最近证据整体推动关系走低。';
  return '近期没有新证据推动明显变化。';
}

function summaryHint(summary: string) {
  if (summary === '中性') return '当前没有哪个关系轴足够突出。';
  return `当前最突出的关系轴：${summary}。`;
}

function companionshipPhaseLabel(phase: UserBondState['phase']) {
  const labels: Record<UserBondState['phase'], string> = {
    stranger: '陌生',
    curious: '开始在意',
    fond: '关系升温',
    ambiguous: '暧昧未确认',
    confessing: '确认边缘',
    confirmed: '已确认',
    passionate: '热络',
    deep: '稳定深入',
    cooling: '冷淡克制',
    crisis: '关系危机',
    reconciling: '修复中',
  };
  return labels[phase];
}

function companionshipStyleLabel(style: UserBondState['style']) {
  const labels: Record<UserBondState['style'], string> = {
    romantic: '亲密',
    ambiguous: '暧昧',
    friend: '朋友',
    family: '家人',
    mentor: '引导',
    custom: '自定义',
  };
  return labels[style];
}

function careInitiationLabel(value: number) {
  if (value <= 0) return '暂时不会主动打扰你';
  if (value === 1) return '会偶尔主动找你';
  if (value === 2) return '会比较自然地想起你';
  if (value === 3) return '会经常主动联系你';
  return '会很频繁地惦记你';
}

function expressionIntensityLabel(value: number) {
  if (value < 30) return '表达比较克制';
  if (value < 55) return '表达温和';
  if (value < 75) return '表达直接';
  return '表达很热烈';
}

function buildRelationshipStateChips(delta: ReturnType<typeof toRelationshipDisplayDelta>) {
  const chips: Array<{ label: string; color?: 'success' | 'warning' | 'info' | 'default'; hint: string }> = [];
  const warmth = delta.warmth || 0;
  const competence = delta.competence || 0;
  const trust = delta.trust || 0;
  const threat = delta.threat || 0;
  const attachment = delta.attachment || 0;
  const deference = delta.deference || 0;
  if (warmth >= 12 || trust >= 12) chips.push({ label: '高好感', color: 'success', hint: '亲和或信任较高，表示这一方更愿意靠近或接住对方。' });
  if (threat >= 12 || warmth <= -12 || trust <= -12) chips.push({ label: '有冲突', color: 'warning', hint: '威胁感较高，或亲和/信任明显偏低，表示这一方对对方有防备或摩擦。' });
  if (competence >= 12) chips.push({ label: '认可能力', color: 'info', hint: '能力判断较高，表示这一方更认可对方的判断力或本事。' });
  if (competence <= -12) chips.push({ label: '不太服气', color: 'warning', hint: '能力判断偏低，表示这一方不太认可对方的判断或表现。' });
  if (attachment >= 12) chips.push({ label: '明显在意', color: 'success', hint: '在意较高，表示这一方会更容易把对方的处境纳入自己的考虑。' });
  if (deference >= 12) chips.push({ label: '愿意让位', color: 'info', hint: '让位较高，表示这一方更愿意承认对方的位置或安排。' });
  return chips.slice(0, 3);
}

function formatSignedDelta(value: number) {
  return formatSignedRelationshipNumber(value);
}

function scalePositiveBiasedRadar(value: number) {
  if (value >= 0) return Math.max(24, Math.min(100, 40 + value * 0.6));
  return Math.max(18, Math.min(44, 40 + value * 0.44));
}

function buildRadarValue(entry: RelationshipLedgerEntry, axis: AxisKey) {
  const delta = toRelationshipDisplayDelta(entry.current);
  const value = delta[axis] || 0;
  return scalePositiveBiasedRadar(value);
}

function cleanRelationshipText(text: string) {
  return text
    .replace(/^[^：:]+[：:]/, '')
    .replace(/^[^↔]+↔[^：:]+[：:]/, '')
    .trim();
}

function formatBaselineValue(value: number) {
  return String(Math.round(value));
}

function buildAxisLabels(entry: RelationshipLedgerEntry, mode: 'light' | 'dark') {
  const normalized = normalizeRelationshipLedgerEntry(entry);
  const baseline = normalized.baseline || normalized.current;
  const adjustment = normalized.adjustment || { warmth: 0, competence: 0, trust: 0, threat: 0, attachment: 0, deference: 0 };
  const value = (axis: AxisKey) => ({ baseline: formatBaselineValue(baseline[axis] || 0), delta: `(${formatSignedDelta(adjustment[axis] || 0)})` });
  return [
    { key: 'warmth' as const, label: '亲和', value: value('warmth'), color: relationshipAxisValueColor('warmth', (baseline.warmth || 0) + (adjustment.warmth || 0), mode), deltaColor: relationshipAxisDeltaColor('warmth', adjustment.warmth || 0, mode), x: 56, y: 10, anchor: 'middle' as const, labelDy: 0, valueDy: 12 },
    { key: 'competence' as const, label: '能力', value: value('competence'), color: relationshipAxisValueColor('competence', (baseline.competence || 0) + (adjustment.competence || 0), mode), deltaColor: relationshipAxisDeltaColor('competence', adjustment.competence || 0, mode), x: 99, y: 30, anchor: 'start' as const, labelDy: -4, valueDy: 9 },
    { key: 'trust' as const, label: '信任', value: value('trust'), color: relationshipAxisValueColor('trust', (baseline.trust || 0) + (adjustment.trust || 0), mode), deltaColor: relationshipAxisDeltaColor('trust', adjustment.trust || 0, mode), x: 99, y: 84, anchor: 'start' as const, labelDy: -4, valueDy: 9 },
    { key: 'threat' as const, label: '威胁', value: value('threat'), color: relationshipAxisValueColor('threat', (baseline.threat || 0) + (adjustment.threat || 0), mode), deltaColor: relationshipAxisDeltaColor('threat', adjustment.threat || 0, mode), x: 56, y: 112, anchor: 'middle' as const, labelDy: 0, valueDy: 12 },
    { key: 'attachment' as const, label: '在意', value: value('attachment'), color: relationshipAxisValueColor('attachment', (baseline.attachment || 0) + (adjustment.attachment || 0), mode), deltaColor: relationshipAxisDeltaColor('attachment', adjustment.attachment || 0, mode), x: 13, y: 84, anchor: 'end' as const, labelDy: -4, valueDy: 9 },
    { key: 'deference' as const, label: '让位', value: value('deference'), color: relationshipAxisValueColor('deference', (baseline.deference || 0) + (adjustment.deference || 0), mode), deltaColor: relationshipAxisDeltaColor('deference', adjustment.deference || 0, mode), x: 13, y: 30, anchor: 'end' as const, labelDy: -4, valueDy: 9 },
  ];
}

function AxisReasonDialog({ open, onClose, axisLabel, reasons }: { open: boolean; onClose: () => void; axisLabel: string; reasons: RelationshipAxisReason[] }) {
  return (
    <Dialog open={open} onClose={onClose} maxWidth="xs" fullWidth>
      <DialogTitle>{axisLabel} 变化原因</DialogTitle>
      <DialogContent>
        <Stack spacing={1}>
          {reasons.length ? reasons.map((reason, index) => (
            <Box key={`${reason.axis}-${index}`} sx={{ p: 1, borderRadius: 2, bgcolor: 'action.hover' }}>
              <Typography variant="caption" color="text.secondary">{reason.reason} · {formatSignedDelta(reason.value)}</Typography>
              <Typography variant="body2">{reason.evidence}</Typography>
            </Box>
          )) : <Typography variant="body2" color="text.secondary">暂无单独原因记录</Typography>}
        </Stack>
      </DialogContent>
    </Dialog>
  );
}

function RadarAxisLabels({ entry, onOpenAxis }: { entry: RelationshipLedgerEntry; onOpenAxis: (axis: AxisKey) => void }) {
  const theme = useTheme();
  return (
    <>
      {buildAxisLabels(entry, theme.palette.mode).map((item) => {
        const meta = METRIC_META.find((axis) => axis.key === item.key);
        return (
          <Tooltip key={item.key} title={meta?.hint || item.label} arrow>
            <g transform={`translate(${item.x}, ${item.y})`} style={{ cursor: 'pointer' }} onClick={() => onOpenAxis(item.key)}>
              <text textAnchor={item.anchor} dy={item.labelDy} dominantBaseline="middle" fill="rgba(71, 85, 105, 0.92)" fontSize="11" fontWeight="600">{item.label}</text>
              <text textAnchor={item.anchor} dy={item.valueDy} dominantBaseline="middle" fontSize="11"><tspan fill={item.color}>{item.value.baseline}</tspan><tspan fill={item.deltaColor}> {item.value.delta}</tspan></text>
            </g>
          </Tooltip>
        );
      })}
    </>
  );
}

export function RelationshipRadar({ entry, onOpenAxis, compact = false }: { entry: RelationshipLedgerEntry; onOpenAxis: (axis: AxisKey) => void; compact?: boolean }) {
  const delta = toRelationshipDisplayDelta(entry.current);
  const scaledValues = METRIC_META.map((item) => buildRadarValue(entry, item.key));
  const size = compact ? 72 : 84;
  const center = size / 2;
  const armRadius = size / 2 - 8;
  const polygon = buildMetricPolygon(scaledValues, size);

  return (
    <Box sx={{ mt: compact ? 0 : 0.25, display: 'grid', placeItems: 'center' }}>
      <svg viewBox={compact ? '0 0 72 72' : '0 0 112 122'} width="100%" height={compact ? 72 : 122} aria-hidden="true" style={{ maxWidth: compact ? 72 : 210, overflow: 'visible' }}>
        <g transform={compact ? 'translate(0, 0)' : 'translate(14, 18)'}>
          {[0.33, 0.66, 1].map((scale) => (
            <polygon key={scale} points={buildHexRing(size, scale)} fill="none" stroke="rgba(148, 163, 184, 0.24)" strokeWidth="1" />
          ))}
          {METRIC_META.map((item, index) => {
            const angle = (Math.PI * 2 * index) / METRIC_META.length - Math.PI / 2;
            const x = center + Math.cos(angle) * armRadius;
            const y = center + Math.sin(angle) * armRadius;
            return <line key={item.key} x1={center} y1={center} x2={x} y2={y} stroke="rgba(148, 163, 184, 0.18)" strokeWidth="1" />;
          })}
          <polygon points={polygon} fill="rgba(124, 58, 237, 0.16)" stroke="rgba(124, 58, 237, 0.7)" strokeWidth="1.75" />
          {METRIC_META.map((item, index) => {
            const angle = (Math.PI * 2 * index) / METRIC_META.length - Math.PI / 2;
            const radius = armRadius * (scaledValues[index] / 100);
            const x = center + Math.cos(angle) * radius;
            const y = center + Math.sin(angle) * radius;
            return <circle key={item.key} cx={x} cy={y} r={compact ? '2' : '2.5'} fill={item.color} />;
          })}
        </g>
        {compact ? null : <RadarAxisLabels entry={entry} onOpenAxis={onOpenAxis} />}
      </svg>
    </Box>
  );
}

function buildRelationshipEvidenceLabel(entry: RelationshipLedgerEntry) {
  if (!entry.derived) return '';
  const stability = typeof entry.derived.stability === 'number' ? Math.round(entry.derived.stability) : null;
  const salience = typeof entry.derived.salience === 'number' ? Math.round(entry.derived.salience) : null;
  const reciprocity = typeof entry.derived.reciprocity === 'number' ? Math.round(entry.derived.reciprocity) : null;
  const stabilityLabel = stability === null ? '' : stability >= 70 ? '关系稳定' : stability >= 42 ? '仍在变化' : '容易摇摆';
  const salienceLabel = salience === null ? '' : salience >= 70 ? '证据显著' : salience >= 42 ? '证据增强' : '证据较轻';
  const reciprocityLabel = reciprocity === null ? '' : reciprocity >= 70 ? '双向接近' : reciprocity >= 42 ? '有来有回' : '单向明显';
  const labels = [
    stability !== null && stability < 70 ? stabilityLabel : '',
    salience !== null && salience >= 70 ? salienceLabel : '',
    reciprocity !== null && (reciprocity < 42 || reciprocity >= 70) ? reciprocityLabel : '',
  ].filter(Boolean);
  return labels.join(' · ');
}

function RelationshipEvidenceCard({ speakerName, evidence, label }: { speakerName?: string; evidence: string; label?: string }) {
  const cleaned = cleanRelationshipText(evidence);
  if (!cleaned) return null;
  return (
    <Box sx={(theme) => ({
      position: 'relative',
      mt: label ? 1.15 : 0,
      p: 1,
      pt: label ? 1.15 : 1,
      borderRadius: 1,
      border: `1px solid ${theme.palette.mode === 'light' ? 'rgba(15,23,42,0.055)' : 'rgba(226,232,240,0.08)'}`,
      bgcolor: theme.palette.mode === 'light' ? 'rgba(255,255,255,0.46)' : 'rgba(255,255,255,0.045)',
      backdropFilter: 'blur(12px) saturate(1.12)',
      WebkitBackdropFilter: 'blur(12px) saturate(1.12)',
    })}>
      {label ? (
        <Typography
          variant="caption"
          sx={(theme) => ({
            position: 'absolute',
            top: -9,
            left: 10,
            px: 0.35,
            lineHeight: 1.35,
            color: 'text.secondary',
            bgcolor: theme.palette.mode === 'light' ? 'rgba(255,255,255,0.82)' : 'rgba(24,24,31,0.88)',
            backdropFilter: 'blur(10px) saturate(1.08)',
            WebkitBackdropFilter: 'blur(10px) saturate(1.08)',
          })}
        >
          {label}
        </Typography>
      ) : null}
      {speakerName ? <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.35 }}>{speakerName}</Typography> : null}
      <Typography variant="body2">{cleaned}</Typography>
    </Box>
  );
}

function RelationshipCardFrame({ children }: { children: ReactNode }) {
  return (
    <Box
      sx={(theme) => ({
        p: 1.25,
        borderRadius: 1,
        border: `1px solid ${theme.palette.mode === 'light' ? 'rgba(15,23,42,0.075)' : 'rgba(226,232,240,0.105)'}`,
        bgcolor: theme.palette.mode === 'light' ? 'rgba(255,255,255,0.58)' : 'rgba(255,255,255,0.060)',
        boxShadow: theme.palette.mode === 'light'
          ? '0 1px 0 rgba(255,255,255,0.82) inset, 0 12px 28px rgba(15,23,42,0.055)'
          : '0 1px 0 rgba(255,255,255,0.08) inset, 0 14px 32px rgba(0,0,0,0.24)',
        backdropFilter: 'blur(18px) saturate(1.18)',
        WebkitBackdropFilter: 'blur(18px) saturate(1.18)',
        transition: 'transform 160ms ease, box-shadow 160ms ease, border-color 160ms ease, background-color 160ms ease',
        '&:hover': {
          transform: 'translateY(-1px)',
          boxShadow: theme.palette.mode === 'light'
            ? '0 1px 0 rgba(255,255,255,0.88) inset, 0 16px 34px rgba(15,23,42,0.075)'
            : '0 1px 0 rgba(255,255,255,0.10) inset, 0 18px 38px rgba(0,0,0,0.30)',
          borderColor: alpha(theme.palette.primary.main, 0.35),
        },
      })}
    >
      {children}
    </Box>
  );
}

function RelationshipLedgerCard({ entry, members, hideSpeakerName = false, reverseView = false }: { entry: RelationshipLedgerEntry; members: AICharacter[]; hideSpeakerName?: boolean; reverseView?: boolean }) {
  const normalizedEntry = normalizeRelationshipLedgerEntry(entry);
  const presented = buildPresentedRelationshipLedger({ relationshipLedger: [normalizedEntry] } as GroupChat, members)[0];
  const dominantSummary = buildRelationshipDisplaySummary(normalizedEntry);
  const [activeAxis, setActiveAxis] = useState<AxisKey | null>(null);
  const axisReasonMap = normalizedEntry.axisReasons || {};
  const activeMeta = useMemo(() => METRIC_META.find((item) => item.key === activeAxis) || null, [activeAxis]);
  const activeReasons = activeAxis && activeAxis in axisReasonMap
    ? (axisReasonMap[activeAxis as keyof typeof axisReasonMap] || [])
    : [];

  if (!presented) return null;

  const sectionMemberName = reverseView ? presented.targetName : presented.actorName;
  const counterpartName = reverseView ? presented.actorName : presented.targetName;
  const title = reverseView ? `来自 ${counterpartName}` : `对 ${counterpartName}`;
  const evidenceSpeakerName = hideSpeakerName || [sectionMemberName, counterpartName].includes(presented.speakerName)
    ? undefined
    : presented.speakerName;
  const evidenceLabel = buildRelationshipEvidenceLabel(normalizedEntry);

  return (
    <RelationshipCardFrame>
      <Stack spacing={0.85} sx={{ minWidth: 0 }}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.75, px: 0.25, pt: 0.25 }}>
          <Typography variant="body2" sx={{ fontWeight: 700 }}>{title}</Typography>
          <Tooltip title={trendHint(normalizedEntry.trend)} arrow>
            <Chip size="small" label={trendLabel(normalizedEntry.trend)} sx={compactPillChipSx} />
          </Tooltip>
          <Tooltip title={summaryHint(dominantSummary)} arrow>
            <Chip size="small" variant="outlined" label={dominantSummary} sx={compactPillChipSx} />
          </Tooltip>
        </Box>
        {presented.semanticSummary && presented.semanticSummary !== '普通互动' ? <Typography variant="caption" color="text.secondary" sx={{ px: 0.25 }}>关系阶段：{presented.semanticSummary}</Typography> : null}
        <RelationshipEvidenceCard speakerName={evidenceSpeakerName} evidence={presented.evidence || '暂无明确证据'} label={evidenceLabel} />
        <RelationshipRadar entry={normalizedEntry} onOpenAxis={setActiveAxis} />
      </Stack>
      <AxisReasonDialog open={Boolean(activeAxis)} onClose={() => setActiveAxis(null)} axisLabel={activeMeta?.label || '关系轴'} reasons={activeReasons} />
    </RelationshipCardFrame>
  );
}

function RelationshipFallbackCard({ memberName, targetName, note, relation, updatedAt }: { memberName: string; targetName: string; note?: string; relation: { warmth: number; competence: number; trust: number; threat: number; attachment: number; deference: number }; updatedAt: number }) {
  const fallbackEvidence = note?.trim() ? `预设备注：${note.trim()}` : '';
  const hasMeaningfulFallback = Math.abs(relation.warmth) >= 8 || Math.abs(relation.competence) >= 8 || Math.abs(relation.trust) >= 8 || Math.abs(relation.threat) >= 8 || Boolean(note?.trim());
  const [activeAxis, setActiveAxis] = useState<AxisKey | null>(null);
  const activeMeta = useMemo(() => METRIC_META.find((item) => item.key === activeAxis) || null, [activeAxis]);
  const fallbackEntry: RelationshipLedgerEntry = {
    pairKey: `${memberName}->${targetName}`,
    actorId: memberName,
    targetId: targetName,
    current: relation,
    derived: {},
    axisReasons: {},
    trend: 'flat',
    recentEvents: [],
    lastUpdatedAt: updatedAt,
  };
  const summary = buildRelationshipDisplaySummary(fallbackEntry);
  const normalizedFallbackEntry = normalizeRelationshipLedgerEntry(fallbackEntry);
  const stateChips = buildRelationshipStateChips(toRelationshipDisplayDelta(normalizedFallbackEntry.current));
  const evidenceLabel = buildRelationshipEvidenceLabel(normalizedFallbackEntry);

  if (!hasMeaningfulFallback && !isMeaningfulRelationshipLedgerEntry(normalizedFallbackEntry)) return null;

  return (
    <RelationshipCardFrame>
      <Stack spacing={0.85} sx={{ minWidth: 0 }}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.75, px: 0.25, pt: 0.25 }}>
          <Typography variant="body2" sx={{ fontWeight: 700 }}>对 {targetName}</Typography>
          <Tooltip title="近期没有新证据驱动明显变化。" arrow>
            <Chip size="small" label="持平" sx={compactPillChipSx} />
          </Tooltip>
          <Tooltip title={summaryHint(summary)} arrow>
            <Chip size="small" variant="outlined" label={summary} sx={compactPillChipSx} />
          </Tooltip>
        </Box>
        {stateChips.length ? (
          <Stack direction="row" spacing={0.75} sx={{ flexWrap: 'wrap' }} useFlexGap>
            {stateChips.map((chip) => (
              <Tooltip key={chip.label} title={chip.hint} arrow>
                <Chip size="small" color={chip.color || 'default'} variant="outlined" label={chip.label} sx={compactPillChipSx} />
              </Tooltip>
            ))}
          </Stack>
        ) : null}
        {fallbackEvidence ? <RelationshipEvidenceCard evidence={fallbackEvidence} label={evidenceLabel} /> : null}
        <RelationshipRadar entry={normalizedFallbackEntry} onOpenAxis={setActiveAxis} />
      </Stack>
      <AxisReasonDialog open={Boolean(activeAxis)} onClose={() => setActiveAxis(null)} axisLabel={activeMeta?.label || '关系轴'} reasons={[]} />
    </RelationshipCardFrame>
  );
}

function RelationshipDiagnostics({ items }: { items: RelationshipPanelDiagnosticItem[] }) {
  if (!items.length) return null;
  return (
    <RelationshipCardFrame>
      <Stack spacing={0.85} sx={{ minWidth: 0 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, flexWrap: 'wrap' }}>
          <Chip size="small" color="warning" variant="outlined" label="数据异常" sx={compactPillChipSx} />
          <Typography variant="body2" sx={{ fontWeight: 700 }}>未解析关系目标</Typography>
        </Box>
        <Typography variant="caption" color="text.secondary">
          以下关系来自当前会话关系数据，但目标不在当前可解析角色列表中；它们不会作为当前会话关系展示。
        </Typography>
        <Stack spacing={0.75}>
          {items.map((item, index) => (
            <Box key={`${item.member.id}-${item.targetId}-${index}`} sx={{ display: 'grid', gap: 0.35, p: 0.85, borderRadius: 1, bgcolor: 'action.hover' }}>
              <Typography variant="caption" sx={{ fontWeight: 700, overflowWrap: 'anywhere' }}>
                {item.member.name} → 未解析成员({item.targetId})
              </Typography>
              {item.note?.trim() ? (
                <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                  {item.note.trim()}
                </Typography>
              ) : null}
              <Typography variant="caption" color="text.secondary">
                亲和 {formatSignedRelationshipNumber(item.relation.warmth)} · 能力 {formatSignedRelationshipNumber(item.relation.competence)} · 信任 {formatSignedRelationshipNumber(item.relation.trust)} · 威胁 {formatSignedRelationshipNumber(item.relation.threat)}
              </Typography>
            </Box>
          ))}
        </Stack>
      </Stack>
    </RelationshipCardFrame>
  );
}

function DirectUserRelationshipCard({ character, bond, evidence, debug = false }: { character: AICharacter; bond: UserBondState; evidence: string[]; debug?: boolean }) {
  const intimacy = bond.intimacy;
  const carePolicy = bond.carePolicy;
  const rows = [
    { label: '心动', value: intimacy.attraction },
    { label: '亲密', value: intimacy.intimacy },
    { label: '牵挂', value: intimacy.attachment },
    { label: '想念', value: intimacy.longing },
    { label: '安全感', value: intimacy.security },
  ];
  const visibleEvidence = [
    ...bond.phaseEvidence,
    ...evidence,
    ...bond.pendingCareTopics.map((item) => `关心：${item.text}`),
    ...bond.pendingPromises.map((item) => `约定：${item.text}`),
  ].filter(Boolean).slice(0, 4);
  return (
    <RelationshipCardFrame>
      <Stack spacing={0.9} sx={{ minWidth: 0 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, flexWrap: 'wrap' }}>
          <Typography variant="body2" sx={{ fontWeight: 700 }}>{character.name} → 你</Typography>
          <Chip size="small" color="primary" variant="outlined" label={companionshipPhaseLabel(bond.phase)} sx={compactPillChipSx} />
          <Chip size="small" variant="outlined" label={companionshipStyleLabel(bond.style)} sx={compactPillChipSx} />
        </Box>
        <Typography variant="caption" color="text.secondary">
          称呼：{bond.addressing.currentAddress || '你'} · {careInitiationLabel(carePolicy.dailyInitiationBudget)} · {expressionIntensityLabel(carePolicy.expressionIntensity)}
        </Typography>
        {debug ? (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, flexWrap: 'wrap' }}>
            <Chip size="small" color="info" variant="outlined" label="调试" sx={compactPillChipSx} />
            <Typography variant="caption" color="text.secondary">
              主动预算 {carePolicy.dailyInitiationBudget}/天 · 触发敏感度 {carePolicy.triggerSensitivity} · 沉默阈值 {carePolicy.silenceAnxietyThresholdHours}h · 表达强度 {carePolicy.expressionIntensity}
            </Typography>
          </Box>
        ) : null}
        <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0, 1fr))', gap: 0.6 }}>
          {rows.map((row) => (
            <Box key={row.label} sx={{ display: 'grid', gap: 0.2, p: 0.7, borderRadius: 1, bgcolor: 'action.hover', textAlign: 'center', minWidth: 0 }}>
              <Typography variant="caption" color="text.secondary">{row.label}</Typography>
              <Typography variant="body2" sx={{ fontWeight: 700 }}>{row.value}</Typography>
            </Box>
          ))}
        </Box>
        {bond.intimateConflict ? (
          <Typography variant="caption" color="warning.main" sx={{ overflowWrap: 'anywhere' }}>
            当前张力：{bond.intimateConflict.summary}
          </Typography>
        ) : null}
        {visibleEvidence.length ? (
          <Box sx={{ display: 'grid', gap: 0.4 }}>
            {visibleEvidence.map((item, index) => (
              <Typography key={`${item}-${index}`} variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                {item}
              </Typography>
            ))}
          </Box>
        ) : null}
      </Stack>
    </RelationshipCardFrame>
  );
}

export default function RelationshipPanel({ chat, members, messages = [] }: RelationshipPanelProps) {
  const usesMemberRelationshipSections = chat.type !== 'direct';
  const developerMode = useSettingsStore((state) => state.developerMode);
  const showAdvancedRuntimePanels = useSettingsStore((state) => state.developerUI.showAdvancedRuntimePanels);
  const showDiagnostics = developerMode && showAdvancedRuntimePanels;
  const collapseStorageKey = `relationship-panel-collapse:${chat.id}`;
  const [reverseLedger, setReverseLedger] = useState(false);
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem(collapseStorageKey);
      if (!raw) return {};
      const parsed = JSON.parse(raw) as Record<string, boolean>;
      return typeof parsed === 'object' && parsed !== null ? parsed : {};
    } catch {
      return {};
    }
  });

  const persistCollapsedSections = (next: Record<string, boolean>) => {
    setCollapsedSections(next);
    try {
      localStorage.setItem(collapseStorageKey, JSON.stringify(next));
    } catch {
      // ignore persistence errors
    }
  };
  const projected = useMemo(
    () => projectRelationshipPanelData(chat, members, reverseLedger),
    [chat, members, reverseLedger],
  );
  const directCharacter = chat.type === 'direct' ? members.find((member) => chat.memberIds.includes(member.id)) || members[0] || null : null;
  const [directCompanionship, setDirectCompanionship] = useState<CompanionshipProjection | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (!directCharacter) {
      setDirectCompanionship(null);
      return undefined;
    }
    void import('../../services/companionshipProjection').then((module) => {
      if (cancelled) return;
      setDirectCompanionship(module.buildUserCompanionshipProjection({ chat, character: directCharacter, messages }));
    });
    return () => {
      cancelled = true;
    };
  }, [chat, directCharacter, messages]);
  const directUserBond = directCompanionship?.userBond || null;
  const groupedLedgerSections = chat.type === 'direct' ? [] : projected.ledgerSections;
  const fallbackSections = chat.type === 'direct' ? [] : projected.fallbackSections;
  const diagnostics = projected.diagnostics;
  const sectionKeys = projected.sectionKeys;
  const hasDirectUserRelationshipCard = Boolean(chat.type === 'direct' && directCharacter && directUserBond);

  const collapsedCount = sectionKeys.filter((key) => collapsedSections[key]).length;
  const shouldCollapseAll = collapsedCount < sectionKeys.length;

  const toggleSection = (key: string) => {
    persistCollapsedSections({ ...collapsedSections, [key]: !collapsedSections[key] });
  };

  const toggleAllSections = () => {
    const next = { ...collapsedSections };
    sectionKeys.forEach((key) => {
      next[key] = shouldCollapseAll;
    });
    persistCollapsedSections(next);
  };

  return (
    <SurfaceCard sx={{ overflow: 'visible' }}>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
        <SectionHeader title={chat.type === 'group' ? '关系脉络' : '成员信息'} dense />
        {usesMemberRelationshipSections && sectionKeys.length ? (
          <Stack direction="row" spacing={0.5}>
            <Tooltip title={reverseLedger ? '切换为“该成员对其他人”' : '切换为“其他人对该成员”'} arrow>
              <IconButton size="small" onClick={() => setReverseLedger((value) => !value)}>
                <SwapHorizRoundedIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            <Tooltip title={shouldCollapseAll ? '全部折叠' : '全部展开'} arrow>
              <IconButton size="small" onClick={toggleAllSections}>
                {shouldCollapseAll ? <ExpandMoreRoundedIcon fontSize="small" /> : <ChevronRightRoundedIcon fontSize="small" />}
              </IconButton>
            </Tooltip>
          </Stack>
        ) : null}
      </Box>
      {hasDirectUserRelationshipCard && directCharacter && directUserBond ? (
        <Box sx={{ mb: groupedLedgerSections.length ? 1.25 : 0 }}>
          <DirectUserRelationshipCard character={directCharacter} bond={directUserBond} evidence={directCompanionship?.evidence || []} debug={developerMode} />
        </Box>
      ) : null}
      {showDiagnostics && diagnostics.length ? (
        <Box sx={{ mb: groupedLedgerSections.length || fallbackSections.length ? 1.25 : 0 }}>
          <RelationshipDiagnostics items={diagnostics} />
        </Box>
      ) : null}
      {groupedLedgerSections.length ? (
        <Stack spacing={1.25}>
          {groupedLedgerSections.map(({ member, items, sectionKey }) => {
            const collapsed = Boolean(collapsedSections[sectionKey]);
            return (
              <Box key={member.id}>
                <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
                  <Typography variant="body2" sx={{ fontWeight: 600 }}>
                    {member.name}{collapsed ? '' : reverseLedger ? ' ← 对内视角' : ' → 对外视角'}
                  </Typography>
                  <IconButton size="small" onClick={() => toggleSection(sectionKey)}>
                    {collapsed ? <ChevronRightRoundedIcon fontSize="small" /> : <ExpandMoreRoundedIcon fontSize="small" />}
                  </IconButton>
                </Box>
                {!collapsed ? (
                  <Stack spacing={1} sx={{ mt: 0.5 }}>
                    {items.map((entry) => <RelationshipLedgerCard key={entry.pairKey} entry={entry} members={members} hideSpeakerName={false} reverseView={reverseLedger} />)}
                  </Stack>
                ) : null}
                <Divider sx={{ mt: 1 }} />
              </Box>
            );
          })}
        </Stack>
      ) : fallbackSections.length === 0 && !hasDirectUserRelationshipCard ? (
        <Typography variant="caption" color="text.secondary">暂无结构化关系数据</Typography>
      ) : (
        <Stack spacing={1.25}>
          {fallbackSections.map(({ member, items, sectionKey }) => {
            const collapsed = Boolean(collapsedSections[sectionKey]);
            return (
              <Box key={member.id}>
                <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
                  <Typography variant="body2" sx={{ fontWeight: 600 }}>
                    {member.name}{collapsed ? '' : reverseLedger ? ' ← 对内视角' : ' → 对外视角'}
                  </Typography>
                  <IconButton size="small" onClick={() => toggleSection(sectionKey)}>
                    {collapsed ? <ChevronRightRoundedIcon fontSize="small" /> : <ExpandMoreRoundedIcon fontSize="small" />}
                  </IconButton>
                </Box>
                {!collapsed ? (
                  <Stack spacing={1} sx={{ mt: 0.5 }}>
                    {items.map((relation, index) => {
                      return (
                        <RelationshipFallbackCard
                          key={`${member.id}-${index}`}
                          memberName={member.name}
                          targetName={relation.targetName}
                          note={relation.note}
                          relation={relation.relation}
                          updatedAt={chat.updatedAt}
                        />
                      );
                    })}
                  </Stack>
                ) : null}
                <Divider sx={{ mt: 1 }} />
              </Box>
            );
          })}
        </Stack>
      )}
    </SurfaceCard>
  );
}
