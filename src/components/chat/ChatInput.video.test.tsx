import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { getPreferredAIProfile, isVerifiedVideoProfile, type AIModelProfile } from '../../types/settings';
import ChatInput from './ChatInput';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';

const i18n = createInstance();
await i18n.init({ lng: 'zh', resources: {} });

function render(imageInput: boolean, canAttachVideo = false) {
  return renderToStaticMarkup(<I18nextProvider i18n={i18n}>
    <ChatInput mode="memberSpeak" onSend={vi.fn()} inputCapabilities={{ imageInput }}
      composerState={{ phase: 'idle', canAttachVideo }} />
  </I18nextProvider>);
}

describe('chat video picker', () => {
  it('keeps the image-only picker without video support', () => {
    expect(render(true)).toContain('aria-label="添加图片"');
    expect(render(true, false)).not.toContain('video/mp4');
  });

  it.each([false, undefined, true])('includes video only after a successful test (%s)', videoInputVerified => {
    const profile: AIModelProfile = {
      id: 'video', name: 'Video', type: 'videoUnderstanding', provider: 'official-2',
      apiKey: '', baseUrl: '/api/ai', model: 'vision', isDefault: true, videoInputVerified,
    };
    const enabled = isVerifiedVideoProfile(getPreferredAIProfile([profile], 'videoUnderstanding'));
    const html = render(true, enabled);
    if (!videoInputVerified) {
      expect(html).toContain('aria-label="添加图片"');
      expect(html).not.toContain('video/');
      return;
    }
    expect(html).toContain('aria-label="添加图片或视频"');
    expect(html).toMatch(/accept="image\/[^"]*video\/mp4,video\/webm"/);
    expect(render(false, enabled)).toContain('accept="video/mp4,video/webm"');
  });
});
