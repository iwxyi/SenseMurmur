import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { DEFAULT_AI_PROFILE, type AIModelProfile } from '../types/settings';
import { analyzeNext, pauseAnalysis, watchResourceAnalysis } from './resourceAnalysis';
import { forgetLocalFile, listLocalFiles, patchLibraryFile, saveLibraryFile, type LibraryFile } from './resourceFiles';
import { existingMediaAttachment, libraryAttachment, resourceSources, selectionProblem } from './libraryAttachments';
import type { Message } from '../types/message';

vi.mock('./resourceSync', () => ({ useResourceSync: { getState: () => ({ owner: 'local' }) } }));
vi.mock('./api', () => ({ api: { request: vi.fn() } }));
vi.mock('./authSnapshot', () => ({ readAuthSnapshot: () => ({ mode: 'local' }) }));
vi.mock('./workspaceLifecycle', () => ({ getWorkspaceSignal: () => new AbortController().signal }));
const profile = { ...DEFAULT_AI_PROFILE, provider: 'official-1', model: 'deepseek-v4-flash',
  type: 'text', id: 'vision', isDefault: true, inputCapabilities: { imageInput: true } } as AIModelProfile;
const signal = new AbortController().signal;
const save = (n: number) => saveLibraryFile('local', n + '.png', new Blob([String(n)], { type: 'image/png' }), false);
const files = () => listLocalFiles('local');
const item = (file: LibraryFile) => ({ ...file, id: 'file/' + file.key, category: 'image', kind: 'file',
  url: '', mimeType: file.mimeType!, createdAt: 1, deletedAt: null, libraryFile: file });
const limits = { remaining: 10, images: true, video: true, files: true, empty: true };
beforeEach(() => {
  const storage = new Map<string,string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) });
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout }));
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('IDBKeyRange', IDBKeyRange);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('processes a batch of 32 one by one, deduplicates uploads and resumes interrupted work', async () => {
  for (let i = 0; i < 32; i++) await save(i);
  const analyze = vi.fn(async (file: LibraryFile) => '蓝色连衣裙 ' + file.name);
  const first = (await files())[0];
  const renamed = new File(['0'], '另一名称.png', { type: 'image/png' });
  await expect(existingMediaAttachment(renamed, 'draft')).rejects.toThrow('分析完成');
  expect(selectionProblem(item(first), limits, [])).toContain('分析完成');
  const cancel = new AbortController();
  await analyzeNext('local', [profile], cancel.signal, async () => { cancel.abort(); return '旧结果'; });
  expect((await files()).every(file => file.analysis === 'queued')).toBe(true);
  await patchLibraryFile('local', first.key, { analysis: 'running' });
  for (let i = 0; i < 32; i++) {
    expect(await analyzeNext('local', [profile], signal, analyze)).toBe(true);
    expect(analyze).toHaveBeenCalledTimes(i + 1);
  }
  await save(0);
  expect(await existingMediaAttachment(renamed, 'draft')).toMatchObject({ semanticSummary: '蓝色连衣裙 0.png', kind: 'image' });
  expect(await analyzeNext('local', [profile], signal, analyze)).toBe(false);
  expect(await files()).toHaveLength(32);
  const ready = item((await files())[0]);
  expect(selectionProblem(ready, limits, [])).toBe('');
  const a = libraryAttachment(ready, 'one');
  const b = libraryAttachment(ready, 'two');
  expect(a.resourceKey).toEqual(b.resourceKey);
  expect(a.url).toBeUndefined();
  expect(a.semanticSummary).toContain('蓝色连衣裙');
  const messages = [a,b].map((attachment,i) => ({ id: 'm' + i, chatId: 'chat' + i, timestamp: i,
    metadata: { attachments: [attachment] } } as Message));
  const remote = [{ chatId: 'chat0', messageId: 'm0', time: 0 }];
  expect(resourceSources(ready, messages, remote).map(row => row.chatId)).toEqual(['chat1','chat0']);
  messages[1].isDeleted = true;
  expect(resourceSources(ready, messages, remote)).toHaveLength(1);
}, 30000);

