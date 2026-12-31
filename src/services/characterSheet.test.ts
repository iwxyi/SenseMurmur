import { expect, it } from 'vitest';
import { DEFAULT_IMAGE_AI_PROFILE } from '../types/settings';
import { prepareCharacterShot } from './characterSheet';

const character = { name: '小溪' };
const sheet = { id: 'later', url: '/later.webp', createdAt: 2 };
const identity = { description: '黑发', activeSheetId: 'later', sheets: [{ ...sheet, id: 'first', url: '/first.webp' }, sheet] };

it('creates one sheet only when needed and separates shot instructions from appearance', () => {
  const first = prepareCharacterShot(character, { description: '黑发' }, DEFAULT_IMAGE_AI_PROFILE, 'zh', { create: true });
  expect(first.queue.sheet?.prompt).toContain('黑发');
  expect(first.queue.sheet?.prompt).toContain('三视图');
  expect(first.directorInput.visualIdentity.description).toBe('');
  const retry = prepareCharacterShot(character, identity, DEFAULT_IMAGE_AI_PROFILE, 'zh', { create: true });
  expect(retry.queue.sheet).toBeUndefined();
  expect(retry.queue.referenceImage?.url).toBe(sheet.url);
});

it('allows the sheet to feature nonhuman structures without a fixed expression grid', () => {
  const description = 'A brass survey drone with a folding rangefinder and three uneven landing feet.';
  const { queue } = prepareCharacterShot({ name: 'Scout' }, { description }, DEFAULT_IMAGE_AI_PROFILE, 'en', { create: true });
  expect(queue.sheet?.prompt).toContain(description);
  expect(queue.sheet?.prompt).toContain('distinctive nonhuman structures');
  expect(queue.sheet?.prompt).not.toContain('six distinct expressions');
});

it('uses the active stage to design a new sheet without queuing another portrait', () => {
  const next = prepareCharacterShot(character, identity, DEFAULT_IMAGE_AI_PROFILE, 'zh', { stage: '三年后，左眉留疤' });
  expect(next.queue.sheet).toMatchObject({ only: true, previous: { url: sheet.url } });
  expect(next.queue.sheet?.prompt).toContain('左眉留疤');
  expect(next.queue.sheet?.prompt).toContain('画面媒介');
  expect(next.queue.sheet?.prompt).not.toContain('黑发');
  expect(identity.activeSheetId).toBe('later');
});

it('keeps the text fallback for models without reference support', () => {
  const shot = prepareCharacterShot(character, identity, { ...DEFAULT_IMAGE_AI_PROFILE, imageCapabilities: { referenceImage: false } }, 'zh');
  expect(shot.directorInput.visualIdentity.description).toBe('黑发');
  expect(shot.queue.referenceImage).toBeUndefined();
});

it('passes the first result through the queue and Gemini adapter as the sole portrait reference', async () => {
  const { vi } = await import('vitest');
  const { avatarGenerationQueue } = await import('./avatarGenerationQueue');
  const { buildFallbackCharacterVisualGenerationPlan } = await import('./characterGenerator');
  const profile = { ...DEFAULT_IMAGE_AI_PROFILE, provider: 'google', model: 'gemini-2.5-flash-image', baseUrl: 'https://example.test/v1beta' };
  const shot = prepareCharacterShot(character, { description: '黑发，圆眼镜' }, profile, 'zh', { create: true });
  const plan = buildFallbackCharacterVisualGenerationPlan(shot.directorInput, 'zh');
  const data = ['AQID', 'BAUG'];
  const request = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({
    candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: data.shift() } }] } }],
  }));
  try {
    const task = avatarGenerationQueue.enqueue(profile, plan.prompt, {
      ...shot.queue, targetKey: 'character-form:visual-draft:sheet-integration', portrait: true,
    });
    const result = await avatarGenerationQueue.waitForTask(task);
    const bodies = request.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).contents[0].parts);
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toEqual([{ text: expect.stringContaining('黑发，圆眼镜') }]);
    expect(bodies[1]).toEqual([{ text: expect.stringMatching(/eyewear.*single scene/) }, { inlineData: { mimeType: 'image/png', data: 'AQID' } }]);
    expect(result.generatedSheet?.url).toBe('data:image/png;base64,AQID');
    expect(result.imageDataUrl).toBe('data:image/png;base64,BAUG');
  } finally { request.mockRestore(); }
}, 30000);
