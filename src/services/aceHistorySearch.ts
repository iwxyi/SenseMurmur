import { useAuthStore } from '../stores/useAuthStore';
import { generateEmbeddings } from './aiClient';
import { HISTORY_MODEL, historyRanker, type HistoryIndexOptions } from './historyVectorIndex';
import { assertWorkspaceActive, getWorkspaceSignal } from './workspaceLifecycle';

export function aceHistoryRanker(enabled: () => boolean, signal?: AbortSignal, queryOnly = false) {
  return historyRanker(aceHistoryOptions(enabled, signal, queryOnly ? 1600 : 4500), queryOnly);
}

export function aceHistoryOptions(enabled: () => boolean, signal?: AbortSignal, timeoutMs = 4500): HistoryIndexOptions {
  const workspace = getWorkspaceSignal();
  const owner = useAuthStore.getState().user?.id;
  return {
    owner: owner ?? '',
    model: HISTORY_MODEL,
    check() {
      assertWorkspaceActive(workspace);
      signal?.throwIfAborted();
      if (!owner || owner !== useAuthStore.getState().user?.id || !enabled()) {
        throw new DOMException('History search context changed', 'AbortError');
      }
    },
    async embed(input) {
      const timeout = AbortSignal.timeout(timeoutMs);
      const result = await generateEmbeddings({
        provider: 'official-acedata', model: HISTORY_MODEL, baseUrl: '/api/ai', apiKey: '',
      }, input, { signal: AbortSignal.any(signal ? [workspace, signal, timeout] : [workspace, timeout]) });
      return result.embeddings;
    },
  };
}
