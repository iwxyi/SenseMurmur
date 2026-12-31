import { describe, expect, it } from 'vitest';
import { buildBundleMarketPayload, buildCharacterMarketPayload, buildChatMarketPayload } from './templateMarketPayload';
import type { AICharacter } from '../types/character';
import type { GroupChat } from '../types/chat';

function characterFixture(id: string, name: string): AICharacter {
  return {
    id,
    name,
    avatar: '',
    personality: {},
    behavior: {},
    expertise: [],
    speakingStyle: '',
    background: '',
    relationships: [
      { characterId: 'member-b', affinity: 10, trust: 5, respect: 3, tension: 0 },
      { characterId: 'outsider', affinity: -10, trust: -5, respect: 0, tension: 8 },
    ],
    memory: {
      longTerm: ['inside memory'],
      shortTermSummary: 'summary',
      secrets: ['secret'],
      obsessions: [],
      tabooTopics: [],
      userMemories: [],
    },
    layeredMemories: [{ id: 'memory-1', text: 'layered memory', createdAt: 1 }],
    runtimeTimeline: [{ id: 'timeline-1', content: 'timeline', createdAt: 1 }],
    isPreset: false,
    createdAt: 1,
    updatedAt: 1,
  } as unknown as AICharacter;
}

function chatFixture(): GroupChat {
  return {
    id: 'chat-1',
    name: '测试聊天',
    topic: '市场测试',
    style: 'free',
    memberIds: ['member-a', 'member-b'],
    sourceMemberIds: ['member-a', 'member-b'],
    isActive: true,
    allowIntervention: true,
    speed: 'normal',
    createdAt: 1,
    updatedAt: 1,
    lastMessageAt: 1,
    relationshipLedger: [
      { actorId: 'member-a', targetId: 'member-b', affinity: 8 },
      { actorId: 'member-a', targetId: 'outsider', affinity: -8 },
    ],
    runtimeEventsV2: [
      { id: 'event-inside', type: 'test', createdAt: 1, actorIds: ['member-a'], targetIds: ['member-b'], payload: { participantIds: ['member-a', 'member-b'] } },
      { id: 'event-outside', type: 'test', createdAt: 1, actorIds: ['member-a'], targetIds: ['outsider'], payload: { participantIds: ['member-a', 'outsider'] } },
    ],
  } as unknown as GroupChat;
}

describe('template market payload builders', () => {
  it('exports character templates without runtime memory or relationship state', () => {
    const payload = buildCharacterMarketPayload(characterFixture('member-a', '角色 A'));
    const template = payload.character as Record<string, unknown>;

    expect(template.name).toBe('角色 A');
    expect(template.avatar).toBe('');
    expect(template).not.toHaveProperty('relationships');
    expect(template).not.toHaveProperty('memory');
    expect(template).not.toHaveProperty('layeredMemories');
    expect(template).not.toHaveProperty('runtimeTimeline');
  });

  it('exports chat templates without bundled members', () => {
    const payload = buildChatMarketPayload(chatFixture());

    expect(payload.chat.memberIds).toEqual([]);
    expect(payload.chat.sourceMemberIds).toEqual([]);
  });

  it('keeps bundle state scoped to chat members only', () => {
    const payload = buildBundleMarketPayload(chatFixture(), [
      characterFixture('member-a', '角色 A'),
      characterFixture('member-b', '角色 B'),
      characterFixture('outsider', '群外角色'),
    ]);

    expect(payload.characters.map((entry) => entry.localId)).toEqual(['member-a', 'member-b']);
    expect(payload.chat.relationshipLedger).toEqual([
      expect.objectContaining({ actorId: 'member-a', targetId: 'member-b' }),
    ]);
    expect(payload.chat.runtimeEventsV2).toEqual([
      expect.objectContaining({ id: 'event-inside' }),
    ]);
    expect(payload.characters[0].template.relationships).toEqual([
      expect.objectContaining({ characterId: 'member-b' }),
    ]);
  });
});

