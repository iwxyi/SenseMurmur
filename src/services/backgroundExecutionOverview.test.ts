import { describe, expect, it, vi } from 'vitest';
import { isSafelyResumableConversation, isSafelyResumableWorkflow, loadBackgroundExecutionOverview, projectBackgroundExecutionOverview, resumeAllSafelyRecoverableBackgroundRuns } from './backgroundExecutionOverview';
import { normalizeConversation } from '../types/chat';
import { currentWorkflowScope, indexedDbWorkflowRepository, type WorkflowSnapshot, type WorkflowTaskStatus } from './workflowRunRuntime';

function sample(id: string, status: WorkflowSnapshot['run']['status'], taskStatus: WorkflowTaskStatus): WorkflowSnapshot {
  return {
    run: { id, chatId: id, goal: '回复', status, generation: 0, planVersion: 1, updatedAt: 1 },
    tasks: [{ id: `${id}-task`, runId: id, kind: 'assistant_reply', input: {}, dependsOn: [], status: taskStatus, attempt: 0, updatedAt: 1 }],
  };
}

describe('background execution overview', () => {
  it('reads each account snapshot once per action and keeps the existing workflow categories and ordering', async () => {
    const kinds = ['team_plan', 'ai_direct_conversation_turn', 'group_conversation_turn', 'ai_direct_reply', 'direct_reply', 'assistant_reply'];
    const snapshots = kinds.map((kind) => {
      const snapshot = sample(kind, 'active', 'queued');
      snapshot.tasks[0].kind = kind;
      return snapshot;
    });
    const routed = sample('routed-to-team', 'active', 'queued');
    routed.tasks[0].output = { route: 'team' };
    const unrelated = sample('other-workflow', 'active', 'queued');
    unrelated.tasks[0].kind = 'unrelated';
    const list = vi.spyOn(indexedDbWorkflowRepository, 'list')
      .mockResolvedValueOnce([routed, unrelated, ...snapshots])
      .mockResolvedValueOnce([]);
    try {
      expect(await loadBackgroundExecutionOverview()).toEqual({
        running: 0, queued: 6, interrupted: 0, blocked: 0, resumable: 0, chatId: 'assistant_reply',
      });
      expect(list).toHaveBeenCalledExactlyOnceWith(currentWorkflowScope());
      expect(await resumeAllSafelyRecoverableBackgroundRuns()).toEqual({ submitted: 0 });
      expect(list.mock.calls).toEqual([[currentWorkflowScope()], [currentWorkflowScope()]]);
    } finally {
      list.mockRestore();
    }
  });

  it('projects persisted runs and live ownership without counting completed work', () => {
    const overview = projectBackgroundExecutionOverview([
      sample('active', 'active', 'running'),
      sample('queued', 'active', 'queued'),
      sample('paused', 'paused', 'queued'),
      sample('blocked', 'paused', 'result_unknown'),
      sample('done', 'completed', 'completed'),
      sample('awaiting-close', 'active', 'completed'),
      sample('abandoned-review', 'paused', 'abandoned'),
    ], ['active']);
    expect(overview).toEqual({ running: 1, queued: 1, interrupted: 1, blocked: 1, resumable: 0, chatId: 'active' });
  });

  it('only resumes interrupted work that is safe to continue automatically', () => {
    expect(isSafelyResumableWorkflow(sample('queued-after-interrupt', 'paused', 'queued'))).toBe(true);
    expect(isSafelyResumableWorkflow(sample('waiting-external', 'paused', 'waiting_external'))).toBe(true);
    expect(isSafelyResumableWorkflow(sample('unknown-result', 'paused', 'result_unknown'))).toBe(false);
    expect(isSafelyResumableWorkflow(sample('needs-user', 'paused', 'waiting_user'))).toBe(false);
    expect(isSafelyResumableWorkflow(sample('failed', 'paused', 'failed'))).toBe(false);
    expect(isSafelyResumableWorkflow(sample('cancelled', 'paused', 'cancelled'))).toBe(false);
    expect(isSafelyResumableWorkflow(sample('active', 'active', 'queued'))).toBe(false);
  });

  it('resumes committed conversation checkpoints but respects story and study stop gates', () => {
    const checkpoint = sample('committed', 'paused', 'completed');
    checkpoint.tasks[0].output = { outcome: 'committed', messageId: 'saved-reply' };
    const conversation = normalizeConversation({ id: 'conversation', type: 'group', mode: 'group_discussion',
      sessionKind: { topology: 'group', family: 'conversation', scenarioId: 'open-chat', surfaceProfile: 'text' } });
    const story = normalizeConversation({ id: 'story', type: 'group', mode: 'group_discussion',
      sessionKind: { topology: 'group', family: 'conversation', scenarioId: 'story-reader', surfaceProfile: 'hybrid' } });
    const study = normalizeConversation({ id: 'study', type: 'group', mode: 'classroom',
      sessionKind: { topology: 'group', family: 'study', scenarioId: 'learning-progress', surfaceProfile: 'hybrid' } });
    expect(isSafelyResumableConversation(checkpoint, conversation)).toBe(true);
    expect(isSafelyResumableConversation(checkpoint, story)).toBe(false);
    expect(isSafelyResumableConversation(checkpoint, study)).toBe(false);
    expect(isSafelyResumableConversation(sample('no-commit', 'paused', 'completed'), conversation)).toBe(false);
  });
});
