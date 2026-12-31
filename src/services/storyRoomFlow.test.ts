import { describe, expect, it } from 'vitest';
import { normalizeConversation } from '../types/chat';
import { buildChatRenderItems } from '../components/chat/chatRenderModel';
import { getNarrativeDisplayBlocks, getNarrativeParagraphBlocks } from '../components/chat/messageBubblePresentation';
import { buildVisibleStoryBranchOptions, findVisibleStoryChoiceSourceMessage, getStoryTailStatus } from '../pages/chatDetailStoryHelpers';
import { buildStoryBranchOptions, getStoryChoiceGateState } from './storyChoices';
import { runSessionActionExecutor } from './sessionActionExecutors/sessionActionExecutorRegistry';
import { STORY_ENGINE } from './engines/storyEngine';
import { buildNarrativeTurnFromStoryEvents, buildStoryAssetPrompt, buildStoryEventsVisibleText, evaluateStoryEventQuality, getStoryChoicesFromEvents, normalizeStoryEvents } from './narrativeRuntime';
import type { GroupChat } from '../types/chat';
import type { Message, StoryAssetMetadata, StoryEvent } from '../types/message';

function buildStoryChat(): GroupChat {
  return normalizeConversation({
    id: 'story-flow',
    type: 'group',
    mode: 'scripted_play',
    sessionKind: { family: 'conversation', scenarioId: 'story-reader', surfaceProfile: 'hybrid', topology: 'group' },
    modeConfig: { freeSpeaking: true, allowInterruptions: true, allowPrivateThreads: false, allowDirectorInterventions: true, showRoleActions: false },
    modeState: { phase: 'free' },
    name: '旧医院故事',
    topic: '雨夜旧医院',
    style: 'roleplay',
    runtimeEvolutionIntensity: 'slow',
    memberIds: ['lin', 'nurse'],
    speed: 1,
    isActive: true,
    allowIntervention: true,
    topicSeed: '',
    scenarioState: {
      phase: 'scene',
      sceneBeatCount: 3,
      choiceEpoch: 1,
      branches: [],
      openQuestions: ['旧医院为什么停电？'],
      clues: [],
      stakes: [],
      relationshipShifts: [],
      choiceHistory: [],
    },
    worldState: { phase: 'warming', mood: '', focus: '', recentEvent: '', conflictAxes: [] },
    governance: { ownerCharacterId: null, adminCharacterIds: [], autoModeration: false, allowMute: true, allowPrivateThreads: false },
    dramaRules: { allowCliques: false, allowMockery: false, allowAlliances: true, allowContempt: false },
    directorControls: { allowSpeakAs: true, allowDirectorMode: true, allowEventInjection: true, allowForcedReply: true },
    createdAt: 1,
    updatedAt: 1,
    lastMessageAt: 1,
  });
}

function message(overrides: Partial<Message>): Message {
  return {
    id: 'message-1',
    chatId: 'story-flow',
    type: 'ai',
    senderId: 'narrator',
    senderName: '旁白',
    content: '',
    emotion: 0,
    timestamp: 1,
    isDeleted: false,
    ...overrides,
  };
}

function storyEventMessage(
  chat: GroupChat,
  overrides: Partial<Message> & { metadata?: Message['metadata'] },
  events: StoryEvent[],
): Message {
  const normalizedEvents = normalizeStoryEvents(events);
  const visibleText = buildStoryEventsVisibleText(normalizedEvents, [
    { id: 'lin', name: '林医生' },
    { id: 'nurse', name: '护士' },
  ] as never);
  const narrativeTurn = buildNarrativeTurnFromStoryEvents({
    conversation: chat,
    events: normalizedEvents,
    characters: [
      { id: 'lin', name: '林医生' },
      { id: 'nurse', name: '护士' },
    ] as never,
  });
  return message({
    ...overrides,
    content: overrides.content ?? visibleText,
    metadata: {
      ...(overrides.metadata || {}),
      storyEvents: normalizedEvents,
      storyChoices: getStoryChoicesFromEvents(normalizedEvents),
      narrativeTurn: narrativeTurn || undefined,
    },
  });
}

