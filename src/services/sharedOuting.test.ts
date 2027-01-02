import { expect, it } from 'vitest';
import { createTestChat } from '../test/fixtures';
import type { Message } from '../types/message';
import type { SocialEventHintEnvelope } from '../types/runtimeEvent';
import { invitationReplyCue, meetingAccount, circleOpening, outingWindow, outingReport, sharedCue, sharedDiary, sharedMeetings } from './sharedOuting';
import { splitGeneratedRoundMessage } from './generatedMessageSegmenter';
import { buildBranchStateWithHead } from './messageBranching';
import { canInspirePost } from './memoryDisclosure';
import { captureFactEvidence, currentActivityMessages } from './factualMemory';
import { useMessageStore } from '../stores/useMessageStore';
import { useAuthStore } from '../stores/useAuthStore';
import { useFactArchiveStore } from '../stores/useFactArchiveStore';
import { useChatStore } from '../stores/useChatStore';

const day = 86400000;
const start = new Date(2026,0,1,12).getTime();
const room = createTestChat({ id: 'circle', memberIds: ['a','b','c'] });
function line(senderId: string, content: string, time: number, key = 'lake', state?: 'invite'|'going'|'declined'|'withdrawn') {
  const m: Message = { id: senderId+time, timestamp:start+time, senderId, senderName:senderId === 'a' ? '小甲' : senderId === 'b' ? '小乙' : '小丙',
    content, chatId:room.id, type:'ai', isDeleted:false, emotion:0, metadata:{ memoryAudience: ['user',...room.memberIds] } };
  const hint: SocialEventHintEnvelope = { eventKind:'social_outing', title:'湖畔写生', evidenceText:content, dedupeKey:key,
    participantStates: state === 'invite' ? { a:'going', b:'invited', c:'invited' } : state ? { [senderId]:state } : {} };
  m.metadata!.outingReport = outingReport(room,{ ...m, ...(state ? { socialEventHints:[hint] } : { outingAttendance:{key,evidenceText:content} }) });
  return m;
}
function visit(d=0, key='lake') {
  return [line('a','明天去湖畔写生吗？',d,key,'invite'),line('b','我去。',d+1,key,'going'),
    line('c','明天不去了。',d+2,key,'declined'),line('a','我画了半座石桥。',d+day,key),line('b','我画了一只白鹭。',d+day+1,key)];
}
const now = start + 135*day;

it('recalls a witnessed reply only for the two parties and keeps withdrawal distinct from attendance', () => {
  const chat = { ...room, isActive: true };
  const invite = line('a', '一起做笔筒？', 1, 'pencil', 'invite');
  const answer = line('b', '材料你定，我随时能开工。', 2, 'pencil', 'going');
  const decline = line('b', '我这次先退出了。', 3, 'pencil', 'withdrawn');
  const cue = (rows: Message[], actor = 'a') => invitationReplyCue(chat, actor, rows, start + 10);
  expect(cue([answer, invite])).toContain('"小乙"回应"材料你定，我随时能开工。"');
  expect(cue([invite, answer], 'b')).toContain('"小甲"说"一起做笔筒？"');
  expect(cue([invite, answer], 'c')).toBe('');
  expect(cue([invite, answer, decline])).toContain(decline.content);
  expect(cue([invite, answer, decline])).not.toContain(answer.content);
  expect(cue([invite, { ...answer, content: '我再想想。' }])).toBe('');
  expect(cue([invite, { ...answer, metadata: { ...answer.metadata, memoryAudience: ['a', 'b'] } }])).toBe('');
  expect(cue([invite, line('b', '好。', 2, 'unrelated', 'going')])).toBe('');
  expect(cue([invite, line('b', '好。', 0, 'pencil', 'going')])).toBe('');
  expect(cue([invite, line('b', '我到了。', 3, 'pencil')])).toBe('');
  expect(sharedMeetings(chat, 'a', [invite, answer], start + 10)).toEqual([]);
  expect(invitationReplyCue({ ...chat, memberIds: ['a','b','c','user'] }, 'a', [invite, answer], start + 10)).toBe('');
});

