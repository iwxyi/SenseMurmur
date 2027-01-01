import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getLocalDataUserId } from './authStorageScope';
import { cacheUploadedReference, forgetReferenceImage, pendingImageUpload, readReferenceImage } from './referenceImageCache';
import { generateImage } from './aiClient';
import { api } from './api';

const url = '/uploads/visual-identity/sheet.png';
const image = () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'image/png' } });
vi.mock('./authStorageScope', () => ({ getLocalDataUserId: vi.fn(() => 'a') }));

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.mocked(getLocalDataUserId).mockReturnValue('a');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('keeps the original across a failed generation and retry, including after reopening the database', async () => {
  const get = vi.fn(image);
  const submit = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch'))
    .mockResolvedValueOnce(Response.json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'AQID' } }] } }] }));
  vi.stubGlobal('fetch', (input: string, init: RequestInit) => {
    if (init.method === 'POST') return submit(JSON.parse(String(init.body)));
    expect(input).toBe(url + '?content=1');
    return get();
  });
  const attempt = () => generateImage({ provider: 'google', model: 'gemini', apiKey: '', baseUrl: '/api' }, {
    prompt: '自拍', referenceImages: [{ url }],
  });
  await expect(attempt()).rejects.toThrow('Failed to fetch');
  await expect(attempt()).resolves.toHaveLength(1);
  expect(get).toHaveBeenCalledOnce();
  expect(submit).toHaveBeenCalledTimes(2);
  expect(submit.mock.calls[1][0].contents[0].parts[1].inlineData.data).toBe('AQID');
});

it('seeds the local original when a character sheet is uploaded, and forgets deleted images', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ url, id: 'sheet' })).mockImplementation(image);
  vi.stubGlobal('fetch', fetch);
  await api.createCharacterVisualAsset('person', { source: 'sheet', dataUrl: 'data:image/png;base64,AQID' });
  expect((await readReferenceImage(url)).size).toBe(3);
  expect(fetch).toHaveBeenCalledOnce();
  await forgetReferenceImage(url);
  await readReferenceImage(url);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('shares concurrent reads but isolates accounts and URL versions', async () => {
  const fetch = vi.fn(image);
  vi.stubGlobal('fetch', fetch);
  await Promise.all([readReferenceImage(url), readReferenceImage(url)]);
  await readReferenceImage(url + '?v=2');
  vi.mocked(getLocalDataUserId).mockReturnValue('b');
  await readReferenceImage(url);
  vi.mocked(getLocalDataUserId).mockReturnValue('a');
  await readReferenceImage(url);
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('does not store errors, empty responses or HTML', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(new Response('', { status: 403 }))
    .mockResolvedValueOnce(new Response(null)).mockResolvedValueOnce(new Response('<html>'))
    .mockImplementation(image);
  vi.stubGlobal('fetch', fetch);
  await expect(readReferenceImage(url)).rejects.toThrow('HTTP 403');
  await expect(readReferenceImage(url)).rejects.toThrow('参考图为空');
  await expect(readReferenceImage(url)).rejects.toThrow('不是图片');
  await readReferenceImage(url);
  await readReferenceImage(url);
  expect(fetch).toHaveBeenCalledTimes(4);
});

it('retains originals after the previous 30 day expiry', async () => {
  const fetch = vi.fn(image);
  vi.stubGlobal('fetch', fetch);
  vi.useFakeTimers({ toFake: ['Date'] });
  await cacheUploadedReference(url, 'data:image/png;base64,AQID');
  vi.setSystemTime(Date.now() + 31 * 86400000);
  await readReferenceImage(url);
  expect(fetch).not.toHaveBeenCalled();
});

it('can still generate when browser storage is blocked', async () => {
  vi.stubGlobal('indexedDB', { open: () => { throw new DOMException('blocked', 'SecurityError'); } });
  vi.stubGlobal('fetch', image);
  const warn = vi.spyOn(console, 'warn');
  expect((await readReferenceImage(url)).size).toBe(3);
  expect(warn).toHaveBeenCalledWith('[reference-image-cache]', 'SecurityError');
});

it('uses a local chat original for editing without downloading it or substituting a thumbnail', async () => {
  const original = '/uploads/media/chat/original.webp';
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ url: original, id: 'photo' }));
  vi.stubGlobal('fetch', fetch);
  await api.createMediaAsset({ kind: 'image', dataUrl: 'data:image/webp;base64,AQID', chatId: 'chat', messageId: 'msg', attachmentId: 'photo' });
  const blob = await readReferenceImage(original);
  expect(blob.type).toBe('image/webp');
  expect(new Uint8Array(await blob.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  expect(fetch).toHaveBeenCalledOnce();
});

it('keeps pending jobs separate from remote references and removes only the completed original', async () => {
  await pendingImageUpload('chat', 'photo', 'job', 'data:image/jpeg;base64,AQID');
  vi.mocked(getLocalDataUserId).mockReturnValue('b');
  expect(await pendingImageUpload('chat', 'photo', 'job')).toBeUndefined();
  vi.mocked(getLocalDataUserId).mockReturnValue('a');
  expect(await pendingImageUpload('chat', 'photo', 'other')).toBeUndefined();
  const blob = await pendingImageUpload('chat', 'photo', 'job');
  expect(blob?.type).toBe('image/jpeg');
  expect(new Uint8Array(await blob!.arrayBuffer())).toEqual(Uint8Array.of(1, 2, 3));
  await pendingImageUpload('chat', 'photo', 'job', null);
  expect(await pendingImageUpload('chat', 'photo', 'job')).toBeUndefined();
});

it('shares a chat original between bubble and viewer, including offline, and refreshes a changed version', async () => {
  const path = '/uploads/media/chat/photo.jpg';
  const fetch = vi.fn(image);
  vi.stubGlobal('fetch', fetch);
  const open = (checksum: string) => readReferenceImage(path, undefined, checksum);
  await Promise.all([open('first'), open('first')]);
  expect(fetch).toHaveBeenCalledOnce();
  vi.stubGlobal('fetch', () => { throw new TypeError('offline'); });
  expect((await open('first')).size).toBe(3);
  vi.stubGlobal('fetch', fetch);
  await open('updated');
  await open('updated');
  expect(fetch).toHaveBeenCalledTimes(2);
  await forgetReferenceImage(path);
  await open('updated');
  expect(fetch).toHaveBeenCalledTimes(3);
});
