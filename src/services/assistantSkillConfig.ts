export type SkillConfigValue = string | number | boolean;
export interface SkillConfigField {
  label: string;
  type: 'text' | 'number' | 'boolean' | 'select';
  options?: string[];
  default?: SkillConfigValue;
}

export function normalizeSkillConfigField(value: unknown): SkillConfigField | undefined {
  if (typeof value === 'string' && value.trim() && value.length <= 100) return { label: value, type: 'text' };
  if (!value || typeof value !== 'object') return undefined;
  const field = value as Record<string, unknown>;
  if (typeof field.label !== 'string' || !field.label.trim() || field.label.length > 100) return undefined;
  if (field.type !== 'text' && field.type !== 'number' && field.type !== 'boolean' && field.type !== 'select') return undefined;
  const options = field.type === 'select' && Array.isArray(field.options)
    ? [...new Set(field.options.filter((item): item is string => typeof item === 'string' && !!item && item.length <= 100))].slice(0, 24)
    : undefined;
  if (field.type === 'select' && !options?.length) return undefined;
  const normalized: SkillConfigField = { label: field.label, type: field.type, options };
  return { ...normalized, default: validateSkillConfigValue(normalized, field.default) };
}

export function validateSkillConfigValue(field: SkillConfigField, value: unknown): SkillConfigValue | undefined {
  switch (field.type) {
    case 'boolean': return typeof value === 'boolean' ? value : undefined;
    case 'number': return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
    case 'select': return typeof value === 'string' && field.options?.includes(value) ? value : undefined;
    case 'text': return typeof value === 'string' && value.length <= 1000 ? value : undefined;
  }
}