it('requires separate dated reports and never promotes an invitation, elapsed time or a refusal to attendance', () => {
  const rows = visit();
  const read = (list: Message[]) => sharedMeetings(room,'a',list,now);
  expect(read(rows.slice(0,4))).toEqual([]);
  expect(read(rows.slice(1))).toEqual([]);
  expect(read([...rows.slice(0,4),line('c','我也到了。',day+3)])).toEqual([]);
  expect(read([...rows.slice(0,4),line('b','我到了。',day+3,'other')])).toEqual([]);
  expect(read([...rows.slice(0,4),line('b','我到了。',3*day)])).toEqual([]);
  expect(read([...rows.slice(0,4),line('b','我还没到。',day+3)])).toEqual([]);
  expect(read([...rows.slice(0,4),line('b','我快到了。',day+3)])).toEqual([]);
  expect(read(rows)).toHaveLength(1);
  expect(sharedMeetings(room,'c',rows,now)).toEqual([]);
  expect(sharedMeetings(room,'a',rows,start+182*day)).toEqual([]);
  expect(sharedMeetings({ ...room, type:'direct' },'a',rows,now)).toEqual([]);
  expect(sharedMeetings({ ...room, id:'other' },'a',rows,now)).toEqual([]);
  expect(sharedMeetings({ ...room,memberIds:[...room.memberIds,'d'] },'a',rows,now)).toEqual([]);
  expect(sharedMeetings({ ...room,runtimeEventsV2:[{ id:'cancel',kind:'calendar_item_patch',conversationId:room.id,
    summary:'取消',createdAt:start+10,visibility:'public',payload:{calendarItemId:'lake',status:'cancelled'} }] },'a',rows,now)).toEqual([]);
  rows[4].content = '改天再说。';
  expect(read(rows)).toEqual([]);
});

it('keeps the two perspectives distinct and limits an attendance report to its exact bubble', () => {
  const rows = visit();
  const a = sharedDiary(room,'a',rows,now)[0];
  expect(a.text).toContain('石桥');
  expect(a.text).not.toMatch(/白鹭|小丙/);
  expect(canInspirePost({ ...a, visibility:'public_safe' })).toBe(false);
  expect(sharedDiary(room,'b',rows,now)[0].text).toContain('白鹭');
  const parts = splitGeneratedRoundMessage({ ...rows[4], metadata: {}, content: '到了。', extraMessages:['我画了一只白鹭。'],
    outingAttendance:{ key:'lake', evidenceText:'我画了一只白鹭。' } });
  expect(outingReport(room,parts[0])).toBeUndefined();
  expect(outingReport(room,parts[1])?.state).toBe('attended');
  expect(outingReport(room,{ ...parts[1], metadata:{ visibility:'private' } })).toBeUndefined();
});

it('keeps a short attendance excerpt and its own same-send detail aligned during review', () => {
  const rows = visit();
  const own = rows[3];
  own.content = '到湖边了。我画了半座石桥。';
  own.metadata!.outingReport!.quote = '到湖边了。';
  const q = { ...line('b','上次湖畔写生你画了什么？',130*day), addressedTargetIds:['a'] };
  const read = () => sharedCue(room,'a',q,rows,[],['湖畔','写生'], proof => {
    expect(proof[0]).toMatchObject({ kind: 'action', quote: own.content });
  });
  expect(read()).toContain(own.content);
  own.content = '到湖边了。\n我画了半座石桥。';
  expect(sharedCue(room,'a',q,rows,[],['湖畔','写生'])).toContain('到湖边了。 我画了半座石桥。');
  own.content += '请联系 a@example.org';
  expect(sharedCue(room,'a',q,rows,[],['湖畔','写生'])).not.toContain('石桥');
  own.metadata!.memoryAudience = ['a'];
  expect(read()).toBe('');
});

it('suggests recurring companions only while recent, respects refusals and suppresses repeat cues', () => {
  const q = { ...line('b','周末有空想出去走走。',40*day),addressedTargetIds:['a'] };
  const cue = (rows: Message[], turn=q) => sharedCue(room,'a',turn,rows,[],['周末']);
  expect(cue(visit())).toBe('');
  const rows = [...visit(),...visit(30*day,'second')];
  expect(cue(rows)).toContain('小乙');
  expect(cue(rows)).not.toContain('小丙');
  expect(cue(rows,{ ...q,timestamp:now })).toBe('');
  expect(cue([...rows,line('b','这次没空',38*day,'next','declined')])).toBe('');
  const recall = { ...q, content:'上次湖畔写生你画了什么？',timestamp:now };
  expect(sharedCue(room,'a',recall,rows,[],['湖畔','写生'])).toContain('石桥');
  expect(sharedCue(room,'a',recall,rows,[recall],['湖畔','写生'])).toBe('');
  expect(sharedCue(room,'a',{ ...recall,senderId:'c' },rows,[],['湖畔','写生'])).toBe('');
});

