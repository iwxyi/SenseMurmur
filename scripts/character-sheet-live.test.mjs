import { it, expect, vi, afterEach, onTestFinished } from 'vitest';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { api } from '../src/services/api';
import { generateImageWithAdapter } from '../src/services/aiGenerationAdapter';
import { prepareCharacterShot } from '../src/services/characterSheet';
import { buildFallbackCharacterVisualGenerationPlan } from '../src/services/characterGenerator';
import { DEFAULT_IMAGE_AI_PROFILE } from '../src/types/settings';

afterEach(() => vi.restoreAllMocks());

it.skipIf(process.env.CHARACTER_SHEET_LIVE !== '1')('renders a synthetic sheet, portrait, selfie and later stage without publishing', async () => {
  // Run under Node only. Use the sibling server's configured ACE adapter and synthetic
  // input without logging into an end-user account or persisting chat history.
  const server = resolve(process.env.CHARACTER_SHEET_SERVER || '../Pneumata-Server');
  process.loadEnvFile(join(server, '.env'));
  const load = createRequire(join(server, 'dist/index.js'));
  const db = load('./config/database.js').default;
  onTestFinished(() => db.destroy());
  const { getProviderAdminConfig } = load('./modules/ai/providerConfig.js');
  const { AceDataProviderAdapter } = load('./modules/ai/providers/acedata/AceDataProviderAdapter.js');
  const config = await getProviderAdminConfig('acedata');
  expect(config?.status).toBe('active');
  const model = config.metadata?.aceDefaultModels?.image || DEFAULT_IMAGE_AI_PROFILE.model;
  if (!model.startsWith('nano-banana')) throw Error('This check requires an ACE Nano Banana image model.');
  const profile = { ...DEFAULT_IMAGE_AI_PROFILE, provider: 'official-acedata', model };
  const adapter = new AceDataProviderAdapter();
  vi.spyOn(api, 'fetchWithAuth').mockImplementation(async (_url, init) => {
    const { provider, model: requested, metadata, ...input } = JSON.parse(init.body);
    expect(provider).toBe(profile.provider);
    expect(requested).toBe(model);
    expect(metadata.aiUsage).toBeDefined();
    return Response.json(await adapter.proxyGeminiGenerateContent(input, '', model));
  });
  const character = { id: 'fictional', name: '林溪', visualIdentity: {
    description: '三十岁的女性植物学家，黑色齐下巴短发，圆框眼镜，左眉有一处缺口，森林绿外套，黄铜叶片胸针，随身带一本植物图鉴。自然光写实摄影。',
    defaults: { useReferenceImages: true },
  } };
  const output = process.env.CHARACTER_SHEET_OUTPUT;
  async function render(name, options) {
    const [image] = await generateImageWithAdapter({ profile, count: 1, intent: 'character-reference',
      aspectRatio: '3:4', signal: AbortSignal.timeout(245000), ...options });
    expect(image?.dataUrl?.startsWith('data:image/')).toBe(true);
    const bytes = Buffer.from(image.dataUrl.split(',')[1], 'base64');
    expect(bytes.length).toBeGreaterThan(1000);
    if (output) {
      await mkdir(output, { recursive: true });
      await writeFile(join(output, name + '.' + image.mimeType.split('/')[1]), bytes);
    }
    return image;
  }
  // Recheck preservation against an existing synthetic sheet without regenerating it.
  const fixture = process.env.CHARACTER_SHEET_FIXTURE;
  const first = prepareCharacterShot(character, character.visualIdentity, profile, 'zh', { create: true });
  const sheet = fixture
    ? { mimeType: 'image/jpeg', dataUrl: 'data:image/jpeg;base64,' + (await readFile(fixture)).toString('base64') }
    : await render('sheet', { prompt: first.queue.sheet.prompt });
  const identity = { ...character.visualIdentity, sheets: [{ id: 'first', url: sheet.dataUrl, mimeType: sheet.mimeType }] };
  const portrait = prepareCharacterShot(character, identity, profile, 'zh');
  const plan = buildFallbackCharacterVisualGenerationPlan(portrait.directorInput, 'zh');
  await render('portrait', { prompt: plan.prompt, referenceImages: [portrait.queue.referenceImage] });
  if (!fixture) await render('selfie', { prompt: '温室里举手机自拍，白衬衫，左手轻扶眼镜，单张生活照。', intent: 'chat-image',
    character: { ...character, visualIdentity: { ...identity, appearanceState: '左手腕缠着白色绷带' } },
    allowCharacterReferenceImages: true, useCharacterReferenceImages: true });
  const next = prepareCharacterShot(character, identity, profile, 'zh', { stage: '十五年后，45岁，眼角有细纹，换成浅棕色风衣，保留圆框眼镜和胸针。' });
  await render('later', { prompt: next.queue.sheet.prompt, referenceImages: [next.queue.sheet.previous] });
}, 1000000);
