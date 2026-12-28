import { useSyncExternalStore } from 'react';
import { Box, Stack, Typography } from '@mui/material';
import type { Message } from '../../types/message';
import type { AICharacter } from '../../types/character';
import { useChatStore } from '../../stores/useChatStore';
import { useMessageStore } from '../../stores/useMessageStore';
import { useFactArchiveStore } from '../../stores/useFactArchiveStore';
import { visibleTraceEvidence } from '../../services/factualMemory';
import { safeExcerpt } from '../../services/memoryHistory';
import { diagnosticVersion, recentReplyTraces, replyTrace, sharedQuote, subscribeDiagnostics, tokenTotal } from '../../services/replyDiagnostics';
import SurfaceCard from '../common/SurfaceCard';
import SectionHeader from '../common/SectionHeader';
import DebugChip from '../common/DebugChip';

const labels = { user: '用户原话', ai: '角色原话', care: '持续关注', post: '已发布朋友圈', memory: '角色记忆', fact: '事实概述' };

export function ReplyDetails({ message, members }: { message: Message; members: AICharacter[] }) {
  useSyncExternalStore(subscribeDiagnostics, diagnosticVersion, diagnosticVersion);
  // Invalidate an open preview on revocation, edits, or a branch change.
  useChatStore(s => s.chats);
  useChatStore(s => s.pendingOperations);
  useMessageStore(s => s.messages);
  useMessageStore(s => s.messageWindowsByChatId);
  useMessageStore(s => s.pendingOperations);
  useFactArchiveStore(s => s.chats);
  const trace = replyTrace(message);
  if (!trace) return <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>暂无本轮调试记录。仅保留本次开启记忆调试后最近 80 轮，无法还原旧请求。</Typography>;
  const visible = visibleTraceEvidence(trace, members.find(m => m.id === trace.actor));
  const sent = trace.evidence.filter(e => e.sent.length);
  const requests = trace.calls.filter(c => c.stage === '生成回复');
  return <Stack spacing={0.75} sx={{ mb: 1.5, overflowWrap: 'anywhere' }}>
    <Typography variant="subtitle2">本轮记忆 · 选出 {trace.evidence.length} 条，注入 {sent.length} 条</Typography>
    <Typography variant="caption" color="text.secondary">历史检索范围累计 {trace.pool} 条发言。仅列可追溯片段和记忆，重合示例排除本轮输入与近期对话中已有的措辞。其余重合也不能证明采用或归因正确，意译和隐性影响无法判定。</Typography>
    {trace.evidence.map((item, i) => {
      const text = visible.has(item) ? safeExcerpt(item.text) : '';
      const quote = text && item.sent.includes(requests.length) && sharedQuote(text, message.content, trace.recentQuotes);
      return <Box key={i} sx={{ borderLeft: 2, borderColor: quote ? 'success.main' : 'divider', pl: 1 }}>
        <Typography variant="caption">{labels[item.kind]} · {item.sent.length ? '已注入' + (requests.length > 1 ? '第 ' + item.sent.join('、') + ' 次请求' : '') : '未确认注入'}
          {text && ' · ' + new Date(item.time).toLocaleDateString() + (['post','memory'].includes(item.kind) ? '' : item.room === trace.room ? ' · 本会话' : ' · 其他会话')}</Typography>
        <Typography variant="body2">{text || '当前无法核验来源或受权限限制，内容已隐藏'}</Typography>
        {item.kind === 'care' && message.metadata?.careFollowUp?.topicId === item.id && message.metadata?.careFollowUp?.asked === true &&
          <Typography variant="caption" color="success.main">角色标出的提及原句已在回复中核对</Typography>}
        {quote && <Typography variant="caption" color="success.main">此气泡也出现了「{quote}」</Typography>}
      </Box>;
    })}
    <Typography variant="subtitle2">生成共 {trace.total} ms · 上下文准备 {trace.preparation ?? '—'} ms · 检索 {trace.recall} ms</Typography>
    {trace.calls.map((c,i) => <Typography variant="body2" key={i}>
      {c.stage} · {c.ms === undefined ? '进行中' : c.ms + ' ms'}{c.failed && '（失败）'}{c.first !== undefined && ' · 首字 ' + c.first + ' ms'}
      {' · 输入 ' + tokenTotal([c],'input') + ' / 输出 ' + tokenTotal([c],'output') + ' Token'}
    </Typography>)}
    <Typography variant="caption" color="text.secondary">同轮气泡共用请求，检索含事实筛选和向量查询。陪伴评估与事实记录在后台执行。带“约”的用量按文本预算估算，缺失值显示为 —。</Typography>
  </Stack>;
}

export function RecentReplies({ messages }: { messages: Message[] }) {
  useSyncExternalStore(subscribeDiagnostics, diagnosticVersion, diagnosticVersion);
  const turns = recentReplyTraces(messages);
  if (!turns.length) return null;
  const calls = turns.flatMap(t => t.calls);
  const front = calls.filter(c => c.stage !== '陪伴评估' && c.stage !== '事实记录');
  const background = calls.filter(c => !front.includes(c));
  return <SurfaceCard>
    <SectionHeader title={'最近 ' + turns.length + ' 轮调试'} subtitle="当前会话最近 200 条可见消息，最多 20 轮，同轮气泡合并计算" dense action={<DebugChip />} />
    <Typography variant="body2">有记忆注入 {turns.filter(t => t.evidence.some(e => e.sent.length)).length} 轮 · 平均生成 {Math.round(turns.reduce((n,t) => n+t.total,0)/turns.length)} ms · 平均检索 {Math.round(turns.reduce((n,t) => n+t.recall,0)/turns.length)} ms</Typography>
    {[front, background].map((group,i) => <Typography variant="body2" key={i}>{i ? '后台' : '前台'} {group.length} 次 · 输入 {tokenTotal(group,'input')} / 输出 {tokenTotal(group,'output')} Token</Typography>)}
    <Typography variant="caption" color="text.secondary">“约”为估算。长按或右键角色消息，选择“查看参数”核对详情。</Typography>
  </SurfaceCard>;
}