it('recovers local outing evidence outside the loaded window and respects invalidation and branch switches', () => {
  const stores = [useMessageStore,useChatStore,useAuthStore,useFactArchiveStore] as const;
  const saved = [stores[0].getState(),stores[1].getState(),stores[2].getState(),stores[3].getState()] as const;
  const rows = visit();
  try {
    useAuthStore.setState({ authMode:'local' });
    useChatStore.setState({ chats:[room] });
    useMessageStore.setState({ messages:[], messageWindowsByChatId:{} });
    useFactArchiveStore.setState({ chats:{} });
    for (const [i,m] of rows.entries()) {
      m.metadata!.branching = { nodeId:m.id, parentNodeId:rows[i-1]?.id ?? null };
      captureFactEvidence(room,rows.slice(0,i),m);
    }
    const read = (head:string) => {
      const chat = { ...room,messageBranchState:buildBranchStateWithHead(room.messageBranchState,head) };
      return sharedMeetings(chat,'a',currentActivityMessages(chat,'a',now,true),now);
    };
    expect(read(rows[4].id)).toHaveLength(1);
    expect(read(rows[3].id)).toHaveLength(0);
    useMessageStore.setState({ messages:[{...rows[4],isDeleted:true}] });
    expect(read(rows[4].id)).toHaveLength(0);
    useMessageStore.setState({ messages:[] });
    useFactArchiveStore.getState().invalidate([rows[4].id]);
    expect(read(rows[4].id)).toHaveLength(0);
  } finally {
    stores[0].setState(saved[0],true); stores[1].setState(saved[1],true);
    stores[2].setState(saved[2],true); stores[3].setState(saved[3],true);
  }
});

it('varies an earlier response without counting repeated small talk as a meeting', () => {
  const turn = { ...line('b','午饭吃撑了，想睡觉。',40*day), addressedTargetIds:['a'] };
  const prior = { ...turn, id:'previous',timestamp:start+day };
  const reply = line('a','起来走两步吧。',day+1);
  const cue = (rows: Message[]) => sharedCue(room,'a',turn,rows,[],[]);
  expect(cue([prior,reply])).toContain('不重复');
  expect(cue([prior,reply])).not.toContain('参加过');
  expect(cue([{ ...prior, addressedTargetIds:['c'] },reply])).toBe('');
  expect(cue([prior,{ ...reply, addressedTargetIds:['c'] }])).toBe('');
});

it('builds each circle from independent days and never introduces friends of friends as companions', () => {
  const pair = (d: number, peer: string) => {
    const key = peer + d;
    return [line('a','一起去写生吗？',d*day,key,'invite'),
      line('a','我到了。',d*day+1000,key),line(peer,'我也到了。',d*day+2000,key)];
  };
  const rows = [...pair(0,'b'),...pair(3,'b'),...pair(8,'c'),...pair(11,'c')];
  const cue = (actor: string, history=rows) => sharedCue(room, actor,
    { ...line('user','周末想出去走走，找谁呢？',18*day),type:'user' },history,[],['周末']);
  expect(cue('a')).toContain('小乙');
  expect(cue('a')).toContain('小丙');
  expect(cue('b')).toContain('小甲');
  expect(cue('b')).not.toContain('小丙');
  expect(cue('c')).not.toContain('小乙');
  expect(cue('a',[...pair(0,'b'),...pair(0.1,'b')])).toBe('');
});

it('uses a voluntary turn for a first proposal, afterthought, introductions or a low-pressure reunion', () => {
  const active = { ...room,isActive:true,lastMessageAt:start };
  const open = (rows: Message[],d:number,available=['b','c']) => circleOpening(active,'a',rows,start+d*day,new Set(available),'湖畔写生');
  const interest = line('b','我也想试试写生。',day);
  expect(open([interest],3)).toContain('试探');
  expect(open([{...interest,content:'我不喜欢写生。'}],3)).toBe('');
  expect(open(visit(),1.5)).toContain('我画了半座石桥');
  expect(open(visit(),1.5)).not.toContain('白鹭');
  const pairs = [...visit(),...visit(7*day,'again')];
  expect(open(pairs,12)).toContain('新的具体玩法');
  expect(open(pairs,12,[])).toBe('');
  expect(open([...pairs,line('a','周六要不要去？',11*day,'other','invite')],12)).toBe('');
  expect(open([...pairs,{...line('b','别再约我了',11*day),addressedTargetIds:['a']}],12)).toBe('');
  expect(open(pairs,70)).toContain('不直接安排');
  expect(open(pairs,140)).toBe('');
  const others = [22,27].flatMap(d=>[line('a','去写生吗？',d*day,'c'+d,'invite'),
    line('a','我到了。',(d+1)*day,'c'+d),line('c','我也在画。',(d+1)*day+1,'c'+d)]);
  expect(open([...pairs,...others],34)).toContain('问两人');
  expect(open([...pairs,...others],34)).toContain('不推断他们认识');
});

