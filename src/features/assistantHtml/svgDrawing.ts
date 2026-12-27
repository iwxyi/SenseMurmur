import type { AssistantArtifactItem, AssistantArtifactVersion } from '../../types/assistantArtifact';

const objectNames: Record<string, string> = {
  g: '分组', rect: '矩形', circle: '圆形', ellipse: '椭圆', line: '直线', path: '路径',
  polyline: '折线', polygon: '多边形', text: '文字', use: '图形', image: '图片',
};

function drawingElements(svg: Element) {
  return Array.from(svg.querySelectorAll(Object.keys(objectNames).join(',')))
    .filter(el => !el.closest('defs,clipPath,mask,pattern,marker,symbol'));
}

export interface SvgEdit {
  index: number;
  matrix: number[] | null;
}

export function parseSvgEdit(value: unknown): SvgEdit | null {
  if (!value || typeof value !== 'object') return null;
  const { index, matrix } = value as Partial<SvgEdit>;
  if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0) return null;
  if (matrix === null) return { index, matrix };
  if (!Array.isArray(matrix) || matrix.length !== 6 || !matrix.every(n => Number.isFinite(n) && Math.abs(n) <= 1e8)) return null;
  if (Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2]) < 1e-12) return null;
  return { index, matrix };
}

// Only static, standalone drawings are editable. Never mount authored markup in the app.
export function svgDrawing(content: string) {
  if (typeof document === 'undefined' || !/<svg\b/i.test(content)) return null;
  const template = document.createElement('template');
  template.innerHTML = content.trim().replace(/^```(?:html|svg)?\s*/i, '').replace(/\s*```$/i, '');
  const root = template.content;
  if (root.querySelector('script,iframe,object,embed,foreignObject,animate,animateTransform,animateMotion,set,form')) return null;
  const svg = root.querySelector('svg');
  if (!svg || /\son[a-z]+\s*=/i.test(content) || root.querySelector('[data-editor-index]')) return null;
  for (let node: Element | null = svg; node; node = node.parentElement) {
    if (node !== svg && !node.matches('div,main,section,article,figure,center')) return null;
    const siblings: NodeListOf<ChildNode> = (node.parentElement || root).childNodes;
    for (const sibling of siblings) {
      if (sibling === node) continue;
      if (sibling.nodeType === Node.TEXT_NODE && sibling.textContent?.trim()) return null;
      if (sibling instanceof Element && !sibling.matches('style,title,meta')) return null;
    }
  }
  const elements = drawingElements(svg);
  if (!elements.length) return null;
  const counts = new Map<string, number>();
  const used = new Set<string>();
  const labels = elements.map(el => {
    const text = el.getAttribute('aria-label') || el.querySelector(':scope > title')?.textContent
      || (el.localName === 'text' ? el.textContent : '') || el.getAttribute('data-name');
    const name = text?.replace(/[\s「」《》<>]+/g, ' ').trim().slice(0, 36) || objectNames[el.localName];
    let count = counts.get(name) || 1;
    let label = name;
    while (used.has(label)) label = name + ' ' + (++count);
    counts.set(name, count);
    used.add(label);
    return label;
  });
  // The isolated editor only returns an index and an affine matrix, never HTML.
  const serialize = (changes: ReadonlyMap<number, number[]>, focus?: number, editor = false) => {
    const copy = template.cloneNode(true) as HTMLTemplateElement;
    const nodes = drawingElements(copy.content.querySelector('svg')!);
    nodes.forEach((node, index) => {
      if (editor) node.setAttribute('data-editor-index', String(index));
      if (focus === index) node.setAttribute('data-selected-object', labels[index]);
      const matrix = changes.get(index);
      if (matrix) node.setAttribute('transform', 'matrix(' + matrix.join(' ') + ')');
    });
    return copy.innerHTML;
  };
  return { labels, serialize, objectSource: (index: number) => elements[index]?.outerHTML };
}

export function svgObjectFocus(artifact: AssistantArtifactItem, request: string) {
  const prefix = `《${artifact.title}》中的 SVG 对象「`;
  const start = request.indexOf(prefix);
  if (artifact.kind !== 'html' || start === -1) return;
  const end = request.indexOf('」', start + prefix.length);
  if (end === -1) return;
  const name = request.slice(start + prefix.length, end);
  const version = artifact.versions.find(item => item.id === artifact.currentVersionId);
  const drawing = version && svgDrawing(version.content);
  if (!drawing) return;
  const index = drawing.labels.indexOf(name);
  if (index === -1) return;
  return { name, source: drawing.objectSource(index)?.slice(0, 2400),
    markedContent: () => drawing.serialize(new Map(), index) };
}

export function drawingMode(version?: AssistantArtifactVersion) {
  if (!version?.drawingPrompt?.promptText.trim()) return;
  if (/<canvas\b/i.test(version.content)) return 'canvas';
  if (/<svg\b/i.test(version.content)) return 'svg';
}

export function messageHtmlVersion(artifact: AssistantArtifactItem, versionId?: string | null): AssistantArtifactVersion | undefined {
  const referenced = artifact.versions.find(version => version.id === versionId)
    || artifact.versions.find(version => version.id === artifact.currentVersionId) || artifact.versions.at(-1);
  if (!referenced) return;
  return artifact.versions.findLast(version => (version.stage === 'user_revision' || (version.stage === 'ai_result' && drawingMode(version)))
    && version.sourceMessageId === referenced.sourceMessageId && version.createdAt >= referenced.createdAt) || referenced;
}
