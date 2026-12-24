import { storageKey } from '../constants/brand';
import { rankHistoryVectors } from './historySearch';

export const HISTORY_MODEL = 'text-embedding-3-small';
export type HistoryRanker = (query: string, candidates: string[]) => Promise<ReturnType<typeof rankHistoryVectors>>;

const STORE = 'vectors';
const MAX_ROWS = 2048;
const TTL = 30 * 86400000;

function openIndex() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(storageKey('history-vectors'), 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE).createIndex('created', 'created');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

function transactionDone(tx: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('History index transaction aborted'));
  });
}

async function digest(owner: string, model: string, text: string) {
  const bytes = new TextEncoder().encode(JSON.stringify([owner, 'official-acedata', model, text]));
  return crypto.subtle.digest('SHA-256', bytes);
}

// No enumeration for retrieval. Every key must be derived from currently
// authorized text, including after a withdrawal, edit or audience change.
export interface HistoryIndexOptions {
  owner: string;
  model: string;
  check: () => void;
  embed: (input: string[]) => Promise<number[][]>;
}

export function historyRanker(options: HistoryIndexOptions, queryOnly = false): HistoryRanker {
  return (query, candidates) => accessIndex(options, query, candidates, queryOnly ? 0 : 16);
}

export async function warmHistoryVectors(options: HistoryIndexOptions, candidates: string[]) {
  await accessIndex(options, null, candidates, 16);
}

async function accessIndex(options: HistoryIndexOptions, query: string | null, candidates: string[], budget: number) {
  options.check();
  if (!options.owner || query === '' || !candidates.length) return [];
  const texts = [...new Set(query ? [query, ...candidates] : candidates)];
  const keys = await Promise.all(texts.map(text => digest(options.owner, options.model, text)));
  const db = await openIndex();
  try {
    const read = db.transaction(STORE);
    const requests = keys.map(key => read.objectStore(STORE).get(key));
    await transactionDone(read);
    const vectors = new Map<string, Float32Array>();
    const missing: number[] = [];
    const cutoff = Date.now() - TTL;
    requests.forEach(({ result }, i) => {
      if (result?.created > cutoff && result.vector instanceof Float32Array) {
        vectors.set(texts[i], result.vector);
      } else if (missing.length < budget + (query && !vectors.has(query) ? 1 : 0)) {
        missing.push(i);
      }
    });
    options.check();
    // No cached evidence means there is nothing to compare a query to.
    if (!query && !missing.length) return [];
    if (!budget && !candidates.some(text => vectors.has(text))) return [];
    if (missing.length) {
      const batch = await options.embed(missing.map(i => texts[i]));
      options.check();
      if (batch.length !== missing.length) throw new Error('Incomplete history vectors');
      missing.forEach((i, j) => vectors.set(texts[i], new Float32Array(batch[j])));
    }
    const ids = candidates.flatMap((text, id) => vectors.has(text) ? [id] : []);
    const available = ids.map(id => vectors.get(candidates[id])!);
    // Validate even a background batch before committing it.
    const ranks = rankHistoryVectors(query ? vectors.get(query)! : available[0], available);
    if (missing.length) {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      const created = Date.now();
      for (const i of missing) store.put({ created, vector: vectors.get(texts[i])! }, keys[i]);
      const count = store.count();
      count.onsuccess = () => {
        let excess = count.result - MAX_ROWS;
        const cursor = store.index('created').openKeyCursor();
        cursor.onsuccess = () => {
          const row = cursor.result;
          if (!row || (excess <= 0 && Number(row.key) > cutoff)) return;
          store.delete(row.primaryKey);
          excess--;
          row.continue();
        };
      };
      await transactionDone(tx);
    }
    options.check();
    return query ? ranks.map(row => ({ ...row, id: ids[row.id] })) : [];
  } finally {
    db.close();
  }
}
