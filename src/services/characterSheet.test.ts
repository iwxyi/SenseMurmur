import { expect, it, vi } from 'vitest';
import { buildFallbackCharacterVisualGenerationPlan } from './characterGenerator';
import { DEFAULT_IMAGE_AI_PROFILE } from '../types/settings';
import { describeSheetFailure, prepareCharacterShot, snapshotCharacterReference, sheetFailureMessage } from './characterSheet';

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

it.each(['', '明亮柔和的时尚写实风格，不要眼镜'])('defaults both images to photography for %s', styleHint => {
  const shot = prepareCharacterShot(character, { styleHint }, DEFAULT_IMAGE_AI_PROFILE, 'zh', { create: true });
  const portrait = buildFallbackCharacterVisualGenerationPlan(shot.directorInput, 'zh');
  for (const prompt of [shot.queue.sheet?.prompt, portrait.prompt]) {
    expect(prompt).toContain('真人摄影');
    expect(prompt).toContain('自然皮肤纹理');
    if (styleHint) expect(prompt).toContain(styleHint);
  }
  expect(shot.queue.sheet?.prompt).toContain('同一模特在同一影棚');
  expect(portrait.prompt).not.toContain('同一影棚');
});

it('carries an explicit new medium through the stage and its follow-up portrait', () => {
  const shot = prepareCharacterShot(character, { ...identity, styleHint: '暖色油画' }, DEFAULT_IMAGE_AI_PROFILE, 'zh',
    { stage: '改成水彩风格', generatePortrait: true });
  const portrait = buildFallbackCharacterVisualGenerationPlan(shot.directorInput, 'zh');
  for (const prompt of [shot.queue.sheet?.prompt, portrait.prompt]) {
    expect(prompt).toContain('本次要求优先于长期要求');
    expect(prompt).toContain('改成水彩风格');
    expect(prompt).not.toMatch(/沿用原笔触|确定外貌和画风/);
  }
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

it('queues a portrait from the new stage without carrying over the old appearance override', () => {
  const options = { stage: '三年后，左眉留疤', generatePortrait: true };
  const previous = { ...identity, appearanceState: '左眉缠绷带' };
  const next = prepareCharacterShot(character, previous, DEFAULT_IMAGE_AI_PROFILE, 'zh', options);
  expect(next.queue.sheet).toMatchObject({ only: false, previous: { url: sheet.url } });
  expect(next.queue.appearanceState).toBeUndefined();
  expect(next.directorInput.sheetReference).toBe(true);

  const textOnly = { ...DEFAULT_IMAGE_AI_PROFILE, imageCapabilities: { referenceImage: false } };
  const fallback = prepareCharacterShot(character, previous, textOnly, 'zh', options);
  expect(fallback.queue.appearanceState).toBe(options.stage);
  expect(fallback.queue.referenceImage).toBeUndefined();
});

it('keeps the text fallback for models without reference support', () => {
  const shot = prepareCharacterShot(character, identity, { ...DEFAULT_IMAGE_AI_PROFILE, imageCapabilities: { referenceImage: false } }, 'zh');
  expect(shot.directorInput.visualIdentity.description).toBe('黑发');
  expect(shot.queue.referenceImage).toBeUndefined();
});

it.each([{ create: true }, { stage: '初始设定', generatePortrait: true }])(
  'passes the first result through the queue and Gemini adapter as the sole portrait reference for %o', async options => {
  const { vi } = await import('vitest');
  const { avatarGenerationQueue } = await import('./avatarGenerationQueue');
  const profile = { ...DEFAULT_IMAGE_AI_PROFILE, provider: 'google', model: 'gemini-2.5-flash-image', baseUrl: 'https://example.test/v1beta' };
  const shot = prepareCharacterShot(character, { description: '黑发，圆眼镜' }, profile, 'zh', options);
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
    expect(bodies[1][0].text).toContain('Follow the medium specified in the prompt');
    expect(bodies[0]).toEqual([{ text: expect.stringContaining('黑发，圆眼镜') }]);
    expect(bodies[1]).toEqual([{ text: expect.stringMatching(/eyewear.*single scene/) }, { inlineData: { mimeType: 'image/png', data: 'AQID' } }]);
    expect(result.generatedSheet?.url).toBe('data:image/png;base64,AQID');
    expect(result.imageDataUrl).toBe('data:image/png;base64,BAUG');
  } finally { request.mockRestore(); }
}, 30000);

it('shows a safe provider reason and status without forwarding raw diagnostics', () => {
  const error = Object.assign(new Error('secret-token'), {
    diagnostic: { code: 'AI_IMAGE_UPSTREAM_AUTH_FAILED', status: 502, upstreamStatus: 403,
      upstreamMessage: 'Model access is disabled', upstreamRequestId: 'private-request' },
  });
  const message = sheetFailureMessage(describeSheetFailure('generate', error), true);
  expect(message).toContain('Model access is disabled');
  expect(message).toContain('HTTP 403');
  expect(message).not.toMatch(/secret|private/);
  error.diagnostic.upstreamMessage = 'https://private.test/data?token=secret';
  const redacted = sheetFailureMessage(describeSheetFailure('generate', error), true);
  expect(redacted).toContain('权限校验失败');
  expect(redacted).not.toMatch(/private|secret/);
});

it('distinguishes storage, download and model failures', () => {
  expect(sheetFailureMessage({ step: 'save', code: 'CLOUD_STORAGE_QUOTA_EXCEEDED' }, true)).toContain('云空间已满');
  expect(sheetFailureMessage({ step: 'prepare', code: 'SHEET_DOWNLOAD', status: 403 }, true)).toContain('图片链接下载失败');
  expect(sheetFailureMessage({ step: 'generate', code: 'AI_IMAGE_UPSTREAM_BALANCE_INSUFFICIENT' }, true)).toContain('供应商账户余额不足');
  expect(sheetFailureMessage({ step: 'generate', status: 503 }, true)).toContain('HTTP 503');
});

it('retains the selected cloud reference for a queued stage even after the original is deleted', async () => {
  const url = '/uploads/visual-identity/old.webp';
  const original = { ...sheet, url };
  const source = { sheets: [original] };
  const { queue } = prepareCharacterShot(character, source, DEFAULT_IMAGE_AI_PROFILE, 'zh', { stage: '新阶段' });
  const download = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'image/webp' } }));
  vi.stubGlobal('fetch', download);
  vi.stubGlobal('FileReader', class {
    result = '';
    onload!: () => void;
    async readAsDataURL(blob: Blob) {
      this.result = 'data:' + blob.type + ';base64,' + btoa(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer())));
      this.onload();
    }
  });
  try {
    await snapshotCharacterReference(queue.sheet!.previous!);
    expect(original.url).toBe(url);
    source.sheets.splice(0);
    expect(queue.sheet?.previous).toEqual({ url: 'data:image/webp;base64,AQID', mimeType: 'image/webp' });
    expect(download).toHaveBeenCalledWith(expect.stringContaining(url + '?content=1'), expect.anything());
  } finally {
    vi.unstubAllGlobals();
  }
});