it('does not resurrect deleted files when inference returns late', async () => {
  const file = await save(1);
  await analyzeNext('local', [profile], signal, async () => {
    await forgetLocalFile('local', file.key);
    return '已删除内容';
  });
  expect(await files()).toEqual([]);
});

it('skips unsupported video until a verified model is configured and reuses its description', async () => {
  const video = await saveLibraryFile('local', '短片.mp4', new Blob(['video'], { type: 'video/mp4' }), false);
  const analyze = vi.fn(async () => '小狗在追球');
  expect(await analyzeNext('local', [profile], signal, analyze)).toBe(false);
  expect((await files())[0].analysis).toBe('model');
  const model = { ...profile, type: 'videoUnderstanding' as const, videoInputVerified: true };
  expect(await analyzeNext('local', [model], signal, analyze)).toBe(true);
  const ready = { ...item((await files())[0]), category: 'video' };
  expect(libraryAttachment(ready, 'video')).toMatchObject({ resourceKey: video.key, videoDescription: '小狗在追球', kind: 'video' });
  expect(analyze).toHaveBeenCalledOnce();
});

it('keeps a manual pause across watcher restarts', async () => {
  await save(2);
  pauseAnalysis('local', true);
  const profiles = vi.fn(() => [profile]);
  const stop = watchResourceAnalysis('local', profiles);
  stop();
  const again = watchResourceAnalysis('local', profiles);
  expect(profiles).not.toHaveBeenCalled();
  expect((await files())[0].analysis).toBe('queued');
  again();
});

it('serializes image and video work even when focus events wake a busy watcher', async () => {
  await save(1);
  await saveLibraryFile('local', '服装.mp4', new Blob(['movie'], { type: 'video/mp4' }), false);
  const model = { ...profile, type: 'videoUnderstanding' as const, videoInputVerified: true };
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const analyze = vi.fn(async (file: LibraryFile) => {
    await gate;
    return file.name;
  });
  const stop = watchResourceAnalysis('local', () => [profile, model], analyze);
  try {
    await vi.waitFor(() => expect(analyze).toHaveBeenCalledOnce(), { timeout: 5000 });
    for (let i = 0; i < 10; i++) window.dispatchEvent(new Event('focus'));
    await new Promise(resolve => setTimeout(resolve, 1400));
    expect(analyze).toHaveBeenCalledOnce();
    release();
    await vi.waitFor(async () => expect((await files()).every(file => file.semanticSummary)).toBe(true), { timeout: 5000 });
    expect(analyze).toHaveBeenCalledTimes(2);
  } finally { release(); stop(); }
}, 15000);

it('keeps the request id when recovering a video still processing on the server', async () => {
  await saveLibraryFile('local', '短片.mp4', new Blob(['movie'], { type: 'video/mp4' }), false);
  const model = { ...profile, type: 'videoUnderstanding' as const, videoInputVerified: true };
  expect(await analyzeNext('local', [model], signal, async () => null)).toBe('processing');
  const [pending] = await files();
  expect(pending.analysisRequestId).toBeTruthy();
  await analyzeNext('local', [model], signal, async (_, __, ___, ____, id) => {
    expect(id).toBe(pending.analysisRequestId);
    return '已完成';
  });
  expect((await files())[0].semanticSummary).toBe('已完成');
});

const ai = vi.hoisted(() => vi.fn());
const page = vi.hoisted(() => vi.fn());
vi.mock('./aiClient', () => ({ generateResponse: ai }));
vi.mock('./replyPdf', () => ({
  pdfSample: async () => ({ text: '服装图册', total: 300, visual: true }),
  pdfPart: page,
}));

