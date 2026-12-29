import { unified } from 'unified';
import remarkParse from 'remark-parse';

const END_MARKER = '<!-- assistant-patch-set:end -->';
const parser = unified().use(remarkParse);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

/** Resolve only content fields that the writer is allowed to supply. */
function resolveContents(manifest: unknown, blocks: Map<string, string>) {
  if (!isRecord(manifest)) throw new SyntaxError('Expected a patch set object');
  const used = new Set<string>();
  const resolve = (item: unknown) => {
    if (!isRecord(item) || !Object.hasOwn(item, 'contentRef')) return;
    const ref = item.contentRef;
    if (typeof ref !== 'string' || !blocks.has(ref) || Object.hasOwn(item, 'content')) {
      throw new SyntaxError('Content reference must name an existing block and cannot coexist with inline content');
    }
    item.content = blocks.get(ref);
    delete item.contentRef;
    used.add(ref);
  };
  if (Array.isArray(manifest.patches)) {
    for (const patch of manifest.patches) {
      resolve(patch);
      if (isRecord(patch) && Array.isArray(patch.files)) patch.files.forEach(resolve);
    }
  }
  if (Array.isArray(manifest.workspaceOperations)) manifest.workspaceOperations.forEach(resolve);
  if (used.size !== blocks.size) throw new SyntaxError(`Unreferenced content blocks: ${blocks.size - used.size}`);
  return manifest;
}

// Some writers leave the JSON fence open around the source blocks. Only
// move/insert that delimiter; the manifest and all block checks still apply.
function closeManifestFence(raw: string) {
  const opening = /^\s*(`{3,})[ \t]*json[ \t]*\r?\n/.exec(raw);
  if (!opening) return raw;
  const source = /^ {0,3}~{4,}artifact-content[ \t]+[a-zA-Z0-9_-]{1,80}[ \t]*\r?$/m.exec(raw);
  if (!source) return raw;
  const prefix = raw.slice(0, source.index);
  if (!prefix.trimEnd().endsWith('}')) return raw;

  const fence = opening[1];
  let body = raw.slice(source.index);
  const lastLine = body.trimEnd().lastIndexOf('\n');
  if (body.slice(lastLine + 1).trim() === fence && body.slice(0, lastLine).trimEnd().endsWith(END_MARKER)) {
    body = body.slice(0, lastLine);
  }
  return prefix + fence + '\n' + body;
}

export function parseAssistantAgentWriterOutput(raw: string, parseLegacyJson: (value: string) => unknown): unknown {
  const nodes = parser.parse(closeManifestFence(raw)).children;
  const manifestNode = nodes[0];
  const isMultipart = nodes.some((node) => node.type === 'code' && node.lang === 'artifact-content')
    || nodes.some((node) => node.type === 'html' && node.value.trim() === END_MARKER)
    || (manifestNode?.type === 'code' && manifestNode.lang === 'json' && nodes.length > 1);
  if (!isMultipart) return resolveContents(parseLegacyJson(raw), new Map());

  const endNode = nodes[nodes.length - 1];
  // A missing closing fence consumes the end marker as code, so truncated
  // responses cannot be mistaken for complete files.
  if (manifestNode?.type !== 'code' || manifestNode.lang !== 'json') {
    throw new SyntaxError('Writer response must begin with a json code fence');
  }
  if (endNode?.type !== 'html' || endNode.value.trim() !== END_MARKER) {
    throw new SyntaxError('Writer response is missing its final end marker or has an unclosed content fence');
  }
  const blocks = new Map<string, string>();
  for (const node of nodes.slice(1, -1)) {
    if (node.type !== 'code' || node.lang !== 'artifact-content'
      || !node.meta || !/^[a-zA-Z0-9_-]{1,80}$/.test(node.meta) || blocks.has(node.meta)) {
      throw new SyntaxError('Invalid or duplicate content block');
    }
    blocks.set(node.meta, node.value);
  }
  return resolveContents(JSON.parse(manifestNode.value), blocks);
}
