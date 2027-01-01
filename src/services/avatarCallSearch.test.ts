import { describe, expect, it, vi, afterEach } from 'vitest';
import { api } from './api';
import { generateJsonWithAdapter } from './aiGenerationAdapter';
import { buildAvatarCallSituation } from './avatarCallSituation';
import { searchCallReference } from './avatarCallScene';
import { createTestCharacter, createTestChat } from '../test/fixtures';
import { DEFAULT_AI_PROFILE } from '../types/settings';
import type { Message } from '../types/message';
import { libraryImages } from './avatarCallSearch';

const character = createTestCharacter({ id: 'role', name: '小雨' });
const chat = createTestChat({ type: 'direct', memberIds: [character.id] });
function entry(id: string, timestamp: number, content: string, semanticSummary?: string): Message {
  return { id, timestamp, content, type: 'user', chatId: chat.id, senderId: 'user', senderName: '我', emotion: 0, isDeleted: false,
    metadata: { attachments: semanticSummary ? [{ id, kind: 'image', status: 'ready', url: '/fixture/' + id, semanticSummary, createdAt: timestamp, updatedAt: timestamp }] : [] } };
}
const recent = [entry('lace', 100, '这条太成熟了', '白色细肩带蕾丝长裙')];
const situation = buildAvatarCallSituation({ chat, character, characters: [character], messages: recent, knownConversations: [chat] });
const request = { profile: DEFAULT_AI_PROFILE, situation, assets: [], callerLine: '穿上次我夸过好看的那条白裙子给我看',
  allowBackgroundGeneration: false, signal: new AbortController().signal,
  intent: { referenceKind: 'garment' as const, scene: '之前用户称赞过的白色连衣裙' } };
const older = [entry('bow', 10, '', '腰间黑色蝴蝶结的白色泡泡袖短裙'), entry('praise', 11, '这件特别好看，就这件吧！')];
const file = { id: 'flowers', chatId: chat.id, messageId: 'praise', name: '图片', category: 'image', kind: 'image', url: '/fixture/flowers',
  mimeType: 'image/jpeg', sizeBytes: 900, createdAt: 10, deletedAt: null, promptText: '绿色丝带扎好的黄色向日葵花束' };
vi.mock('./aiGenerationAdapter', () => ({ generateJsonWithAdapter: vi.fn() }));
afterEach(() => { vi.restoreAllMocks(); vi.mocked(generateJsonWithAdapter).mockReset(); });
describe('call reference retrieval', () => {
  it('keeps current matches local and stops on ambiguity', async () => {
    const history = vi.spyOn(api, 'getMessages').mockResolvedValue([]);
    vi.mocked(generateJsonWithAdapter).mockResolvedValueOnce('{"apply":true,"imageNumber":1}').mockResolvedValueOnce('{"apply":false,"reason":"ambiguous"}');
    expect((await searchCallReference(request))?.assets[0].url).toBe('/fixture/lace');
    expect(await searchCallReference(request)).toBeUndefined();
    expect(history).not.toHaveBeenCalled();
  });
  it('resolves past feedback before searching the catalog', async () => {
    vi.spyOn(api, 'getMessages').mockResolvedValue(older);
    const catalog = vi.spyOn(api, 'listFiles').mockResolvedValue({ items: [] });
    vi.mocked(generateJsonWithAdapter).mockResolvedValueOnce('{"apply":false,"reason":"not_found"}').mockResolvedValueOnce('{"apply":true,"imageNumber":1}');
    const result = await searchCallReference(request);
    expect(result?.assets[0]).toMatchObject({ url: '/fixture/bow', context: expect.stringContaining('特别好看') });
    expect(catalog).not.toHaveBeenCalled();
  });
  it('looks up described library media only on misses', async () => {
    vi.spyOn(api, 'getMessages').mockResolvedValue(older);
    vi.spyOn(api, 'listFiles').mockResolvedValue({ items: [file] });
    vi.mocked(generateJsonWithAdapter).mockResolvedValueOnce('{"apply":true,"imageNumber":null}').mockResolvedValueOnce('{"apply":false,"reason":"not_found"}').mockResolvedValueOnce('{"apply":true,"imageNumber":1}');
    expect((await searchCallReference({ ...request, intent: { referenceKind: 'object', scene: '向日葵' } }))?.assets[0].url).toBe(file.url);
    expect(libraryImages([{ ...file, chatId: 'other' }, { ...file, deletedAt: 23 }, { ...file, promptText: '' }, file], chat.id, character.id, new Set())).toEqual([]);
  });
});

it('ranks authorized descriptions with one bounded online batch and never includes private context', async () => {
  const { rankedImages, authorizedImages } = await import('./avatarCallSearch');
  const images = Array.from({length:20},(_,i) => ({ url:'resource:'+i, description:'外套'+i,context:'隐私聊天' }));
  const files = new Map(images.map((row,i) => [String(i), { key:String(i),name:'外套',sizeBytes:1,pending:false,
    updatedAt:1,source:'upload' as const,edits:i ? undefined : { editedAt:1, access:{ scope:'blocked' as const } } }]));
  const embed = vi.fn(async (texts:string[]) => texts.map((_,i) => i === 0 || i === 12 ? [1,0] : [0,1]));
  const pool = authorizedImages(images,files,'chat','speaker');
  const result = await rankedImages(pool,'衣服',new Set(),request.signal,embed);
  expect(result[0].url).toBe('resource:12');
  expect(result).toHaveLength(8);
  expect(embed).toHaveBeenCalledOnce();
  expect(embed.mock.calls[0][0]).toHaveLength(16);
  expect(embed.mock.calls[0][0].join(' ')).not.toMatch(/外套0|隐私聊天|resource:/);
});

it('keeps lexical matches on unavailable, invalid or failed vectors, and propagates cancellation', async () => {
  const { rankedImages } = await import('./avatarCallSearch');
  const images = [{url:'1',description:'衬衫'},{url:'2',description:'红裙'}];
  for (const values of [undefined,[],[[0],[1],[1]],[[1],[NaN],[1]],[[1],[1,2],[1]]]) {
    expect((await rankedImages(images,'红裙',new Set(),request.signal,async () => values))[0].url).toBe('2');
  }
  expect((await rankedImages(images,'红裙',new Set(),request.signal,async () => { throw new DOMException('timeout','TimeoutError'); }))[0].url).toBe('2');
  const stop = new AbortController();
  await expect(rankedImages(images,'红裙',new Set(),stop.signal,async () => { stop.abort(); return undefined; })).rejects.toMatchObject({ name:'AbortError' });
});
