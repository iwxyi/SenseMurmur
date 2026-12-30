import type { GroupChat } from '../types/chat';
import type { DriverEventPayload } from '../types/chat';
import type { Message } from '../types/message';
import { resolveSessionFamilyKey } from './sessionEngineKeys';

export interface SessionLoopDecision {
  canRun: boolean;
  runAction: boolean;
  runChat: boolean;
  actionFirst: boolean;
}

export interface AnalysisRunPolicyTrace {
  applies: boolean;
  manualActivation: boolean;
  structuralContinuation: boolean;
  latestVisibleType: Message['type'] | null;
  latestHasArtifacts: boolean;
  latestHasLanding: boolean;
  reason: 'not_analysis' | 'raw_allows_run' | 'manual_activation' | 'structural_continuation' | 'no_structural_progress';
}

function getLatestVisibleMessage(messages: Message[]) {
  return [...messages].reverse().find((message) => !message.isDeleted && !message.isStreaming && !message.isOptimistic && !message.metadata?.withdrawal?.withdrawn && message.type !== 'system' && message.type !== 'event') || null;
}

function hasDeliberationArtifactMaterial(message: Message | null) {
  const artifacts = message?.metadata?.deliberationArtifacts;
  if (!artifacts) return false;
  return Boolean(
    artifacts.claims?.length
    || artifacts.evidence?.length
    || artifacts.issues?.length
    || artifacts.verdicts?.length
    || artifacts.summary?.text?.trim(),
  );
}

function hasDeliberationLanding(message: Message | null) {
  const artifacts = message?.metadata?.deliberationArtifacts;
  if (!artifacts) return false;
  return Boolean(artifacts.verdicts?.length || artifacts.summary?.text?.trim());
}

function discussionMaterial(message: Message) {
  const data = message.metadata?.deliberationArtifacts;
  return [...(data?.claims || []), ...(data?.evidence || []), ...(data?.issues || [])]
    .map(entry => entry.text.trim()).filter(Boolean);
}

function advancesDiscussion(messages: Message[], latest: Message | null) {
  if (latest?.type !== 'ai' || hasDeliberationLanding(latest)) return false;
  const remaining = new Set(discussionMaterial(latest));
  for (let i = messages.lastIndexOf(latest) - 1; i >= 0 && remaining.size; i--) {
    const row = messages[i];
    if (row.isDeleted || row.isStreaming || row.isOptimistic || row.metadata?.withdrawal?.withdrawn) continue;
    if (row.type === 'user' || row.type === 'god') break;
    if (row.type === 'ai') for (const text of discussionMaterial(row)) remaining.delete(text);
  }
  return remaining.size > 0;
}

export function applyAnalysisRunPolicy(params: {
  chat: GroupChat;
  messages: Message[];
  iterationCount: number;
  manualStart?: boolean;
  rawDecision: SessionLoopDecision;
}): { decision: SessionLoopDecision; trace: AnalysisRunPolicyTrace } {
  const latestVisible = getLatestVisibleMessage(params.messages);
  const applies = resolveSessionFamilyKey(params.chat) === 'analysis';
  const latestHasArtifacts = hasDeliberationArtifactMaterial(latestVisible);
  const latestHasLanding = hasDeliberationLanding(latestVisible);
  const scenario = params.chat.sessionKind?.scenarioId;
  const bounded = scenario === 'roundtable-review' || scenario === 'courtroom-deliberation';
  const manualActivation = applies && params.iterationCount === 1 && params.manualStart !== false;
  // Other analysis modes retain their existing continuous discussion behavior.
  const structuralContinuation = applies && !manualActivation && (!bounded || advancesDiscussion(params.messages, latestVisible));
  const overridden = applies && !params.rawDecision.canRun && (manualActivation || structuralContinuation);
  const reason: AnalysisRunPolicyTrace['reason'] = !applies
    ? 'not_analysis'
    : params.rawDecision.canRun
      ? 'raw_allows_run'
      : manualActivation
        ? 'manual_activation'
        : structuralContinuation
          ? 'structural_continuation'
          : 'no_structural_progress';

  return {
    decision: overridden
      ? { canRun: true, runChat: true, runAction: false, actionFirst: false }
      : params.rawDecision,
    trace: {
      applies,
      manualActivation,
      structuralContinuation,
      latestVisibleType: latestVisible?.type || null,
      latestHasArtifacts,
      latestHasLanding,
      reason,
    },
  };
}

export function buildAnalysisRunPolicyEvent(trace: AnalysisRunPolicyTrace): DriverEventPayload | null {
  void trace;
  return null;
}
