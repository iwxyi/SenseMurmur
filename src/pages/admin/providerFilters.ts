import type { AIModelType } from '../../types/settings';

type Row = Record<string, unknown>;

export function providerTypes(code: string, runtime?: Row): AIModelType[] {
  const flags = runtime?.capabilities;
  const caps = flags && typeof flags === 'object' ? flags as Row : {};
  const types: AIModelType[] = [];
  const media = ['acedata', 'volcengine', 'minimax'].includes(code);
  if (caps.supportsChatCompletions || caps.supportsResponses || caps.supportsClaudeMessages) types.push('text');
  if (media || caps.supportsImages) types.push('image');
  if (media || caps.supportsVideoGeneration) types.push('video');
  if (caps.supportsEmbeddings) types.push('embedding');
  if (caps.supportsCalls) types.push('call');
  if (caps.supportsDocuments) types.push('document');
  if (caps.supportsMusic) types.push('audio');
  return types;
}

export function groupProviders(ai: Row[], speech: Row[]) {
  const names: Record<string, string> = { volcengine: '火山引擎', minimax: 'MiniMax', openai: 'OpenAI', 'azure-speech': 'Azure', elevenlabs: 'ElevenLabs', aliyun: '阿里云' };
  const rows = new Map<string, Row>();
  for (const item of ai) rows.set(String(item.code), item);
  for (const service of speech) {
    if (service.category !== 'tts' && service.category !== 'stt') continue;
    const code = String(service.providerCode);
    if (!rows.has(code)) rows.set(code, { code, name: names[code] || service.displayName });
  }
  return Array.from(rows.values(), item => {
    const active = item.status === 'active';
    const types = new Set<string>(active && Array.isArray(item.types) ? item.types : []);
    const services = speech.filter(row => row.providerCode === item.code && row.status === 'active'
      && (row.category === 'tts' || row.category === 'stt'));
    if (['volcengine', 'minimax'].includes(String(item.code)) && !active && item.status != null) services.length = 0;
    for (const service of services) types.add(String(service.category));
    return { ...item, code: String(item.code), name: item.name, types, status: active || services.length ? 'active' : 'inactive' };
  });
}

export function filterProviders(items: ReturnType<typeof groupProviders>, filter: string) {
  return items.filter(item => filter === 'inactive' ? item.status !== 'active'
    : item.status === 'active' && (filter === 'all' || item.types.has(filter)));
}