it('prioritizes new basic jobs and resumes at the first unfinished page within the budget', async () => {
  const file = await saveLibraryFile('local', '服装.pdf', new Blob(['pdf'], { type: 'application/pdf' }), false);
  const pdf = async () => (await files()).find(row => row.key === file.key)!;
  const asItem = (row: LibraryFile) => ({ ...item(row), category: 'document' });
  ai.mockReset().mockResolvedValueOnce(JSON.stringify({ summary: '服装图册', nextAction: {
    type: 'analyze_pages', pages: [3, 3, 0, 301, 8, 12, 17, 19] } }))
    .mockResolvedValue(JSON.stringify({ summary: '黑色长裙', tags: ['礼服', '礼服'], colors: ['黑色'] }));
  page.mockReset().mockResolvedValue({ text: '', url: 'data:image/jpeg;base64,AA==' });
  expect(selectionProblem(asItem(file), limits, [])).toContain('基础分析');
  await analyzeNext('local', [profile], signal);
  expect(selectionProblem(asItem(await pdf()), limits, [])).toBe('');
  expect(page).not.toHaveBeenCalled();
  await analyzeNext('local', [profile], signal);
  const stored = await pdf();
  expect(stored.documentIndex?.parts.map(p => p.number)).toEqual([3]);
  expect(JSON.stringify(stored)).not.toContain('base64');
  await save(1);
  const image = vi.fn(async () => '图片');
  await analyzeNext('local', [profile], signal, image);
  expect(image).toHaveBeenCalledOnce();
  const cancel = new AbortController();
  page.mockImplementationOnce(async () => { cancel.abort(); return { text: '', url: 'temporary' }; });
  await analyzeNext('local', [profile], cancel.signal);
  expect((await pdf()).deepAnalysis).toBe('queued');
  await patchLibraryFile('local', file.key, { deepAnalysis: 'running' });
  for (let i = 0; i < 3; i++) await analyzeNext('local', [profile], signal);
  expect(await analyzeNext('local', [profile], signal)).toBe(false);
  expect(page.mock.calls.map(call => call[1])).toEqual([3, 8, 8, 12, 17]);
  expect(ai).toHaveBeenCalledTimes(5);
  const ready = await pdf();
  expect(ready.documentIndex?.parts.map(p => p.number)).toEqual([3, 8, 12, 17]);
  expect(libraryAttachment(asItem(ready), 'doc').semanticSummary).toContain('第 8 页 · 黑色长裙');
  localStorage.setItem('resource-insights:local', JSON.stringify({ units: 8, images: 8, tokens: 4800 }));
  await analyzeNext('local', [profile], signal);
  expect((await pdf()).documentIndex?.parts.at(-1)?.number).toBe(19);
});

it('uses a bounded excerpt and waits for manual deep reading when automatic analysis is off', async () => {
  const { queueDeepAnalysis } = await import('./resourceFiles');
  localStorage.setItem('resource-insights:local', JSON.stringify({ smart: false, tokens: 600 }));
  const file = await saveLibraryFile('local', '笔记.md', new Blob(['# 开头\n' + '文'.repeat(9000) + '尾部']), false);
  ai.mockReset().mockResolvedValue(JSON.stringify({ summary: '笔记', nextAction: { type: 'read_full' } }));
  await analyzeNext('local', [profile], signal);
  expect(ai.mock.calls[0][2][0].content).not.toContain('尾部');
  expect(ai.mock.calls[0][2][0].content.length).toBeLessThan(3100);
  expect(await analyzeNext('local', [profile], signal)).toBe(false);
  await queueDeepAnalysis('local', file.key);
  expect(await analyzeNext('local', [profile], signal)).toBe(true);
  expect(await analyzeNext('local', [profile], signal)).toBe(false);
  expect((await files())[0].documentIndex?.parts).toHaveLength(1);
});

