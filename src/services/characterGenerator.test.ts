import { describe, expect, it, vi } from 'vitest';
import { prepareCharacterShot } from './characterSheet';
import { DEFAULT_IMAGE_AI_PROFILE } from '../types/settings';
import { generateResponse } from './aiClient';
import { generateCharacterVoiceProfileDraft, buildFallbackCharacterVisualGenerationPlan, generateCharacterVisualGenerationPlan, generateCharacterVisualIdentityDraft, generateCharacterFromDescription, generateCharacterBasicProfileDraft, generateCharacterProfileDraft, parseGeneratedProfile, parseGeneratedProfileMap } from './characterGenerator';
import { getVisualRequirements, DEFAULT_CHARACTER_BEHAVIOR, DEFAULT_PERSONALITY, visualImageDescription } from '../types/character';

vi.mock('./aiClient', () => ({ generateResponse: vi.fn() }));

describe('characterGenerator', () => {
  it('generates a named draft from an idea in one request without assigning voices', async () => {
    const request = vi.mocked(generateResponse);
    request.mockReset();
    request.mockResolvedValueOnce(JSON.stringify({
      name: ' 林晚 ', background: '夜班书店店主', speakingStyle: '轻声说短句', coreProfile: { coreFear: '离别' },
    }));
    const draft = await generateCharacterFromDescription({ provider: 'openai', apiKey: '', baseUrl: '', model: 'test' }, ' 深夜开书店的女生 ', 'zh');
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][2]).toEqual([{ role: 'user', content: '深夜开书店的女生' }]);
    expect(request.mock.calls[0][1]).toContain('no fixed headings');
    expect(request.mock.calls[0][1]).not.toMatch(/"negativePrompt"|"seed"/);
    expect(request.mock.calls[0][1]).not.toContain('Include a distinctive visual scene');
    expect(draft.name).toBe('林晚');
    expect(draft.profile.coreProfile.coreFear).toBe('离别');
    expect(draft.profile.voiceConfig).toBeUndefined();
  });

  it('passes a free-form design from a short idea to the sheet without copying the layout into the portrait', async () => {
    const request = vi.mocked(generateResponse).mockReset();
    const description = '眼尾微扬，乌黑卷发高高束起，发间系一枚窄缎带。\n短外套以黑丝绒包边，袖口的珍珠扣与奶咖色小包的搭扣相呼应。';
    request.mockResolvedValueOnce(JSON.stringify({
      name: '林晚', background: '珠宝世家长女', speakingStyle: '说话轻快', visualIdentity: { description, styleHint: '暖光胶片摄影' },
    }));
    const { name, profile } = await generateCharacterFromDescription({ provider: 'openai', apiKey: '', baseUrl: '', model: 'test' }, '千金风大小姐', 'zh');
    expect(request.mock.calls[0][2][0].content).toBe('千金风大小姐');
    expect(request.mock.calls[0][1]).toContain('one-phrase idea');
    const shot = prepareCharacterShot({ name }, profile.visualIdentity, DEFAULT_IMAGE_AI_PROFILE, 'zh', { create: true });
    expect(shot.queue.sheet?.prompt).toContain(description);
    expect(shot.queue.sheet?.prompt).toContain('暖光胶片摄影');
    expect(shot.queue.sheet?.prompt).toContain('按重要性分配特写');
    expect(shot.directorInput.visualIdentity).toMatchObject({ description: '', styleHint: '暖光胶片摄影' });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('uses appearance to generate the full voice profile without a voice provider', async () => {
    const request = vi.mocked(generateResponse).mockReset();
    const voiceProfile = { gender: 'female', age: 'senior', energy: 'low', language: 'zh-CN', traits: ['微哑', '柔和'] };
    request.mockResolvedValueOnce(JSON.stringify({ voiceProfile }));
    const draft = await generateCharacterVoiceProfileDraft(
      { provider: 'openai', apiKey: '', baseUrl: '', model: 'test' }, { name: '林姨', appearance: '七十岁，银发' }, 'zh',
    );
    expect(request.mock.calls[0][2][0].content).toContain('七十岁，银发');
    expect(draft).toMatchObject(voiceProfile);
  });

  it('infers matching criteria from appearance and user traits without rewriting the traits', async () => {
    const request = vi.mocked(generateResponse).mockReset();
    const traits = ['柔和', '略带沙哑'];
    request.mockResolvedValueOnce(JSON.stringify({ gender: 'female', age: 'senior', energy: 'low', traits: ['轻柔'] }));
    const draft = await generateCharacterVoiceProfileDraft(
      { provider: 'openai', apiKey: '', baseUrl: '', model: 'test' }, { name: '林姨', appearance: '七十岁，银发', traits }, 'zh',
    );
    const prompt = request.mock.calls[0][2][0].content;
    expect(prompt).toContain('七十岁，银发');
    expect(prompt).toContain('柔和、略带沙哑');
    expect(draft).toMatchObject({ age: 'senior', energy: 'low', traits });
  });

  it('keeps each generated voice profile in a batch and defaults missing language to the requested locale', () => {
    const first = { age: 'young', gender: 'male', energy: 'high', traits: ['clear'] };
    const second = { age: 'adult', gender: 'female', energy: 'low', traits: ['soft'], language: 'fr-FR' };
    const results = parseGeneratedProfileMap(JSON.stringify([
      { name: 'A', voiceProfile: first }, { name: 'B', voiceProfile: second },
    ]), ['B', 'A'], 'en');
    expect(results[0].profile.voiceProfile).toMatchObject(second);
    expect(results[1].profile.voiceProfile).toMatchObject({ ...first, language: 'en-US' });
  });

  it('uses one natural-language request for older and newly generated profiles', () => {
    expect(getVisualRequirements({ styleHint: '水彩', negativePrompt: '水印' }, 'zh')).toBe('水彩\n避免：水印');
    expect(getVisualRequirements({ negativePrompt: '不要红色' }, 'zh')).toBe('不要红色');
    const visualIdentity = { description: '短发', styleHint: '水彩', negativePrompt: '水印', seed: 7 };
    expect(parseGeneratedProfile(JSON.stringify({ visualIdentity })).visualIdentity).toEqual({
      description: '短发', styleHint: '水彩\n避免：水印',
    });
    const batch = parseGeneratedProfileMap(JSON.stringify([{ name: '林晚', visualIdentity }]), ['林晚']);
    expect(batch[0].profile.visualIdentity).toEqual({ description: '短发', styleHint: '水彩\n避免：水印' });
  });

  it('uses the existing appearance without sending image assets or resetting the seed', async () => {
    const request = vi.mocked(generateResponse).mockReset();
    const visualIdentity = { description: '左眉尾有缺口', seed: 42, referenceImages: ['private-asset'] };
    request.mockResolvedValueOnce(JSON.stringify({ description: '左眉尾有缺口，眉峰与外眼角齐平。' }));
    const draft = await generateCharacterVisualIdentityDraft(
      { provider: 'openai', apiKey: '', baseUrl: '', model: 'test' }, { name: '林晚', visualIdentity }, 'zh',
    );
    expect(request.mock.calls[0][1]).toContain('no fixed headings');
    expect(request.mock.calls[0][1]).not.toMatch(/"negativePrompt"|"seed"/);
    expect(request.mock.calls[0][2][0].content).toContain(visualIdentity.description);
    expect(JSON.stringify(request.mock.calls[0])).not.toContain('private-asset');
    expect(draft.seed).toBe(42);
    expect(draft.description).toContain('外眼角');
  });

  it('sends the default framing to both models without duplicating the identity', async () => {
    const request = vi.mocked(generateResponse).mockReset();
    const description = 'A narrow face, dark curls behind the ears and a copper stud on the left.';
    const prompt = 'The record shop owner listens with a slight smile, the high window catching her dark curls against a soft blur of shelving.';
    request.mockResolvedValueOnce(JSON.stringify({ prompt, negativePrompt: 'sunglasses', caption: 'Afternoon at the Record Shop' }));
    const plan = await generateCharacterVisualGenerationPlan(
      { provider: 'openai', apiKey: '', baseUrl: '', model: 'test' },
      { name: 'Lin', visualIdentity: { description, negativePrompt: 'hat' } }, 'en',
    );
    expect(request.mock.calls[0][2][0].content).toContain(description);
    expect(request.mock.calls[0][2][0].content).toContain('Avoid: hat');
    expect(request.mock.calls[0][2][0].content).toContain('Choose a moment');
    expect(request.mock.calls[0][1]).toContain('gaze near the lens');
    expect(plan.prompt).toContain('clear eyes and lips');
    expect(plan.prompt).toContain('above the hair');
    expect(plan.prompt.endsWith(prompt)).toBe(true);
    expect(plan.prompt).not.toContain(description);
    expect(plan.portrait).toBe(true);
    expect(plan.caption).toBe('Afternoon at the Record Shop');
    expect(plan.prompt).not.toContain(plan.caption);
    expect(plan.negativePrompt).toContain('hat');
    expect(plan.negativePrompt).toContain('sunglasses');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('uses expression habits and personality to direct one portrait without disclosing the scores or original files in the image request', async () => {
    const request = vi.mocked(generateResponse).mockReset();
    const prompt = '剪到下颌的栗色微卷短发别在耳后，窗边的柔光落在侧脸。鼻梁上几颗雀斑清晰可见。她习惯先抬起左眉，嘴角才慢慢弯起来。镜头与她的视线齐平，雾蓝色针织领口露出一小段，身后的胶片架虚化成浅色块。';
    request.mockResolvedValueOnce(JSON.stringify({ prompt, caption: '窗边的浅笑' }));
    const plan = await generateCharacterVisualGenerationPlan(
      { provider: 'openai', apiKey: '', baseUrl: '', model: 'test' },
      { name: '姜禾', direction: '  ', personality: { extroversion: 21, humor: 83 },
        coreProfile: { expressionHabits: ['先挑左眉'] },
        visualIdentity: { description: '短卷发', referenceImages: ['private-asset'] } }, 'zh',
    );
    const [, system, messages] = request.mock.calls[0];
    expect(system).toContain('发顶到下巴约占画面高度的四成');
    expect(system).not.toContain('手与物件接触');
    expect(messages[0].content).toContain('先挑左眉');
    expect(messages[0].content).toContain('外向 21');
    expect(JSON.stringify(messages)).not.toContain('private-asset');
    expect(plan.prompt).toContain('竖幅单人半身肖像');
    expect(plan.prompt).toContain('双眼大致水平');
    expect(plan.prompt).toContain(prompt);
    expect(plan.prompt).not.toContain('外向 21');
    expect(system).toContain('caption');
    expect(plan.portrait).toBe(true);
    expect(plan.caption).toBe('窗边的浅笑');
    expect(plan.prompt).not.toContain(plan.caption);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('keeps the requested art style in the fallback and only reframes variations on request', () => {
    const input = { name: '林晚', visualIdentity: { styleHint: '水彩', description: '左眉尾有缺口' } };
    const portrait = buildFallbackCharacterVisualGenerationPlan(input, 'zh');
    expect(portrait.prompt).toContain('眼睛和唇线清楚');
    expect(portrait.prompt).toContain('水彩');
    expect(portrait.portrait).toBe(true);
    expect(portrait.caption).toBe('林晚的肖像');
    const variation = buildFallbackCharacterVisualGenerationPlan({
      ...input, direction: '以主图为准，头肩入镜', variation: true, callPortrait: true,
    }, 'zh');
    expect(variation.prompt).toContain('主图');
    expect(variation.portrait).toBe(true);
    expect(variation.prompt).toContain('双肩外沿与两侧上臂');
    const wide = buildFallbackCharacterVisualGenerationPlan({ ...input, direction: '舞台全身远景' }, 'zh');
    expect(wide.prompt).not.toContain('半身肖像');
    expect(wide.prompt).toContain('舞台全身远景');
    expect(wide.portrait).toBe(false);
  });

  it('keeps the appearance and style while changing only the requested shot', () => {
    const plan = buildFallbackCharacterVisualGenerationPlan({
      name: '林晚', direction: '转头 45°', variation: true,
      visualIdentity: { description: '左眉尾有缺口', styleHint: '水彩', negativePrompt: '眼镜' },
    }, 'zh');
    expect(plan.prompt).toContain('主图');
    expect(plan.prompt).toContain('左眉尾有缺口');
    expect(plan.prompt).toContain('水彩');
    expect(plan.prompt).toContain('转头 45°');
    expect(plan.portrait).toBe(false);
    expect(plan.negativePrompt).toContain('眼镜');
    expect(plan.prompt).toContain('避免：眼镜');
  });

  it.each([
    [false, '在店门口避雨', '在店门口避雨', undefined],
    [true, '抬眼微笑', '抬眼微笑', '通话近景'],
    [true, '  ', '自行设计一个不同于主图', '/uploads/portrait.png'],
  ] as const)('directs a temporary shot (variation=%s, request=%s)', async (variation, direction, expected, caption) => {
    const request = vi.mocked(generateResponse).mockReset();
    const visualIdentity = { description: '栗色短发，方下巴，左眉尾有缺口。' };
    const prompt = '栗色短发的店主左眉尾有一道缺口，方下巴微微抬起。店门外下着细雨，玻璃上的水珠映出街灯的暖色。她把唱片抱在胸前，抬眼微笑，指尖扣着封套磨白的边角。半身侧面构图，焦点落在眼睛上。';
    request.mockResolvedValueOnce(JSON.stringify({ prompt, caption }));
    const plan = await generateCharacterVisualGenerationPlan(
      { provider: 'openai', apiKey: '', baseUrl: '', model: 'test' }, { name: '林晚', visualIdentity, variation, direction }, 'zh',
    );
    const [, system, messages] = request.mock.calls[0];
    expect(system).toContain('300–500');
    expect(messages[0].content).toContain(expected);
    expect(messages[0].content.includes('图片模型将收到主图')).toBe(variation);
    expect(visualIdentity.description).toBe('栗色短发，方下巴，左眉尾有缺口。');
    expect(plan.prompt).toBe(prompt);
    expect(plan.portrait).toBe(false);
    expect(plan.caption).toBe('林晚的肖像');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('keeps the old camera hint out of gallery titles without changing stored or custom captions', () => {
    const image = { id: 'one', assetId: 'one', url: '/uploads/one.webp', createdAt: 1, source: 'generated' as const, label: '通话近景' };
    expect(visualImageDescription(image, '林晚')).toBe('林晚的肖像');
    expect(visualImageDescription(image)).toBe('通话近景');
    expect(visualImageDescription({ ...image, label: '雨后街角' }, '林晚')).toBe('雨后街角');
    expect(visualImageDescription({ ...image, label: 'Call portrait' }, 'Lin')).toBe('Portrait of Lin');
    expect(visualImageDescription({ ...image, label: '' }, '林晚')).toBeUndefined();
  });

  it('rejects a missing name instead of treating the whole description as the name', async () => {
    vi.mocked(generateResponse).mockResolvedValueOnce(JSON.stringify({ background: 'a baker', speakingStyle: 'direct' }));
    await expect(generateCharacterFromDescription({ provider: 'openai', apiKey: '', baseUrl: '', model: 'test' }, 'a friendly baker', 'en')).rejects.toThrow('Incomplete character draft');
  });

  it('retries missing behavior rather than silently accepting default social and discussion scores', async () => {
    const request = vi.mocked(generateResponse);
    request.mockReset();
    request.mockResolvedValueOnce(JSON.stringify({ personality: { ...DEFAULT_PERSONALITY, humor: 88 } }));
    request.mockResolvedValueOnce(JSON.stringify({ personality: { ...DEFAULT_PERSONALITY, humor: 88 }, behavior: { ...DEFAULT_CHARACTER_BEHAVIOR, humorIntensity: 90 } }));
    const profile = await generateCharacterProfileDraft({ provider: 'openai', apiKey: '', baseUrl: '', model: 'test' }, '曾小贤', 'zh', '爱情公寓', 'personality');
    expect(profile.behavior.humorIntensity).toBe(90);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('reports incomplete core profiles instead of saving normalized empty defaults', async () => {
    const request = vi.mocked(generateResponse);
    request.mockReset();
    request.mockResolvedValue(JSON.stringify({ coreProfile: { coreDesire: '被认可' } }));
    await expect(generateCharacterProfileDraft({ provider: 'openai', apiKey: '', baseUrl: '', model: 'test' }, '曾小贤', 'zh', null, 'profile')).rejects.toThrow('核心画像');
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('retries duplicated identity summaries and returns distinct basic fields', async () => {
    const request = vi.mocked(generateResponse);
    request.mockReset();
    request.mockResolvedValueOnce(JSON.stringify({ background: '电台主持人', speakingStyle: '电台主持人', expertise: ['主持'] }));
    request.mockResolvedValueOnce(JSON.stringify({ background: '与室友合住公寓的电台主持人，希望事业得到认可。', speakingStyle: '语调夸张，喜欢自嘲，紧张时会嘴硬。', expertise: ['主持'], speechProfile: { catchphrases: ['好男人就是我'] } }));
    const profile = await generateCharacterBasicProfileDraft({ provider: 'openai', apiKey: '', baseUrl: '', model: 'test' }, '曾小贤', 'zh', '爱情公寓');
    expect(profile.speakingStyle).toContain('自嘲');
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1][2][0].content).toContain('上次基本信息不合格');
    expect(request.mock.calls[1][2][0].content).toContain('角色设定（background）');
  });

  it('exposes invalid basic output after one retry instead of saving it', async () => {
    const request = vi.mocked(generateResponse);
    request.mockReset();
    request.mockResolvedValue(JSON.stringify({ background: '电台主持人', speakingStyle: '电台主持人', expertise: ['主持'] }));
    await expect(generateCharacterBasicProfileDraft({ provider: 'openai', apiKey: '', baseUrl: '', model: 'test' }, '曾小贤', 'zh'))
      .rejects.toThrow('AI 未生成有效的基本信息');
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('rejects basic profiles that omit character-specific speech habits', async () => {
    const request = vi.mocked(generateResponse);
    request.mockReset();
    request.mockResolvedValue(JSON.stringify({ background: '与室友合住的主持人', speakingStyle: '语调夸张，喜欢自嘲', expertise: ['主持'] }));
    await expect(generateCharacterBasicProfileDraft({ provider: 'openai', apiKey: '', baseUrl: '', model: 'test' }, '曾小贤', 'zh'))
      .rejects.toThrow('说话习惯不能为空');
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('accepts legacy core values and retains generated expression habits', async () => {
    const request = vi.mocked(generateResponse);
    request.mockReset();
    request.mockResolvedValue(JSON.stringify({ coreProfile: {
      coreDesire: '被认可', coreFear: '被忽视', socialMask: '装作自信', values: [], valuePriority: ['友情'],
      attachmentStyle: '渴望亲近', conflictStyle: '嘴硬后和解', selfImage: '优秀主持人', expressionHabits: ['自嘲'],
    } }));
    const profile = await generateCharacterProfileDraft({ provider: 'openai', apiKey: '', baseUrl: '', model: 'test' }, '曾小贤', 'zh', null, 'profile');
    expect(profile.coreProfile).toMatchObject({ values: ['友情'], expressionHabits: ['自嘲'] });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('normalizes generated behavior axes for a single profile', () => {
    const profile = parseGeneratedProfile(JSON.stringify({
      avatar: '🤖',
      personality: {
        openness: 72,
        extroversion: 35,
        agreeableness: 61,
        neuroticism: 44,
        humor: 28,
        creativity: 80,
        assertiveness: 67,
        empathy: 52,
      },
      behavior: {
        proactivity: 81,
        aggressiveness: 22,
        humorIntensity: 17,
        empathyLevel: 58,
        summarizing: 74,
        offTopic: 9,
      },
      expertise: ['测试'],
      speakingStyle: '简洁直接。',
      background: '测试角色。',
      voiceProfile: {
        gender: 'female',
        age: 'young',
        language: 'zh-CN',
        traits: ['温柔', '清冷'],
        energy: 'low',
      },
    }));

    expect(profile.behavior).toMatchObject({
      proactivity: 81,
      aggressiveness: 22,
      humorIntensity: 17,
      empathyLevel: 58,
      summarizing: 74,
      offTopic: 9,
    });
    expect(profile.voiceProfile).toMatchObject({ gender: 'female', age: 'young', language: 'zh-CN', traits: ['温柔', '清冷'], energy: 'low' });
  });

  it('keeps generated behavior axes in batch profiles', () => {
    const profiles = parseGeneratedProfileMap(JSON.stringify([
      {
        name: '甲',
        avatar: '🤖',
        personality: {
          openness: 50,
          extroversion: 50,
          agreeableness: 50,
          neuroticism: 50,
          humor: 50,
          creativity: 50,
          assertiveness: 50,
          empathy: 50,
        },
        behavior: {
          proactivity: 25,
          aggressiveness: 70,
          humorIntensity: 35,
          empathyLevel: 41,
          summarizing: 18,
          offTopic: 63,
        },
        expertise: [],
        speakingStyle: '',
        background: '',
      },
    ]), ['甲']);

    expect(profiles[0].profile.behavior).toMatchObject({
      proactivity: 25,
      aggressiveness: 70,
      humorIntensity: 35,
      empathyLevel: 41,
      summarizing: 18,
      offTopic: 63,
    });
  });
});