it('offers a voluntary plan only in its agreed window, never deriving attendance from a clock', () => {
  const active = { ...room,isActive:true,lastMessageAt:start };
  const invite = line('a','明天下午一起去湖畔写生吗？',0,'lake','invite');
  const yes = line('b','我也去。',1,'lake','going');
  const after = start+day+2*3600000;
  const cue = (rows:Message[],now=after) => circleOpening(active,'a',rows,now,new Set(['b']));
  expect(outingWindow(invite.content,start)?.from).toBe(start+day+3600000);
  expect(outingWindow('哪天去吧',start)).toBeUndefined();
  expect(outingWindow('这周六下午三点',start)).toBeUndefined();
  expect(cue([invite])).toBe('');
  expect(cue([invite,yes])).toContain('约好的时段');
  expect(cue([invite,yes],start+day)).toBe('');
  expect(cue([invite,yes],start+day+8*3600000)).toBe('');
  expect(cue([invite,yes,line('b','去不了啦。',2,'lake','withdrawn')])).toBe('');
  expect(sharedMeetings(active,'a',[invite,yes],after)).toHaveLength(0);
});

it('reconstructs the same circle from the server projection after changing devices', async () => {
  const { collectOutings } = await import('../../../Pneumata-Server/src/services/memoryHistory');
  const rows = [...visit(),...visit(30*day,'next'),...visit(72*day,'later')];
  const wire = rows.map(m => ({id:m.id,chat_id:m.chatId,sender_id:m.senderId,sender_name:m.senderName,
    content:m.content,type:m.type,is_deleted:false,timestamp:m.timestamp,metadata:JSON.stringify(m.metadata)}));
  for (const actor of room.memberIds) {
    const audience = ['user',...room.memberIds];
    const reports = collectOutings(wire,null,room.id,actor,audience,now);
    const restored = reports.map(r=>({id:r.id,chatId:room.id,type:'ai',isDeleted:false,emotion:0,
      senderId:r.senderId,senderName:r.senderName,timestamp:r.timestamp,content:r.report.quote,
      metadata:{outingReport:r.report,memoryAudience:audience}} as Message));
    expect(sharedDiary(room,actor,restored,now)).toEqual(sharedDiary(room,actor,rows,now));
  }
});

it('keeps relative appointment dates from resurfacing in the calendar and the writeback contract', async () => {
  const { buildWorldEventContextPrompt } = await import('./worldEventPrompt');
  const { buildInlineInteractionContract } = await import('./inlineInteractionHint');
  const { createTestCharacter } = await import('../test/fixtures');
  const members = room.memberIds.map(id => createTestCharacter({id}));
  const chat = createTestChat({...room,runtimeEventsV2:[{id:'outing',kind:'event_candidate',createdAt:Date.now()-26*day,
    conversationId:room.id, visibility:'public',summary:'写生', actorIds:['a'],payload:{
      eventKind:'social_outing',dedupeKey:'old-sketch',participantIds:['a','b'],participantStates:{a:'going',b:'going'},
      title:'旧湖滨写真',timeHint:'明天下午',
    }}]});
  const context = {chat,speaker:members[0],members};
  expect(buildWorldEventContextPrompt({...context,now:chat.runtimeEventsV2![0].createdAt})).toContain('明天下午');
  expect(buildWorldEventContextPrompt({...context,now:Date.now()-25*day})).not.toContain('明天下午');
  expect(buildWorldEventContextPrompt(context)).not.toContain('旧湖滨写真');
  expect(buildInlineInteractionContract({chat,speaker:members[0],characters:members,recentMessages:[]})).not.toContain('old-sketch');
});