it('keeps private generation prompts out of both market image lists', () => {
  const character = characterFixture('test', 'Lin');
  const image = { id: 'cover', assetId: 'cover', url: '/cover.png', createdAt: 123, generationPrompt: 'Private shot request' };
  character.visualIdentity = {
    referenceImages: [image], sheets: [{ ...image, id: 'private-stage', url: '/private-sheet.png' }],
    activeSheetId: 'private-stage', appearanceState: 'private-injury',
  };
  character.visualReferenceImages = [image];
  const payload = buildCharacterMarketPayload(character);
  expect(JSON.stringify(payload)).not.toMatch(/Private shot request|private-stage|private-sheet|private-injury/);
  expect(payload.character.visualReferenceImages[0].url).toBe(image.url);
  expect(image.generationPrompt).toBe('Private shot request');
});

it('shares the current portrait without exposing the hidden custom avatar', () => {
  const character = characterFixture('one', 'One');
  character.avatar = '/uploads/avatars/private.webp';
  character.visualIdentity = {
    defaults: { usePrimaryAsAvatar: true }, primaryReferenceImageId: 'main',
    referenceImages: [{ id: 'main', url: '/uploads/visual-identity/main.webp', createdAt: 1 }],
  };
  const result = buildCharacterMarketPayload(character);
  expect(result.character.avatar).toBe('/uploads/visual-identity/main.webp');
  expect(JSON.stringify(result)).not.toContain('private.webp');
  expect(character.avatar).toBe('/uploads/avatars/private.webp');
});

it('keeps execution consent, private schedules and private work out of both new and legacy templates', async () => {
  const { buildImportedChatDraft, getBundledCharacterEntries } = await import('./marketImportDraft');
  const chat = chatFixture();
  chat.scenarioState = { allowQuietPlans: 'follow', phase: 'public-phase', lastSimulationMinute: 500, simulationStepMinutes: 30,
    storyChoiceSourceId: 'hidden-source',
    quietPlanWake: { actorId: 'member-a', planId: 'hidden-plan', sourceAt: 2, at: 5 },
    personalTimeRequests: [{ actorId: 'member-a', id: 'hidden-time', requestedAt: 2, branchName: 'main', days: 3 }] };
  const base = chat.runtimeEventsV2![0];
  chat.runtimeEventsV2!.push({ ...base, visibility: 'role_private', summary: 'hidden-draft' },
    { ...base, visibility: 'public', visibleToRoles: ['hidden-role'] },
    { ...base, payload: { artifactType: 'life_step', text: 'hidden-text' } });
  const actor = characterFixture('member-a', '甲');
  actor.layeredMemories![0].visibility = 'private';
  actor.layeredMemories![0].text = 'hidden-note';
  const legacy: import('./marketApi').MarketItem = {
    id: 'test', kind: 'bundle_template', ownerUserId: 'owner', title: '旧组合包', summary: '', status: 'approved',
    payloadVersion: 1, importedCount: 0, createdAt: 1, updatedAt: 1,
    payload: { chat, characters: [{ localId: actor.id, template: actor }] },
  };
  const imported = buildImportedChatDraft(legacy);
  expect(imported.isActive).toBe(false);
  for (const copy of [buildChatMarketPayload(chat).chat, buildBundleMarketPayload(chat, [actor]).chat, imported]) {
    expect(copy.scenarioState).toEqual({ phase: 'public-phase', simulationStepMinutes: 30 });
    expect(JSON.stringify(copy)).not.toContain('hidden');
  }
  expect(getBundledCharacterEntries(legacy)[0].template.layeredMemories).toEqual([]);
  expect(buildBundleMarketPayload(chat, [actor]).characters[0].template.layeredMemories).toEqual([]);
  expect(chat.scenarioState.allowQuietPlans).toBe('follow');
  expect(chat.runtimeEventsV2).toHaveLength(5);
});
