import { expect, it } from 'vitest';
import { resourceType } from './resourceCatalog';
import { isTextResource, mediaFile, readResourceText } from './resourceFormats';
import { readUploadedChatFiles } from './chatFileTransfer';

it.each([
  ['夹克.JFIF', 'image/jpeg'], ['相片.HEIF', 'image/heif'], ['图标.ico', 'image/x-icon'],
  ['图.apng', 'image/apng'], ['旅行.MOV', 'video/quicktime'], ['片段.MKV', 'video/x-matroska'],
  ['片段.mpg', 'video/mpeg'], ['片段.m2ts', 'video/mp2t'], ['片段.3GP', 'video/3gpp'],
])('infers missing and generic media types for %s without changing bytes', async (name, type) => {
  const file = new File(['abc'], name, { type: 'application/octet-stream' });
  const normalized = mediaFile(file);
  expect(normalized.type).toBe(type);
  expect(await normalized.text()).toBe('abc');
  expect(mediaFile(normalized)).toBe(normalized);
  expect(resourceType(name)).toBe(type.split('/')[0]);
});

it.each(['说明.rst', '字幕.srt', '歌词.lrc', '项目.toml', '日志.jsonl', '参数.ini', '代码.rs', 'README', '页面.vue', '查询.sql'])('reads %s as text in chat and the library', async name => {
  expect(resourceType(name)).toBe('document');
  const [file] = await readUploadedChatFiles([new File(['测试文字'], name)]);
  try { expect(file.textContent).toBe('测试文字'); }
  finally { URL.revokeObjectURL(file.url!); }
});

it('keeps TypeScript text distinct from transport streams and skips binary documents', () => {
  expect(resourceType('index.ts', '', 'video/mp2t')).toBe('document');
  expect(resourceType('相机.mts')).toBe('video');
  expect(isTextResource('报告.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe(false);
  expect(isTextResource('归档.zip')).toBe(false);
  expect(isTextResource('记录', 'application/ld+json')).toBe(true);
});

it('reads BOM-marked UTF-16 and omits incomplete trailing characters in previews', async () => {
  expect(await readResourceText(new Blob([new Uint8Array([255,254,45,78])]), 20)).toBe('中');
  expect(await readResourceText(new Blob([new Uint8Array([254,255,78,45])]), 20)).toBe('中');
  expect(await readResourceText(new Blob(['中文']), 5)).toBe('中');
});