it('keeps image attributes and distinguishes observed video events from interpretation', async () => {
  const { parseInsight, formatInsight } = await import('./resourceInsights');
  const image = parseInsight(JSON.stringify({ summary: '裙子', colors: ['红色'], materials: ['丝绸'],
    tags: ['礼服', '礼服'], style: '复古' }), 'image').insight;
  expect(image.tags).toEqual(['礼服']);
  expect(formatInsight(image)).toContain('红色、丝绸');
  const video = parseInsight(JSON.stringify({ summary: '海边', story: '小船返港', interpretation: '也许象征回家',
    timeline: [{ start: 0, end: 4, event: '起航' }, { start: 5, end: 3, event: '抵达' }] }), 'video').insight;
  expect(video.timeline).toEqual([{ start: 0, end: 4, event: '起航' }, { event: '抵达' }]);
  expect(formatInsight(video)).toContain('可能的解读 · 也许象征回家');
});

it('shortlists PDF page summaries without rendering and resolves only the selected page', async () => {
  const { standaloneCallImages, resolveCallImage } = await import('./avatarCallSearch');
  const { documentPlan } = await import('./resourceInsights');
  const file = await saveLibraryFile('local', '目录.pdf', new Blob(['pdf'], { type: 'application/pdf' }), false);
  const doc = documentPlan({}, true, 200, true);
  doc.parts = [8, 12].map(number => ({ number, visual: true, summary: '礼服', tags: ['丝绸'], category: '服装', tokens: 600 }));
  await patchLibraryFile('local', file.key, { semanticSummary: '目录', documentIndex: doc, analysis: undefined });
  page.mockReset().mockResolvedValue({ url: 'data:image/jpeg;base64,AA==' });
  const images = await standaloneCallImages();
  expect(images).toHaveLength(2);
  expect(images[1].description).toContain('丝绸');
  expect(page).not.toHaveBeenCalled();
  const target = await resolveCallImage(images[1], signal);
  expect(target.url).toBe('data:image/jpeg;base64,AA==');
  expect(page).toHaveBeenCalledOnce();
  expect(page.mock.calls[0][1]).toBe(12);
});

it('prioritizes chat ahead of normal jobs and preserves locked edits across refresh', async () => {
  const { controlResource } = await import('./resourceFiles');
  const first = await save(1);
  const second = await save(2);
  await controlResource('local',second.key,'chat');
  const analyze = vi.fn(async (file:LibraryFile) => file.name);
  await analyzeNext('local',[profile],signal,analyze);
  expect(analyze.mock.calls[0][0].key).toBe(second.key);
  await patchLibraryFile('local',second.key,{ edits:{editedAt:1,description:'我的描述',locked:true} });
  await controlResource('local',first.key,'pause');
  await controlResource('local',second.key,'refresh');
  await analyzeNext('local',[profile],signal,analyze);
  expect((await files()).find(f => f.key === second.key)?.edits?.description).toBe('我的描述');
  expect(await analyzeNext('local',[profile],signal,analyze)).toBe(false);
  await controlResource('local',first.key,'resume');
  expect(await analyzeNext('local',[profile],signal,analyze)).toBe(true);
});

it('reserves output before dispatch and settles actual usage without exceeding the next job budget', async () => {
  const { reserveOutput,todayUsage } = await import('./resourcePolicy');
  const receipt = reserveOutput('local',1000,900);
  expect(reserveOutput('local',1000,200)).toBeUndefined();
  receipt?.({ output:100,total:500,chargedAmount:.3,unit:'P' });
  expect(todayUsage('local')).toMatchObject({ reserved:100,total:500,charges:{P:.3} });
  expect(reserveOutput('local',1000,900)).toBeDefined();
});

it('keeps the original artifact as a direct destination alongside separate chat references', () => {
  const original = {id:'artifact/plan',name:'旅行',category:'html',kind:'html',mimeType:'',url:'',
    artifactId:'plan',chatId:'home',sizeBytes:10,createdAt:2,deletedAt:null};
  expect(resourceSources(original,[],[])).toEqual([{artifactId:'plan',chatId:'home',time:2}]);
  const reference = {chatId:'home',messageId:'reply',time:3};
  expect(resourceSources(original,[],[reference])).toEqual([reference,{artifactId:'plan',chatId:'home',time:2}]);
});
