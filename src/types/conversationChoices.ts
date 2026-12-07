export interface ConversationChoice {
  value: string;
  label: string;
}

export interface ConversationChoices {
  mode: 'single' | 'multiple';
  presentation: 'native' | 'html';
  options: ConversationChoice[];
}

export type ConversationAnswer = string | { selectedValues: string[] };

export function parseConversationChoices(raw: unknown): ConversationChoices {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('答复选项结构无效');
  const { mode, presentation = 'native', options } = raw as Record<string, unknown>;
  if ((mode !== 'single' && mode !== 'multiple') || (presentation !== 'native' && presentation !== 'html')
    || !Array.isArray(options) || options.length < 2 || options.length > 8) throw new Error('答复选项设置无效');
  const parsed = options.map((item: unknown) => {
    if (!item || typeof item !== 'object') throw new Error('答复选项无效');
    const { value, label } = item as Record<string, unknown>;
    if (typeof value !== 'string' || !/^[a-z][a-z0-9_-]{0,39}$/.test(value)
      || typeof label !== 'string' || !label.trim() || label.trim().length > 240) throw new Error('答复选项内容无效');
    return { value, label: label.trim() };
  });
  if (new Set(parsed.map(({ value }) => value)).size !== parsed.length
    || new Set(parsed.map(({ label }) => label)).size !== parsed.length) throw new Error('答复选项重复');
  return { mode, presentation, options: parsed };
}

export function formatConversationAnswer(answer: ConversationAnswer, choices?: ConversationChoices): string {
  if (typeof answer === 'string') return answer;
  const values = answer.selectedValues;
  if (!choices || !Array.isArray(values) || values.length === 0 || new Set(values).size !== values.length
    || (choices.mode === 'single' && values.length !== 1)) throw new Error('答复选项无效');
  const selected = choices.options.filter(({ value }) => values.includes(value));
  if (selected.length !== values.length) throw new Error('答复包含未知选项');
  return selected.length === 1 ? selected[0].label : selected.map(({ label }) => `- ${label}`).join('\n');
}
