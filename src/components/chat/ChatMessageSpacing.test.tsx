import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import type { Message } from '../../types/message';
import { MessageContent } from './ChatMessageContent';

function paragraphs(content: string, phase: 'stream' | 'markdown' | 'user') {
  const message: Message = {
    id: 'message', chatId: 'chat', type: phase === 'user' ? 'user' : 'ai',
    senderId: 'sender', senderName: '测试', content, emotion: 0, timestamp: 1, isDeleted: false,
    isStreaming: phase === 'stream', metadata: phase === 'markdown' ? { format: 'markdown' } : undefined,
  };
  const html = renderToStaticMarkup(<MemoryRouter><MessageContent message={message} /></MemoryRouter>);
  return Array.from(html.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/g), match => match[1]);
}

describe('chat message line spacing', () => {
  it.each(['\n\n', '\r\n\r\n', '\n \n', '\n\n\n'])('keeps paragraph boundaries with %j', separator => {
    const text = '第一段' + separator + '第二段' + separator;
    expect(paragraphs(text, 'stream')).toEqual(['第一段', '第二段']);
    expect(paragraphs(text, 'markdown')).toEqual(['第一段', '第二段']);
  });

  it('renders one line break even with pre-wrap and inline formatting', () => {
    expect(paragraphs('一\n二', 'stream')).toEqual(['一\n二']);
    expect(paragraphs('一\n二', 'markdown')).toEqual(['一<br/>二']);
    expect(paragraphs('**一**  \n二', 'markdown')).toEqual(['<strong>一</strong><br/>二']);
  });

  it('preserves blank lines typed by the user', () => {
    expect(paragraphs('一\n\n二', 'user')).toEqual(['一\n\n二']);
  });
});
