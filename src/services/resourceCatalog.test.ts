import { it, expect } from 'vitest';
import { resourceType, mediaOrigin, currentImageIds } from './resourceCatalog';

it.each([
  ['合照.JPG', 'image'], ['内容.svg', 'interactive'], ['视频.mov', 'video'], ['音乐.mp3', 'audio'],
  ['清单.csv', 'document'], ['计划.docx', 'document'], ['原型.html', 'interactive'], ['资料.zip', 'other'],
])('classifies %s by format', (name, type) => expect(resourceType(name)).toBe(type));

it('uses the same categories for AI and chat resources', () => {
  expect(resourceType('无后缀', 'image')).toBe('image');
  expect(resourceType('进度表', 'table')).toBe('document');
  expect(resourceType('流程', 'diagram')).toBe('interactive');
  expect(resourceType('背景', 'background')).toBe('image');
  expect(resourceType('附件', 'file', 'video/webm')).toBe('video');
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

it('shows only available types and includes user documents without a temporary URL', async () => {
  const { messageFiles, resourceTabs } = await import('./resourceCatalog');
  const files = messageFiles([{ type: 'user', id: 'm', chatId: 'chat', timestamp: 1, metadata: { attachments: [
    { id: 'a', kind: 'file', status: 'ready', checksum: 'abc', fileName: '清单.docx' },
    { id: 'b', kind: 'image', status: 'deleted', url: 'stale' },
  ] } } as import('../types/message').Message]);
  expect(files).toHaveLength(1);
  expect(files[0]).toMatchObject({ name: '清单.docx', sourceType: 'upload', chatId: 'chat' });
  const rows = files.map(file => ({ type: resourceType(file.name), origin: mediaOrigin(file) }));
  expect(resourceTabs(rows).map(([id]) => id)).toEqual(['all', 'upload', 'document']);
  expect(resourceTabs(rows, false).map(([id]) => id)).toEqual(['all', 'document']);
});

it('renders HTML artifacts and uploaded HTML without treating other interactive formats as webpages', async () => {
  const { isResourceHtml } = await import('./resourceHtml');
  const file = { kind:'file', category:'interactive', mimeType:'', name:'示例' };
  expect(isResourceHtml({ ...file, kind:'html' })).toBe(true);
  expect(isResourceHtml({ ...file, name:'页面.HTM' })).toBe(true);
  expect(isResourceHtml({ ...file, mimeType:'text/html; charset=utf-8' })).toBe(true);
  expect(isResourceHtml({ ...file, name:'图.svg' })).toBe(false);
  expect(isResourceHtml({ ...file, kind:'diagram' })).toBe(false);
});
