import { queueGeneratedFile } from './resourceFiles';
import { strToU8, Unzip, UnzipInflate, zipSync } from 'fflate';
import { parse } from 'csv-parse/browser/esm/sync';

export class OfficeReadError extends Error {}
export type OfficePart = { title: string; text: string } | { title: string; rows: string[][] };
const maxText = 200_000;
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const pkg = 'http://schemas.openxmlformats.org/package/2006';
const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const mime = 'application/vnd.openxmlformats-officedocument.';
const escapeXml = (value: string) => value.replace(/[^\t\n\r\x20-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

function relationship(type: string, target: string) {
  return xml + '<Relationships xmlns="' + pkg + '/relationships"><Relationship Id="rId1" Type="' +
    rel + '/' + type + '" Target="' + target + '"/></Relationships>';
}

export function officeBytes(content: string | string[][]) {
  const word = typeof content === 'string';
  const path = word ? 'word/document.xml' : 'xl/workbook.xml';
  const type = word ? 'wordprocessingml.document' : 'spreadsheetml.sheet';
  const files: Record<string, string> = {
    '[Content_Types].xml': xml + '<Types xmlns="' + pkg + '/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/' + path + '" ContentType="' + mime + type + '.main+xml"/>' +
      (word ? '' : '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="' + mime + 'spreadsheetml.worksheet+xml"/>') + '</Types>',
    '_rels/.rels': relationship('officeDocument', path),
  };
  if (word) {
    files[path] = xml + '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      content.split(/\r?\n/).map(line => '<w:p><w:r><w:t xml:space="preserve">' + escapeXml(line) + '</w:t></w:r></w:p>').join('') +
      '</w:body></w:document>';
  } else {
    const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
    files[path] = xml + '<workbook xmlns="' + ns + '" xmlns:r="' + rel +
      '"><sheets><sheet name="表格" sheetId="1" r:id="rId1"/></sheets></workbook>';
    files['xl/_rels/workbook.xml.rels'] = relationship('worksheet', 'worksheets/sheet1.xml');
    files['xl/worksheets/sheet1.xml'] = xml + '<worksheet xmlns="' + ns + '"><sheetData>' +
      content.map(row => '<row>' + row.map(value => {
        if (value.length > 32767) throw new Error('单元格过长，请缩短后再导出。');
        // Keep identifiers, large integers and formula-like strings literal.
        return /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value) && value.length <= 15
          ? '<c><v>' + value + '</v></c>'
          : '<c t="inlineStr"><is><t xml:space="preserve">' + escapeXml(value) + '</t></is></c>';
      }).join('') + '</row>').join('') + '</sheetData></worksheet>';
  }
  return zipSync(Object.fromEntries(Object.entries(files).map(([name, data]) => [name, strToU8(data)])));
}

export function downloadOffice(content: string | string[][]) {
  const word = typeof content === 'string';
  const blob = new Blob([new Uint8Array(officeBytes(content))], { type: mime + (word ? 'wordprocessingml.document' : 'spreadsheetml.sheet') });
  const link = document.createElement('a');
  link.download = word ? '文档.docx' : '表格.xlsx';
  queueGeneratedFile(link.download, blob);
  link.href = URL.createObjectURL(blob);
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

function unpack(data: Uint8Array, word: boolean) {
  const parts = new Map<string, string>();
  let size = 0;
  const unzip = new Unzip(file => {
    if (word ? file.name !== 'word/document.xml' : !/^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/sheet\d+\.xml)$/.test(file.name)) return;
    const decoder = new TextDecoder();
    let text = '';
    file.ondata = (error, bytes, final) => {
      if (error) throw error;
      size += bytes.length;
      if (size > 8_000_000) throw new Error('文档解压后过大');
      text += decoder.decode(bytes, { stream: !final });
      if (final) parts.set(file.name, text);
    };
    file.start();
  });
  unzip.register(UnzipInflate);
  for (let i = 0; i < data.length; i += 4096) unzip.push(data.subarray(i, i + 4096), i + 4096 >= data.length);
  return (name: string) => {
    const source = parts.get(name);
    if (!source || /<!DOCTYPE/i.test(source)) throw new Error('无法读取文档结构');
    const doc = new DOMParser().parseFromString(source, 'application/xml');
    if (doc.querySelector('parsererror')) throw new Error('无效文档');
    return doc;
  };
}

const elements = (node: Document | Element, name: string) => Array.from(node.getElementsByTagNameNS('*', name));
const runs = (node: Element) => elements(node, 't').map(t => t.textContent).join('');
function table(title: string, rows: string[][]): OfficePart {
  const width = rows.reduce((n, row) => Math.max(n, row.length), 0);
  if (!width || width > 100 || width * rows.length > 5000 || rows.length > 500) throw new Error('表格尺寸不支持');
  return { title, rows: rows.map(row => Array.from({ length: width }, (_, i) => row[i] ?? '')) };
}

function readWorkbook(data: Uint8Array) {
  const part = unpack(data, false);
  const paths = new Map(elements(part('xl/_rels/workbook.xml.rels'), 'Relationship').map(item =>
    [item.getAttribute('Id'), item.getAttribute('Target')]));
  let strings: string[] | undefined;
  let total = 0;
  return elements(part('xl/workbook.xml'), 'sheet').flatMap(sheet => {
    if (['hidden', 'veryHidden'].includes(sheet.getAttribute('state') || '')) return [];
    const target = paths.get(sheet.getAttributeNS(rel, 'id'));
    if (!target) throw new Error('工作表不存在');
    const doc = part(target.startsWith('/') ? target.slice(1) : 'xl/' + target);
    const hidden = new Set<number>();
    for (const col of elements(doc, 'col')) {
      if (!['1', 'true'].includes(col.getAttribute('hidden') || '')) continue;
      const last = Math.min(100, Number(col.getAttribute('max')));
      for (let n = Math.max(1, Number(col.getAttribute('min'))); n <= last; n++) hidden.add(n - 1);
    }
    const rows: string[][] = [];
    for (const row of elements(doc, 'row')) {
      if (['1','true'].includes(row.getAttribute('hidden') || '')) continue;
      const values: string[] = [];
      for (const cell of elements(row, 'c')) {
        const letters = cell.getAttribute('r')?.match(/^[A-Z]+/)?.[0];
        const index = letters ? [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1 : values.length;
        if (index >= 100) throw new Error('列数超限');
        if (hidden.has(index)) continue;
        const type = cell.getAttribute('t');
        let value = elements(cell, 'v')[0]?.textContent ?? '';
        if (type === 's') {
          strings ??= elements(part('xl/sharedStrings.xml'), 'si').map(runs);
          value = strings[Number(value)] ?? '';
        } else if (type === 'inlineStr') value = runs(cell);
        else if (type === 'b') value = value === '1' ? 'TRUE' : 'FALSE';
        total += value.length;
        if (total > maxText) throw new Error('文字过多');
        values[index] = value;
      }
      if (values.length) rows.push(Array.from(values).filter((_, i) => !hidden.has(i)));
      if (rows.length > 500) throw new Error('行数超限');
    }
    return rows.length ? [table(sheet.getAttribute('name') || '工作表', rows)] : [];
  });
}

export async function readOffice(file: File): Promise<OfficePart[]> {
  if (file.size > 10_000_000) throw new OfficeReadError('请选择小于 10 MB 的文件。');
  const ext = file.name.split('.').pop()?.toLowerCase();
  let result: OfficePart[];
  try {
    if (ext === 'pdf') {
      const { pdfText } = await import('./replyPdf');
      result = await pdfText(file, maxText);
    } else if (ext === 'xlsx') result = readWorkbook(new Uint8Array(await file.arrayBuffer()));
    else if (ext === 'docx') {
      const doc = unpack(new Uint8Array(await file.arrayBuffer()), true)('word/document.xml');
      result = [{ title: '正文', text: elements(doc, 'p').map(runs).join('\n') }];
    } else {
      if (!ext || !['txt', 'md', 'csv', 'tsv'].includes(ext)) throw new Error('格式不支持');
      const text = await file.text();
      if (text.length > maxText) throw new Error('文字过多');
      result = ['csv','tsv'].includes(ext) ? [table('表格', parse(text, {
        delimiter: ext === 'csv' ? ',' : '\t', bom: true, skip_empty_lines: true, to: 501,
      }))] : [{ title: '正文', text }];
    }
  } catch (cause) {
    throw new OfficeReadError('无法读取，请检查文件是否加密、损坏或超过下方限制。', { cause });
  }
  if (!result.length || result.every(item => 'text' in item && !item.text.trim())) throw new OfficeReadError('未找到可读取的内容。扫描件需要先做文字识别。');
  if (result.some(item => 'text' in item && item.text.length > maxText)) throw new OfficeReadError('正文过长，请拆分文件。');
  return result;
}
