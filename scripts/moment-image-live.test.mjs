import { it, expect } from 'vitest';
import { generateImageWithAdapter } from '../src/services/aiGenerationAdapter';
import { buildMomentImagePrompt } from '../src/services/momentImagePrompt';
import { DEFAULT_IMAGE_AI_PROFILE } from '../src/types/settings';

it.skipIf(process.env.MOMENT_IMAGE_LIVE !== '1')('renders a synthetic public moment without publishing', async () => {
  if (!process.env.GEMINI_API_KEY) throw Error('Set GEMINI_API_KEY');
  const profile = { ...DEFAULT_IMAGE_AI_PROFILE, provider: 'google', apiKey: process.env.GEMINI_API_KEY,
    model: process.env.MOMENT_IMAGE_MODEL || 'gemini-2.5-flash-image', baseUrl: 'https://generativelanguage.googleapis.com/v1beta' };
  const images = await generateImageWithAdapter({ profile, count: 1, intent: 'chat-image',
    prompt: buildMomentImagePrompt('小茶', '今天第一次用落叶拓印，白纸上只印出了半片叶脉。'),
    aiUsage: { type: 'moment_generation', scope: 'moment', label: '隔离配图验证' }, signal: AbortSignal.timeout(90000) });
  expect(images.length).toBe(1);
  expect(images[0].dataUrl?.startsWith('data:image/')).toBe(true);
  expect(images[0].dataUrl.length).toBeGreaterThan(1000);
}, 100000);
