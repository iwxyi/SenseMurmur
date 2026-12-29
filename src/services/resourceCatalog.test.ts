import { it, expect } from 'vitest';
import { resourceType, mediaOrigin, currentImageIds } from './resourceCatalog';

it.each([
  ['合照.JPG', 'image'], ['内容.svg', 'interactive'], ['视频.mov', 'av'], ['音乐.mp3', 'av'],
  ['清单.csv', 'document'], ['计划.docx', 'document'], ['原型.html', 'interactive'], ['资料.zip', 'other'],
])('classifies %s by format', (name, type) => expect(resourceType(name)).toBe(type));

it('uses the same categories for AI and chat resources', () => {
  expect(resourceType('无后缀', 'image')).toBe('image');
  expect(resourceType('进度表', 'table')).toBe('document');
  expect(resourceType('流程', 'diagram')).toBe('interactive');
  expect(resourceType('背景', 'background')).toBe('image');
  expect(resourceType('附件', 'file', 'video/webm')).toBe('av');
  expect(mediaOrigin({ id: '1', category: 'image', kind: 'image', name: '图', chatId: 'room', sourceType: 'ai',
    url: '', mimeType: 'image/png', createdAt: 1, sizeBytes: 1, deletedAt: null })).toBe('ai');
});

it('links the selected version and its preview without hiding images from other versions', () => {
  const version = { artifactId: 'art', content: '', createdAt: 1, sourceMessageId: 'msg' };
  expect(currentImageIds({ kind: 'image', currentVersionId: 'v2', versions: [
    { ...version, id: 'v1', media: [{ assetId: 'old' }] },
    { ...version, id: 'v2', media: [{ assetId: 'current', thumbnailAssetId: 'preview' }] },
  ] })).toEqual({ mediaIds: ['current'], thumbnailIds: ['preview'] });
});
