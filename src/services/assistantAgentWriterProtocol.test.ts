import { describe, expect, it } from 'vitest';
import { parseAssistantAgentWriterOutput } from './assistantAgentWriterProtocol';

function output(manifest: unknown, contents: Array<[string, string]>) {
  return [
    '```json', JSON.stringify(manifest), '```',
    ...contents.flatMap(([id, content]) => [`~~~~~artifact-content ${id}`, content, '~~~~~']),
    '<!-- assistant-patch-set:end -->',
  ].join('\n');
}

describe('assistant writer content transport', () => {
  it('preserves source quotes, escapes, indentation and embedded Markdown fences', () => {
    const content = [
      'const pattern = /\\w+\\s+"quoted"/g;',
      'const path = "C:\\\\temp\\\\file.txt";',
      'const example = `', '```json', '{"answer":42}', '```', '~~~~', '`;',
      'function greeting() {', '  return "你好";', '}',
    ].join('\n');
    const parsed = parseAssistantAgentWriterOutput(output({
      patches: [{ contentRef: 'main' }],
    }, [['main', content]]), JSON.parse);
    expect(parsed).toEqual({ patches: [{ content }] });
  });

  it('resolves multiple files and workspace writes without confusing their contents', () => {
    expect(parseAssistantAgentWriterOutput(output({
      patches: [{ files: [{ path: 'main.js', contentRef: 'script' }, { path: 'index.html', contentRef: 'page' }] }],
      workspaceOperations: [{ kind: 'write', path: 'README.md', contentRef: 'readme' }],
    }, [['script', 'console.log("hello");'], ['page', '<h1>Hello</h1>'], ['readme', '# Hello']]), JSON.parse)).toEqual({
      patches: [{ files: [{ path: 'main.js', content: 'console.log("hello");' }, { path: 'index.html', content: '<h1>Hello</h1>' }] }],
      workspaceOperations: [{ kind: 'write', path: 'README.md', content: '# Hello' }],
    });
  });

  it.each(['', '\n```'])('recovers a missing JSON closing fence before HTML with suffix %j', (suffix) => {
    const html = [
      '<!DOCTYPE html>', '<html lang="zh-CN">', '<style>:root { --bg: #f4f7fb; }</style>',
      '<form><input name="city"></form>', '<script>const state = { city: "北京" };</script>', '</html>',
    ].join('\n');
    const patch = { action: 'create', kind: 'html', title: '旅行偏好调查', htmlRuntime: {} };
    const raw = [
      '```json', JSON.stringify({ patches: [{ ...patch, contentRef: 'source-1' }] }),
      '~~~~artifact-content source-1', html, '~~~~', '<!-- assistant-patch-set:end -->',
    ].join('\n') + suffix;
    expect(parseAssistantAgentWriterOutput(raw, JSON.parse)).toEqual({ patches: [{ ...patch, content: html }] });
  });

  it('repairs only the manifest boundary for multiple blocks and CRLF', () => {
    const raw = output({ patches: [{ contentRef: 'one' }, { contentRef: 'two' }] },
      [['one', 'first'], ['two', 'second']]).replace('\n```\n', '\n').replaceAll('\n', '\r\n');
    expect(parseAssistantAgentWriterOutput(raw, JSON.parse)).toEqual({ patches: [{ content: 'first' }, { content: 'second' }] });
  });

  it.each(['', '\n~~~~', '\n<!-- assistant-patch-set:end -->', '\n~~~~\n<!-- assistant-patch-set:end -->\nextra'])(
    'rejects incomplete or ambiguous HTML even when the JSON fence was omitted (%j)', suffix => {
      const raw = ['```json', '{"patches":[{"contentRef":"page"}]}', '~~~~artifact-content page', '<form>'].join('\n');
      expect(() => parseAssistantAgentWriterOutput(raw + suffix, JSON.parse)).toThrow();
    },
  );

  it('accepts legacy JSON and metadata-only results', () => {
    const manifest = { assistantMessage: '没有变更', patches: [] };
    expect(parseAssistantAgentWriterOutput(JSON.stringify(manifest), JSON.parse)).toEqual(manifest);
    expect(parseAssistantAgentWriterOutput(output(manifest, []), JSON.parse)).toEqual(manifest);
  });

  it.each([
    ['missing end marker', output({ patches: [{ contentRef: 'main' }] }, [['main', 'complete']]).replace('<!-- assistant-patch-set:end -->', '')],
    ['unclosed content fence', output({ patches: [{ contentRef: 'main' }] }, [['main', 'partial']]).replace('\n~~~~~\n<!--', '\n<!--')],
    ['missing file', output({ patches: [{ contentRef: 'missing' }] }, [])],
    ['duplicate file', output({ patches: [{ contentRef: 'main' }] }, [['main', 'one'], ['main', 'two']])],
    ['unreferenced file', output({ patches: [] }, [['main', 'unused']])],
    ['ambiguous content', output({ patches: [{ content: 'one', contentRef: 'main' }] }, [['main', 'two']])],
    ['unresolved legacy reference', JSON.stringify({ patches: [{ contentRef: 'missing' }] })],
  ])('rejects %s instead of saving partial source', (_name, raw) => {
    expect(() => parseAssistantAgentWriterOutput(raw, JSON.parse)).toThrow();
  });
});
