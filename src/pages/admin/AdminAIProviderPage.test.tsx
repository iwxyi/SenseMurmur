import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import AdminAIProviderPage from './AdminAIProviderPage';

it('masks the Ark key and offers separate Doubao speech settings', () => {
  const html = renderToStaticMarkup(<AdminAIProviderPage embeddedCode="volcengine"
    speechKinds={['tts', 'stt']} onSpeechChange={vi.fn()} />);
  expect(html).toContain('火山方舟');
  expect(html).toMatch(/<input[^>]*type="password"/);
  expect(html).toContain('aria-label="复制方舟 API Key"');
  expect(html).toContain('豆包语音');
  expect(html).toContain('语音合成');
  expect(html).toContain('语音识别');
});

it('does not offer speech settings to admins without access to speech integrations', () => {
  const html = renderToStaticMarkup(<AdminAIProviderPage embeddedCode="volcengine" />);
  expect(html).not.toContain('豆包语音');
});
