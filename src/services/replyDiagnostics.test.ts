import { afterEach, describe, expect, it, vi } from 'vitest';
import { adoptWorkspaceSession } from './workspaceLifecycle';
import { createTestChat } from '../test/fixtures';
import { useSettingsStore } from '../stores/useSettingsStore';
import type { Message } from '../types/message';
import { beginReplyTrace, bindReplyTrace, finishReplyTrace, measureModel, observed, recentReplyTraces,
  replyTrace, sharedQuote, tokenTotal, traceWitness } from './replyDiagnostics';

const chat = createTestChat({ id: 'room', memberIds: ['role'] });
const bubble: Message = { id: 'local-one', chatId: chat.id, senderId: 'role', senderName: '角色',
  content: '山茶花开了', emotion: 0, type: 'ai', isDeleted: false, timestamp: 100 };
const settings = useSettingsStore.getState();
function enable() {
  useSettingsStore.setState({ developerMode: true, developerUI: { ...settings.developerUI, showMemoryDebug: true } });
}
afterEach(() => {
  useSettingsStore.setState({ developerMode: false });
  useSettingsStore.setState(settings);
});

describe('reply diagnostics', () => {
  it('requires both settings and checks only actual requests, not the current user text', async () => {
    useSettingsStore.setState({developerMode:true, developerUI:{ ...settings.developerUI, showMemoryDebug:false }});
    expect(beginReplyTrace(chat,'role')).toBeUndefined();
    enable();
    const t = beginReplyTrace(chat,'role')!;
    const call = vi.fn();
    const witness = traceWitness(t,call)!;
    const row = { chatId: chat.id, speaker: 'user' as const, text: '山茶花开了', timestamp: 20 };
    witness(row,row.text);
    expect(call).toHaveBeenCalledTimes(1);
    const first = measureModel(t,'生成回复','', [{content:row.text}]);
    await observed(Promise.resolve('查证'),first);
    expect(t.evidence[0].sent).toEqual([]);
    const last = measureModel(t,'生成回复',JSON.stringify(row.text),[])!;
    last.onUsage({ prompt_tokens: 12, completion_tokens: 4 });
    await observed(Promise.resolve(bubble.content), last);
    expect(t.evidence[0].sent).toEqual([2]);
    expect(tokenTotal(t.calls,'input')).toMatch(/^约 /);
    expect(tokenTotal(t.calls.slice(1),'output')).toBe('4');
    expect(sharedQuote(row.text,bubble.content)).toBe('山茶花开');
    expect(sharedQuote(row.text,'花开了')).toBeUndefined();
    expect(sharedQuote(row.text,'山茶，花开了')).toBeUndefined();
  });
  it('deduplicates bubbles, isolates chats, and drops old and in-flight drafts when disabled', () => {
    enable();
    const t = beginReplyTrace(chat,'role')!;
    const draft = {...bubble};
    finishReplyTrace(t,draft);
    const other = {...bubble,id:'two'};
    bindReplyTrace(draft,bubble);
    bindReplyTrace(draft,other);
    expect(recentReplyTraces([bubble,other])).toHaveLength(1);
    expect(replyTrace({...bubble,chatId:'other'})).toBeUndefined();
    expect(replyTrace({...bubble,senderId:'other'})).toBeUndefined();
    expect(replyTrace({...bubble,isDeleted:true})).toBeUndefined();
    expect(replyTrace({...bubble,metadata:{withdrawal:{withdrawn:true}}})).toBeUndefined();
    expect(JSON.stringify(draft)).toEqual(JSON.stringify(bubble));
    useSettingsStore.setState({developerMode:false});
    enable();
    finishReplyTrace(t,draft);
    bindReplyTrace(draft,other);
    expect(recentReplyTraces([bubble,other])).toEqual([]);
  });
  it('clears committed records and rejects late results across workspaces', () => {
    enable();
    const trace = beginReplyTrace(chat,'role')!;
    finishReplyTrace(trace,bubble);
    bindReplyTrace(bubble,bubble);
    expect(replyTrace(bubble)).toBe(trace);
    adoptWorkspaceSession();
    expect(replyTrace(bubble)).toBeUndefined();
    finishReplyTrace(trace,bubble);
    bindReplyTrace(bubble,bubble);
    expect(replyTrace(bubble)).toBeUndefined();
  });

  it('bounds storage and preserves failures without inventing output usage', async () => {
    enable();
    const messages = Array.from({length:81},(_,i)=>({...bubble,id:String(i)}));
    for (const m of messages) {
      finishReplyTrace(beginReplyTrace(chat,'role'),m);
      bindReplyTrace(m,m);
    }
    expect(replyTrace(messages[0])).toBeUndefined();
    expect(recentReplyTraces(messages)).toHaveLength(20);
    const t = replyTrace(messages[1])!;
    await expect(observed(Promise.reject(Error('offline')), measureModel(t,'事实记录','',[]))).rejects.toThrow('offline');
    expect(t.calls[0].failed).toBe(true);
    expect(tokenTotal(t.calls,'output')).toBe('—');
  });
});

it('prefers an old detail over words already present in the request or recent transcript', () => {
  enable();
  const t = beginReplyTrace(chat,'role')!;
  const text = '蓝色雨伞，夹着银杏叶书签，书名是山海经。';
  traceWitness(t)!({chatId:chat.id,speaker:'user',timestamp:2,text},text);
  const meter = measureModel(t,'生成回复',JSON.stringify(text),[{content:'上次看见蓝色雨伞'},{content:'又见银杏叶书签'}])!;
  meter.finish(text);
  expect(sharedQuote(text,'蓝色雨伞，银杏叶书签',t.recentQuotes)).toBeUndefined();
  expect(sharedQuote(text,text,t.recentQuotes)).toBe('夹着银杏');
});
