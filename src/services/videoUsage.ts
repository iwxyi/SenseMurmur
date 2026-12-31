export interface VideoUsage {
  input?: number;
  output?: number;
  total?: number;
  chargedAmount?: number;
  unit?: string;
}

function count(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export function readVideoUsage(value: unknown, official: boolean): VideoUsage | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const usage = value as Record<string, unknown>;
  const receipt = official && usage.platformCharge && typeof usage.platformCharge === 'object'
    ? usage.platformCharge as Record<string, unknown> : undefined;
  const amount = receipt?.chargedAmount;
  const unit = String(receipt?.billingUnit || '').toLowerCase();
  return {
    input: count(usage.prompt_tokens ?? usage.promptTokenCount ?? usage.input_tokens),
    output: count(usage.completion_tokens ?? usage.candidatesTokenCount ?? usage.output_tokens),
    total: count(usage.total_tokens ?? usage.totalTokenCount),
    ...(typeof amount === 'number' && Number.isFinite(amount) && amount >= 0 && ['point', 'p', 'cny', 'rmb', 'usd'].includes(unit)
      ? { chargedAmount: amount, unit: ['point', 'p'].includes(unit) ? 'P' : unit === 'usd' ? 'USD' : '元' } : {}),
  };
}

export function formatVideoUsage(usage?: VideoUsage) {
  const fields: string[] = [];
  if (usage?.chargedAmount !== undefined) fields.push(`实扣 ${usage.chargedAmount}${usage.unit}`);
  if (usage?.input !== undefined) fields.push(`输入 ${usage.input}`);
  if (usage?.output !== undefined) fields.push(`输出 ${usage.output}`);
  if (usage?.total !== undefined) fields.push(`共 ${usage.total} Token`);
  return fields.join(' · ') || '暂无用量数据';
}
