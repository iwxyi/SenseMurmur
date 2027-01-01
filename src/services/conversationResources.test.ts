import { setChatMemoryRuntimeConfig } from './chatMemoryRuntimeConfig';
import { historyRanker, HISTORY_MODEL } from './historyVectorIndex';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { prewarmDocumentCache, warmConversationDocuments, conversationDocuments, documentEvidence } from './conversationResources';
import { adjacentFrames, messageImages, resolveCallImage, standaloneCallImages, withReferenceHistory } from './avatarCallSearch';
import { conversationSceneSuggestions } from './avatarCallScene';
import { documentPlan } from './resourceInsights';
import { libraryRecord, patchLibraryFile, saveLibraryFile, type LibraryFile } from './resourceFiles';
import type { Message } from '../types/message';

vi.mock('./resourceSync', () => ({ useResourceSync: { getState: () => ({ owner: 'local' }) } }));
beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('IDBKeyRange', IDBKeyRange);
  vi.stubGlobal('localStorage', { getItem: () => null });
  vi.stubGlobal('window', new EventTarget());
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function line(content: string): Message {
  return { id:'one', type:'user', senderId:'user', senderName:'我', chatId:'chat', timestamp:Date.now()+1000,
    emotion:0, isDeleted:false, content, metadata:{ avatarCall:{ id:'previous', startedAt:1 } } };
}

it('looks up analyzed pages with their source and forgets a restricted document on the next turn', async () => {
  const file = await saveLibraryFile('local', '出游计划.pdf', new Blob(['fixture'],{ type:'application/pdf' }),false);
  const index = documentPlan({},true,6,false);
  index.parts.push({number:4, visual:false, tokens:90, category:'行程', summary:'集合地点是东门，九点出发。', tags:[]});
  await patchLibraryFile('local',file.key,{documentIndex:index, semanticSummary:'郊游'});
  const read = () => conversationDocuments('chat','role','出游计划的集合地点在哪？',[]);
  expect(await read()).toMatch(/出游计划.*第4页.*东门/);
  expect(await read()).not.toContain(file.key);
  expect(await conversationDocuments('chat','role','今天天气真好',[])).toBe('');
  await patchLibraryFile('local', file.key, {edits:{editedAt:1,access:{scope:'manual'}}});
  expect(await read()).toBe('');
});

it('orders authorized matches by conversation tier and keeps only bounded evidence', async () => {
  const files: LibraryFile[] = ['library','other','history','now'].map(key => ({
    key, name:key, sizeBytes:1, updatedAt:1,pending:false, source:'upload',
    semanticSummary:'星河大桥通车时间', documentIndex:documentPlan({},false,1,false),
  }));
  expect((await documentEvidence(files,'chat','role','星河大桥',new Set(['now']),new Set(['history']))).map(m=>m.title))
    .toEqual(['now','history','library']);
});

it('offers the complete image and a labeled crop, uses new analysis and remembers only confirmed uses', async () => {
  const file = await saveLibraryFile('local','demo.jpg',new Blob(['fixture'],{type:'image/jpeg'}),false);
  await patchLibraryFile('local',file.key,{ semanticSummary:'白裙挂在衣架上', insight:{summary:'白裙',category:'衣服',tags:[],
    objects:[{label:'白裙',tags:['蝴蝶结'],box:[.1,.2,.9,.95]}]} });
  const assets = await conversationSceneSuggestions([line('白裙')],'chat','role');
  expect(assets.map(a=>a.framing)).toEqual([expect.stringContaining('整图'),expect.stringContaining('矩形')]);
  vi.spyOn(await import('../utils/avatarUpload'), 'readDataUrl').mockResolvedValue('data:image/jpeg;base64,AA==');
  const image = await resolveCallImage(assets[0],new AbortController().signal,'chat','role');
  expect((await libraryRecord('local',file.key))?.callUses).toBeUndefined();
  await image.acknowledged?.('previous');
  const current = (await libraryRecord('local',file.key))!;
  const files = new Map([[file.key,current]]);
  expect(current.callUses?.count).toBe(1);
  const feedback = line('这件真好看');
  expect(withReferenceHistory(assets,files,[feedback],'chat','role')[0].context).toContain('真好看');
  expect(withReferenceHistory(assets,files,[{...feedback,isDeleted:true}],'chat','role')[0].context).toBeUndefined();
  expect(withReferenceHistory(assets,files,[feedback],'chat','other')[0].context).toBeUndefined();
  const old = line('衣服');
  old.metadata = { attachments:[{id:'img',kind:'image',status:'ready',resourceKey:file.key,semanticSummary:'旧分析',createdAt:1,updatedAt:1}] };
  expect(messageImages([old],files)[0].description).toContain('白裙');
});

