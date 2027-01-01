import { redactAiDiagnosticText } from './aiDiagnosticText';
import { sanitizeUserFacingText } from './displayTextSanitizer';

type Segment = { frame?: number; tags?: string[]; start?: number; end?: number; event: string };
export type Insight = {
  summary: string; tags: string[]; category: string;
  objects?: { label: string; tags: string[]; box: [number, number, number, number] }[];
  subject?: string; colors?: string[]; materials?: string[]; style?: string;
  story?: string; interpretation?: string; timeline?: Segment[];
};
export type DocumentPart = Insight & { number: number; visual: boolean; tokens: number };
export type DocumentIndex = {
  pdf: boolean; total: number; visual: boolean; language: string; contentType: string;
  action: string; reason: string; suggested: number[]; parts: DocumentPart[];
  manual?: boolean;
};
export type AnalysisSettings = { daily: number; wifi: boolean; power: boolean; basic: boolean; smart: boolean; units: number; images: number; tokens: number };
export const analysisDefaults: AnalysisSettings = { daily: 30000, wifi: false, power: true, basic: true, smart: true, units: 4, images: 4, tokens: 2400 };
export function analysisSettings(owner: string): AnalysisSettings {
  const stored = localStorage.getItem('resource-insights:' + owner);
  if (!stored) return analysisDefaults;
  const value = JSON.parse(stored);
  const allowed = (choices: number[], n: number, fallback: number) => choices.includes(n) ? n : fallback;
  return { daily: allowed([0, 3000, 10000, 30000, 100000], value?.daily, 30000), wifi: value?.wifi === true, power: value?.power !== false,
    basic: value?.basic !== false, smart: value?.smart !== false,
    units: allowed([1, 2, 4, 8, 16, 32], value?.units, 4),
    images: allowed([0, 1, 2, 4, 8, 16, 32], value?.images, 4),
    tokens: allowed([600, 1200, 2400, 4800, 9600, 19200], value?.tokens, 2400) };
}

function clean(value: unknown, max = 200) {
  return typeof value === 'string' ? sanitizeUserFacingText(redactAiDiagnosticText(value))
    .replace(/(?:https?:|data:|file:|blob:)\S+/gi, '').replace(/\s+/g, ' ').trim().slice(0, max) : '';
}
function labels(value: unknown) {
  return Array.isArray(value) ? [...new Set(value.map(item => clean(item, 32)).filter(Boolean))].slice(0, 12) : [];
}
export function parseInsight(text: string, kind: 'image' | 'video' | 'document') {
  const json = text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '');
  const data: Record<string, unknown> = JSON.parse(json);
  const summary = clean(data.summary, 500);
  if (!summary) throw new Error('没有可用的分析摘要');
  const insight: Insight = { summary, category: clean(data.category, 40), tags: labels(data.tags ?? data.keywords) };
  if (kind === 'image') Object.assign(insight, { subject: clean(data.subject), colors: labels(data.colors),
    materials: labels(data.materials), style: clean(data.style, 80) });
  if (kind === 'image' && Array.isArray(data.objects)) {
    insight.objects = [];
    for (const object of data.objects.slice(0, 10)) {
      const label = clean(object?.label, 100);
      const box = object?.box;
      if (!label || !Array.isArray(box) || box.length !== 4 ||
        !box.every(v => Number.isFinite(v) && v >= 0 && v <= 1) || box[2] <= box[0] || box[3] <= box[1]) continue;
      insight.objects.push({ label, tags: labels(object.tags), box: [box[0], box[1], box[2], box[3]] });
    }
  }
  if (kind === 'video') {
    insight.story = clean(data.story, 450);
    insight.interpretation = clean(data.interpretation, 240);
    insight.timeline = [];
    for (const segment of Array.isArray(data.timeline) ? data.timeline.slice(0, 12) : []) {
      const event = clean(segment?.event);
      if (!event) continue;
      const { start, end } = segment;
      const timed = Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start && end < 86400;
      const frame = segment.frame;
      const tags = labels(segment.tags);
      insight.timeline.push(timed ? { start, end, event, ...(tags.length && { tags }),
        ...(Number.isFinite(frame) && frame >= start && frame <= end && { frame }) } : { event });
    }
  }
  return { insight, data };
}

export function formatInsight(item: Insight) {
  const tags = [...new Set([item.category, item.subject, item.style, ...item.colors ?? [], ...item.materials ?? [], ...item.tags].filter(Boolean))];
  return [item.summary, tags.join('、'), item.story && '故事梗概 · ' + item.story,
    ...item.timeline?.map(part => (part.start == null ? '' : part.start + '–' + part.end + ' 秒 · ') + part.event) ?? [],
    item.interpretation && '可能的解读 · ' + item.interpretation].filter(Boolean).join('\n').slice(0, 3000);
}

export function documentPlan(data: Record<string, unknown>, pdf: boolean, total: number, visual: boolean): DocumentIndex {
  const next = data.nextAction && typeof data.nextAction === 'object' ? data.nextAction as Record<string, unknown> : {};
  const action = typeof next.type === 'string' && ['read_full','read_ranges','analyze_pages','extract_images','ocr','chunk_analysis'].includes(next.type)
    ? next.type : visual ? 'analyze_pages' : 'none';
  const suggested = Array.isArray(next.pages) ? [...new Set<number>(next.pages.filter(n => Number.isSafeInteger(n) && n > 0 && n <= total))].slice(0, 32) : [];
  return { pdf, total, visual: pdf && (visual || ['analyze_pages','extract_images','ocr'].includes(action)),
    action, reason: clean(next.reason), language: clean(data.language, 30), contentType: clean(data.contentType, 60), suggested, parts: [] };
}

export function nextPart(doc: DocumentIndex, settings: AnalysisSettings) {
  if (!doc.manual && (!settings.smart || doc.action === 'none')) return;
  const used = new Set(doc.parts.map(part => part.number));
  const tokens = Math.min(600, settings.tokens - doc.parts.reduce((sum, part) => sum + part.tokens, 0));
  if (tokens < 256 || used.size >= settings.units || (doc.visual && used.size >= settings.images)) return;
  let number = doc.suggested.find(n => !used.has(n));
  if (!number) {
    if (!doc.manual && doc.suggested.length && ['read_ranges','analyze_pages','extract_images','ocr'].includes(doc.action)) return;
    number = 1;
    while (used.has(number)) number++;
  }
  if (number <= doc.total) return { number, tokens };
}
