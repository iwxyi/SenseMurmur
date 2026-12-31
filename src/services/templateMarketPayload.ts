import { getCharacterAvatar, getPrimaryVisualReferenceImage } from '../types/character';
import type { AICharacter, CharacterRelationshipPreset, CharacterVisualReferenceImage } from '../types/character';
import type { GroupChat } from '../types/chat';
import type { RuntimeEventV2 } from '../types/runtimeEvent';

function compactString(value: unknown, max = 1000) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function publicVisualImage(image: CharacterVisualReferenceImage) {
  const copy = { ...image };
  delete copy.generationPrompt;
  return copy;
}

function pickCharacterTemplate(character: AICharacter) {
  return {
    name: character.name,
    avatar: getCharacterAvatar(character),
    personality: character.personality,
    coreProfile: character.coreProfile || {},
    visualIdentity: character.visualIdentity ? {
      ...character.visualIdentity, sheets: undefined, activeSheetId: undefined, appearanceState: undefined,
      referenceImages: character.visualIdentity.referenceImages?.map(publicVisualImage),
    } : null,
    visualReferenceImages: character.visualReferenceImages?.map(publicVisualImage) || [],
    voiceConfig: character.voiceConfig || {},
    behavior: character.behavior,
    expertise: character.expertise || [],
    speakingStyle: character.speakingStyle || '',
    background: character.background || '',
    speechProfile: character.speechProfile || {},
    group: character.group || null,
    intervention: character.intervention,
    bubbleStyle: character.bubbleStyle || null,
    bubbleStyleId: character.bubbleStyleId || null,
    generationPreferences: character.generationPreferences,
  };
}

export function getMarketCoverForCharacter(character: AICharacter) {
  return getPrimaryVisualReferenceImage(character)?.url || character.avatar || null;
}

export function buildCharacterMarketPayload(character: AICharacter) {
  return {
    schemaVersion: 1,
    kind: 'character_template',
    character: pickCharacterTemplate(character),
  };
}

// A copy starts without the source owner's permissions or pending work.
export function marketScenario(state: GroupChat['scenarioState']) {
  if (!state) return;
  const copy = { ...state };
  delete copy.allowQuietPlans;
  delete copy.personalTimeRequests;
  delete copy.quietPlanWake;
  delete copy.storyChoiceSourceId;
  delete copy.lastSimulationMinute;
  return copy;
}

export function marketEvents(events: RuntimeEventV2[] | undefined) {
  if (!Array.isArray(events)) return [];
  return events.filter(event => {
    if (!event || !event.payload || (event.visibility && !['public', 'derived_public'].includes(event.visibility))
      || event.visibleToIds?.length || event.visibleToRoles?.length) return false;
    const kind = (event.payload as { artifactType?: string }).artifactType;
    return kind !== 'life_step' && kind !== 'personal_interest';
  });
}

export function marketMemories(items: GroupChat['layeredMemories']) {
  return Array.isArray(items) ? items.filter(item => item && (!item.visibility || item.visibility === 'public_safe')
    && !['private_draft', 'private_decision', 'life_step'].includes(item.sourceTag || '')) : [];
}

function pickChatConfig(chat: GroupChat, options: { includeMembers: boolean }) {
  return {
    type: chat.type,
    mode: chat.mode,
    sessionKind: chat.sessionKind,
    modeConfig: chat.modeConfig,
    modeState: chat.modeState,
    scenarioState: marketScenario(chat.scenarioState),
    channels: chat.channels,
    layoutState: chat.layoutState,
    scenarioPackage: chat.scenarioPackage,
    judgeAgent: chat.judgeAgent,
    layeredGrowth: chat.layeredGrowth,
    modeStateSummary: chat.modeStateSummary,
    memoryLayerSummary: chat.memoryLayerSummary,
    growthSnapshots: chat.growthSnapshots || [],
    roleMemorySummaries: chat.roleMemorySummaries || [],
    scenarioMemorySummary: chat.scenarioMemorySummary || null,
    topologySummary: chat.topologySummary || null,
    name: chat.name,
    topic: chat.topic,
    style: chat.style,
    runtimeEvolutionIntensity: chat.runtimeEvolutionIntensity,
    memberIds: options.includeMembers ? chat.memberIds : [],
    sourceMemberIds: options.includeMembers ? chat.sourceMemberIds || [] : [],
    speed: chat.speed,
    isActive: false,
    allowIntervention: chat.allowIntervention,
    showRoleActions: chat.showRoleActions,
    topicSeed: chat.topicSeed,
    governance: chat.governance,
    dramaRules: chat.dramaRules,
    worldState: chat.worldState,
    directorControls: chat.directorControls,
    messageBranchState: null,
  };
}

