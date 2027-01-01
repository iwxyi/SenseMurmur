import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_AI_PROFILE } from '../types/settings';
import { rankedImages } from './avatarCallSearch';
import { resourceParts } from './resourceParts';
import { parseInsight } from './resourceInsights';
import { allowedFor } from './resourcePolicy';
import { generateEmbeddings } from './aiClient';

const profiles = [{ ...DEFAULT_AI_PROFILE, id:'online', model:'test-embedding', provider:'official-1', type:'embedding', isDefault:true }];
vi.mock('../stores/useSettingsStore', () => ({ useSettingsStore: { getState: () => ({ aiProfiles:profiles }) } }));
vi.mock('./aiClient', () => ({ generateEmbeddings:vi.fn() }));
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

it('uses the configured online embedding profile and skips it when offline', async () => {
  vi.stubGlobal('window',new EventTarget());
  vi.stubGlobal('navigator',{onLine:true});
  vi.mocked(generateEmbeddings).mockResolvedValue({ embeddings:[[1,0],[0,1],[1,0]] });
  const candidates = [{url:'first',description:'黑衣'},{url:'second',description:'西装'}];
  const search = () => rankedImages(candidates,'黑衣',new Set(),new AbortController().signal);
  expect((await search())[0].url).toBe('second');
  expect(generateEmbeddings).toHaveBeenCalledWith(expect.objectContaining({model:'test-embedding'}),
    ['黑衣','黑衣','西装'],expect.objectContaining({signal:expect.any(AbortSignal)}));
  vi.stubGlobal('navigator',{onLine:false});
  expect((await search())[0].url).toBe('first');
  expect(generateEmbeddings).toHaveBeenCalledOnce();
});

it('drops invalid boxes, uses midpoint for invalid frame times and skips unlocated events', () => {
  const image = parseInsight(JSON.stringify({summary:'物体',objects:[
    {label:'上衣',box:[0,.2,.5,1]}, {label:'无效',box:[0,.8,.5,.1]}]}),'image');
  expect(resourceParts(image)).toEqual([{ label:'上衣',tags:[],locator:{ kind:'object',box:[0,.2,.5,1] } }]);
  const video = parseInsight(JSON.stringify({summary:'运动',timeline:[
    {event:'起跑',start:2,end:6,frame:10}, {event:'冲刺'}]}),'video');
  expect(resourceParts(video)).toEqual([{label:'起跑',tags:[],locator:{kind:'clip',start:2,end:6,frame:4}}]);
});

it('limits automatic retrieval to permitted audiences', () => {
  expect(allowedFor({ source:'chat',chatId:'a' },'b')).toBe(false);
  for (const scope of ['manual','blocked'] as const)
    expect(allowedFor({ source:'upload',edits:{editedAt:1,access:{scope}} },'a')).toBe(false);
  const edits = { editedAt:1,access:{scope:'character' as const,id:'b'} };
  expect(allowedFor({edits},'b','a')).toBe(false);
  expect(allowedFor({edits},'a','b')).toBe(true);
});

it('stops retrying a failed provider across tiers of the same call search', async () => {
  const { callEmbeddingSession } = await import('./avatarCallSearch');
  const embed = vi.fn(async () => { throw new TypeError('offline'); });
  const session = callEmbeddingSession(embed);
  const signal = new AbortController().signal;
  await expect(session(['query'],signal)).rejects.toThrow('offline');
  expect(await session(['query'],signal)).toBeUndefined();
  expect(embed).toHaveBeenCalledOnce();
});

it('reuses authorized image vectors across lookups, embedding only changed text', async () => {
  const { IDBFactory, IDBKeyRange } = await import('fake-indexeddb');
  vi.stubGlobal('indexedDB',new IDBFactory());
  vi.stubGlobal('IDBKeyRange', IDBKeyRange);
  vi.stubGlobal('window',new EventTarget());
  vi.stubGlobal('navigator',{onLine:true});
  vi.stubGlobal('localStorage',{getItem:()=>null});
  vi.mocked(generateEmbeddings).mockImplementation(async (_, input) => ({ embeddings:[input].flat().map(()=>[1,0]) }));
  const find = (name:string) => rankedImages([{url:'a',description:'红茶'},{url:'b',description:name}],'茶杯',new Set(),new AbortController().signal);
  await find('玻璃杯');
  await find('玻璃杯');
  await find('保温杯');
  expect(vi.mocked(generateEmbeddings).mock.calls.map(call=>call[1])).toEqual([['茶杯','红茶','玻璃杯'],['保温杯']]);
});