function buildStoryAssets(overrides: Partial<StoryAssetMetadata> = {}): StoryAssetMetadata {
  return {
    currentScene: overrides.currentScene === null ? null : {
      location: '旧医院走廊',
      time: '雨夜',
      presentActorIds: ['lin', 'nurse'],
      visibleThreat: '档案室门后仍有人活动',
      summary: '林医生与护士在旧医院档案室外追查停电与失踪名单。',
      ...(overrides.currentScene || {}),
    },
    openQuestions: overrides.openQuestions || ['停电时进入档案室的人是谁？'],
    clues: overrides.clues || ['档案室门锁留下新鲜使用痕迹'],
    stakes: overrides.stakes || ['追查会惊动门后的人'],
    relationshipShifts: overrides.relationshipShifts || [],
    ...(overrides.chapterMemory ? { chapterMemory: overrides.chapterMemory } : {}),
    ...(overrides.storyGoal ? { storyGoal: overrides.storyGoal } : {}),
    ...(overrides.storySituation ? { storySituation: overrides.storySituation } : {}),
  };
}

async function commitStoryMessage(chat: GroupChat, message: Message): Promise<GroupChat> {
  const commit = await STORY_ENGINE.onMessageCommitted({
    conversation: chat,
    characters: [{ id: 'lin', name: '林医生' }, { id: 'nurse', name: '护士' }] as never,
    message,
  });
  return normalizeConversation({
    ...chat,
    scenarioState: { ...(chat.scenarioState || {}), ...(commit.chatPatch.scenarioState || {}) },
    worldState: { ...chat.worldState, ...(commit.chatPatch.worldState || {}) },
  });
}

function chooseStoryBranch(chat: GroupChat, branchLabel: string): GroupChat {
  const branch = chat.scenarioState?.branches?.find((item) => item.label === branchLabel);
  if (!branch) throw new Error(`Expected story branch: ${branchLabel}`);
  const action = runSessionActionExecutor(chat, {
    type: 'choose_story_branch',
    actorId: 'user',
    payload: { branchId: branch.branchId, prompt: branch.prompt },
  });
  if (!action?.chatPatch) throw new Error(`Expected branch action to produce a patch: ${branchLabel}`);
  return normalizeConversation({
    ...chat,
    scenarioState: { ...(chat.scenarioState || {}), ...(action.chatPatch.scenarioState || {}) },
    worldState: { ...chat.worldState, ...(action.chatPatch.worldState || {}) },
  });
}

function assertReadableStoryTurn(events: StoryEvent[], assets: StoryAssetMetadata, options: { minScore?: number; requireChoices?: boolean } = {}) {
  const quality = evaluateStoryEventQuality(events, assets);
  expect(quality.score).toBeGreaterThanOrEqual(options.minScore ?? 72);
  expect(quality.labels).toEqual(expect.arrayContaining(['has_narration', 'has_speech', 'concrete_scene', 'has_story_hook']));
  expect(quality.gaps).not.toContain('missing_narration');
  expect(quality.gaps).not.toContain('no_character_speech');
  expect(quality.gaps).not.toContain('weak_concrete_scene');
  expect(quality.gaps).not.toContain('missing_story_hook');
  if (options.requireChoices) {
    expect(quality.labels).toEqual(expect.arrayContaining(['has_choice_point', 'choices_have_tradeoffs']));
    expect(quality.gaps).not.toContain('choice_tradeoff_missing');
  }
}

function normalizedVisibleText(events: StoryEvent[]) {
  return buildStoryEventsVisibleText(normalizeStoryEvents(events), [
    { id: 'lin', name: '林医生' },
    { id: 'nurse', name: '护士' },
  ] as never).replace(/\s+/g, '');
}