export function buildChatMarketPayload(chat: GroupChat) {
  return {
    schemaVersion: 1,
    kind: 'chat_template',
    chat: pickChatConfig(chat, { includeMembers: false }),
  };
}

function isOnlyKnownIds(ids: unknown, allowedIds: Set<string>) {
  return !Array.isArray(ids) || ids.every((id) => typeof id !== 'string' || allowedIds.has(id) || id === 'user');
}

function filterRelationshipPresets(relationships: CharacterRelationshipPreset[] | undefined, allowedIds: Set<string>) {
  return (relationships || []).filter((item) => allowedIds.has(item.characterId));
}

function filterRuntimeEvents(events: RuntimeEventV2[] | undefined, allowedIds: Set<string>) {
  return marketEvents(events).filter((event) => (
    isOnlyKnownIds(event.actorIds, allowedIds)
    && isOnlyKnownIds(event.targetIds, allowedIds)
    && isOnlyKnownIds((event.payload as { participantIds?: unknown }).participantIds, allowedIds)
    && isOnlyKnownIds((event.payload as { targetIds?: unknown }).targetIds, allowedIds)
    && isOnlyKnownIds((event.payload as { actorIds?: unknown }).actorIds, allowedIds)
  ));
}

export function buildBundleMarketPayload(chat: GroupChat, characters: AICharacter[]) {
  const allowedIds = new Set(chat.memberIds);
  const memberCharacters = characters.filter((character) => allowedIds.has(character.id));
  return {
    schemaVersion: 1,
    kind: 'bundle_template',
    chat: {
      ...pickChatConfig(chat, { includeMembers: true }),
      runtimeSeed: chat.runtimeSeed || { notes: [], artifacts: [] },
      layeredMemories: marketMemories(chat.layeredMemories),
      runtimeTimeline: chat.runtimeTimeline || [],
      runtimeEventsV2: filterRuntimeEvents(chat.runtimeEventsV2, allowedIds),
      relationshipLedger: (chat.relationshipLedger || []).filter((entry) => allowedIds.has(entry.actorId) && allowedIds.has(entry.targetId)),
      relationshipStructure: chat.relationshipStructure ? {
        ...chat.relationshipStructure,
        edges: chat.relationshipStructure.edges.filter((edge) => allowedIds.has(edge.fromId) && allowedIds.has(edge.toId)),
      } : null,
    },
    characters: memberCharacters.map((character) => ({
      localId: character.id,
      template: {
        ...pickCharacterTemplate(character),
        relationships: filterRelationshipPresets(character.relationships, allowedIds),
        memory: character.memory || {},
        layeredMemories: marketMemories(character.layeredMemories),
        runtimeTimeline: character.runtimeTimeline || [],
      },
    })),
  };
}

export function getMarketTitleForCharacter(character: AICharacter) {
  return compactString(character.name, 80) || '未命名角色';
}

export function getMarketSummaryForCharacter(character: AICharacter) {
  return compactString(character.background || character.speakingStyle || character.expertise?.join('、'), 300);
}

export function getMarketTitleForChat(chat: GroupChat) {
  return compactString(chat.name || chat.topic, 80) || '未命名聊天';
}

export function getMarketSummaryForChat(chat: GroupChat) {
  return compactString(chat.topic || chat.topicSeed || chat.name, 300);
}