it('only advances to later indexed frames from the same source', async () => {
  const file: LibraryFile = {key:'walk', name:'walk.mp4',sizeBytes:1,source:'upload',pending:false,updatedAt:1,
    insight:{summary:'商场',tags:[],category:'视频',timeline:[8,0,4].map(start=>({start,end:start+2,event:'商场'+start}))}};
  const assets = await standaloneCallImages('chat','role',new Map([['walk',file],['other',{...file,key:'other'}]]));
  expect(adjacentFrames(assets,{sourceKey:'walk',frame:1}).map(a=>a.description)).toEqual(['商场4','商场8']);
  expect(adjacentFrames(assets,{sourceKey:'walk',frame:9})).toEqual([]);
});

it('only indexes permitted summaries on opt-in and rechecks access after semantic lookup', async () => {
  const file = await saveLibraryFile('local','计划.pdf',new Blob(['fixture']),false);
  const index = documentPlan({},true,2,false);
  await patchLibraryFile('local',file.key,{documentIndex:index, semanticSummary:'集合地点是东门，九点出发。'});
  const other = await saveLibraryFile('local','秘密.pdf',new Blob(['restricted']),false);
  const manual = {editedAt:1,access:{scope:'manual' as const}};
  await patchLibraryFile('local',other.key,{documentIndex:index,semanticSummary:'机密资料',edits:manual});
  const ace = await import('./aceHistorySearch');
  const embed = vi.fn(async (texts: string[]) => texts.map(() => [1,0]));
  const options = {owner:'local',model:HISTORY_MODEL,check:vi.fn(),embed};
  vi.spyOn(ace,'aceHistoryOptions').mockReturnValue(options);
  const rank = vi.spyOn(ace,'aceHistoryRanker').mockReturnValue(historyRanker(options,true));
  const warm = () => warmConversationDocuments('chat','role',()=>true,new AbortController().signal);
  const query = '明早几点碰头呀';
  const read = () => conversationDocuments('chat','role',query,[],undefined,()=>true);
  try {
    setChatMemoryRuntimeConfig({aceSemanticRecall:true});
    await warm();
    expect(await read()).toBe('');
    expect(embed).not.toHaveBeenCalled();
    setChatMemoryRuntimeConfig({aceSemanticRecall:true,aceDocumentRecall:true});
    await warm();
    expect(embed.mock.calls[0][0]).toEqual(['集合地点是东门，九点出发。']);
    expect(await read()).toContain('东门');
    expect(embed.mock.calls[1][0]).toEqual([query]);
    rank.mockReturnValueOnce(async () => {
      await patchLibraryFile('local',file.key,{edits:manual});
      return [{id:0,score:1}];
    });
    expect(await read()).toBe('');
  } finally { setChatMemoryRuntimeConfig(null); }
});

it('finds short spoken terms even after longer phrases exhaust the initial token window', async () => {
  const file: LibraryFile = {key:'travel',name:'出行指南',sizeBytes:1,updatedAt:1,pending:false,source:'upload',
    semanticSummary:'差旅费报销需在返程后十五天内提交。出差报账、回来后',documentIndex:documentPlan({},true,1,false)};
  const read = (q:string) => documentEvidence([file],'chat','role',q,new Set(),new Set());
  expect((await read('这次出差回来多久之内要交票据？'))[0]?.summary).toContain('十五天');
  expect(await read('今天几点回来？')).toEqual([]);
});

