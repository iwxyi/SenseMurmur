import { afterEach, describe, expect, it, vi } from 'vitest';
import { avatarCallReactionScene, collectAvatarSceneAssets, planAvatarScene, prepareAvatarCallBackground, reviewAvatarCallReference, reviewAvatarCallReply, selectAvatarCallReplyReference } from './avatarCallScene';
import { generateJsonResponse } from './aiClient';
import { generateImageWithAdapter, generateJsonWithAdapter } from './aiGenerationAdapter';
import { buildAvatarCallSituation } from './avatarCallSituation';
import { avatarActingContext, facialPerformancePrompt, quietActivity, describeCallDelivery, avatarCallCamera, avatarCallImageIssue, avatarCallImages, avatarCallPreview } from './avatarCall';
import { directConversationInitiative } from './recallOpportunity';
import { rememberRecallHold } from './recentRecallHold';
import { getWorkspaceSignal } from './workspaceLifecycle';
import { getCompanionshipRuntimeConfig, setCompanionshipRuntimeConfig } from './companionshipRuntimeConfig';
import { createTestCharacter, createTestChat } from '../test/fixtures';
import { DEFAULT_API_CONFIG, type AIModelProfile } from '../types/settings';
import type { Message } from '../types/message';

vi.mock('./aiGenerationAdapter', () => ({
  generateImageWithAdapter: vi.fn(),
  generateJsonWithAdapter: vi.fn(),
}));
vi.mock('./multimediaPermission', () => ({
  assertMultimediaGenerationPermission: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('./aiClient', async (importOriginal) => ({
  ...await importOriginal<typeof import('./aiClient')>(),
  generateJsonResponse: vi.fn(),
}));

const imageProfile = {
  id: 'scene-image', type: 'image', name: '图片模型', provider: 'official',
  model: 'scene-image', baseUrl: '/api/ai', apiKey: '', isDefault: true,
} satisfies AIModelProfile;

describe('avatar call reactions', () => {
  afterEach(() => { vi.mocked(generateJsonWithAdapter).mockClear(); });
  function pauseOptions(userText: string, response: string) {
    const character = createTestCharacter({ name: '林遥' });
    const chat = createTestChat({ type: 'direct', memberIds: [character.id] });
    const turn: Message = { id: 'caller', chatId: chat.id, senderId: 'user', senderName: '用户', type: 'user',
      content: userText, timestamp: 100, isDeleted: false, emotion: 0 };
    const messages: Message[] = [turn, { ...turn, id: 'reply', senderId: character.id, senderName: character.name,
      type: 'ai', timestamp: 200, content: response }];
    const situation = buildAvatarCallSituation({ chat, character, characters: [character], messages, knownConversations: [] });
    return { situation, profile: { ...imageProfile, type: 'text' as const }, signal: new AbortController().signal,
      trigger: 'pause' as const, assets: [], audioOnly: true };
  }

  it('reviews linked and overlapping movements together and keeps time for the last beat', async () => {
    const options = pauseOptions('我等你。', '好。');
    const model = vi.mocked(generateJsonWithAdapter);
    const action = ['低头看向桌面，肩膀同时前倾', '手指触到书角，视线跟随手指', '松手坐直，抬眼看向镜头'];
    model.mockResolvedValueOnce(JSON.stringify({ action, actionScope: 'self', actionSeconds: 2, scene: '窗外', referenceKind: 'background' }))
      .mockResolvedValueOnce('{"actionGrounded":true,"actionActivityClaims":[]}');
    const plan = await planAvatarScene({ ...options, audioOnly: false, trigger: 'presence', camera: '起始画面：半身，双手在桌上，面前有书',
      presence: { mode: 'waiting', emphasized: false } });
    expect(plan.action).toBe(action.join('；') + '。');
    expect(plan.sequence).toMatchObject({ beats: action, intervalsMs: [4200, 4200, 4200] });
    expect(plan.scene).toBeUndefined();
    expect(model.mock.calls[0][0].systemPrompt).toContain('多个部位同时配合');
    await expect(plan.reviewPerformance?.(options.signal)).resolves.toMatchObject({ action: true });
    expect(JSON.parse(String(model.mock.calls[1][0].messages[0].content)).actionCandidate).toBe(plan.action);
  });

  it('drops malformed or overlong sequences as a whole and keeps them out of listening', async () => {
    const options = pauseOptions('我等你。', '好。');
    for (const action of [['抬手', 42], ['抬手', '。'], ['抬手', '放下'.repeat(100)], ['抬手', '转身', '回头', '微笑', '起身', '坐下']]) {
      vi.mocked(generateJsonWithAdapter).mockResolvedValueOnce(JSON.stringify({ action }));
      const plan = await planAvatarScene({ ...options, audioOnly: false, trigger: 'presence',
        presence: { mode: 'waiting', emphasized: false } });
      expect(plan.action).toBeUndefined();
    }
    vi.mocked(generateJsonWithAdapter).mockResolvedValueOnce(JSON.stringify({ action: ['抬手', '放下'] }));
    const listening = await planAvatarScene({ ...options, audioOnly: false, trigger: 'presence',
      presence: { mode: 'listening', emphasized: false } });
    expect(listening.action).toBeUndefined();
  });

  it('keeps the same object description on each cue within the full instruction budget', () => {
    const continuity = '一只带把手的蓝色杯子，杯把朝画面右侧；全程一只，不换手';
    const sequence = quietActivity(['望向蓝杯', '握住杯把'], 6, continuity + '。');
    expect(sequence?.beats).toEqual([continuity + '，望向蓝杯', continuity + '，握住杯把']);
    expect(quietActivity(['望向蓝杯', '握住杯把'], 6, '物'.repeat(180))).toBeUndefined();
  });

  it('lets the model vary the pace, hold an existing pose or choose silence', async () => {
    const options = { ...pauseOptions('你继续。', '嗯。'), audioOnly: false, trigger: 'presence' as const };
    const model = vi.mocked(generateJsonWithAdapter);
    const action = ['视线落下', '翻看书页', '抬眼'];
    model.mockResolvedValueOnce(JSON.stringify({ action, beatSeconds: [3, 14, 8] }))
      .mockResolvedValueOnce('{"action":null,"holdSeconds":11}')
      .mockResolvedValueOnce('{"nextCheckSeconds":48}');
    const waiting = { mode: 'waiting' as const, emphasized: false, secondsSinceAction: 9 };
    expect((await planAvatarScene({ ...options, presence: waiting })).sequence?.intervalsMs).toEqual([4200, 14000, 8000]);
    expect(JSON.parse(String(model.mock.calls[0][0].messages[0].content)).presence.secondsSinceAction).toBe(9);
    const hold = await planAvatarScene({ ...options, presence: { mode: 'listening', emphasized: false,
      activity: { current: '翻看书页', remaining: ['抬眼'] } } });
    expect(hold.holdMs).toBe(11000);
    expect(hold.action).toBeUndefined();
    const quiet = await planAvatarScene({ ...options, presence: waiting });
    expect(quiet.reconsiderSeconds).toBe(48);
    expect(quiet.action).toBeUndefined();
    expect(quietActivity(action, 18, undefined, [9])?.intervalsMs).toEqual([6000, 6000, 6000]);
  });

  it('allows an AI listening decision to resume only the remaining steps of an active plan', async () => {
    const options = { ...pauseOptions('别着急。', '好。'), audioOnly: false, trigger: 'presence' as const };
    const model = vi.mocked(generateJsonWithAdapter);
    const activity = { current: '伸手拿起蓝杯', remaining: ['抿一口', '放回桌面'] };
    const presence = { mode: 'listening' as const, emphasized: false, activity };
    model.mockResolvedValueOnce('{"resumeActivity":true,"action":null,"remaining":["换一个杯子"]}');
    const resume = await planAvatarScene({ ...options, presence });
    expect(resume).toEqual({ resumeActivity: true });
    expect(JSON.parse(String(model.mock.calls[0][0].messages[0].content)).presence.activity).toEqual(activity);
    expect(model.mock.calls[0][0].systemPrompt).toContain('不必因为对方开口');
    model.mockResolvedValueOnce('{"resumeActivity":true}');
    expect((await planAvatarScene({ ...options, presence: { ...presence, activity: undefined } })).resumeActivity).toBeUndefined();
    model.mockResolvedValueOnce('{"action":["低头时嘴角上扬","轻轻放下原物"],"continuity":"一只蓝杯。","actionSeconds":12}')
      .mockResolvedValueOnce('{"actionGrounded":true,"actionActivityClaims":[]}');
    const changed = await planAvatarScene({ ...options, presence });
    expect(changed.sequence).toMatchObject({ beats: ['一只蓝杯，低头时嘴角上扬', '一只蓝杯，轻轻放下原物'], intervalsMs: [6000, 6000] });
    await expect(changed.reviewPerformance?.(options.signal)).resolves.toMatchObject({ action: true });
    expect(JSON.parse(String(model.mock.calls.at(-1)?.[0].messages[0].content)).ongoingCue).toBe(activity.current);
  });

  it('grounds a silent expression in style, personal habits and the prior turn without an extra inference', async () => {
    const options = pauseOptions('你可别笑。', '我没笑呀。');
    const character = createTestCharacter({ name: '林遥', visualIdentity: { styleHint: '水彩画 https://example.org/private' },
      coreProfile: { expressionHabits: ['忍笑时先垂眼'], interactionHabits: ['等对方说完'] } });
    const { chat, messages } = options.situation.generationInputs;
    const situation = buildAvatarCallSituation({ chat, character, characters: [character], messages, knownConversations: [] });
    const model = vi.mocked(generateJsonWithAdapter);
    const action = '视线先避开镜头，一侧嘴角抬起又收住，肩膀跟着轻颤';
    model.mockResolvedValueOnce(JSON.stringify({ action, actionScope: 'self' }));
    const plan = await planAvatarScene({ ...options, situation, audioOnly: false, trigger: 'presence',
      camera: '起始画面：日式平涂，脸和肩入镜', previousTone: '强忍笑意', presence: { mode: 'listening', emphasized: false } });
    expect(plan.action).toBe(action);
    const request = model.mock.calls[0][0];
    expect(request.systemPrompt).toContain(facialPerformancePrompt);
    expect(request.systemPrompt).toContain('无需为说话预留口型');
    expect(request.systemPrompt).not.toContain('说话时留出口型');
    const context = JSON.parse(request.messages[0].content);
    expect(context.visualStyle).toContain('水彩画');
    expect(context.visualStyle).not.toContain('example.org');
    expect(context).toMatchObject({ character: { expressionHabits: ['忍笑时先垂眼'], interactionHabits: ['等对方说完'] },
      camera: '起始画面：日式平涂，脸和肩入镜', previousTone: '强忍笑意' });
    expect(avatarActingContext(character)).toContain('忍笑时先垂眼');
    expect(avatarActingContext(character)).not.toContain('example.org');
    expect(model).toHaveBeenCalledTimes(1);
  });

  it('uses one request for a self-contained listening gesture and respects cancellation', async () => {
    const options = pauseOptions('你听我说。', '嗯。');
    const model = vi.mocked(generateJsonWithAdapter);
    model.mockResolvedValueOnce(JSON.stringify({ action: '肩膀放松，抬眼看向镜头', actionScope: 'self' }));
    const plan = await planAvatarScene({ ...options, audioOnly: false, trigger: 'presence', camera: '半身',
      presence: { mode: 'listening', emphasized: false, sound: '笑声', pitchSpan: 6, volumeSpan: 12 } });
    const context = JSON.parse(String(model.mock.calls[0][0].messages[0].content));
    expect(context.presence).toMatchObject({ sound: '笑声', pitchSpan: 6, volumeSpan: 12 });
    expect(context.presence.transcript).toBeUndefined();
    await expect(plan.reviewPerformance?.(options.signal)).resolves.toMatchObject({ action: true, speech: false });
    await expect(plan.reviewPerformance?.(options.signal, undefined, () => false)).resolves.toMatchObject({ action: false });
    expect(model).toHaveBeenCalledTimes(1);
  });

  it('reviews an open-ended silent gesture and uses the model timing without changing clothes or speaking', async () => {
    const options = pauseOptions('你听我说。', '嗯。');
    const model = vi.mocked(generateJsonWithAdapter);
    model.mockResolvedValueOnce(JSON.stringify({ action: '肩膀稍稍向镜头靠近', actionSeconds: 9,
      nextCheckSeconds: 31, actionScope: 'self', utterance: '抢话', scene: '蓝外套', referenceKind: 'garment', asset: 1 }))
      .mockResolvedValueOnce('{"actionGrounded":true,"actionActivityClaims":[]}');
    const plan = await planAvatarScene({ ...options, audioOnly: false, trigger: 'presence', camera: '半身',
      presence: { mode: 'listening', emphasized: true }, recentActions: ['稍稍抬眼'] });
    expect(plan).toMatchObject({ action: '肩膀稍稍向镜头靠近', durationMs: 9000, reconsiderSeconds: 31 });
    expect(plan.utterance || plan.asset || plan.scene).toBeUndefined();
    expect(model.mock.lastCall![0].systemPrompt).toContain('换个起因或主导部位');
    expect(model.mock.lastCall![0].systemPrompt).toContain('下次倾听或思考的观察间隔');
    expect(model.mock.lastCall![0].systemPrompt).not.toContain('总共两三秒');
    expect(JSON.parse(model.mock.lastCall![0].messages[0].content)).toMatchObject({
      recentActions: ['稍稍抬眼'], presence: { mode: 'listening', emphasized: true },
    });
    await expect(plan.reviewPerformance?.(options.signal)).resolves.toMatchObject({ action: true, speech: false });
  });

  it('shares delivery without quoting an inline anchor and checks a handoff without blocking speech', async () => {
    const { situation } = pauseOptions('我想和你说一件事。', '我听着。');
    const tone = describeCallDelivery({ voiceStyle: '柔和；在「不复述的原句」前：停顿', voiceDelivery: { loudness: 'soft' } });
    expect(tone).toBe('柔和；句中：停顿，soft');
    const review = vi.mocked(generateJsonResponse).mockResolvedValueOnce('{"actionGrounded":false,"actionActivityClaims":[]}');
    const actionDelivery = { tone, timing: 'listening' as const };
    const result = await reviewAvatarCallReply({ situation, api: DEFAULT_API_CONFIG, draft: '我听着。',
      action: '抬眼看向镜头', reactionOnly: true, actionDelivery });
    expect(JSON.parse(review.mock.lastCall![2][0].content)).toMatchObject({ actionDelivery, finalLine: '我听着。' });
    expect(result?.takeReviewedAction?.()).toBe(false);
    expect(result?.line).toBeUndefined();
  });

  it('carries the last audible tone into planning but reviews the new delivery on its own', async () => {
    const options = pauseOptions('晚上好。', '晚上好呀。');
    const model = vi.mocked(generateJsonWithAdapter)
      .mockResolvedValueOnce(JSON.stringify({ utterance: '你呢？', voiceStyle: '好奇', voiceDelivery: { pace: 'slow' }, action: '抬眉' }))
      .mockResolvedValueOnce('{"actionGrounded":true,"actionActivityClaims":[],"grounded":true,"timely":true,"activityClaims":[]}');
    const plan = await planAvatarScene({ ...options, audioOnly: false, camera: '近景', previousTone: '轻柔' });
    expect(JSON.parse(model.mock.lastCall![0].messages[0].content).previousTone).toBe('轻柔');
    await plan.reviewPerformance?.(options.signal);
    expect(JSON.parse(model.mock.lastCall![0].messages[0].content).actionDelivery).toEqual({ tone: '好奇，slow', timing: 'speaking' });
  });

  it('keeps moving views separate from the outfit comparison history', async () => {
    const options = pauseOptions('我们逛逛吧。', '我正在沿商场长廊往前走。');
    const model = vi.mocked(generateJsonWithAdapter);
    model.mockResolvedValueOnce('{"referenceKind":"background","scene":"长廊前方的中庭","nextCheckSeconds":1}');
    const plan = await planAvatarScene({ ...options, audioOnly: false, trigger: 'presence',
      presence: { mode: 'waiting', emphasized: false }, previousScene: '商场长廊' });
    expect(plan).toMatchObject({ scene: '长廊前方的中庭', reconsiderSeconds: 8 });
    model.mockResolvedValueOnce('{"apply":true,"imageNumber":2}');
    const next = await selectAvatarCallReplyReference({ ...options, callerLine: '再试下一件', shownGarments: ['蓝外套'],
      allowBackgroundGeneration: false, intent: { referenceKind: 'garment', scene: '下一件' },
      assets: [{ url: '/a', description: '蓝外套' }, { url: '/b', description: '米色开衫' }] });
    expect(next?.asset).toBe(2);
    expect(JSON.parse(model.mock.lastCall![0].messages[0].content).shownGarments).toEqual(['蓝外套']);
  });

  it('lets the character open a voice call from the current conversation without inventing a caller turn', async () => {
    const options = pauseOptions('我去桥边等你，待会儿电话里说。', '好，等你电话。');
    const model = vi.mocked(generateJsonWithAdapter);
    model.mockResolvedValueOnce(JSON.stringify({ utterance: '是我。你到桥边了吗？', action: '挥手', asset: 1 }))
      .mockResolvedValueOnce('{"grounded":true,"timely":true,"activityClaims":[]}');
    const plan = await planAvatarScene({ ...options, trigger: 'opening' });
    expect(plan.utterance).toBe('是我。你到桥边了吗？');
    expect(plan.action || plan.asset || plan.visualEffect).toBeUndefined();
    const request = model.mock.lastCall![0];
    expect(request.systemPrompt).toContain('双方都还没开口');
    expect(request.systemPrompt).not.toContain('眉眼和视线');
    expect(request.systemPrompt).not.toContain('你已经回应过');
    const context = JSON.parse(request.messages[0].content);
    expect(context.trigger).toBe('opening');
    expect(context.recentDialogue).toHaveLength(2);
    expect(context).not.toHaveProperty('camera');
    await expect(plan.reviewPerformance?.(options.signal)).resolves.toEqual({ speech: true, action: false });
  });

  it('leaves the first turn to a caller who asked for quiet', async () => {
    const options = pauseOptions('陪我安静一会儿。', '嗯，我在。');
    const before = vi.mocked(generateJsonWithAdapter).mock.calls.length;
    await expect(planAvatarScene({ ...options, trigger: 'opening' })).resolves.toEqual({});
    expect(vi.mocked(generateJsonWithAdapter).mock.calls).toHaveLength(before);
  });

  it('allows a short follow-up in a voice call without inventing input or asking for visuals', async () => {
    const options = pauseOptions('我在桥头看日落。', '真想和你一起看。');
    const model = vi.mocked(generateJsonWithAdapter);
    model.mockResolvedValueOnce(JSON.stringify({ utterance: '下回我想带把琴去。', action: '挥手', asset: 1,
      voiceDelivery: { loudness: 'soft' }, visualEffect: { shape: 'glow', tone: 'cool' } }))
      .mockResolvedValueOnce('{"grounded":true,"timely":true,"activityClaims":[]}');
    const plan = await planAvatarScene(options);
    expect(plan.utterance).toBe('下回我想带把琴去。');
    expect(plan.voiceDelivery).toEqual({ loudness: 'soft' });
    expect(plan.action || plan.asset || plan.visualEffect).toBeUndefined();
    const request = model.mock.lastCall![0];
    expect(request.systemPrompt).toContain(directConversationInitiative);
    expect(request.systemPrompt).toContain('想聊的日常小事');
    const context = JSON.parse(request.messages[0].content);
    expect(context.recentDialogue.map((line: { text: string }) => line.text)).toEqual(['我在桥头看日落。', '真想和你一起看。']);
    expect(context).not.toHaveProperty('assets');
    expect(context).not.toHaveProperty('camera');
    await expect(plan.reviewPerformance?.(options.signal)).resolves.toEqual({ speech: true, action: false });
    expect(model.mock.lastCall![0].systemPrompt).toContain('刚做的决定和邀请');
  });

  it.each([
    ['陪我安静一会儿。', '嗯，我在。'], ['晚安啦。', '晚安。'], ['我刚到桥边。', '想一起走走吗？'],
    ['我刚到桥边。', '想一起走走吗？ 🌙'],
  ])('does not chase a pause after %s', async (caller, reply) => {
    const options = pauseOptions(caller, reply);
    const model = vi.mocked(generateJsonWithAdapter);
    const before = model.mock.calls.length;
    await expect(planAvatarScene(options)).resolves.toEqual({});
    expect(model.mock.calls).toHaveLength(before);
    model.mockResolvedValueOnce('{"utterance":"你在听吗？","action":"轻轻点头"}')
      .mockResolvedValueOnce('{"actionGrounded":true,"actionActivityClaims":[],"grounded":true,"timely":true,"activityClaims":[]}');
    const plan = await planAvatarScene({ ...options, audioOnly: false });
    expect(plan.utterance).toBeUndefined();
    expect(plan.action).toBe('轻轻点头');
    await expect(plan.reviewPerformance?.(options.signal)).resolves.toEqual({ speech: false, action: true });
  });

  it('honors a late listening assessment without discarding an independent facial reaction', async () => {
    const options = pauseOptions('今天碰上了一点事。', '嗯，我听着。');
    const { speaker, messages } = options.situation.generationInputs;
    const model = vi.mocked(generateJsonWithAdapter);
    model.mockResolvedValueOnce('{"action":"轻轻点头","utterance":"还想说点什么吗？"}')
      .mockResolvedValueOnce('{"actionGrounded":true,"actionActivityClaims":[],"grounded":true,"timely":true,"activityClaims":[]}');
    const plan = await planAvatarScene({ ...options, audioOnly: false, previousAction: '抿嘴' });
    expect(JSON.parse(model.mock.lastCall![0].messages[0].content).previousAction).toBe('抿嘴');
    expect(model.mock.lastCall![0].systemPrompt).toContain('只给一个无声表情');
    rememberRecallHold(speaker.id, messages[0], true, getWorkspaceSignal());
    try {
      await expect(plan.reviewPerformance?.(options.signal)).resolves.toEqual({ speech: false, action: true });
    } finally {
      rememberRecallHold(speaker.id, messages[0], false, getWorkspaceSignal());
    }
  });

  it('rejects a repeated line or successive questions before synthesis', async () => {
    const options = pauseOptions('今天又去桥边了。', '我也想去。');
    for (const utterance of ['我也想去。', '夕阳好看吗？你还在桥边吗？']) {
      vi.mocked(generateJsonWithAdapter).mockResolvedValueOnce(JSON.stringify({ utterance }));
      const plan = await planAvatarScene(options);
      expect(plan.utterance).toBeUndefined();
      expect(plan.reviewPerformance).toBeUndefined();
    }
  });

  it.each([true, false])('lets the model preserve shared quiet without suppressing later conversation (audioOnly %s)', async (audioOnly) => {
    const options = { ...pauseOptions('我想安静待会儿。', '嗯。'), audioOnly, quietSeconds: 25.9 };
    const model = vi.mocked(generateJsonWithAdapter);
    model.mockResolvedValueOnce('{"quietTogether":true,"utterance":"那我不说话了。"}');
    const plan = await planAvatarScene(options);
    expect(plan.utterance).toBeUndefined();
    expect(plan.reviewPerformance).toBeUndefined();
    expect(JSON.parse(model.mock.lastCall![0].messages[0].content).quietSeconds).toBe(25);
    expect(model.mock.lastCall![0].systemPrompt).toContain('quietTogether');
    model.mockResolvedValueOnce('{"quietTogether":false,"utterance":"那我们从哪儿开始？"}');
    const next = await planAvatarScene({ ...pauseOptions('我想继续聊聊。', '好啊。'), audioOnly });
    expect(next.utterance).toBe('那我们从哪儿开始？');
  });

  it('uses the existing global and per-character companionship preferences before spending a pause request', async () => {
    const options = pauseOptions('我刚到河边。', '今天天色真好。');
    const character = options.situation.generationInputs.speaker;
    const model = vi.mocked(generateJsonWithAdapter);
    const before = model.mock.calls.length;
    const saved = getCompanionshipRuntimeConfig();
    try {
      setCompanionshipRuntimeConfig({ enableProactiveCare: false });
      await expect(planAvatarScene(options)).resolves.toEqual({});
      await expect(planAvatarScene({ ...options, trigger: 'opening' })).resolves.toEqual({});
      setCompanionshipRuntimeConfig({ enableProactiveCare: true });
      character.generationPreferences = { companionship: 'off' };
      await expect(planAvatarScene({ ...options, audioOnly: false })).resolves.toEqual({});
      expect(model.mock.calls).toHaveLength(before);
      setCompanionshipRuntimeConfig({ enableProactiveCare: false });
      character.generationPreferences = { companionship: 'on' };
      model.mockResolvedValueOnce('{}');
      await planAvatarScene(options);
      expect(model.mock.calls).toHaveLength(before + 1);
    } finally {
      setCompanionshipRuntimeConfig(saved);
    }
  });

  it('lets independent expressions overlap a background and waits for the exact reference a gesture uses', () => {
    const assets = [{ url: '/fixture/image', description: '餐桌上的茶杯' }];
    expect(avatarCallReactionScene({ asset: 1, action: '轻轻一笑' }, assets))
      .toMatchObject({ independent: true, key: undefined });
    expect(avatarCallReactionScene({ asset: 1, actionRequiresScene: true }, assets))
      .toMatchObject({ independent: false, key: '/fixture/image' });
    expect(avatarCallReactionScene({ asset: 1, referenceKind: 'object', actionRequiresScene: true }, assets))
      .toMatchObject({ independent: false, key: 'object:/fixture/image' });
    expect(avatarCallReactionScene({ scene: '餐厅', actionRequiresScene: true }, [])).toMatchObject({ key: '餐厅' });
  });

  it('only associates a transition with the selected appearance and a numbered clip', () => {
    const assets = [
      { url: '/fixture/coat', description: '外套', appearanceAssetId: 'coat' },
      { url: '/fixture/intro.mp4', description: '片头', transitionAssetId: 'intro' },
    ];
    const plan = { referenceKind: 'appearance' as const, asset: 1, transition: 2 };
    expect(avatarCallReactionScene(plan, assets)).toMatchObject({ key: 'appearance:coat', transitionAssetId: 'intro', independent: false });
    expect(avatarCallReactionScene({ ...plan, transition: 1 }, assets).transitionAssetId).toBeUndefined();
    expect(avatarCallReactionScene({ ...plan, asset: 2 }, assets).transitionAssetId).toBeUndefined();
    expect(avatarCallReactionScene({ ...plan, referenceKind: 'garment' }, assets).transitionAssetId).toBeUndefined();
  });

  it('selects a reference only for the authored intent without trusting draft asset or transition numbers', async () => {
    const note = '这身礼服要等对方到场再展示，通话里先保留一点惊喜。';
    const character = createTestCharacter({ relationships: [{
      characterId: 'user', warmth: 70, competence: 40, trust: 80, threat: 0, note,
    }] });
    const chat = createTestChat({ type: 'direct', memberIds: [character.id] });
    const situation = buildAvatarCallSituation({ chat, character, characters: [character], messages: [], knownConversations: [] });
    const assets = [
      { url: '/fixture/outfit.jpg', description: '深蓝礼服形象', appearanceAssetId: 'approved-outfit' },
      { url: '/fixture/intro.mp4', description: '深蓝礼服片头', transitionAssetId: 'approved-intro' },
    ];
    const options = { profile: { ...imageProfile, type: 'text' as const }, situation, assets,
      callerLine: '礼服那段可以开始了吗？', allowBackgroundGeneration: false, signal: new AbortController().signal,
      intent: { referenceKind: 'appearance' as const, scene: '深蓝礼服与片头', asset: 98, transition: 97 },
    };
    vi.mocked(generateJsonWithAdapter).mockResolvedValueOnce('{"apply":true,"imageNumber":1,"clipNumber":2,"utterance":"不会进入台词"}');
    await expect(selectAvatarCallReplyReference(options)).resolves.toEqual({
      referenceKind: 'appearance', scene: '深蓝礼服与片头', asset: 1, transition: 2,
    });
    expect(JSON.parse(vi.mocked(generateJsonWithAdapter).mock.lastCall![0].messages[0].content)).toMatchObject({
      callerRelationshipNote: note,
      callerLine: options.callerLine, reference: { kind: 'appearance', description: '深蓝礼服与片头' },
      images: [{ imageNumber: 1, description: '深蓝礼服形象' }], clips: [{ clipNumber: 2, description: '深蓝礼服片头' }],
    });
    vi.mocked(generateJsonWithAdapter).mockResolvedValueOnce('{"apply":true,"imageNumber":2}');
    await expect(selectAvatarCallReplyReference(options)).resolves.toBeUndefined();
    vi.mocked(generateJsonWithAdapter).mockResolvedValueOnce('{"apply":false,"imageNumber":1}');
    await expect(selectAvatarCallReplyReference(options)).resolves.toBeUndefined();
    vi.mocked(generateJsonWithAdapter).mockResolvedValueOnce('{"apply":true}');
    await expect(selectAvatarCallReplyReference({ ...options, assets: [], allowBackgroundGeneration: true,
      intent: { scene: '街边花园' },
    })).resolves.toMatchObject({ scene: '街边花园', asset: undefined });
    vi.mocked(generateJsonWithAdapter).mockResolvedValueOnce('{"apply":true,"imageNumber":99}');
    await expect(selectAvatarCallReplyReference({ ...options, allowBackgroundGeneration: true,
      intent: { scene: '街边花园' },
    })).resolves.toBeUndefined();
  });

  it('recovers an agreed visual reference only in video review', async () => {
    const actor = createTestCharacter({});
    const chat = createTestChat({ type: 'direct', memberIds: [actor.id] });
    const situation = buildAvatarCallSituation({ chat, character: actor, characters: [actor], messages: [], knownConversations: [] });
    const options = { api: DEFAULT_API_CONFIG, situation, draft: '行，我拿给你看。' };
    const visualIntent = { referenceKind: 'object', scene: '黄色向日葵' };
    const decision = JSON.stringify({ verdict: 'keep', history: false, activityClaims: [], visualIntent });
    vi.mocked(generateJsonResponse).mockResolvedValueOnce(decision).mockResolvedValueOnce(decision);
    await expect(reviewAvatarCallReply({ ...options, renderContext: '全身' })).resolves.toMatchObject({ visualIntent });
    await expect(reviewAvatarCallReply(options)).resolves.toBeUndefined();
  });

  it('checks an ordinary reply with scoped evidence and requires a usable decision', async () => {
    const actor = createTestCharacter({
      presence: { status: 'online', activity: '收工具', locationHint: '工坊', updatedAt: 1 },
      relationships: [{ characterId: 'user', warmth: 20, trust: 18, competence: 35, threat: 0, note: '还不愿意说出修理的细节' }],
    });
    const chat = createTestChat({ type: 'direct', memberIds: [actor.id] });
    const situation = buildAvatarCallSituation({ chat, character: actor, characters: [actor], messages: [], knownConversations: [], now: 2 });
    const options = { api: DEFAULT_API_CONFIG, situation, draft: '已经收完了，进来看看吧。', renderContext: '桌前半身画面' };
    const generate = vi.mocked(generateJsonResponse);
    generate.mockResolvedValueOnce(JSON.stringify({ verdict: 'revise', history: false, line: '我在收工具，进来看看吧。',
      activityClaims: [{ text: '在收工具', status: 'ongoing', source: 'ongoing', quote: '收工具' }] }));
    await expect(reviewAvatarCallReply(options)).resolves.toEqual({ line: '我在收工具，进来看看吧。', currentActivityStillSupported: expect.any(Function) });
    expect(generate.mock.lastCall![1]).toContain('"verdict":"keep","line":null,"history":false,"activityClaims":[]');
    expect(generate.mock.lastCall![1]).toContain('"verdict":"revise","line":"完整新台词"');
    expect(JSON.parse(generate.mock.lastCall![2][0].content)).toMatchObject({
      scene: { currentPresence: { activity: '收工具', location: '工坊' } },
      draft: options.draft,
      callerRelationshipNote: '还不愿意说出修理的细节',
      renderContext: options.renderContext,
    });
    generate.mockResolvedValueOnce('{"verdict":"keep","history":false,"activityClaims":[]}');
    await expect(reviewAvatarCallReply({ ...options, draft: '进来看看吧。' })).resolves.toBeUndefined();
    generate.mockResolvedValueOnce('{"verdict":"revise","history":false,"line":""}');
    await expect(reviewAvatarCallReply(options)).rejects.toThrow('未能完成事实校验');
    generate.mockResolvedValueOnce('无效的模型原文');
    await expect(reviewAvatarCallReply(options)).rejects.toThrow('未能完成事实校验');
    generate.mockResolvedValueOnce(JSON.stringify({ verdict: 'revise', history: false, line: options.draft, activityClaims: [] }))
      .mockResolvedValueOnce('{"verdict":"revise","history":false,"line":"进来看看吧。","activityClaims":[]}');
    await expect(reviewAvatarCallReply(options)).resolves.toEqual({ line: '进来看看吧。' });
    generate.mockResolvedValueOnce(JSON.stringify({ verdict: 'keep', history: false, activityClaims: [], actionGrounded: true,
      actionActivityClaims: [{ text: '工具已收好', status: 'completed', source: 'ongoing', quote: '收工具' }],
    }));
    await expect(reviewAvatarCallReply({ ...options, draft: '进来看看吧。', action: '看向工具已收好的桌面' })).resolves.toEqual({ actionAllowed: false });
  });

  it.each(['晚点在排练室见。', '我在排练室的时候听过这首曲子。'])('does not treat a place mentioned in a plan or memory as current: %s', async (draft) => {
    const character = createTestCharacter({ presence: { status: 'online', locationHint: '排练室', updatedAt: 1 } });
    const chat = createTestChat({ type: 'direct', memberIds: [character.id] });
    const situation = buildAvatarCallSituation({ chat, character, characters: [character], messages: [], knownConversations: [], now: 2 });
    vi.mocked(generateJsonResponse).mockResolvedValueOnce('{"verdict":"keep","history":false,"activityClaims":[]}');
    await expect(reviewAvatarCallReply({ api: DEFAULT_API_CONFIG, situation, draft })).resolves.toBeUndefined();
  });

  it('offers labeled role reference images without repurposing the primary avatar', () => {
    const primary = { id: 'portrait', assetId: 'portrait-asset', url: '/fixture/portrait.jpg', label: '角色肖像', createdAt: 1 };
    const coat = { id: 'coat', assetId: 'coat-asset', url: '/fixture/coat.jpg', label: '排练时穿的蓝外套', createdAt: 2 };
    expect(collectAvatarSceneAssets([], { primaryReferenceImageId: primary.id, referenceImages: [primary, coat] }))
      .toEqual([{ url: coat.url, description: coat.label, appearanceAssetId: coat.assetId }]);
  });

  it('requires new evidence for the exact revised line when the reviewer still cites draft wording', async () => {
    const actor = createTestCharacter({ presence: { status: 'online', activity: '收工具', locationHint: '工坊', updatedAt: 1 } });
    const chat = createTestChat({ type: 'direct', memberIds: [actor.id] });
    const situation = buildAvatarCallSituation({ chat, character: actor, characters: [actor], messages: [], knownConversations: [], now: 2 });
    const options = { api: DEFAULT_API_CONFIG, situation, draft: '我在收工具。' };
    const line = '我这儿还在收工具呢。';
    const oldClaim = { text: '我在收工具', status: 'ongoing', source: 'ongoing', quote: '收工具' };
    const revision = JSON.stringify({ verdict: 'revise', history: false, line, activityClaims: [oldClaim] });
    const generate = vi.mocked(generateJsonResponse);
    generate.mockResolvedValueOnce(revision).mockResolvedValueOnce(JSON.stringify({
      grounded: true, history: false, activityClaims: [{ ...oldClaim, text: '还在收工具' }],
    }));
    await expect(reviewAvatarCallReply(options)).resolves.toEqual({ line, currentActivityStillSupported: expect.any(Function) });
    expect(generate.mock.lastCall?.[3]?.aiUsage?.label).toBe('通话改稿证据复核');
    const proofInput = JSON.parse(generate.mock.lastCall![2][0].content);
    expect(proofInput).toMatchObject({ line, activityEvidence: { ongoing: ['收工具'] } });
    expect(proofInput).not.toHaveProperty('draft');
    expect(proofInput).not.toHaveProperty('actionCandidate');
    generate.mockResolvedValueOnce(JSON.stringify({ ...JSON.parse(revision), actionGrounded: true, actionActivityClaims: [] }))
      .mockResolvedValueOnce(JSON.stringify({ grounded: true, history: false, activityClaims: [{ ...oldClaim, text: '还在收工具' }] }))
      .mockResolvedValueOnce('{"actionGrounded":false}');
    const stale = await reviewAvatarCallReply({ ...options, action: '轻轻点头' });
    expect(stale?.takeReviewedAction?.()).toBe(false);
    expect(JSON.parse(generate.mock.lastCall![2][0].content).finalLine).toBe(line);
    generate.mockResolvedValueOnce(revision).mockResolvedValueOnce(JSON.stringify({
      grounded: true, history: false, activityClaims: [oldClaim],
    }));
    await expect(reviewAvatarCallReply(options)).rejects.toThrow('未能完成事实校验');
  });

  it('reviews what a call activity update asserts separately from permission to speak', async () => {
    const actor = createTestCharacter();
    const chat = createTestChat({ type: 'direct', memberIds: [actor.id] });
    const situation = buildAvatarCallSituation({ chat, character: actor, characters: [actor], messages: [], knownConversations: [] });
    const draft = '汤一放我就过去。';
    const candidate = { title: '温番茄汤', kind: 'activity', status: 'completed', evidenceText: draft } as const;
    const activityUpdate = { ...candidate, calendarItemId: 'fixture-calendar', participantIds: [actor.id] };
    const generate = vi.mocked(generateJsonResponse);
    generate.mockResolvedValueOnce('{"verdict":"keep","history":false,"activityClaims":[],"activityUpdateAllowed":false}');
    await expect(reviewAvatarCallReply({ api: DEFAULT_API_CONFIG, situation, draft, activityUpdate }))
      .resolves.toEqual({ activityUpdateAllowed: false });
    const request = generate.mock.lastCall!;
    expect(request[1]).toContain('不能记为 completed');
    expect(request[1]).toContain('"activityUpdateAllowed":false');
    expect(JSON.parse(request[2][0].content).activityUpdateCandidate).toEqual(candidate);
  });

  it('rechecks an asserted movement restriction even when the revision review omits it', async () => {
    const actor = createTestCharacter({ id: 'actor', presence: { status: 'online', activity: '调整木制展架', updatedAt: 1 } });
    const chat = createTestChat({ id: 'call', type: 'direct', memberIds: [actor.id] });
    const currentDialogue = (content: string): Message => ({
      id: 'role-line', chatId: chat.id, type: 'ai', senderId: actor.id, senderName: '', content, timestamp: 2, emotion: 0, isDeleted: false,
    });
    const situation = (messages: Message[] = []) => buildAvatarCallSituation({
      chat, character: actor, characters: [actor], messages, knownConversations: [], now: 3,
    });
    const busyOnly = situation();
    const cannotLeave = situation([currentDialogue('门锁住了，我现在走不开。')]);
    const callerRestriction = situation([{ ...currentDialogue('你现在走不开？'), type: 'user', senderId: 'user' }]);
    const draft = '展架已经快弄完了。';
    const invention = '我还在调整木制展架，一时走不开。你先去东侧木桥等我吧。';
    const correction = '我还在调整木制展架。你先去东侧木桥等我吧。';
    const currentClaim = { text: '还在调整木制展架', status: 'ongoing', source: 'ongoing', quote: '调整木制展架' };
    const oldClaim = { text: draft.slice(0, -1), status: 'ongoing', source: 'ongoing', quote: '调整木制展架' };
    const generate = vi.mocked(generateJsonResponse);
    for (const evidence of [busyOnly, callerRestriction]) {
      generate.mockResolvedValueOnce(JSON.stringify({ verdict: 'revise', history: false, line: invention, activityClaims: [oldClaim] }))
        .mockResolvedValueOnce(JSON.stringify({ grounded: true, history: false, activityClaims: [currentClaim] }))
        .mockResolvedValueOnce(JSON.stringify({ verdict: 'revise', history: false, line: correction, activityClaims: [currentClaim] }));
      await expect(reviewAvatarCallReply({ api: DEFAULT_API_CONFIG, situation: evidence, draft })).resolves.toMatchObject({ line: correction });
      expect(JSON.parse(generate.mock.lastCall![2][0].content).rejected.unsupportedParts).toContain('一时走不开');
    }

    generate.mockResolvedValueOnce('{"verdict":"keep","history":false,"activityClaims":[]}');
    const approved = await reviewAvatarCallReply({ api: DEFAULT_API_CONFIG, situation: cannotLeave, draft: '我暂时走不开。' });
    expect(approved?.line).toBeUndefined();
    const rebuildContext = vi.spyOn(cannotLeave, 'openingContext');
    expect(approved?.currentActivityStillSupported?.(cannotLeave)).toBe(true);
    expect(approved?.currentActivityStillSupported?.(busyOnly)).toBe(false);
    expect(rebuildContext).not.toHaveBeenCalled();

    for (const expression of ['我还在忙，先等我一会儿。', '我一时走不开？', '我又不是走不开。']) {
      generate.mockResolvedValueOnce('{"verdict":"keep","history":false,"activityClaims":[]}');
      await expect(reviewAvatarCallReply({ api: DEFAULT_API_CONFIG, situation: busyOnly, draft: expression })).resolves.toBeUndefined();
    }

    const callFromDoor = { ...currentDialogue('我刚到门口，还是去东侧木桥等你吗？'), type: 'user' as const, senderId: 'user' };
    const first = '我还在调整木制展架，先走不开。你先去东侧木桥等我吧。';
    const alternative = '东侧木桥见，我这边还不能走。';
    const start = generate.mock.calls.length;
    generate.mockResolvedValueOnce(JSON.stringify({ verdict: 'revise', history: false, activityClaims: [oldClaim] }))
      .mockResolvedValueOnce(JSON.stringify({ line: first, alternative }))
      .mockResolvedValueOnce(JSON.stringify({ line: correction }))
      .mockResolvedValueOnce(JSON.stringify({ grounded: true, history: false, activityClaims: [currentClaim] }));
    await expect(reviewAvatarCallReply({ api: DEFAULT_API_CONFIG, situation: situation([callFromDoor]), draft }))
      .resolves.toMatchObject({ line: correction });
    const repairRequests = generate.mock.calls.slice(start);
    expect(repairRequests.map(([, , , request]) => request?.aiUsage?.label)).toEqual([
      '通话回复事实校验', '通话回复按证据重写', '通话改稿去除未证实断言', '通话改稿证据复核',
    ]);
    expect(JSON.parse(repairRequests[2][2][0].content).unverifiedClaim).toEqual({ line: first, unsupportedParts: ['先走不开'] });
  });

  it('can answer from current evidence after both edits repeat an unsupported assumption', async () => {
    const actor = createTestCharacter({ id: 'actor', presence: { status: 'online', activity: '收拾琴包', updatedAt: 100 } });
    const chat = createTestChat({ id: 'call', type: 'direct', memberIds: [actor.id], runtimeEventsV2: [{
      id: 'arrival', conversationId: 'call', kind: 'calendar_item_patch', createdAt: 200, actorIds: [actor.id],
      visibility: 'public', summary: '现在已经到玻璃展厅，正在核对现场记录。',
      payload: { calendarItemId: 'gallery', title: '核对现场记录', status: 'in_progress', kind: 'activity', locationHint: '玻璃展厅', participantIds: [actor.id] },
    }] });
    const wetHands = '手上还湿着呢。';
    const situation = buildAvatarCallSituation({ chat, character: actor, characters: [actor], knownConversations: [], now: 400, messages: [{
      id: 'earlier', chatId: chat.id, type: 'ai', senderId: actor.id, senderName: '', content: wetHands, timestamp: 190, emotion: 0, isDeleted: false,
    }] });
    const options = { api: DEFAULT_API_CONFIG, situation, draft: '准备去玻璃展厅，还差一点就核对完了。' };
    const generatedLine = '在玻璃展厅核对现场记录呢，你那边怎么样？';
    const claim = { text: '在玻璃展厅核对现场记录', status: 'ongoing', source: 'ongoing', quote: '核对现场记录' };
    const invalidClaim = { text: '琴收好了', status: 'completed', source: 'completed', quote: '琴收好了' };
    const generate = vi.mocked(generateJsonResponse);
    const enqueueRewrite = (line = generatedLine, alternative?: string) => generate
      .mockResolvedValueOnce(JSON.stringify({ verdict: 'revise', history: false, line: '琴收好了，现在准备去玻璃展厅。', activityClaims: [invalidClaim] }))
      .mockResolvedValueOnce(JSON.stringify({ verdict: 'revise', history: false, line: '琴收好了，这会儿正准备过去看看。', activityClaims: [invalidClaim] }))
      .mockResolvedValueOnce(JSON.stringify({ line, alternative }));

    const start = generate.mock.calls.length;
    enqueueRewrite().mockResolvedValueOnce(JSON.stringify({ grounded: true, history: false, activityClaims: [claim] }));
    await expect(reviewAvatarCallReply(options)).resolves.toEqual({ line: generatedLine, currentActivityStillSupported: expect.any(Function) });
    const rewrite = generate.mock.calls.slice(start).find(([, , , request]) => request?.aiUsage?.label === '通话回复按证据重写');
    const input = JSON.parse(rewrite![2][0].content);
    expect(input.scene.latestRecordedActivity).toMatchObject({ title: '核对现场记录', location: '玻璃展厅' });
    expect(input).not.toHaveProperty('draft');
    expect(input).not.toHaveProperty('rejected');
    expect(input).not.toHaveProperty('actionCandidate');
    expect(generate.mock.lastCall?.[3]?.aiUsage?.label).toBe('通话改稿证据复核');
    expect(JSON.parse(generate.mock.lastCall![2][0].content)).toMatchObject({ line: generatedLine });

    const omittedRevision = JSON.stringify({ verdict: 'revise', history: false, activityClaims: [invalidClaim] });
    const omittedRevisionStart = generate.mock.calls.length;
    generate.mockResolvedValueOnce(omittedRevision)
      .mockResolvedValueOnce(JSON.stringify({ line: generatedLine }))
      .mockResolvedValueOnce(JSON.stringify({ grounded: true, history: false, activityClaims: [claim] }));
    await expect(reviewAvatarCallReply(options)).resolves.toEqual({ line: generatedLine, currentActivityStillSupported: expect.any(Function) });
    expect(generate.mock.calls.slice(omittedRevisionStart).map(([, , , request]) => request?.aiUsage?.label)).toEqual([
      '通话回复事实校验', '通话回复按证据重写', '通话改稿证据复核',
    ]);

    const action = '抬头朝镜头微微点头';
    const rewritten = JSON.stringify({ line: generatedLine });
    const verified = JSON.stringify({ grounded: true, history: false, activityClaims: [claim] });
    generate.mockResolvedValueOnce(omittedRevision).mockResolvedValueOnce(rewritten).mockResolvedValueOnce(verified)
      .mockResolvedValueOnce('{"actionGrounded":true,"actionActivityClaims":[]}');
    const reviewed = await reviewAvatarCallReply({ ...options, action, renderContext: '正脸取景' });
    expect(reviewed?.line).toBe(generatedLine);
    expect(reviewed?.takeReviewedAction?.()).toBe(true);
    const actionInput = JSON.parse(generate.mock.lastCall![2][0].content);
    expect(actionInput).toMatchObject({ finalLine: generatedLine, actionCandidate: action, renderContext: '正脸取景' });
    expect(actionInput).not.toHaveProperty('draft');
    generate.mockResolvedValueOnce(JSON.stringify({ ...JSON.parse(omittedRevision), actionGrounded: false }))
      .mockResolvedValueOnce(rewritten).mockResolvedValueOnce(verified);
    await expect(reviewAvatarCallReply({ ...options, action })).resolves.toEqual({ line: generatedLine, currentActivityStillSupported: expect.any(Function) });
    expect(generate.mock.lastCall?.[3]?.aiUsage?.label).toBe('通话改稿证据复核');

    enqueueRewrite().mockResolvedValueOnce(JSON.stringify({ grounded: false, history: false, activityClaims: [] }));
    await expect(reviewAvatarCallReply(options)).rejects.toThrow('未能完成事实校验');

    const unverifiedLine = `刚冲了下手。${generatedLine}`;
    const insufficientProof = JSON.stringify({ grounded: true, history: true,
      activityClaims: [claim, { text: '刚冲了下手', status: 'completed', source: 'dialogue', quote: wetHands }],
    });
    enqueueRewrite(unverifiedLine).mockResolvedValueOnce(insufficientProof);
    await expect(reviewAvatarCallReply(options)).rejects.toThrow('未能完成事实校验');
    expect(generate.mock.lastCall?.[3]?.aiUsage?.label).toBe('通话改稿证据复核');

    enqueueRewrite(unverifiedLine, generatedLine)
      .mockResolvedValueOnce(insufficientProof)
      .mockResolvedValueOnce(JSON.stringify({ grounded: true, history: false, activityClaims: [claim] }));
    await expect(reviewAvatarCallReply(options)).resolves.toEqual({ line: generatedLine, currentActivityStillSupported: expect.any(Function) });
  });

  it('repairs a rewritten call reply that adds unverified timing to a past activity', async () => {
    const actor = createTestCharacter({ id: 'actor', presence: {
      status: 'online', activity: '收拾琴包', locationHint: '小展厅', updatedAt: 200,
    } });
    const chat = createTestChat({ type: 'direct', memberIds: [actor.id] });
    const situation = buildAvatarCallSituation({ chat, character: actor, characters: [actor], knownConversations: [], now: 400, messages: [
      { id: 'earlier', chatId: chat.id, type: 'ai', senderId: actor.id, senderName: '', content: '下午排练结束了。我在收拾琴包。',
        timestamp: 100, emotion: 0, isDeleted: false },
      { id: 'caller', chatId: chat.id, type: 'user', senderId: 'user', senderName: '', content: '你在那边忙什么呢？',
        timestamp: 300, emotion: 0, isDeleted: false },
    ] });
    const options = { api: DEFAULT_API_CONFIG, situation, draft: '刚收好琴，准备去桥边走走。你今天怎么样？' };
    const firstRewrite = '我还在收拾琴包，下午排练刚结束。';
    const line = '我还在收拾琴包呢，你呢？';
    const ongoing = { text: '还在收拾琴包', status: 'ongoing', source: 'ongoing', quote: '收拾琴包' };
    const completion = { text: '下午排练刚结束', status: 'completed', source: 'dialogue', quote: '下午排练结束了' };
    const generate = vi.mocked(generateJsonResponse);
    const enqueue = () => generate
      .mockResolvedValueOnce(JSON.stringify({ verdict: 'revise', history: false,
        activityClaims: [{ text: '刚收好琴', status: 'completed', source: 'ongoing', quote: '收拾琴包' }] }))
      .mockResolvedValueOnce(JSON.stringify({ line: firstRewrite }))
      .mockResolvedValueOnce(JSON.stringify({ grounded: true, history: false, activityClaims: [ongoing, completion] }))
      .mockResolvedValueOnce(JSON.stringify({ line }));
    const start = generate.mock.calls.length;
    enqueue().mockResolvedValueOnce(JSON.stringify({ grounded: true, history: false, activityClaims: [ongoing] }));
    await expect(reviewAvatarCallReply(options)).resolves.toEqual({ line, currentActivityStillSupported: expect.any(Function) });
    const [, , , repair, proof] = generate.mock.calls.slice(start);
    expect(repair[3]?.aiUsage?.label).toBe('通话改稿去除未证实断言');
    const input = JSON.parse(repair[2][0].content);
    expect(input).toMatchObject({ unverifiedClaim: { line: firstRewrite, unsupportedParts: [completion.text] },
      recentDialogue: [{ text: '下午排练结束了。我在收拾琴包。' }, { text: '你在那边忙什么呢？' }] });
    expect(input).not.toHaveProperty('draft');
    expect(proof[3]?.aiUsage?.label).toBe('通话改稿证据复核');
    expect(JSON.parse(proof[2][0].content)).toMatchObject({ line });
    enqueue().mockResolvedValueOnce(JSON.stringify({ grounded: false, history: false, activityClaims: [] }));
    await expect(reviewAvatarCallReply(options)).rejects.toThrow('未能完成事实校验');
  });

  it('uses the action verdict for the final line without requesting a second review', async () => {
    const actor = createTestCharacter();
    const chat = createTestChat({ type: 'direct', memberIds: [actor.id] });
    const situation = buildAvatarCallSituation({ chat, character: actor, characters: [actor], messages: [], knownConversations: [] });
    const options = { api: DEFAULT_API_CONFIG, situation, draft: '收拾完了，慢慢讲。', action: '抬眼看向镜头', renderContext: '正面半身' };
    const line = '慢慢讲，我听着。';
    const revision = { verdict: 'revise', history: false, line, activityClaims: [], actionActivityClaims: [] };
    const generate = vi.mocked(generateJsonResponse).mockClear();
    generate.mockResolvedValueOnce(JSON.stringify({ ...revision, actionGrounded: true }));
    await expect(reviewAvatarCallReply(options)).resolves.toEqual({ line, actionAllowed: true });
    expect(generate).toHaveBeenCalledOnce();
    generate.mockResolvedValueOnce(JSON.stringify({ ...revision, actionGrounded: false }));
    await expect(reviewAvatarCallReply(options)).resolves.toEqual({ line });
    expect(generate).toHaveBeenCalledTimes(2);
    generate.mockResolvedValueOnce(JSON.stringify({ ...revision, actionGrounded: true,
      actionActivityClaims: [{ text: '已收好', status: 'completed', source: 'ongoing', quote: '收工具' }] }));
    await expect(reviewAvatarCallReply({ ...options, action: '看看已收好的工具' })).resolves.toEqual({ line, actionAllowed: false });
    expect(generate).toHaveBeenCalledTimes(3);
  });

  it('releases a reaction while its gesture is being checked and never plays a late gesture', async () => {
    const actor = createTestCharacter();
    const chat = createTestChat({ type: 'direct', memberIds: [actor.id] });
    const situation = buildAvatarCallSituation({ chat, character: actor, characters: [actor], messages: [], knownConversations: [] });
    const options = { api: DEFAULT_API_CONFIG, situation, draft: '嗯，你接着说。', action: '眉梢轻轻一抬', reactionOnly: true };
    const buildContext = vi.spyOn(situation, 'openingContext');
    const generate = vi.mocked(generateJsonResponse).mockClear();
    let finish!: (decision: string) => void;
    const approved = '{"actionGrounded":true,"actionActivityClaims":[]}';
    generate.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const pending = await reviewAvatarCallReply(options);
    expect(buildContext).not.toHaveBeenCalled();
    expect(generate).toHaveBeenCalledOnce();
    expect(generate.mock.lastCall?.[3]?.aiUsage?.label).toBe('通话回复动作校验');
    expect(pending?.takeReviewedAction?.()).toBe(false);
    finish(approved);
    await Promise.resolve();
    expect(pending?.takeReviewedAction?.()).toBe(false);
    generate.mockResolvedValueOnce(approved);
    const ready = await reviewAvatarCallReply(options);
    expect(ready?.takeReviewedAction?.()).toBe(true);
    expect(ready?.takeReviewedAction?.()).toBe(false);
  });

  it('recovers a missing action decision without rewriting approved speech or retrying a rejection', async () => {
    const actor = createTestCharacter();
    const chat = createTestChat({ type: 'direct', memberIds: [actor.id] });
    const situation = buildAvatarCallSituation({ chat, character: actor, characters: [actor], messages: [], knownConversations: [] });
    const options = { api: DEFAULT_API_CONFIG, situation, draft: '那就三点见。', action: '朝镜头轻轻点头', renderContext: '脸部正面取景' };
    const generate = vi.mocked(generateJsonResponse);
    const approvedSpeech = { verdict: 'keep', history: false, activityClaims: [] };
    generate.mockResolvedValueOnce(JSON.stringify(approvedSpeech))
      .mockResolvedValueOnce('{"actionGrounded":true,"actionActivityClaims":[]}');
    const approved = await reviewAvatarCallReply(options);
    expect(approved?.takeReviewedAction?.()).toBe(true);
    expect(generate.mock.lastCall?.[3]?.aiUsage?.label).toBe('通话回复动作校验');
    expect(JSON.parse(generate.mock.lastCall![2][0].content)).toMatchObject({
      actionCandidate: options.action, renderContext: options.renderContext,
    });
    generate.mockResolvedValueOnce(JSON.stringify({ ...approvedSpeech, actionGrounded: false }));
    await expect(reviewAvatarCallReply(options)).resolves.toEqual({ actionAllowed: false });
    expect(generate.mock.lastCall?.[3]?.aiUsage?.label).toBe('通话回复事实校验');
    generate.mockResolvedValueOnce(JSON.stringify(approvedSpeech)).mockRejectedValueOnce(new Error('动作校验暂不可用'));
    const failed = await reviewAvatarCallReply(options);
    expect(failed?.takeReviewedAction?.()).toBe(false);
    let finishReview!: (decision: string) => void;
    generate.mockResolvedValueOnce(JSON.stringify(approvedSpeech))
      .mockImplementationOnce(() => new Promise((resolve) => { finishReview = resolve; }));
    const pending = await reviewAvatarCallReply(options);
    const signal = generate.mock.lastCall?.[3]?.signal;
    expect(signal?.aborted).toBe(false);
    expect(pending?.takeReviewedAction?.()).toBe(false);
    expect(signal?.aborted).toBe(true);
    finishReview('{"actionGrounded":true,"actionActivityClaims":[]}');
    await Promise.resolve();
    expect(pending?.takeReviewedAction?.()).toBe(false);
    generate.mockResolvedValueOnce('{"verdict":"revise","history":false,"activityClaims":[]}')
      .mockResolvedValueOnce(JSON.stringify({ ...approvedSpeech, actionGrounded: true, actionActivityClaims: [] }));
    await expect(reviewAvatarCallReply(options)).resolves.toEqual({ actionAllowed: false });
    expect(generate.mock.lastCall?.[1]).toContain('上次返回了 revise 但缺少新的台词');
    expect(JSON.parse(generate.mock.lastCall![2][0].content).actionCandidate).toBeUndefined();
  });

  it('keeps a listening gesture approved during speech until handoff, once and only for the current turn', async () => {
    const { situation } = pauseOptions('有件事想慢慢说。', '我听着呢。');
    const turn = new AbortController();
    const options = { api: DEFAULT_API_CONFIG, situation, draft: '我听着呢。', action: '眉眼放松', signal: turn.signal };
    const review = async () => {
      let finish!: (value: string) => void;
      vi.mocked(generateJsonResponse)
        .mockResolvedValueOnce('{"verdict":"keep","history":false,"activityClaims":[]}')
        .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      const result = await reviewAvatarCallReply(options);
      expect(result?.takeReviewedAction?.('if-ready')).toBe(false);
      finish('{"actionGrounded":true,"actionActivityClaims":[]}');
      return result?.takeReviewedAction;
    };
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal);
    try {
      const take = await review();
      deadline.abort();
      expect(take?.('if-ready')).toBe(true);
      expect(take?.()).toBe(false);
      const atHandoff = await review();
      expect(atHandoff?.()).toBe(true);
      const cancelled = await review();
      turn.abort();
      expect(cancelled?.()).toBe(false);
    } finally {
      timeout.mockRestore();
    }
  });

  it('retains old dialogue as history but only allows current activity to ground speech and actions', async () => {
    const actor = createTestCharacter({ id: 'actor', presence: {
      status: 'online', activity: '擦灶台', locationHint: '厨房', updatedAt: 100,
    } });
    const chat = createTestChat({ id: 'call', type: 'direct', memberIds: [actor.id], runtimeEventsV2: [{
      id: 'arrival', conversationId: 'call', kind: 'calendar_item_patch', createdAt: 200, actorIds: [actor.id],
      visibility: 'public', summary: '在展厅清点展签',
      payload: { calendarItemId: 'gallery', title: '清点展签', status: 'in_progress', kind: 'activity', locationHint: '展厅', participantIds: [actor.id] },
    }] });
    const line = (id: string, type: 'ai' | 'user', content: string, timestamp: number): Message => ({
      id, chatId: chat.id, type, senderId: type === 'ai' ? actor.id : 'user', senderName: '', content, timestamp, emotion: 0, isDeleted: false,
    });
    const situation = buildAvatarCallSituation({ chat, character: actor, characters: [actor], knownConversations: [], now: 400, messages: [
      line('old', 'ai', '我在厨房擦灶台。', 110),
      line('caller', 'user', '你还在厨房擦灶台吗？', 250),
      line('new', 'ai', '我正在核对编号。', 300),
    ] });
    const generate = vi.mocked(generateJsonResponse);
    const firstReview = generate.mock.calls.length;
    const staleClaim = { text: '在厨房擦灶台', status: 'ongoing', source: 'dialogue', quote: '我在厨房擦灶台' };
    const options = { api: DEFAULT_API_CONFIG, situation, draft: '我还在厨房擦灶台。' };
    generate.mockResolvedValueOnce(JSON.stringify({ verdict: 'keep', history: false, activityClaims: [staleClaim] }));
    await expect(reviewAvatarCallReply(options)).rejects.toThrow('未能完成事实校验');
    const request = JSON.parse(generate.mock.calls[firstReview][2][0].content);
    expect(request.activityEvidence).toEqual({ ongoing: ['清点展签', '在展厅清点展签'], completed: [] });
    expect(request.recentDialogue).toEqual([
      { who: '角色', text: '我在厨房擦灶台。', timestamp: 110 },
      { who: '来电者', text: '你还在厨房擦灶台吗？', timestamp: 250 },
      { who: '角色', text: '我正在核对编号。', timestamp: 300, currentDialogue: true },
    ]);
    expect(generate.mock.calls[firstReview][1]).toContain('currentDialogue:true');
    generate.mockResolvedValueOnce(JSON.stringify({ verdict: 'revise', history: false, line: '我晚点再在厨房擦灶台。',
      activityClaims: [staleClaim],
    })).mockResolvedValueOnce(JSON.stringify({ verdict: 'revise', history: false, line: '我现在在核对编号。',
      activityClaims: [{ text: '在核对编号', status: 'ongoing', source: 'dialogue', quote: '正在核对编号' }],
    }));
    await expect(reviewAvatarCallReply(options)).resolves.toEqual({ line: '我现在在核对编号。', currentActivityStillSupported: expect.any(Function) });
    expect(generate.mock.lastCall?.[1]).toContain('上次回答的台词与证据未通过核对');
    expect(JSON.parse(generate.mock.lastCall![2][0].content).rejected).toEqual({
      line: '我晚点再在厨房擦灶台。', unsupportedParts: ['在厨房擦灶台'],
    });
    generate.mockResolvedValueOnce(JSON.stringify({ verdict: 'keep', history: false, activityClaims: [], actionGrounded: true, actionActivityClaims: [staleClaim] }));
    await expect(reviewAvatarCallReply({ ...options, draft: '你打来啦。', action: '指向正在厨房擦灶台的手' }))
      .resolves.toEqual({ actionAllowed: false });
  });

  it('rechecks a historical attribution against the time asked about and the recorded progress', async () => {
    const actor = createTestCharacter({ id: 'actor' });
    const chat = createTestChat({ id: 'history', type: 'direct', memberIds: [actor.id] });
    const line = (id: string, content: string, timestamp: number, type: 'user' | 'ai' = 'ai'): Message => ({
      id, chatId: chat.id, type, senderId: type === 'ai' ? actor.id : 'user', senderName: '', content, timestamp, emotion: 0, isDeleted: false,
    });
    const quote = '排练结束了，我在收拾琴包。';
    const later = '我到了展厅，正核对记录。';
    const question = '你说排练结束以后在做什么来着？';
    const situation = buildAvatarCallSituation({ chat, character: actor, characters: [actor], knownConversations: [], now: 400, messages: [
      line('after-rehearsal', quote, 100), line('arrival', later, 200), line('question', question, 300, 'user'),
    ] });
    const generate = vi.mocked(generateJsonResponse);
    const options = { api: DEFAULT_API_CONFIG, situation, draft: '我说我到了展厅。琴包也收好了。' };
    generate.mockResolvedValueOnce(JSON.stringify({ verdict: 'keep', history: true, activityClaims: [] }))
      .mockResolvedValueOnce('{"source":null}')
      .mockResolvedValueOnce('{"supported":false,"quotes":[]}')
      .mockResolvedValueOnce(JSON.stringify({ verdict: 'revise', line: '我说我在收拾琴包呢。', history: true, activityClaims: [] }))
      .mockResolvedValueOnce(JSON.stringify({ supported: true, quotes: [quote] }));
    await expect(reviewAvatarCallReply(options)).resolves.toEqual({ line: '我说我在收拾琴包呢。' });
    expect(JSON.parse(generate.mock.lastCall![2][0].content)).toMatchObject({
      line: '我说我在收拾琴包呢。', dialogue: [{ text: quote }, { text: later }, { text: question }],
    });
    const completion = { text: '琴包也收好了', status: 'completed', source: 'dialogue', quote };
    generate.mockResolvedValueOnce(JSON.stringify({ verdict: 'keep', history: false, activityClaims: [completion] }))
      .mockResolvedValueOnce('{"supported":false,"quotes":[]}')
      .mockResolvedValueOnce(JSON.stringify({ verdict: 'revise', history: true, line: '我说我在收拾琴包呢。', activityClaims: [] }))
      .mockResolvedValueOnce('{"source":null}')
      .mockResolvedValueOnce('{"supported":true,"quotes":["原话里没有的内容"]}');
    await expect(reviewAvatarCallReply(options)).rejects.toThrow('未能完成事实校验');
  });

  it('keeps checking past claims after an edit stops marking the reply as historical', async () => {
    const actor = createTestCharacter({ presence: { status: 'online', activity: '核对清单', updatedAt: 100 } });
    const chat = createTestChat({ type: 'direct', memberIds: [actor.id] });
    const prior: Message = {
      id: 'rehearsal', chatId: chat.id, type: 'ai', senderId: actor.id, senderName: actor.name,
      timestamp: 80, emotion: 0, isDeleted: false, content: '排练时我把第一句念错了。',
    };
    const situation = buildAvatarCallSituation({ chat, character: actor, characters: [actor],
      knownConversations: [], messages: [prior, { ...prior, id: 'caller', timestamp: 110,
        type: 'user', senderId: 'user', content: '等会儿就要上台了，你准备得怎么样？' }], now: 200 });
    const draft = '清单只剩两行，第一句我练了好几遍。';
    const unsupported = '第一句我练了好几遍，这回我会慢点说。';
    const finalLine = '我有点没底，等会儿再过一遍。';
    const generate = vi.mocked(generateJsonResponse);
    const start = generate.mock.calls.length;
    generate.mockResolvedValueOnce(JSON.stringify({ verdict: 'revise', history: true, recallRequested: false, line: unsupported,
      activityClaims: [{ text: '清单只剩两行', status: 'ongoing', source: 'ongoing', quote: '核对清单' }] }))
      .mockResolvedValueOnce('{"grounded":false,"history":true,"activityClaims":[]}')
      .mockResolvedValueOnce(JSON.stringify({ verdict: 'revise', history: false, line: unsupported, activityClaims: [] }))
      .mockResolvedValueOnce('{"supported":false,"quotes":[]}')
      .mockResolvedValueOnce(JSON.stringify({ line: finalLine }))
      .mockResolvedValueOnce('{"grounded":true,"history":false,"activityClaims":[]}')
      .mockResolvedValueOnce('{"supported":true,"quotes":[]}');

    await expect(reviewAvatarCallReply({ api: DEFAULT_API_CONFIG, situation, draft })).resolves.toEqual({ line: finalLine });
    expect(generate.mock.calls.slice(start).map(call => call[3]?.aiUsage?.label)).not.toContain('通话回忆定位');
    const historyReviews = generate.mock.calls.slice(start).filter((call) => call[3]?.aiUsage?.label === '通话历史依据校验');
    const historyInputs = historyReviews.map((call) => JSON.parse(call[2][0].content));
    expect(historyInputs.map(({ line }) => line)).toEqual([unsupported, finalLine]);
    for (const input of historyInputs) {
      expect(input.ongoing).toContain('核对清单');
      expect(input.dialogue).toContainEqual(expect.objectContaining({ who: '角色', text: prior.content }));
    }
  });

  it('speaks only the selected visible statement when answering a question about earlier dialogue', async () => {
    const actor = createTestCharacter({ id: 'actor' });
    const chat = createTestChat({ id: 'recall', type: 'direct', memberIds: [actor.id] });
    const line = (content: string, timestamp: number, type: 'user' | 'ai' = 'ai'): Message => ({
      id: String(timestamp), chatId: chat.id, type, senderId: type === 'ai' ? actor.id : 'user', senderName: '',
      content, timestamp, emotion: 0, isDeleted: false,
    });
    const question = line('你刚才说排练结束后在做什么来着？', 500, 'user');
    const situation = buildAvatarCallSituation({ chat, character: actor, characters: [actor], knownConversations: [], now: 700, messages: [
      line('下午排练结束了。我在收拾琴包。', 100),
      { ...line('私下说的原话。', 200), metadata: { visibility: 'private' } },
      line('我在玻璃展厅呢。', 300),
      line('我以为你已经收好了。', 400, 'user'),
      question,
      line('那现在呢？', 600, 'user'),
    ] });
    const generate = vi.mocked(generateJsonResponse);
    generate.mockResolvedValueOnce('{"verdict":"keep","history":true,"activityClaims":[]}')
      .mockResolvedValueOnce('{"source":2}');
    const draft = '我到玻璃展厅之前已经把琴包收好了。';
    await expect(reviewAvatarCallReply({
      api: DEFAULT_API_CONFIG, situation, draft, callerTurn: question, action: '指向收好的琴包',
    })).resolves.toEqual({ line: '我当时说的是，“我在收拾琴包。”' });
    const sourceRequest = generate.mock.lastCall![2][0].content;
    expect(JSON.parse(sourceRequest)).toEqual({
      question: question.content,
      statements: [
        { source: 1, timestamp: 100, statement: '下午排练结束了。我在收拾琴包。', sentence: '下午排练结束了。' },
        { source: 2, timestamp: 100, statement: '下午排练结束了。我在收拾琴包。', sentence: '我在收拾琴包。' },
        { source: 3, timestamp: 300, statement: '我在玻璃展厅呢。', sentence: '我在玻璃展厅呢。' },
      ],
    });
  });

  it('allows an established shared memory to support a recollection beyond recent dialogue', async () => {
    const memory = '上次答应把银杏叶书签留给来电者，仍收着。';
    const secret = '没有对来电者透露的旧信。';
    const actor = createTestCharacter({ id: 'actor', memory: {
      shortTermSummary: '', longTerm: [memory, secret], secrets: [secret], obsessions: [], tabooTopics: [], userMemories: [],
    } });
    const chat = createTestChat({ type: 'direct', memberIds: [actor.id] });
    const prior: Message = {
      id: 'old-line', chatId: chat.id, type: 'ai', senderId: actor.id, senderName: actor.name,
      content: '对了，银杏叶书签还给你留着。', timestamp: 100, emotion: 0, isDeleted: false,
    };
    const question: Message = {
      ...prior, id: 'caller-line', type: 'user', senderId: 'user', senderName: '',
      content: '你那边在忙什么？上次说留给我的小东西是什么来着？', timestamp: 200,
    };
    const situation = buildAvatarCallSituation({ chat, character: actor, characters: [actor], messages: [prior, question], knownConversations: [] });
    const updatedActor = { ...actor, memory: { ...actor.memory, longTerm: ['上次答应把木质书夹留给来电者。'] } };
    const updatedSituation = buildAvatarCallSituation({
      chat, character: updatedActor, characters: [updatedActor], messages: [prior, question], knownConversations: [],
    });
    expect(updatedSituation.reactionKey).not.toBe(situation.reactionKey);
    expect(updatedSituation.activityKey).toBe(situation.activityKey);
    const generate = vi.mocked(generateJsonResponse);
    const decision = '{"verdict":"keep","history":true,"activityClaims":[]}';
    const options = { api: DEFAULT_API_CONFIG, situation, callerTurn: question, draft: '我有点忙。是银杏叶书签，我还给你留着。' };
    generate.mockResolvedValueOnce(decision).mockResolvedValueOnce(JSON.stringify({
      supported: true, quotes: [], memoryQuotes: [memory],
    }));
    const accepted = await reviewAvatarCallReply(options);
    expect(accepted?.citedMemoryStillSupported?.(situation)).toBe(true);
    expect(accepted?.citedMemoryStillSupported?.(updatedSituation)).toBe(false);
    expect(accepted?.citedMemoryStillSupported?.({ ...updatedSituation, memoryEvidence: [memory] })).toBe(true);
    expect(generate.mock.lastCall?.[3]?.aiUsage?.label).toBe('通话历史依据校验');
    expect(JSON.parse(generate.mock.lastCall![2][0].content).memoryEvidence).toEqual([memory]);
    const withStorageClaim = `${options.draft}我把它夹在记事本里了。`;
    generate.mockResolvedValueOnce(decision)
      .mockResolvedValueOnce('{"supported":false,"quotes":[],"memoryQuotes":[]}')
      .mockResolvedValueOnce(JSON.stringify({ verdict: 'revise', history: true, line: options.draft, activityClaims: [] }))
      .mockResolvedValueOnce(JSON.stringify({ supported: true, quotes: [], memoryQuotes: [memory] }));
    const revised = await reviewAvatarCallReply({ ...options, draft: withStorageClaim });
    expect(revised?.line).toBe(options.draft);
    expect(revised?.citedMemoryStillSupported?.(updatedSituation)).toBe(false);
    generate.mockResolvedValueOnce(decision).mockResolvedValueOnce(JSON.stringify({
      supported: true, quotes: [], memoryQuotes: [secret],
    }));
    await expect(reviewAvatarCallReply(options)).rejects.toThrow('未能完成事实校验');
  });

  it('offers only assets from messages shared with the caller', () => {
    const messageWithAsset = (id: string, metadata: NonNullable<Message['metadata']> = {}): Message => ({
      id, chatId: 'call', type: 'ai', senderId: 'actor', senderName: '角色', timestamp: 1, content: id, emotion: 0,
      isDeleted: false, metadata: { ...metadata,
        attachments: [{ id, kind: 'image', status: 'ready', url: `/fixture/${id}.jpg`, altText: id, createdAt: 1, updatedAt: 1 }] },
    });
    expect(collectAvatarSceneAssets([
      messageWithAsset('shared'),
      messageWithAsset('private', { visibility: 'private' }),
      messageWithAsset('withdrawn', { withdrawal: { withdrawn: true } }),
    ])).toEqual([{ url: '/fixture/shared.jpg', description: 'shared' }]);
  });

  it('uses the reference actually selected for the camera and does not retain an old framing after a switch', () => {
    const character = createTestCharacter({ visualIdentity: {
      primaryReferenceImageId: 'selected', referenceImages: [
        { id: 'alternate', assetId: 'asset-alt', isPrimary: true, url: '/uploads/alternate.jpg', label: '近景', createdAt: 1 },
        { id: 'selected', assetId: 'selected', url: '/uploads/selected.jpg', label: '双手在桌上的半身照 https://example.test/signed?token=secret', createdAt: 2 },
      ],
    } });
    expect(avatarCallPreview(character)).toBe('/uploads/selected.jpg');
    const [primary, other] = avatarCallImages(character);
    expect(avatarCallCamera(primary)).toBe('双手在桌上的半身照');
    expect(avatarCallPreview(character, other)).toBe('/uploads/alternate.jpg');
    expect(avatarCallCamera(other)).toBe('近景');
    const upload = { ...other, isPrimary: false, label: 'IMG_9981 private.JPEG' };
    expect(avatarCallCamera(upload)).toBeUndefined();
    const analyzed = { ...upload, visionDescription: '全身，双脚入镜' };
    expect(avatarCallCamera(analyzed)).toBe('全身，双脚入镜');
    expect(avatarCallCamera({ ...analyzed, label: '雨天' })).toBe('全身，双脚入镜');
    expect(avatarCallCamera(analyzed, {})).toBeUndefined();
    expect(collectAvatarSceneAssets([], { referenceImages: [upload] })).toEqual([]);
    expect(avatarCallCamera(primary, { description: '仅脸部特写' })).toBe('仅脸部特写');
    expect(avatarCallCamera(primary, {})).toBeUndefined();
    expect(collectAvatarSceneAssets([], character.visualIdentity, other.assetId)).toEqual([{
      url: '/uploads/selected.jpg', description: '双手在桌上的半身照', appearanceAssetId: 'selected',
    }]);
    expect(character.visualIdentity?.referenceImages?.[0].id).toBe('alternate');
  });

  it('keeps a voice avatar separate from a synchronized picture suitable for video', () => {
    const character = createTestCharacter({ avatar: '/uploads/voice.png', visualIdentity: { referenceImages: [] } });
    expect(avatarCallPreview(character)).toBe('/uploads/voice.png');
    expect(avatarCallImageIssue(avatarCallImages(character)[0])).toContain('单人参考图');
    const image = { id: 'image', assetId: 'image', url: '/uploads/still.png', mimeType: 'image/png', createdAt: 1 };
    expect(avatarCallImages({ ...character, visualReferenceImages: [image] })).toEqual([image]);
    expect(avatarCallImageIssue({ ...image, id: 'local-visual-1' })).toContain('同步');
    expect(avatarCallImageIssue({ ...image, mimeType: 'image/gif' })).toContain('PNG');
    expect(avatarCallImageIssue({ ...image, sizeBytes: 20_000_000 })).toContain('20 MB');
    expect(avatarCallImageIssue({ ...image, sizeBytes: 19_999_999 })).toBeUndefined();
  });

  it('separately checks the current situation before applying a clothing reference', async () => {
    const note = '要等对方到场再展示青蓝色夹克。';
    const character = createTestCharacter({ relationships: [{
      characterId: 'user', warmth: 70, competence: 40, trust: 80, threat: 0, note,
    }] });
    const chat = createTestChat({ type: 'direct', memberIds: [character.id] });
    const situation = buildAvatarCallSituation({ chat, character, characters: [character], messages: [], knownConversations: [] });
    const options = { situation, kind: 'garment' as const, description: '青蓝色夹克', profile: { ...imageProfile, type: 'text' as const }, signal: new AbortController().signal };
    vi.mocked(generateJsonWithAdapter).mockResolvedValueOnce('{"apply":false}').mockResolvedValueOnce('{"apply":true}');
    await expect(reviewAvatarCallReference(options)).resolves.toEqual({ apply: false, applyTransition: false });
    await expect(reviewAvatarCallReference(options)).resolves.toEqual({ apply: true, applyTransition: false });
    const request = vi.mocked(generateJsonWithAdapter).mock.lastCall?.[0];
    expect(JSON.parse(request!.messages[0].content)).toMatchObject({
      recentDialogue: [], callerRelationshipNote: note, candidate: { kind: 'garment', description: '青蓝色夹克' },
    });
    vi.mocked(generateJsonWithAdapter).mockResolvedValueOnce('{"apply":true,"applyTransition":true}');
    await expect(reviewAvatarCallReference({ ...options, kind: 'appearance', transition: '舱口短片' }))
      .resolves.toEqual({ apply: true, applyTransition: true });
  });
  it('plans an optional opening line using role context without inventing a caller message', async () => {
    const character = createTestCharacter({ speakingStyle: '熟人面前说话轻' });
    const chat = createTestChat({ type: 'direct', memberIds: [character.id] });
    const situation = buildAvatarCallSituation({ chat, character, characters: [character], messages: [], knownConversations: [] });
    const options = { situation, assets: [], profile: { ...imageProfile, type: 'text' as const }, signal: new AbortController().signal };
    vi.mocked(generateJsonWithAdapter).mockResolvedValueOnce('{"utterance":" 今天过来喝汤吗？ ","voiceStyle":"轻声问","voiceDelivery":{"pace":"slow","loudness":"soft"}}');
    await expect(planAvatarScene({ ...options, trigger: 'opening', camera: '脸部特写' })).resolves.toMatchObject({
      utterance: '今天过来喝汤吗？', voiceStyle: '轻声问', voiceDelivery: { pace: 'slow', loudness: 'soft' },
    });
    const request = vi.mocked(generateJsonWithAdapter).mock.lastCall?.[0];
    expect(request?.systemPrompt).toContain('角色此刻愿意分享的部分');
    expect(request?.systemPrompt).toContain('最关键的可见变化放在开头');
    expect(request?.systemPrompt).toContain('起声：轻笑');
    expect(request?.systemPrompt).toContain('提示不写入台词');
    expect(JSON.parse(request!.messages[0].content)).toMatchObject({
      trigger: 'opening', camera: '脸部特写', callerCamera: false, recentDialogue: [], character: { speakingStyle: '熟人面前说话轻' },
    });
    vi.mocked(generateJsonWithAdapter).mockResolvedValueOnce('{"utterance":{"text":"应被忽略"}}');
    await expect(planAvatarScene({ ...options, trigger: 'pause' })).resolves.toMatchObject({ utterance: undefined });
  });

  it('checks optional speech against the original context without using proposed scenery as evidence', async () => {
    const character = createTestCharacter();
    const chat = createTestChat({ type: 'direct', memberIds: [character.id] });
    const situation = buildAvatarCallSituation({ chat, character, characters: [character], messages: [], knownConversations: [] });
    const signal = new AbortController().signal;
    vi.mocked(generateJsonWithAdapter).mockResolvedValueOnce('{"scene":"虚构的笔记","action":"打开笔记","utterance":"我拿到你的信了。"}');
    const plan = await planAvatarScene({ situation, signal, assets: [], profile: { ...imageProfile, type: 'text' }, trigger: 'world-change', previousAction: '抬眼微笑' });
    const sceneRequest = vi.mocked(generateJsonWithAdapter).mock.lastCall![0];
    expect(JSON.parse(sceneRequest.messages[0].content).previousAction).toBe('抬眼微笑');
    expect(sceneRequest.systemPrompt).toContain('不能证明执行过');
    vi.mocked(generateJsonWithAdapter).mockResolvedValueOnce('{"grounded":"true","timely":true,"activityClaims":[]}');
    await expect(plan.reviewPerformance?.(signal, { transitionCompleted: false })).resolves.toEqual({ speech: false, action: false });
    const request = vi.mocked(generateJsonWithAdapter).mock.lastCall?.[0];
    expect(request?.signal).toBe(signal);
    expect(request?.messages[0].content).toContain('我拿到你的信了。');
    expect(request?.messages[0].content).not.toContain('虚构的笔记');
    expect(JSON.parse(request!.messages[0].content)).toMatchObject({
      actionCandidate: '打开笔记', visual: { transitionCompleted: false },
    });
    expect(plan.action).toBe('打开笔记');
    vi.mocked(generateJsonWithAdapter).mockResolvedValueOnce('{"grounded":true,"timely":false,"activityClaims":[]}');
    await expect(plan.reviewPerformance?.(signal)).resolves.toEqual({ speech: false, action: false });
    vi.mocked(generateJsonWithAdapter).mockResolvedValueOnce('{"grounded":true,"timely":true}');
    await expect(plan.reviewPerformance?.(signal)).resolves.toEqual({ speech: false, action: false });
    vi.mocked(generateJsonWithAdapter).mockResolvedValueOnce('{"grounded":true,"timely":true,"activityClaims":[]}');
    await expect(plan.reviewPerformance?.(signal)).resolves.toEqual({ speech: true, action: false });
  });

  it('retries malformed scene plans from the original context without executing any partial plan', async () => {
    const character = createTestCharacter();
    const chat = createTestChat({ type: 'direct', memberIds: [character.id] });
    const situation = buildAvatarCallSituation({ chat, character, characters: [character], messages: [], knownConversations: [] });
    const signal = new AbortController().signal;
    const options = { situation, signal, assets: [], profile: { ...imageProfile, type: 'text' as const }, trigger: 'opening' as const };
    const generate = vi.mocked(generateJsonWithAdapter);
    generate.mockResolvedValueOnce('{"action":"不应执行的旧动作"}\n{"asset":2}')
      .mockResolvedValueOnce('{"referenceKind":"background","asset":1}');

    await expect(planAvatarScene(options)).resolves.toMatchObject({ asset: 1, action: undefined });
    const [first, retry] = generate.mock.calls.slice(-2).map(([request]) => request);
    expect(retry.messages).toEqual(first.messages);
    expect(retry.systemPrompt).toContain('上次没有返回合法格式');
    expect(retry.systemPrompt).not.toContain('不应执行的旧动作');
    expect(retry.signal).toBe(signal);

    generate.mockResolvedValueOnce('[]').mockResolvedValueOnce('{"asset":1');
    const previousCalls = generate.mock.calls.length;
    await expect(planAvatarScene(options)).rejects.toBeInstanceOf(SyntaxError);
    expect(generate.mock.calls).toHaveLength(previousCalls + 2);
  });

  it('requires a verified source for an asserted completion before allowing opening speech', async () => {
    const character = createTestCharacter({ id: 'actor' });
    const now = 100_000;
    const completed = { id: 'complete', conversationId: 'call', kind: 'calendar_item_patch' as const,
      createdAt: now - 1000, actorIds: [character.id], summary: '琴已收好放入琴盒', visibility: 'public' as const,
      payload: { calendarItemId: 'instrument', title: '收好琴', status: 'completed', kind: 'activity', participantIds: [character.id] },
    };
    const ongoing = { ...completed, id: 'current', createdAt: now, summary: '正在整理琴包',
      payload: { ...completed.payload, calendarItemId: 'case', title: '整理琴包', status: 'in_progress' } };
    const makePlan = (completionVisibility?: 'public' | 'moderator_only') => {
      const chat = createTestChat({ id: 'call', type: 'direct', memberIds: [character.id],
        runtimeEventsV2: completionVisibility ? [{ ...completed, visibility: completionVisibility }, ongoing] : [ongoing] });
      const situation = buildAvatarCallSituation({ chat, character, characters: [character], messages: [], knownConversations: [], now });
      vi.mocked(generateJsonWithAdapter).mockResolvedValueOnce('{"utterance":"刚收完琴，你电话来得正好。"}');
      return planAvatarScene({ situation, assets: [], profile: { ...imageProfile, type: 'text' }, signal, trigger: 'opening' });
    };
    const signal = new AbortController().signal;
    const plan = await makePlan();
    const claimed = (source: string, quote: string) => JSON.stringify({ grounded: true, timely: true,
      activityClaims: [{ text: '刚收完琴', status: 'completed', source, quote }],
    });
    vi.mocked(generateJsonWithAdapter).mockResolvedValueOnce(claimed('ongoing', '正在整理琴包'));
    await expect(plan.reviewPerformance?.(signal)).resolves.toEqual({ speech: false, action: false });
    vi.mocked(generateJsonWithAdapter).mockResolvedValueOnce(claimed('completed', '琴已收好放入琴盒'));
    await expect(plan.reviewPerformance?.(signal)).resolves.toEqual({ speech: false, action: false });
    const privatePlan = await makePlan('moderator_only');
    vi.mocked(generateJsonWithAdapter).mockResolvedValueOnce(claimed('completed', '琴已收好放入琴盒'));
    await expect(privatePlan.reviewPerformance?.(signal)).resolves.toEqual({ speech: false, action: false });
    const confirmed = await makePlan('public');
    vi.mocked(generateJsonWithAdapter).mockResolvedValueOnce(claimed('completed', '琴已收好放入琴盒'));
    await expect(confirmed.reviewPerformance?.(signal)).resolves.toEqual({ speech: true, action: false });
  });

  it('keeps a supported gesture when speech is rejected and checks an action-only claim', async () => {
    const character = createTestCharacter();
    const chat = createTestChat({ type: 'direct', memberIds: [character.id] });
    const situation = buildAvatarCallSituation({ chat, character, characters: [character], messages: [], knownConversations: [] });
    const signal = new AbortController().signal;
    const options = { situation, assets: [], profile: { ...imageProfile, type: 'text' as const }, signal, trigger: 'opening' as const };
    const model = vi.mocked(generateJsonWithAdapter);
    model.mockResolvedValueOnce('{"utterance":"我正好收完琴。","action":"朝镜头轻轻点头"}');
    const greeting = await planAvatarScene(options);
    model.mockResolvedValueOnce('{"grounded":false,"timely":true,"activityClaims":[],"actionGrounded":true,"actionActivityClaims":[]}');
    await expect(greeting.reviewPerformance?.(signal)).resolves.toEqual({ speech: false, action: true });
    model.mockResolvedValueOnce('{"action":"看向刚装好琴的盒子"}');
    const actionOnly = await planAvatarScene(options);
    model.mockResolvedValueOnce('{"grounded":false,"timely":false,"activityClaims":[],"actionGrounded":true,"actionActivityClaims":[{"text":"刚装好琴","status":"completed","source":"completed","quote":"琴已装进琴盒"}]}');
    await expect(actionOnly.reviewPerformance?.(signal, { camera: '脸部特写', transitionCompleted: false }))
      .resolves.toEqual({ speech: false, action: false });
  });

  it('requires current evidence for continuing to hold an object while allowing new contact', async () => {
    const character = createTestCharacter({ id: 'actor', presence: { status: 'online', activity: '调整木制展架', updatedAt: 100 } });
    const chat = createTestChat({ id: 'call', type: 'direct', memberIds: [character.id] });
    const dialogue = (id: string, content: string, type: 'ai' | 'user' = 'ai'): Message => ({
      id, chatId: chat.id, senderId: type === 'ai' ? character.id : 'user', type, senderName: '', content,
      timestamp: id === 'last' ? 300 : 200, emotion: 0, isDeleted: false,
    });
    const situation = (messages: Message[]) => buildAvatarCallSituation({ chat, character, characters: [character], messages, knownConversations: [], now: 400 });
    const nearby = dialogue('nearby', '木楔在我手边。');
    const holding = dialogue('last', '我正扶着桌面的木楔。');
    const action = '抬眼看镜头，手仍扶着桌面的木楔。';
    const signal = new AbortController().signal;
    const model = vi.mocked(generateJsonWithAdapter);
    for (const [messages, candidate, approved] of [
      [[nearby], action, false],
      [[nearby, dialogue('last', '你还扶着桌面的木楔吗？', 'user')], action, false],
      [[nearby, dialogue('last', '我没有扶着桌面的木楔。')], action, false],
      [[nearby, holding], action, true],
      [[nearby], '伸手扶住桌面的木楔。', true],
    ] as const) {
      const context = situation([...messages]);
      model.mockResolvedValueOnce(JSON.stringify({ utterance: '到了？', action: candidate }));
      const reaction = await planAvatarScene({ situation: context, assets: [], profile: { ...imageProfile, type: 'text' }, signal, trigger: 'opening' });
      model.mockResolvedValueOnce('{"grounded":true,"timely":true,"activityClaims":[],"actionGrounded":true,"actionActivityClaims":[]}');
      await expect(reaction.reviewPerformance?.(signal)).resolves.toEqual({ speech: true, action: approved });
    }
    vi.mocked(generateJsonResponse).mockResolvedValueOnce('{"verdict":"keep","history":false,"activityClaims":[],"actionGrounded":true,"actionActivityClaims":[]}');
    await expect(reviewAvatarCallReply({ api: DEFAULT_API_CONFIG, situation: situation([nearby]), draft: '到了？', action }))
      .resolves.toEqual({ actionAllowed: false });
  });

  it('rechecks the exact opening revision after removing an invented activity milestone', async () => {
    const character = createTestCharacter({ presence: { status: 'online', activity: '核对观测记录', locationHint: '观测舱', updatedAt: 1 } });
    const chat = createTestChat({ type: 'direct', memberIds: [character.id] });
    const situation = buildAvatarCallSituation({ chat, character, characters: [character], messages: [], knownConversations: [], now: 2 });
    const signal = new AbortController().signal;
    const model = vi.mocked(generateJsonWithAdapter);
    const options = { situation, assets: [], profile: { ...imageProfile, type: 'text' as const }, signal, trigger: 'opening' as const };
    const utterance = '喂，来得正好。我这边快核对完了。';
    const openingRevision = '喂，来得正好。';
    const draft = JSON.stringify({ utterance, action: '朝镜头轻轻点头' });
    model.mockResolvedValueOnce(draft);
    const opening = await planAvatarScene(options);
    const rejection = { grounded: false, timely: false, openingRevision,
      activityClaims: [{ text: '快核对完了', status: 'ongoing', source: null, quote: null }],
      actionGrounded: true, actionActivityClaims: [] };
    const approvedRevision = { grounded: true, timely: true, activityClaims: [] };
    const approval = JSON.stringify({ ...approvedRevision, actionGrounded: true, actionActivityClaims: [] });
    model.mockResolvedValueOnce(JSON.stringify(rejection)).mockResolvedValueOnce(approval);
    await expect(opening.reviewPerformance?.(signal)).resolves.toEqual({ speech: true, action: true, line: openingRevision });
    const review = model.mock.lastCall![0];
    expect(review.aiUsage?.label).toBe('通话开场改稿复核');
    const input = JSON.parse(review.messages[0].content);
    expect(input).toMatchObject({ utterance: openingRevision, trigger: 'opening', activityEvidence: { ongoing: ['核对观测记录'] } });
    expect(input.actionCandidate).toBe('朝镜头轻轻点头');
    expect(review.messages[0].content).not.toContain('快核对完了');

    model.mockResolvedValueOnce(JSON.stringify({ grounded: true, timely: false,
      activityClaims: [{ text: '我这边快核对完了', status: 'ongoing', source: 'ongoing', quote: '核对观测记录' }],
      actionGrounded: true, actionActivityClaims: [] })).mockResolvedValueOnce(approval);
    await expect(opening.reviewPerformance?.(signal)).resolves.toEqual({ speech: true, action: true, line: openingRevision });
    expect(JSON.parse(model.mock.lastCall![0].messages[0].content).utterance).toBe(openingRevision);

    for (const verdict of [{ actionGrounded: false, actionActivityClaims: [] }, {}]) {
      model.mockResolvedValueOnce(JSON.stringify(rejection)).mockResolvedValueOnce(JSON.stringify({ ...approvedRevision, ...verdict }));
      await expect(opening.reviewPerformance?.(signal)).resolves.toEqual({ speech: true, action: false, line: openingRevision });
    }

    model.mockResolvedValueOnce(JSON.stringify(rejection)).mockResolvedValueOnce('{"grounded":true,"timely":false,"activityClaims":[]}');
    await expect(opening.reviewPerformance?.(signal)).resolves.toEqual({ speech: false, action: true });
    model.mockResolvedValueOnce(JSON.stringify(rejection)).mockResolvedValueOnce('无效的复核结果');
    await expect(opening.reviewPerformance?.(signal)).resolves.toEqual({ speech: false, action: true });
    model.mockResolvedValueOnce(JSON.stringify(rejection));
    await expect(opening.reviewPerformance?.(signal, undefined, () => false)).resolves.toEqual({ speech: false, action: true });
    expect(model.mock.lastCall![0].aiUsage?.label).toBe('通话主动发言校验');

    model.mockResolvedValueOnce(draft).mockResolvedValueOnce(JSON.stringify(rejection));
    const pause = await planAvatarScene({ ...options, trigger: 'pause' });
    await expect(pause.reviewPerformance?.(signal)).resolves.toEqual({ speech: false, action: true });
    expect(model.mock.lastCall![0].aiUsage?.label).toBe('通话主动发言校验');
  });

  it('accepts a greeting with an explicitly neutral annotation while rejecting its separate action', async () => {
    const character = createTestCharacter();
    const chat = createTestChat({ type: 'direct', memberIds: [character.id] });
    const situation = buildAvatarCallSituation({ chat, character, characters: [character], messages: [], knownConversations: [] });
    const signal = new AbortController().signal;
    const model = vi.mocked(generateJsonWithAdapter);
    model.mockResolvedValueOnce('{"utterance":"你打来啦。你那边怎么样？","action":"看向刚装好琴的盒子"}');
    const plan = await planAvatarScene({ situation, assets: [], profile: { ...imageProfile, type: 'text' }, signal, trigger: 'opening' });
    model.mockResolvedValueOnce(JSON.stringify({ grounded: true, timely: true, actionGrounded: false,
      activityClaims: [{ text: '你那边怎么样', status: null, source: null, quote: null }],
      actionActivityClaims: [{ text: '刚装好琴', status: 'completed', source: null, quote: null }],
    }));
    await expect(plan.reviewPerformance?.(signal)).resolves.toEqual({ speech: true, action: false });
  });

  it.each(['刚核到一半', '还差最后一页', '还有一点没核完', '只剩一点没核完', '正在核对最后一摞'])('requires a quote to support the claimed progress: %s', async (detail) => {
    const character = createTestCharacter();
    const chat = createTestChat({ type: 'direct', memberIds: [character.id] });
    const signal = new AbortController().signal;
    const profile = { ...imageProfile, type: 'text' as const };
    const model = vi.mocked(generateJsonWithAdapter);
    const utterance = `观测记录${detail}。`;
    for (const quote of ['核对观测记录', `观测记录${detail}`]) {
      const speaker = { ...character, presence: {
        status: 'online' as const, activity: quote, locationHint: '观测舱', updatedAt: 100,
      } };
      const situation = buildAvatarCallSituation({ chat, character: speaker, characters: [speaker], messages: [], knownConversations: [], now: 100 });
      model.mockResolvedValueOnce(JSON.stringify({ utterance }));
      const plan = await planAvatarScene({ situation, signal, assets: [], profile, trigger: 'opening' });
      model.mockResolvedValueOnce(JSON.stringify({ grounded: true, timely: true,
        activityClaims: [{ text: detail, status: 'ongoing', source: 'ongoing', quote }],
      }));
      await expect(plan.reviewPerformance?.(signal)).resolves.toEqual({
        speech: quote === `观测记录${detail}`, action: false,
      });
    }
  });

  it('reviews a revised opening when the quoted activity omits that it is the final batch', async () => {
    const activity = '核对材料清单';
    const character = createTestCharacter({ presence: { status: 'online', activity, updatedAt: 1 } });
    const chat = createTestChat({ type: 'direct', memberIds: [character.id] });
    const situation = buildAvatarCallSituation({ chat, character, characters: [character], messages: [], knownConversations: [], now: 2 });
    const unsupported = '我这边还在核对最后一摞材料';
    const openingRevision = '哟，来啦？你先说，是到门口了，还是已经在往桥那边走了？';
    const model = vi.mocked(generateJsonWithAdapter);
    model.mockResolvedValueOnce(JSON.stringify({ utterance: `哟，来啦？${unsupported}，你先说，是到门口了，还是已经在往桥那边走了？` }));
    const signal = new AbortController().signal;
    const plan = await planAvatarScene({ situation, assets: [], profile: { ...imageProfile, type: 'text' }, signal, trigger: 'opening' });
    model.mockResolvedValueOnce(JSON.stringify({ grounded: false, timely: true, openingRevision,
      activityClaims: [{ text: unsupported, status: 'ongoing', source: 'ongoing', quote: activity }],
    })).mockResolvedValueOnce('{"grounded":true,"timely":true,"activityClaims":[]}');
    await expect(plan.reviewPerformance?.(signal)).resolves.toEqual({ speech: true, action: false, line: openingRevision });
    expect(JSON.parse(model.mock.lastCall![0].messages[0].content).utterance).toBe(openingRevision);
  });

  it('checks progress in the spoken clause when the reviewer quotes only its activity name', async () => {
    const model = vi.mocked(generateJsonWithAdapter);
    const signal = new AbortController().signal;
    const profile = { ...imageProfile, type: 'text' as const };
    const utterance = '喂，来得正好。观测记录快核对完了。';
    for (const [activity, allowed] of [['核对观测记录', false], ['观测记录接近完成', true]] as const) {
      const character = createTestCharacter({ presence: { status: 'online', activity, locationHint: '观测舱', updatedAt: 1 } });
      const chat = createTestChat({ type: 'direct', memberIds: [character.id] });
      const situation = buildAvatarCallSituation({ chat, character, characters: [character], messages: [], knownConversations: [], now: 2 });
      model.mockResolvedValueOnce(JSON.stringify({ utterance, action: '朝镜头轻轻点头' }));
      const plan = await planAvatarScene({ situation, signal, assets: [], profile, trigger: 'opening' });
      model.mockResolvedValueOnce(JSON.stringify({ grounded: true, timely: true, actionGrounded: true, actionActivityClaims: [],
        activityClaims: [{ text: '观测记录', status: 'ongoing', source: 'ongoing', quote: activity }],
      }));
      if (!allowed) model.mockResolvedValueOnce('{"grounded":true,"timely":true,"activityClaims":[],"actionGrounded":true,"actionActivityClaims":[]}');
      await expect(plan.reviewPerformance?.(signal)).resolves.toEqual(allowed
        ? { speech: true, action: true } : { speech: true, action: true, line: '喂，来得正好。' });
    }
  });

  it('does not use the number already processed as evidence for the amount remaining', async () => {
    const generate = vi.mocked(generateJsonResponse);
    const character = createTestCharacter({ presence: { status: 'online', activity: '观测记录已核对三页', updatedAt: 1 } });
    const chat = createTestChat({ type: 'direct', memberIds: [character.id] });
    const situation = buildAvatarCallSituation({ chat, character, characters: [character], messages: [], knownConversations: [], now: 2 });
    const draft = '观测记录还差三页。';
    generate.mockResolvedValueOnce(JSON.stringify({ verdict: 'keep', history: false,
      activityClaims: [{ text: '观测记录', status: 'ongoing', source: 'ongoing', quote: '观测记录已核对三页' }] }))
      .mockResolvedValueOnce('{"verdict":"revise","history":false,"line":"我还在核对观测记录。","activityClaims":[]}');
    await expect(reviewAvatarCallReply({ api: DEFAULT_API_CONFIG, situation, draft })).resolves.toEqual({ line: '我还在核对观测记录。' });
    expect(JSON.parse(generate.mock.lastCall![2][0].content).rejected).toEqual({
      line: draft, unsupportedParts: ['观测记录还差三页'],
    });
  });

  it('sends a short confirmation question to the opening reviewer without treating it as a recorded fact', async () => {
    const model = vi.mocked(generateJsonWithAdapter);
    const character = createTestCharacter();
    const chat = createTestChat({ type: 'direct', memberIds: [character.id] });
    const situation = buildAvatarCallSituation({ chat, character, characters: [character], messages: [], knownConversations: [] });
    const signal = new AbortController().signal;
    const utterance = '喂，到了？';
    model.mockResolvedValueOnce(JSON.stringify({ utterance }));
    const plan = await planAvatarScene({ situation, assets: [], profile: { ...imageProfile, type: 'text' }, signal, trigger: 'opening' });
    model.mockResolvedValueOnce('{"grounded":true,"timely":true,"activityClaims":[]}');
    await expect(plan.reviewPerformance?.(signal)).resolves.toEqual({ speech: true, action: false });
    expect(model.mock.lastCall![0].systemPrompt).toContain('允许对方回答还没到');
    expect(model.mock.lastCall![0].systemPrompt).toContain('这个前提需要证据');
  });
});

describe('avatar call backgrounds', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('keeps the current picture when there is no asset and image generation is off', async () => {
    await expect(prepareAvatarCallBackground({
      chatId: 'call-no-image', plan: { scene: '一间厨房', asset: 99 }, assets: [], signal: new AbortController().signal,
    })).resolves.toBeUndefined();
    expect(generateImageWithAdapter).not.toHaveBeenCalled();
  });

  it('does not transfer or cache a generated picture that finishes after a call ends', async () => {
    const abort = new AbortController();
    vi.mocked(generateImageWithAdapter).mockImplementation(async () => {
      abort.abort();
      return [{ mimeType: 'image/png', dataUrl: 'data:image/png;base64,AA==' }];
    });
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const plan = { scene: '一间带窗户的厨房' };
    await expect(prepareAvatarCallBackground({
      chatId: 'call-ended', plan, assets: [], imageProfile, signal: abort.signal,
    })).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).not.toHaveBeenCalled();
    await expect(prepareAvatarCallBackground({
      chatId: 'call-ended', plan, assets: [], signal: new AbortController().signal,
    })).resolves.toBeUndefined();
  });

  it('shares one image generation for the same in-progress call and scene', async () => {
    const abort = new AbortController();
    vi.mocked(generateImageWithAdapter).mockImplementation(async () => {
      abort.abort();
      return [{ mimeType: 'image/png', dataUrl: 'data:image/png;base64,AA==' }];
    });
    const options = { chatId: 'call-shared-generation', plan: { scene: '带天窗的排练房' }, assets: [], imageProfile, signal: abort.signal };
    const results = await Promise.allSettled([prepareAvatarCallBackground(options), prepareAvatarCallBackground(options)]);
    expect(generateImageWithAdapter).toHaveBeenCalledTimes(1);
    expect(results).toEqual(Array.from({ length: 2 }, () => ({ status: 'rejected', reason: expect.objectContaining({ name: 'AbortError' }) })));
  });

  it('uses the new call’s image when redialing before the canceled generation settles', async () => {
    const firstCall = new AbortController();
    const secondCall = new AbortController();
    const oldImage = [{ mimeType: 'image/png', dataUrl: 'data:image/png;base64,AA==' }];
    const newImage = [{ mimeType: 'image/png', dataUrl: 'data:image/png;base64,AQ==' }];
    let finishFirstGeneration!: (images: typeof oldImage) => void;
    const firstGeneration = new Promise<typeof oldImage>((resolve) => { finishFirstGeneration = resolve; });
    const generate = vi.mocked(generateImageWithAdapter)
      .mockReturnValueOnce(firstGeneration)
      .mockResolvedValueOnce(newImage);
    const fetch = vi.fn().mockResolvedValue(new Response(new Blob()));
    const encodedNewImage = 'data:image/jpeg;base64,Ag==';
    vi.stubGlobal('window', { location: { href: 'https://example.test', origin: 'https://example.test' } });
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 640, height: 360, close: vi.fn() }));
    vi.stubGlobal('document', { createElement: () => ({
      getContext: () => ({ drawImage: vi.fn() }),
      toDataURL: () => encodedNewImage,
    }) });
    const options = { chatId: 'call-scene-redial', plan: { scene: '蓝色海洋观测室' }, assets: [], imageProfile };

    const canceled = prepareAvatarCallBackground({ ...options, signal: firstCall.signal });
    await vi.waitFor(() => expect(generate).toHaveBeenCalledOnce());
    firstCall.abort();
    const rejected = expect(canceled).rejects.toMatchObject({ name: 'AbortError' });
    await expect(prepareAvatarCallBackground({ ...options, signal: secondCall.signal })).resolves.toBe(encodedNewImage);
    finishFirstGeneration(oldImage);
    await rejected;
    await expect(prepareAvatarCallBackground({
      ...options, imageProfile: undefined, signal: new AbortController().signal,
    })).resolves.toBe(encodedNewImage);
    expect(generate).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(new URL(newImage[0].dataUrl), { signal: secondCall.signal });
  });

  it('stops sending new scenes to an exhausted image profile for the current call', async () => {
    const quota = Object.assign(new Error('图片供应商额度不足'), { diagnostic: { code: 'AI_IMAGE_UPSTREAM_BALANCE_INSUFFICIENT' } });
    const transient = new Error('图片服务暂时无法连接');
    vi.mocked(generateImageWithAdapter).mockRejectedValueOnce(quota).mockRejectedValue(transient);
    const options = { chatId: 'call-image-quota', plan: { scene: '海洋观测室' }, assets: [], imageProfile, signal: new AbortController().signal };
    const nextScene = { ...options, plan: { scene: '山顶天文台' } };

    await expect(prepareAvatarCallBackground(options)).rejects.toBe(quota);
    await expect(prepareAvatarCallBackground(nextScene)).resolves.toBeUndefined();
    expect(generateImageWithAdapter).toHaveBeenCalledTimes(1);

    await expect(prepareAvatarCallBackground({ ...nextScene, imageProfile: { ...imageProfile, id: 'another-profile' } })).rejects.toBe(transient);
    const nextCall = { ...options, signal: new AbortController().signal };
    await expect(prepareAvatarCallBackground(nextCall)).rejects.toBe(transient);
    await expect(prepareAvatarCallBackground(nextCall)).rejects.toBe(transient);
    expect(generateImageWithAdapter).toHaveBeenCalledTimes(4);
  });

  it('does not cache the background if a call ends while the encoded image is being handed back', async () => {
    const abort = new AbortController();
    const image = { width: 640, height: 360, close: vi.fn() };
    vi.mocked(generateImageWithAdapter).mockResolvedValue([{ mimeType: 'image/png', dataUrl: 'data:image/png;base64,AA==' }]);
    vi.stubGlobal('window', { location: { href: 'https://example.test', origin: 'https://example.test' } });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new Blob())));
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(image));
    vi.stubGlobal('document', { createElement: () => ({
      getContext: () => ({ drawImage: vi.fn() }),
      toDataURL: () => {
        queueMicrotask(() => abort.abort());
        return 'data:image/jpeg;base64,AA==';
      },
    }) });
    const options = { chatId: 'call-ended-at-encode', plan: { scene: '有白墙的观测室' }, assets: [] };
    await expect(prepareAvatarCallBackground({ ...options, imageProfile, signal: abort.signal }))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(image.close).toHaveBeenCalledOnce();
    await expect(prepareAvatarCallBackground({ ...options, signal: new AbortController().signal }))
      .resolves.toBeUndefined();
  });

  it.each(['existing', 'generated'])('keeps a late %s picture out of the wrong scene and reuses generated media in the same call', async (source) => {
    let current = true;
    const signal = new AbortController().signal;
    const image = { width: 640, height: 360, close: vi.fn() };
    vi.mocked(generateImageWithAdapter).mockResolvedValue([{ mimeType: 'image/png', dataUrl: 'data:image/png;base64,AA==' }]);
    vi.stubGlobal('window', { location: { href: 'https://example.test', origin: 'https://example.test' } });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new Blob())));
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(image));
    vi.stubGlobal('document', { createElement: () => ({
      getContext: () => ({ drawImage: vi.fn() }),
      toDataURL: () => {
        queueMicrotask(() => { current = false; });
        return 'data:image/jpeg;base64,AA==';
      },
    }) });
    const options = { chatId: `call-stale-${source}`, plan: { scene: '临时活动场地' }, assets: [], signal };
    const request = source === 'existing'
      ? { ...options, plan: { asset: 1 }, assets: [{ url: 'https://assets.example.test/venue.jpg', description: '临时活动场地' }] }
      : { ...options, imageProfile };

    await expect(prepareAvatarCallBackground({ ...request, isCurrent: () => current })).resolves.toBeUndefined();
    expect(image.close).toHaveBeenCalledOnce();
    expect(signal.aborted).toBe(false);
    await expect(prepareAvatarCallBackground({ ...options, isCurrent: () => current })).resolves.toBeUndefined();
    await expect(prepareAvatarCallBackground({ ...options, signal: new AbortController().signal })).resolves.toBeUndefined();
    current = true;
    await expect(prepareAvatarCallBackground({ ...options, isCurrent: () => current }))
      .resolves.toBe(source === 'generated' ? 'data:image/jpeg;base64,AA==' : undefined);
    expect(generateImageWithAdapter).toHaveBeenCalledTimes(source === 'generated' ? 1 : 0);
  });
});