it('keeps a common witness record without prescribing which words matter', () => {
  const rows = [...visit(0,'earlier'),...visit(10*day).slice(0,3),
    line('a','我给石桥留白，方便大家题字。',11*day),line('b','我画了白鹭。',11*day+1)];
  const turn: Message = {...line('a','那次湖畔写生，你最在意什么？',12*day),type:'user',senderId:'user'};
  const request = {from:start+10*day,before:turn.timestamp,terms:['湖畔']};
  const read = (actor:string, question=turn) => meetingAccount(room,actor,rows,question,request);
  expect(read('a')).toContain('我给石桥留白，方便大家题字。');
  expect(read('a')).not.toContain('我画了白鹭');
  expect(read('a',{...turn,content:'那次湖畔写生，你怎么看小乙画的东西？'})).toContain('我画了白鹭');
  expect(read('a')).toContain('此前另一天也和"小乙"');
  expect(read('b')).toContain('你本人当时说"我画了白鹭。"');
  expect(read('c')).toBeUndefined();
  expect(meetingAccount(room,'a',rows,turn,{...request,from:start})).toBeUndefined();
  const fact = {...turn,content:'那次湖畔写生，谁画了白鹭？'};
  expect(read('a',fact)).toContain('我画了白鹭');
  expect(read('a',fact)).not.toContain('感想');
});

it('lets later encounters and current trust affect reflection without rewriting original actions', () => {
  const later = visit(50*day,'river');
  later[0].metadata!.outingReport!.title = '河边书摊';
  const rows = [...visit(),...later];
  const read = (d:number, trust:number, content='那次湖畔写生，现在你最在意什么？') => {
    const turn: Message = {...line('a',content,d*day),type:'user',senderId:'user'};
    return meetingAccount(room,'a',rows,turn,{terms:['写生'],from:start,before:turn.timestamp},
      [{characterId:'b',trust,threat:0,warmth:30,competence:0,note:'私密来往'}]);
  };
  expect(read(10,20)).not.toContain('河边书摊');
  expect(read(70,20)).toContain('河边书摊');
  expect(read(70,20)).toContain('后来的来往');
  expect(read(70,-10)).toContain('有保留');
  expect(read(70,20)).not.toContain('私密来往');
  for (const d of [10,70]) expect(read(d,-5,'那次湖畔写生谁画了半座石桥？'))
    .toEqual(read(10,20,'那次湖畔写生谁画了半座石桥？'));
});

it('does not promote a recollection to attendance or a new fact source', () => {
  const rows = visit();
  const m = rows[4];
  m.metadata!.eventRetelling = true;
  expect(sharedMeetings(room,'b',rows,now)).toEqual([]);
  expect(outingReport(room,{...m,outingAttendance:{key:'lake',evidenceText:m.content}})).toBeUndefined();
  const saved = useFactArchiveStore.getState();
  try {
    useFactArchiveStore.setState({chats:{}});
    const evidence = captureFactEvidence(room,rows.slice(0,-1),m);
    expect(evidence.some(row=>row.id===m.id)).toBe(false);
    expect(useFactArchiveStore.getState().chats[room.id].nodes[m.id]).toBeDefined();
  } finally { useFactArchiveStore.setState(saved,true); }
});

it('anchors short date phrases to the invitation even across year boundaries', () => {
  const sent = new Date(2026, 11, 31, 23, 55).getTime();
  expect(outingWindow('明早去河边吗？', sent)).toEqual({
    from: new Date(2027, 0, 1, 6).getTime(), until: new Date(2027, 0, 1, 10).getTime(),
  });
  expect(outingWindow('明晚看展', sent)?.from).toBe(new Date(2027, 0, 1, 18).getTime());
  expect(outingWindow('明早或明晚', sent)).toBeUndefined();
  expect(outingWindow('明早六点前', sent)).toBeUndefined();
  expect(outingWindow('明早，等材料到了再说', sent)).toBeUndefined();
  expect(outingWindow('明早去河边吗？', Number.NaN)).toBeUndefined();
});

it('does not turn conditional or competing dates into an outing', () => {
  const sent = new Date(2026, 11, 29, 23, 59).getTime();
  expect(outingWindow('明早如果不下雨就去观鸟。', sent)).toBeUndefined();
  expect(outingWindow('等明早收到材料再看。', sent)).toBeUndefined();
  expect(outingWindow('明早或者下周六上午见。', sent)).toBeUndefined();
  expect(outingWindow('下周六上午去观鸟。', sent)?.from).toBe(new Date(2027, 0, 9, 8).getTime());
});
