import { beforeEach, expect, it, vi } from 'vitest';
import { aceHistoryOptions } from './aceHistorySearch';
import { adoptWorkspaceSession } from './workspaceLifecycle';

const mocks = vi.hoisted(() => ({ embed:vi.fn(), owner:'first' }));
vi.mock('./aiClient',()=>({ generateEmbeddings:mocks.embed }));
vi.mock('../stores/useAuthStore',()=>({useAuthStore:{getState:()=>({user:{id:mocks.owner}})}}));

beforeEach(()=>{
  mocks.owner='first';
  mocks.embed.mockReset();
});
const query = (signal?:AbortSignal) => aceHistoryOptions(()=>true,signal,true).embed(['same query']);

it('shares a foreground vector only and independently cancels callers', async () => {
  const first = new AbortController();
  const second = new AbortController();
  let finish!: (value:{embeddings:number[][]})=>void;
  mocks.embed.mockImplementation(()=>new Promise(resolve=>{ finish=resolve; }));
  const a = query(first.signal);
  const b = query(second.signal);
  expect(mocks.embed).toHaveBeenCalledOnce();
  first.abort();
  await expect(a).rejects.toMatchObject({name:'AbortError'});
  expect(mocks.embed.mock.calls[0][2].signal.aborted).toBe(false);
  finish({embeddings:[[1,2]]});
  expect(await b).toEqual([[1,2]]);
  mocks.embed.mockResolvedValue({embeddings:[[2,3]]});
  expect(await query()).toEqual([[2,3]]);
  expect(mocks.embed).toHaveBeenCalledTimes(2);
});

it('aborts the transport when all readers leave and releases failed flights', async () => {
  mocks.embed.mockImplementationOnce((_config,_input,{signal})=>new Promise((_resolve,reject)=>{
    signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
  }));
  const reader = new AbortController();
  const result = query(reader.signal);
  reader.abort();
  await expect(result).rejects.toMatchObject({name:'AbortError'});
  expect(mocks.embed.mock.calls[0][2].signal.aborted).toBe(true);
  mocks.embed.mockRejectedValueOnce(new Error('offline'));
  await expect(query()).rejects.toThrow('offline');
  mocks.embed.mockResolvedValue({embeddings:[[4]]});
  expect(await query()).toEqual([[4]]);
});

it('never joins other owners, workspaces or background batches', async () => {
  mocks.embed.mockResolvedValue({embeddings:[[1]]});
  const a = query();
  mocks.owner='second';
  const b = query();
  const warm = aceHistoryOptions(()=>true).embed(['same query']);
  await Promise.all([a,b,warm]);
  expect(mocks.embed).toHaveBeenCalledTimes(3);
  const old = query();
  adoptWorkspaceSession();
  await expect(old).rejects.toMatchObject({name:'AbortError'});
  await query();
  expect(mocks.embed).toHaveBeenCalledTimes(5);
});

it('charges a shared foreground query to its initiating turn only', async () => {
  const usage = { prompt_tokens: 6 };
  mocks.embed.mockResolvedValue({ embeddings:[[1,2]], usage });
  const meter = { onUsage:vi.fn(), finish:vi.fn() };
  const measure = vi.fn(() => meter);
  const options = aceHistoryOptions(()=>true, undefined, true, measure);
  await Promise.all([options.embed(['shared']), options.embed(['shared'])]);
  expect(mocks.embed).toHaveBeenCalledOnce();
  expect(measure).toHaveBeenCalledOnce();
  expect(meter.onUsage).toHaveBeenCalledWith(usage);
  expect(meter.finish).toHaveBeenCalledOnce();
});

it('pauses upstream requests after a service outage but keeps the next workspace independent', async () => {
  mocks.embed.mockRejectedValueOnce(Object.assign(new Error('unavailable'), {diagnostic:{status:502, upstreamStatus:503}}));
  await expect(query()).rejects.toThrow('unavailable');
  await expect(query()).rejects.toThrow('temporarily unavailable');
  expect(mocks.embed).toHaveBeenCalledOnce();
  adoptWorkspaceSession();
  mocks.embed.mockResolvedValue({ embeddings:[[1,2]] });
  expect(await query()).toEqual([[1,2]]);
});
