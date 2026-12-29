type Changes = { scores?: number[]; checks?: boolean[]; selected?: number[]; edits?: [number, number, string][] };

// Store only differences. The message and block identify the source, the checksum
// invalidates stale changes after an edit without copying the reply into storage.
export function blockKey(block: string, offset: number | undefined, content: string) {
  let checksum = 0;
  for (let i = 0; i < content.length; i++) checksum = Math.imul(checksum, 31) + content.charCodeAt(i) | 0;
  return JSON.stringify([block, offset, content.length, checksum]);
}

export class ReplyCache {
  private readonly memory = new Map<string, Changes>();
  private readonly prefix?: string;
  constructor(scope?: { owner: string; chatId: string }) {
    if (scope) this.prefix = 'reply-edits:v1:' + JSON.stringify([scope.owner, scope.chatId]) + ':';
  }

  private read(key: string): Changes {
    if (!this.prefix || this.memory.has(key)) return this.memory.get(key) ?? {};
    try {
      const raw = sessionStorage.getItem(this.prefix + key);
      if (!raw) return {};
      const value: unknown = JSON.parse(raw);
      if (!value || typeof value !== 'object') throw new Error('Invalid reply changes');
      return value as Changes;
    } catch {
      throw new Error('无法恢复上次操作。');
    }
  }

  private write(key: string, value: Changes) {
    this.memory.set(key, value);
    if (!this.prefix) return true;
    try {
      if (value.scores?.some(Boolean) || value.checks || value.edits?.length || value.selected?.length) sessionStorage.setItem(this.prefix + key, JSON.stringify(value));
      else sessionStorage.removeItem(this.prefix + key);
      return true;
    } catch {
      return false;
    }
  }

  tasks(key: string, initial: boolean[]) {
    try {
      const { checks } = this.read(key);
      if (checks && (!Array.isArray(checks) || checks.length !== initial.length || checks.some(v => typeof v !== 'boolean'))) throw new Error();
      return { checks: checks ?? initial, notice: '' };
    } catch { return { checks: initial, notice: '未能恢复清单，已显示原始进度。' }; }
  }

  saveTasks(key: string, initial: boolean[], checks: boolean[]) {
    return this.write(key, checks.every((v, i) => v === initial[i]) ? {} : { checks });
  }

  choices(key: string, length: number) {
    const empty = Array<number>(length).fill(0);
    try {
      const { selected = [], scores = empty } = this.read(key);
      if (!Array.isArray(selected) || new Set(selected).size !== selected.length ||
          selected.some(i => !Number.isInteger(i) || i < 0 || i >= length) ||
          !Array.isArray(scores) || scores.length !== length ||
          scores.some(n => !Number.isInteger(n) || n < 0 || n > 5)) throw new Error();
      return { selected, scores, notice: '' };
    } catch { return { selected: [], scores: empty, notice: '未能恢复上次的选择，请重新填写。' }; }
  }

  saveChoices(key: string, selected: number[], scores: number[]) {
    return this.write(key, { selected, scores });
  }

  table(key: string, original: string[][]) {
    try {
      const { selected = [], edits = [] } = this.read(key);
      const rows = original.map(row => [...row]);
      if (!Array.isArray(selected) || !Array.isArray(edits) || selected.some(i => !Number.isInteger(i) || !rows[i])) throw new Error();
      for (const [i, j, value] of edits) {
        if (!Number.isInteger(i) || !Number.isInteger(j) || rows[i]?.[j] === undefined || typeof value !== 'string') throw new Error();
        rows[i][j] = value;
      }
      return { rows, selected, notice: '' };
    } catch { return { rows: original, selected: [], notice: '未能恢复表格，已显示原始内容。' }; }
  }

  saveTable(key: string, original: string[][], rows: string[][], selected: number[]) {
    const edits: [number, number, string][] = [];
    rows.forEach((row, i) => row.forEach((value, j) => {
      if (value !== original[i][j]) edits.push([i, j, value]);
    }));
    return this.write(key, { edits, selected });
  }
}