it('reuses document metadata across queries and invalidates edits and deletion without UI notifications', async () => {
  const files = await import('./resourceFiles');
  const file = await saveLibraryFile('local','行程.pdf',new Blob(['route']),false);
  await patchLibraryFile('local',file.key,{documentIndex:documentPlan({},true,1,false), semanticSummary:'集合地点为东门'});
  const list = vi.spyOn(files,'listLocalFiles');
  const read = (actor:string) => conversationDocuments('chat',actor,'集合地点在哪里',[]);
  expect(await read('one')).toContain('东门');
  expect(await read('one')).toContain('东门');
  expect(list).toHaveBeenCalledOnce();
  await patchLibraryFile('local',file.key,{semanticSummary:'集合地点为西门',edits:{editedAt:1,access:{scope:'character',id:'two'}}});
  expect(await read('two')).toContain('西门');
  expect(await read('one')).toBe('');
  await files.forgetLocalFile('local',file.key);
  expect(await read('two')).toBe('');
});

it('yields within a long single document and respects an abort during the scan', async () => {
  const controller = new AbortController();
  const index = documentPlan({},true,200,false);
  index.parts = Array.from({length:200},(_,i)=>({number:i+1,visual:false,tokens:3,category:'计划',summary:'远足方案',tags:[]}));
  const file: LibraryFile = {key:'large',name:'行程',sizeBytes:1,updatedAt:1,pending:false,source:'upload',documentIndex:index};
  let now=0;
  vi.spyOn(performance,'now').mockImplementation(()=>now+=3);
  const pause = vi.fn(async () => controller.abort());
  vi.stubGlobal('scheduler',{yield:pause});
  await expect(documentEvidence([file],'chat','role','远足方案',new Set(),new Set(),controller.signal))
    .rejects.toMatchObject({name:'AbortError'});
  expect(pause).toHaveBeenCalledOnce();
});

it('prepares only permitted pages locally and reuses them for the first query', async () => {
  for (const id of ['one','two']) {
    const file = await saveLibraryFile('local',id+'.pdf',new Blob([id]),false);
    const index = documentPlan({},true,1,false);
    index.parts.push({number:1,visual:false,tokens:4,category:'行程',summary:'集合地点为东门'+id,tags:[]});
    await patchLibraryFile('local',file.key,{documentIndex:index, edits:{editedAt:1,access:{scope:'character',id}}});
  }
  const format = vi.spyOn(await import('./resourceInsights'),'formatInsight');
  const list = vi.spyOn(await import('./resourceFiles'),'listLocalFiles');
  await prewarmDocumentCache('chat','one',new AbortController().signal);
  expect(format).toHaveBeenCalledOnce();
  expect(format.mock.calls[0][0].summary).toContain('东门one');
  const evidence = await conversationDocuments('chat','one','集合地点在哪里',[]);
  expect(evidence).toContain('东门one');
  expect(evidence).not.toContain('东门two');
  expect(format).toHaveBeenCalledOnce();
  expect(list).toHaveBeenCalledOnce();
});

it('shares a pending read with a query even if idle preparation is interrupted and retries failed reads', async () => {
  const files = await import('./resourceFiles');
  const file = await saveLibraryFile('local','行程.pdf',new Blob(['test']),false);
  await patchLibraryFile('local',file.key,{documentIndex:documentPlan({},true,1,false), semanticSummary:'集合地点为东门'});
  const rows = await files.listLocalFiles('local');
  const list = vi.spyOn(files,'listLocalFiles').mockRejectedValueOnce(new Error('read failed'));
  const controller = new AbortController();
  const warm = () => prewarmDocumentCache('chat','one',controller.signal);
  await expect(warm()).rejects.toThrow('read failed');
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  list.mockImplementationOnce(async () => { await gate; return rows; });
  const pending = expect(warm()).rejects.toMatchObject({name:'AbortError'});
  await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  const revision = vi.spyOn(files,'libraryRevision');
  const query = conversationDocuments('chat','one','集合地点在哪里',[]);
  await vi.waitFor(() => expect(revision).toHaveBeenCalled());
  controller.abort();
  release();
  await pending;
  expect(await query).toContain('东门');
  expect(list).toHaveBeenCalledTimes(2);
});
