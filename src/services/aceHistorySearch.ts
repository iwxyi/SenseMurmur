import type { HistoryWitness } from './memoryHistory';
import { useAuthStore } from '../stores/useAuthStore';
import { generateEmbeddings, type PublicAiRequestError } from './aiClient';
import { HISTORY_MODEL, historyRanker, type HistoryIndexOptions } from './historyVectorIndex';
import { assertWorkspaceActive, getWorkspaceSignal } from './workspaceLifecycle';

type QueryFlight = { controller: AbortController; readers: number; result: Promise<number[][]> };
const unavailableUntil = new WeakMap<AbortSignal, number>();
const pending = new WeakMap<AbortSignal, Map<string, QueryFlight>>();

// Share only the foreground query, never candidates, ranks or permission
// decisions. One listener leaving must not cancel another listener's turn.
function sharedQuery(workspace: AbortSignal, key: string, caller: AbortSignal,
  send: (signal: AbortSignal) => Promise<number[][]>) {
  caller.throwIfAborted();
  const flights = pending.get(workspace) ?? new Map<string, QueryFlight>();
  pending.set(workspace, flights);
  let existing = flights.get(key);
  if (!existing || existing.controller.signal.aborted) {
    const controller = new AbortController();
    const result = send(controller.signal).finally(() => {
      if (flights.get(key)?.controller === controller) flights.delete(key);
    });
    existing = { controller, readers: 0, result };
    flights.set(key, existing);
  }
  const flight = existing;
  flight.readers++;
  return new Promise<number[][]>((resolve, reject) => {
    const cancel = () => {
      if (--flight.readers === 0) flight.controller.abort(caller.reason);
      reject(caller.reason);
    };
    caller.addEventListener('abort', cancel, { once: true });
    flight.result.then(resolve, reject).finally(() => {
      caller.removeEventListener('abort', cancel);
      if (!caller.aborted) flight.readers--;
    });
  });
}

export function aceHistoryRanker(enabled: () => boolean, signal?: AbortSignal, queryOnly = false, vector?: HistoryWitness['vector']) {
  return historyRanker(aceHistoryOptions(enabled, signal, queryOnly, vector), queryOnly);
}

export function aceHistoryOptions(enabled: () => boolean, signal?: AbortSignal, queryOnly = false, vector?: HistoryWitness['vector']): HistoryIndexOptions {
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
      const send = async (cancel?: AbortSignal) => {
        if ((unavailableUntil.get(workspace) ?? 0) > Date.now()) {
          throw new Error('ACE embedding service temporarily unavailable');
        }
        const timeout = AbortSignal.timeout(queryOnly ? 1600 : 4500);
        const meter = vector?.(input[0]);
        const result = await generateEmbeddings({
          provider: 'official-acedata', model: HISTORY_MODEL, baseUrl: '/api/ai', apiKey: '',
        }, input, { signal: AbortSignal.any(cancel ? [workspace, cancel, timeout] : [workspace, timeout]) }).catch(error => {
          const diagnostic = (error as PublicAiRequestError | null)?.diagnostic;
          if (diagnostic && [502, 503, 504].includes(diagnostic.upstreamStatus ?? diagnostic.status)) {
            unavailableUntil.set(workspace, Date.now() + 60_000);
          }
          meter?.finish();
          throw error;
        });
        meter?.onUsage(result.usage);
        meter?.finish('');
        return result.embeddings;
      };
      return queryOnly && input.length === 1
        ? sharedQuery(workspace, JSON.stringify([owner, HISTORY_MODEL, input[0]]), signal ?? workspace, send)
        : send(signal);
    },
  };
}
