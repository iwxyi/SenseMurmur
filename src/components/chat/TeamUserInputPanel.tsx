import { useMemo, useRef, useState } from 'react';
import { Box, Button, TextField, Typography } from '@mui/material';
import type { WorkflowSnapshot, WorkflowTask } from '../../services/workflowRunRuntime';
import type { ConversationAnswer, ConversationChoices } from '../../types/conversationChoices';
import type { AssistantArtifactVersion, AssistantHtmlRuntimeManifest } from '../../types/assistantArtifact';
import AssistantHtmlFrame from '../../features/assistantHtml/AssistantHtmlFrame';
import ConversationChoiceList from './ConversationChoiceList';

function escapeHtml(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

export default function TeamUserInputPanel({ run, task, disabled, onAnswer }: {
  run: WorkflowSnapshot;
  task: WorkflowTask;
  disabled: boolean;
  onAnswer: (run: WorkflowSnapshot, task: WorkflowTask, answer: ConversationAnswer) => Promise<void>;
}) {
  const [answer, setAnswer] = useState('');
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const input = task.input;
  const choices = (input as { task?: { choices?: ConversationChoices } } | undefined)?.task?.choices;
  const html = useMemo(() => {
    if (choices?.presentation !== 'html') return null;
    const multiple = choices.mode === 'multiple';
    const artifactId = `${run.run.id}:${task.id}`;
    const manifest: AssistantHtmlRuntimeManifest = {
      schemaVersion: 1, presentation: 'inline', executionMode: 'declarative',
      submission: {
        interactionId: 'workflow-choice', label: '提交所选', resultType: 'selection',
        fields: [{ name: 'choice', type: multiple ? 'multi_choice' : 'single_choice', required: true,
          options: choices.options.map(({ value }) => value) }],
        sendToAssistant: true, createArtifactVersion: true,
      },
    };
    const content = `<style>label{display:flex;gap:.5rem;align-items:start;padding:.25rem;white-space:pre-wrap;overflow-wrap:anywhere}</style>
      <form aria-label="答复选项">${choices.options.map(({ value, label }) =>
        `<label><input name="choice" type="${multiple ? 'checkbox' : 'radio'}" value="${escapeHtml(value)}"${multiple ? '' : ' required'}><span>${escapeHtml(label)}</span></label>`).join('')}
      <button type="submit">提交所选</button></form>`;
    const version: AssistantArtifactVersion = {
      id: String(run.run.planVersion), artifactId, sourceMessageId: '', content, createdAt: task.updatedAt,
    };
    return { artifactId, manifest, version };
  }, [choices, run.run.id, run.run.planVersion, task.id, task.updatedAt]);
  const submit = async (response: ConversationAnswer) => {
    if (disabled || pending.current) return;
    pending.current = true;
    setSaving(true);
    setError(null);
    try {
      await onAnswer(run, task, response);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存答复失败');
    } finally {
      pending.current = false;
      setSaving(false);
    }
  };
  const question = input && typeof input === 'object' && 'task' in input && input.task && typeof input.task === 'object'
    && 'goal' in input.task && typeof input.task.goal === 'string' ? input.task.goal : '请补充完成任务所需的信息';
  return <Box sx={{ display: 'grid', gap: 1, overflowWrap: 'anywhere' }}>
    <Typography variant="subtitle2">等待你的答复</Typography>
    <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>{question}</Typography>
    {html ? <AssistantHtmlFrame {...html} inline readOnly={disabled}
      onSubmit={({ payload }) => {
        const value = payload.choice;
        return submit({ selectedValues: typeof value === 'string' ? [value] : value as string[] });
      }} />
      : choices && <ConversationChoiceList options={choices.options} multiple={choices.mode === 'multiple'}
        disabled={disabled || saving} onSubmit={(selectedValues) => { void submit({ selectedValues }); }} />}
    <TextField multiline minRows={2} fullWidth size="small" label="你的答复" value={answer}
      disabled={disabled || saving} onChange={(event) => { setAnswer(event.target.value); setError(null); }}
      slotProps={{ htmlInput: { maxLength: 4000 } }} />
    {error && <Typography role="alert" variant="caption" color="error.main">{error}</Typography>}
    <Box><Button size="small" variant="outlined" disabled={disabled || saving || !answer.trim()} onClick={() => {
      void submit(answer);
    }}>{saving ? '正在保存' : '答复并继续'}</Button></Box>
  </Box>;
}
