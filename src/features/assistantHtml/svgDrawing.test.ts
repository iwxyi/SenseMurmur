import { describe, expect, it } from 'vitest';
import { buildAssistantHtmlDocument } from './assistantHtmlDocument';
import { messageHtmlVersion, parseSvgEdit } from './svgDrawing';

describe('SVG object editing', () => {
  it('only embeds editing controls in the editable fullscreen document', () => {
    const params = { html: '<svg viewBox="0 0 500 300"><circle r="10"/></svg>',
      manifest: { schemaVersion: 1, presentation: 'fullscreen', executionMode: 'declarative' } as const,
      channelToken: 'channel', artifactId: 'drawing', versionId: 'v1' };
    expect(buildAssistantHtmlDocument({ ...params, mediaPreview: true })).not.toContain('installSvgEditor');
    const editor = buildAssistantHtmlDocument({ ...params, svgEditor: true, mediaMenu: true });
    expect(editor).toContain('selectedSvgObject=installSvgEditor(send)');
    expect(editor).toContain("send('svg_edit'");
  });

  it('accepts reversible transforms and undo, discarding unrelated fields', () => {
    const matrix = [0, 1, -1, 0, 120, -10];
    expect(parseSvgEdit({ index: 2, matrix, content: '<script>' })).toEqual({ index: 2, matrix });
    expect(parseSvgEdit({ index: 2, matrix: null })).toEqual({ index: 2, matrix: null });
    for (const value of [{ index: -1, matrix }, { index: 0, matrix: [1, 2] },
      { index: 0, matrix: [1, 0, 0, 0, 0, 0] }, { index: 0, matrix: [1, 0, 0, 1, NaN, 0] },
      { index: 0, matrix: [1, 0, 0, 1, 1e10, 0] }]) expect(parseSvgEdit(value)).toBeNull();
  });

  it('shows manual changes on the original message without replacing another turn', () => {
    const base = { artifactId: 'a', id: 'v1', content: '<svg/>', sourceMessageId: 'm1', createdAt: 1 };
    const versions = [base, { ...base, id: 'v2', createdAt: 2, stage: 'user_revision' as const },
      { ...base, id: 'v3', createdAt: 3, sourceMessageId: 'm2', stage: 'ai_result' as const }];
    const item = { id: 'a', kind: 'html' as const, title: '图', chatId: 'c', sourceMessageId: 'm2',
      currentVersionId: 'v3', versions, createdAt: 1, updatedAt: 3 };
    expect(messageHtmlVersion(item, 'v1')?.id).toBe('v2');
    expect(messageHtmlVersion(item, 'v3')?.id).toBe('v3');
    const redraw = { ...base, id: 'v4', createdAt: 4, stage: 'ai_result' as const, drawingPrompt: { promptText: '画一只猫' } };
    const updated = { ...item, versions: [...versions, redraw], currentVersionId: redraw.id };
    expect(messageHtmlVersion(updated, 'v1')?.id).toBe('v4');
    expect(messageHtmlVersion(updated, 'v3')?.id).toBe('v3');
  });
});
