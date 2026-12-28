import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import type { Message } from '../../types/message';
import { createTestChat } from '../../test/fixtures';
import { useSettingsStore } from '../../stores/useSettingsStore';
import { useChatStore } from '../../stores/useChatStore';
import { useMessageStore } from '../../stores/useMessageStore';
import { beginReplyTrace, bindReplyTrace, finishReplyTrace, measureModel, traceWitness } from '../../services/replyDiagnostics';
import { RecentReplies, ReplyDetails } from './ReplyDiagnostics';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'zh-CN' } }) }));

const settings = useSettingsStore.getState();
const chatState = useChatStore.getState();
const messageState = useMessageStore.getState();
afterEach(() => {
  useSettingsStore.setState(settings);
  useChatStore.setState(chatState);
  useMessageStore.setState(messageState);
});

it('shows verified evidence per bubble and deduplicated cost without leaking identifiers or revoked text', () => {
  const chat = createTestChat({id:'internal-room',type:'direct',memberIds:['actor']});
  useSettingsStore.setState({developerMode:true,developerUI:{...settings.developerUI,showMemoryDebug:true}});
  useChatStore.setState({chats:[chat]});
  const source: Message = { id:'private-source',chatId:chat.id,type:'user',senderId:'user',senderName:'用户',emotion:0,
    isDeleted:false,timestamp:100,content:'那天在山下捡到一把蓝色雨伞',metadata:{memoryAudience:['user','actor']} };
  useMessageStore.setState({messages:[source]});
  const message: Message = {...source,id:'private-answer',type:'ai',senderId:'actor',timestamp:200,content:'蓝色雨伞还在吗'};
  const second = {...message,id:'private-other',content:'记不太清了'};
  const t = beginReplyTrace(chat,'actor')!;
  traceWitness(t)!({chatId:chat.id,timestamp:100,speaker:'user',text:source.content},source.content);
  const meter = measureModel(t,'生成回复',JSON.stringify(source.content),[])!;
  meter.onUsage({prompt_tokens:100,completion_tokens:17});
  meter.finish(message.content,35);
  finishReplyTrace(t,message);
  bindReplyTrace(message,message);
  bindReplyTrace(message,second);
  const render = (m: Message) => renderToStaticMarkup(<ReplyDetails message={m} members={[]} />);
  const html = render(message);
  expect(html).toContain(source.content);
  expect(html).toContain('此气泡也出现了「蓝色雨伞」');
  expect(html).not.toMatch(/private-source|private-answer|internal-room/);
  expect(render(second)).not.toContain('此气泡也出现了');
  const summary = renderToStaticMarkup(<RecentReplies messages={[message,second]} />);
  expect(summary).toContain('最近 1 轮调试');
  expect(summary).toContain('输入 100 / 输出 17');
  useMessageStore.setState({messages:[{...source,isDeleted:true}]});
  expect(render(message)).not.toContain(source.content);
  useSettingsStore.setState({developerMode:false});
  expect(render(message)).toContain('暂无本轮调试记录');
});