describe('story room user flow', () => {
  it('never defaults to the main branch or lets an unnamed task select for the reader', () => {
    const chat = buildStoryChat();
    chat.scenarioState = { phase: 'choice', choiceEpoch: 2,
      branches: [{ branchId: 'main', label: '登船', status: 'available', choiceEpoch: 2 }] };
    const type = 'choose_story_branch';
    expect(runSessionActionExecutor(chat, { type, actorId: 'user', payload: {} })).toBeNull();
    expect(runSessionActionExecutor(chat, { type, payload: { branchId: 'main' } })).toBeNull();
    expect(runSessionActionExecutor(chat, { type, actorId: 'a', payload: { branchId: 'main', actorId: 'user' } })).toBeNull();
    expect(runSessionActionExecutor(chat, { type, actorId: 'user', payload: { branchId: 'main' } })
      ?.chatPatch?.scenarioState?.storyDirection).toBe('登船');
  });

  it('keeps choices, selection, consequence, auto-run readiness, and story assets coherent', async () => {
    const chat = buildStoryChat();
    const choiceMessage = storyEventMessage(chat, {
      id: 'choice-source',
      timestamp: 10,
      metadata: {
        storyAssets: buildStoryAssets({
          openQuestions: ['护士隐瞒了谁进入档案室？'],
          clues: ['墙上的新鲜血迹'],
          stakes: ['逼问可能激怒护士'],
        }),
      },
    }, [
      { type: 'narration', text: '门后到底是谁？墙上留下新鲜血迹，林医生开始怀疑护士隐瞒真相。' },
      { type: 'speech', characterId: 'lin', text: '你昨晚停电时，到底去了哪里？' },
      {
        type: 'choice_point',
        choices: [
          { label: '让林医生追问护士昨晚去向', prompt: '林医生逼问护士', intent: '逼问', risk: '激怒护士', reward: '得到停电线索' },
          { label: '让主角检查墙上的血迹', prompt: '主角检查血迹', intent: '探索', risk: '暴露位置', reward: '发现新证据' },
        ],
      },
    ]);

    const choiceCommit = await STORY_ENGINE.onMessageCommitted({
      conversation: chat,
      characters: [{ id: 'lin', name: '林医生' }, { id: 'nurse', name: '护士' }] as never,
      message: choiceMessage,
    });
    const choiceChat = normalizeConversation({
      ...chat,
      scenarioState: { ...(chat.scenarioState || {}), ...(choiceCommit.chatPatch.scenarioState || {}) },
      worldState: { ...chat.worldState, ...(choiceCommit.chatPatch.worldState || {}) },
    });
    const cold = normalizeConversation(structuredClone(choiceChat));
    expect(STORY_ENGINE.resolveTurnPolicy?.({ conversation: cold, characters: [], messages: [] })?.runChat).toBe(false);
    const stale = { ...choiceMessage, id: 'previous-choice' };
    const hidden = { ...choiceMessage, metadata: { ...choiceMessage.metadata, visibility: 'role_private' } };
    expect(findVisibleStoryChoiceSourceMessage({ isStoryRoom: true, chat: cold, phase: 'choice',
      messages: [hidden, stale] })).toBeNull();
    await expect(async () => STORY_ENGINE.onMessageCommitted({
      conversation: chat, characters: [], message: hidden,
    })).rejects.toThrow('非公开消息不能推进故事');
    for (const unavailable of [[], [stale], [{ ...choiceMessage, isDeleted: true }],
      [{ ...choiceMessage, chatId: 'elsewhere' }], [{ ...choiceMessage, isStreaming: true }],
      [hidden],
      [{ ...choiceMessage, metadata: { ...choiceMessage.metadata, withdrawal: { withdrawn: true } } }]]) {
      expect(getStoryChoiceGateState(cold, unavailable)).toMatchObject({ waiting: true, visibleChoiceCount: 0,
        runtimeChoiceCount: 2, mismatch: 'runtime_without_visible_options' });
    }
    expect(getStoryChoiceGateState(cold, [choiceMessage, stale])).toMatchObject({
      waiting: true, sourceMessageId: choiceMessage.id, visibleChoiceCount: 2, mismatch: 'none',
    });
    const reloaded = { ...choiceMessage, id: 'server-copy', clientKey: choiceMessage.id };
    expect(findVisibleStoryChoiceSourceMessage({ isStoryRoom: true, chat: cold, phase: 'choice',
      messages: [reloaded, stale] })).toBe(reloaded);
    expect(findVisibleStoryChoiceSourceMessage({ isStoryRoom: true, chat: cold, phase: 'choice',
      messages: [stale] })).toBeNull();
    const options = buildStoryBranchOptions({
      storyChoices: choiceMessage.metadata?.storyChoices,
      branches: choiceChat.scenarioState?.branches,
      choiceEpoch: choiceChat.scenarioState?.choiceEpoch,
      sourceId: choiceMessage.id,
    });

    expect(options.map((option) => option.label)).toEqual([
      '让林医生追问护士昨晚去向',
      '让主角检查墙上的血迹',
    ]);
    const choiceBlocks = getNarrativeDisplayBlocks(choiceMessage);
    expect(choiceBlocks).toEqual(expect.arrayContaining([
      expect.objectContaining({ displayMode: 'paragraph', text: expect.stringContaining('墙上留下新鲜血迹') }),
      expect.objectContaining({ displayMode: 'bubble', characterId: 'lin', text: '你昨晚停电时，到底去了哪里？' }),
    ]));
    const selected = options[0];
    const selectionMessage = message({
      id: 'choice-selection',
      type: 'user',
      senderId: 'user',
      senderName: '我',
      content: `我选择：${selected.label}`,
      timestamp: 20,
      metadata: {
        storyChoiceSelection: {
          branchId: selected.value,
          sourceMessageId: choiceMessage.id,
          label: selected.label,
          prompt: selected.prompt,
          intent: selected.intent,
          risk: selected.risk,
          reward: selected.reward,
          choiceEpoch: choiceChat.scenarioState?.choiceEpoch,
        },
      },
    });
    const branchAction = runSessionActionExecutor(choiceChat, {
      type: 'choose_story_branch',
      actorId: 'user',
      payload: { branchId: selected.value, prompt: selected.prompt },
    });
    if (!branchAction?.chatPatch) throw new Error('Expected story branch action to produce a chat patch');
    const branchChat = normalizeConversation({
      ...choiceChat,
      scenarioState: { ...(choiceChat.scenarioState || {}), ...(branchAction.chatPatch.scenarioState || {}) },
      worldState: { ...choiceChat.worldState, ...(branchAction.chatPatch.worldState || {}) },
    });

    expect(branchChat.scenarioState?.phase).toBe('branch');
    expect(branchChat.scenarioState?.storyChoiceSourceId).toBeUndefined();
    expect(branchChat.scenarioState?.selectedChoice).toEqual(expect.objectContaining({
      label: selected.label,
      risk: '激怒护士',
      reward: '得到停电线索',
    }));
    expect(findVisibleStoryChoiceSourceMessage({
      isStoryRoom: true,
      phase: branchChat.scenarioState?.phase,
      messages: [choiceMessage],
    })).toBeNull();
    expect(buildVisibleStoryBranchOptions({
      isStoryRoom: true,
      chat: branchChat,
      sourceMessage: choiceMessage,
    })).toEqual([]);

    const consequenceMessage = storyEventMessage(branchChat, {
      id: 'consequence',
      timestamp: 30,
      metadata: {
        storyAssets: buildStoryAssets({
          currentScene: {
            location: '旧医院走廊',
            time: '清晨',
            presentActorIds: ['lin', 'nurse'],
            visibleThreat: '逼问的代价是护士开始拒绝继续同行',
            summary: '护士承认停电时有人进入档案室，随后开始拒绝配合。',
          },
          openQuestions: ['拿钥匙进入档案室的人是谁？'],
          clues: ['有人在停电时拿铜钥匙进入档案室'],
          stakes: ['护士可能拒绝继续同行'],
          relationshipShifts: ['护士对林医生的警惕明显上升'],
        }),
      },
    }, [
      { type: 'narration', text: '清晨的旧医院走廊里，林医生逼问护士后，护士承认停电时有人进入档案室，代价是她开始拒绝继续同行。' },
      { type: 'speech', characterId: 'nurse', text: '我只看见有人拿着钥匙进去，别再逼我了。' },
    ]);
    const consequenceCommit = await STORY_ENGINE.onMessageCommitted({
      conversation: branchChat,
      characters: [{ id: 'lin', name: '林医生' }, { id: 'nurse', name: '护士' }] as never,
      message: consequenceMessage,
    });
    const sceneChat = normalizeConversation({
      ...branchChat,
      scenarioState: { ...(branchChat.scenarioState || {}), ...(consequenceCommit.chatPatch.scenarioState || {}) },
      worldState: { ...branchChat.worldState, ...(consequenceCommit.chatPatch.worldState || {}) },
    });

    expect(sceneChat.scenarioState).toEqual(expect.objectContaining({
      phase: 'scene',
      selectedChoice: null,
      selectedChoiceEpoch: undefined,
      storyBeatKind: 'pressure',
      storyChoicePolicy: 'forbid',
    }));
    expect(sceneChat.scenarioState?.choiceHistory?.[0]).toEqual(expect.objectContaining({
      label: selected.label,
      outcome: expect.stringContaining('护士承认停电时有人进入档案室'),
    }));
    expect(sceneChat.scenarioState?.currentScene).toEqual(expect.objectContaining({
      location: '旧医院走廊',
      time: '清晨',
      presentActorIds: expect.arrayContaining(['lin', 'nurse']),
      visibleThreat: expect.stringContaining('代价'),
    }));
    const consequenceBlocks = getNarrativeDisplayBlocks(consequenceMessage);
    expect(consequenceBlocks).toEqual(expect.arrayContaining([
      expect.objectContaining({ displayMode: 'paragraph', text: expect.stringContaining('护士承认停电时有人进入档案室') }),
      expect.objectContaining({ displayMode: 'bubble', characterId: 'nurse', text: '我只看见有人拿着钥匙进去，别再逼我了。' }),
    ]));

    const renderItems = buildChatRenderItems([choiceMessage, consequenceMessage, selectionMessage]);
    expect(renderItems.map((item) => item.message.id)).toEqual(['choice-source', 'choice-selection', 'consequence']);
    expect(getNarrativeParagraphBlocks(selectionMessage)[0]).toEqual(expect.objectContaining({
      displayMode: 'choice_card',
      text: selected.label,
    }));
    expect(getStoryTailStatus({
      hasRunLoopStatus: false,
      isStoryChoiceSubmitting: false,
    })).toBeNull();
  });

  it('keeps a multi-choice long flow readable, remembered, and non-repetitive', async () => {
    let chat = buildStoryChat();
    const visibleTexts = new Set<string>();
    const recordTurn = (events: StoryEvent[], assets: StoryAssetMetadata, options?: { minScore?: number; requireChoices?: boolean }) => {
      assertReadableStoryTurn(events, assets, options);
      const text = normalizedVisibleText(events);
      expect(text.length).toBeGreaterThan(30);
      expect(visibleTexts.has(text)).toBe(false);
      visibleTexts.add(text);
    };

    const firstChoiceEvents: StoryEvent[] = [
      { type: 'narration', text: '雨夜的旧医院走廊里，档案室门缝透出一线冷光，墙上的新鲜血迹还没有干。护士站在灯影边缘，手指一直压着袖口，像在藏一把钥匙。' },
      { type: 'speech', characterId: 'lin', text: '停电那十分钟，只有你能进档案室。告诉我，失踪名单到底少了谁？' },
      {
        type: 'choice_point',
        choices: [
          { label: '让林医生追问护士昨晚去向', prompt: '林医生逼问护士说出停电时谁进过档案室', intent: '逼问', risk: '激怒护士并让她拒绝同行', reward: '得到停电线索' },
          { label: '让主角检查墙上的新鲜血迹', prompt: '主角检查墙上的血迹来源', intent: '搜证', risk: '暴露自己已经发现血迹', reward: '确认血迹是否通向档案室' },
        ],
      },
    ];
    const firstChoiceAssets = buildStoryAssets({
      openQuestions: ['失踪名单到底少了谁？'],
      clues: ['墙上的新鲜血迹', '护士袖口里疑似藏着钥匙'],
      stakes: ['逼问护士可能让她拒绝同行'],
    });
    recordTurn(firstChoiceEvents, firstChoiceAssets, { requireChoices: true });
    const firstChoiceMessage = storyEventMessage(chat, { id: 'first-choice', timestamp: 10, metadata: { storyAssets: firstChoiceAssets } }, firstChoiceEvents);
    chat = await commitStoryMessage(chat, firstChoiceMessage);
    expect(chat.scenarioState).toEqual(expect.objectContaining({
      phase: 'choice',
      choiceEpoch: 2,
      storyBeatKind: 'decision',
      storyChoicePolicy: 'require',
    }));

    chat = chooseStoryBranch(chat, '让林医生追问护士昨晚去向');
    expect(chat.scenarioState?.selectedChoice).toEqual(expect.objectContaining({
      label: '让林医生追问护士昨晚去向',
      risk: '激怒护士并让她拒绝同行',
      reward: '得到停电线索',
    }));

    const firstConsequenceEvents: StoryEvent[] = [
      { type: 'narration', text: '林医生把问题压得更低，走廊顶灯忽然闪了一下。护士的眼神从血迹移到档案室门锁上，终于承认停电时有个拿铜钥匙的人进过档案室；代价是她后退半步，明显开始警觉。' },
      { type: 'speech', characterId: 'nurse', text: '我只看见钥匙，不知道那个人的脸。你再逼我，我就不往前走了。' },
    ];
    const firstConsequenceAssets = buildStoryAssets({
      currentScene: { visibleThreat: '护士因逼问而后退，并威胁停止同行', summary: '护士承认拿铜钥匙的人进入档案室，但拒绝透露身份。' },
      openQuestions: ['拿铜钥匙的人是谁？'],
      clues: ['停电时有人拿铜钥匙进入档案室'],
      stakes: ['护士可能停止同行'],
      relationshipShifts: ['护士对林医生的信任下降'],
    });
    recordTurn(firstConsequenceEvents, firstConsequenceAssets);
    chat = await commitStoryMessage(chat, storyEventMessage(chat, { id: 'first-consequence', timestamp: 20, metadata: { storyAssets: firstConsequenceAssets } }, firstConsequenceEvents));
    expect(chat.scenarioState).toEqual(expect.objectContaining({
      phase: 'scene',
      selectedChoice: null,
      selectedChoiceEpoch: undefined,
      storyBeatKind: 'pressure',
      storyChoicePolicy: 'forbid',
    }));
    expect(chat.scenarioState?.choiceHistory?.[0]).toEqual(expect.objectContaining({
      label: '让林医生追问护士昨晚去向',
      outcome: expect.stringContaining('拿铜钥匙的人进过档案室'),
      impact: expect.stringContaining('护士对林医生的信任下降'),
    }));

    const pressureEvents: StoryEvent[] = [
      { type: 'narration', text: '档案室门锁里传来极轻的转动声，旧医院走廊的雨味被一股消毒水气味压住。地上的血迹没有通向楼梯，反而在门前断掉，像有人故意把路线擦干净。' },
      { type: 'speech', characterId: 'lin', text: '钥匙是真的，血迹也是真的。现在的问题是，门里的人为什么还没有出来？' },
    ];
    const pressureAssets = buildStoryAssets({
      currentScene: { visibleThreat: '档案室门锁正在从里面转动', summary: '血迹在档案室门前断掉，门内仍有人活动。' },
      openQuestions: ['门里的人为什么还没有出来？'],
      clues: ['血迹在档案室门前被人为擦断'],
      stakes: ['门里的人可能销毁证据或逃走'],
    });
    recordTurn(pressureEvents, pressureAssets);
    chat = await commitStoryMessage(chat, storyEventMessage(chat, { id: 'pressure', timestamp: 30, metadata: { storyAssets: pressureAssets } }, pressureEvents));
    expect(chat.scenarioState).toEqual(expect.objectContaining({
      phase: 'scene',
      storyBeatKind: 'decision',
      storyChoicePolicy: 'require',
    }));
    expect(chat.scenarioState?.branches?.filter((branch) => Number(branch.choiceEpoch || 0) === 3)).toHaveLength(0);

    const secondChoiceEvents: StoryEvent[] = [
      { type: 'narration', text: '门内的脚步声停在锁后，护士袖口露出一角被雨水洇开的名单。林医生必须在门里的人逃走前决定先抓哪条线。' },
      { type: 'speech', characterId: 'nurse', text: '别开门。名单上的名字如果被看见，我们都会有危险。' },
      {
        type: 'choice_point',
        choices: [
          { label: '让林医生立刻推开档案室门', prompt: '林医生推门确认门里的人和血迹来源', intent: '冒险', risk: '惊动门内的人并暴露已经掌握钥匙线索', reward: '确认谁进入过档案室' },
          { label: '让护士交出袖口里的名单', prompt: '护士交出袖口里被雨水洇开的名单', intent: '揭露', risk: '护士可能彻底失去信任', reward: '得到失踪名单上的缺失名字' },
        ],
      },
    ];
    const secondChoiceAssets = buildStoryAssets({
      currentScene: { visibleThreat: '门内的人可能趁迟疑逃走', summary: '护士露出被雨水洇开的名单，林医生必须在开门与查名单之间选择。' },
      openQuestions: ['名单上缺失的名字是谁？'],
      clues: ['护士袖口里藏着被雨水洇开的名单'],
      stakes: ['迟疑会让门里的人逃走'],
    });
    recordTurn(secondChoiceEvents, secondChoiceAssets, { requireChoices: true });
    chat = await commitStoryMessage(chat, storyEventMessage(chat, { id: 'second-choice', timestamp: 40, metadata: { storyAssets: secondChoiceAssets } }, secondChoiceEvents));
    expect(chat.scenarioState).toEqual(expect.objectContaining({
      phase: 'choice',
      choiceEpoch: 3,
      storyBeatKind: 'decision',
      storyChoicePolicy: 'require',
    }));

    chat = chooseStoryBranch(chat, '让护士交出袖口里的名单');
    const continuityBeforeSecondConsequence = buildStoryAssetPrompt(chat).join('\n');
    expect(continuityBeforeSecondConsequence).toContain('Recent user choices');
    expect(continuityBeforeSecondConsequence).toContain('让林医生追问护士昨晚去向');
    expect(continuityBeforeSecondConsequence).toContain('让护士交出袖口里的名单');
    expect(continuityBeforeSecondConsequence).toContain('Unchosen branches for continuity only');
    expect(continuityBeforeSecondConsequence).toContain('让主角检查墙上的新鲜血迹');
    expect(continuityBeforeSecondConsequence).toContain('让林医生立刻推开档案室门');
    expect(continuityBeforeSecondConsequence).toContain('Do not write an unchosen branch as if it happened');

    const secondConsequenceEvents: StoryEvent[] = [
      { type: 'narration', text: '护士把袖口里的名单拍在窗台上，纸角被雨水泡软，缺失的名字旁边压着一枚档案室钥匙印。她没有再退，却把灯关掉，代价是林医生再也看不清门内那个人的脸。' },
      { type: 'speech', characterId: 'nurse', text: '名单给你，但你欠我一次。门里那个人不是我放进去的。' },
    ];
    const secondConsequenceAssets = buildStoryAssets({
      currentScene: { visibleThreat: '灯被关掉后，门内那个人的脸再也看不清', summary: '护士交出名单和钥匙印，却关灯保护门内的人。' },
      openQuestions: ['门内的人是谁，为什么护士仍在保护他？'],
      clues: ['缺失名字旁压着档案室钥匙印'],
      stakes: ['关灯使门内的人获得逃脱机会'],
      relationshipShifts: ['护士要求林医生欠她一次，形成新的交换关系'],
    });
    recordTurn(secondConsequenceEvents, secondConsequenceAssets);
    chat = await commitStoryMessage(chat, storyEventMessage(chat, { id: 'second-consequence', timestamp: 50, metadata: { storyAssets: secondConsequenceAssets } }, secondConsequenceEvents));
    expect(chat.scenarioState).toEqual(expect.objectContaining({
      phase: 'scene',
      choiceEpoch: 3,
      selectedChoice: null,
      selectedChoiceEpoch: undefined,
      storyBeatKind: 'pressure',
      storyChoicePolicy: 'forbid',
    }));
    expect(chat.scenarioState?.choiceHistory).toHaveLength(2);
    expect(chat.scenarioState?.choiceHistory?.[1]).toEqual(expect.objectContaining({
      label: '让护士交出袖口里的名单',
      outcome: expect.stringContaining('名单拍在窗台上'),
      impact: expect.stringContaining('护士要求林医生欠她一次'),
    }));
    expect(chat.scenarioState?.chapterRecap).toEqual(expect.objectContaining({
      lastChoiceLabels: ['让林医生追问护士昨晚去向', '让护士交出袖口里的名单'],
      choiceImpacts: expect.arrayContaining([expect.any(String)]),
    }));
    const finalContinuity = buildStoryAssetPrompt(chat).join('\n');
    expect(finalContinuity).toContain('outcome=');
    expect(finalContinuity).toContain('impact=');
    expect(finalContinuity).toContain('Respect the user-selected path as canon');
  });
});
