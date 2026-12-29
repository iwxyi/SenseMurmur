import { describe, expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import { officeBytes, readOffice } from './replyOffice';
import { resolveReplyCapability } from './replyCapabilities';

describe('office interactions', () => {
  it('needs explicit opt-in even for Agent and distinguishes input from actor output', () => {
    const scope = { mode: 'agent', chatId: 'a' };
    const prefs = { 'role:b': { office: true } };
    expect(resolveReplyCapability(prefs, 'office', scope).enabled).toBe(false);
    expect(resolveReplyCapability(prefs, 'office', { ...scope, actor: 'b' }).enabled).toBe(true);
  });
  it('escapes document text and preserves blank paragraphs', () => {
    const zip = unzipSync(officeBytes('一 & <二>\n\n三'));
    const xml = strFromU8(zip['word/document.xml']);
    expect(xml).toContain('一 &amp; &lt;二&gt;');
    expect(xml.match(/<w:p>/g)).toHaveLength(3);
    expect(strFromU8(zip['_rels/.rels'])).toContain('word/document.xml');
  });
  it('stores numbers, zero-padded ids and formula-like strings separately', () => {
    const zip = unzipSync(officeBytes([['=SUM(A2)', '0005', '-32.5']]));
    const xml = strFromU8(zip['xl/worksheets/sheet1.xml']);
    expect(xml).toContain('<v>-32.5</v>');
    expect(xml).toContain('>0005</t>');
    expect(xml).toContain('>=SUM(A2)</t>');
    expect(xml).not.toContain('<f>');
  });
  it('handles CSV quoting and rejects excess rows instead of silently truncating', async () => {
    const csv = new File(['姓名,备注\n甲,"测试,一"'], 'data.csv');
    expect(await readOffice(csv)).toEqual([{ title: '表格', rows: [['姓名','备注'], ['甲','测试,一']] }]);
    await expect(readOffice(new File(['a\n'.repeat(501)], 'many.csv'))).rejects.toThrow();
  });
});
