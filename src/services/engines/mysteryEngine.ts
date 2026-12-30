import type { GroupChat } from '../../types/chat';
import { applyGovernanceToParticipant, mergeGovernanceActionSchema, type SessionEngineActionContext, type SessionEngineDefinition, type SessionRuntimeContextBundle } from '../../types/sessionEngine';
import type { Message } from '../../types/message';

const MYSTERY_PHASES = [
  { key: 'investigation', label: 'Investigation', allowedActions: ['speak', 'send_message', 'search_clue'] as string[] },
  { key: 'reconstruction', label: 'Reconstruction', allowedActions: ['speak', 'send_message', 'reconstruct_case'] as string[] },
];
function getPhaseDefinitions() {
  return [...MYSTERY_PHASES];
}

function buildParticipants(conversation: GroupChat) {
  return conversation.memberIds.map((memberId, index) => ({
    participantId: `${conversation.id}:${memberId}`,
    conversationId: conversation.id,
    entityType: memberId === 'user' ? 'user' as const : 'ai' as const,
    entityRefId: memberId,
    seatIndex: index,
    displayName: memberId === 'user' ? '我' : undefined,
    canSpeak: true,
    canAct: true,
    flags: { actorRefKind: memberId === 'user' ? 'user_persona' : 'ai_character' },
  })).map((participant) => applyGovernanceToParticipant(conversation, participant));
}

function getVisiblePanels() {
  return [
    { key: 'members', title: 'Members', type: 'members' as const, tabKey: 'members' as const },
    { key: 'world', title: 'Mystery', type: 'runtime' as const, tabKey: 'world' as const },
    { key: 'actions', title: 'Clues', type: 'actions' as const },
  ];
}

function getAvailableActions() {
  return [
    { type: 'search_clue' },
    { type: 'reconstruct_case' },
  ];
}

function buildRuntimeContextBundle(params: { conversation: GroupChat; speaker: { id: string } }): SessionRuntimeContextBundle {
  const phase = params.conversation.scenarioState?.phase || 'investigation';
  return {
    turnPlan: {
      speakerId: params.speaker.id,
      obligation: 'should',
      moveClass: phase === 'reconstruction' ? 'resolve' : 'challenge',
      targetScope: 'scene',
      depth: 'deep',
      channelId: 'public',
      reason: `mystery:${phase}`,
    },
    expressionPlan: {
      surface: 'dramatic',
      texture: 'rich',
      rhythm: 'scene_beat',
      allowMarkdown: true,
    },
    realizationPlan: {
      moveClass: phase === 'reconstruction' ? 'resolve' : 'challenge',
      targetScope: 'scene',
      noveltyGoal: phase === 'reconstruction' ? 'resolve' : 'new_evidence',
      surfaceDepth: 'deep',
      emotionalPosture: 'tense',
    },
    trace: {
      policyHits: [`mystery_phase:${phase}`],
    },
  };
}

function getActionSchema(conversation: GroupChat) {
  const phase = conversation.scenarioState?.phase;
  const clueOptions = (conversation.scenarioState?.branches || []).filter(branch => branch.status === 'available').map((branch) => ({ label: branch.label, value: branch.branchId }));
  return {
    title: '剧本动作',
    actions: [
      {
        type: 'search_clue',
        label: '搜证',
        description: '选择一条线索继续推进。',
        visibility: 'public' as const,
        fields: [
          { key: 'clueId', label: '线索', type: 'single_select' as const, required: true, options: clueOptions },
          { key: 'prompt', label: '搜证说明', type: 'textarea' as const, placeholder: '说明想调查的位置或物品' },
        ],
      },
      {
        type: 'reconstruct_case',
        label: '还原案件',
        description: '进入案件复盘与还原。',
        visibility: 'public' as const,
        fields: [
          { key: 'hypothesis', label: '还原思路', type: 'textarea' as const, required: true, placeholder: '例如：凶手先制造不在场证明，再伪造线索' },
        ],
      },
    ].filter(action => action.type === 'search_clue'
      ? phase === 'investigation' && clueOptions.length > 0 : phase === 'reconstruction'),
  };
}

function getActionSchemaWithGovernance(context: SessionEngineActionContext) {
  return mergeGovernanceActionSchema(getActionSchema(context.conversation), context);
}

function onMessageCommitted(params: {
  conversation: GroupChat;
  characters: Parameters<SessionEngineDefinition['onMessageCommitted']>[0]['characters'];
  message: Pick<Message, 'content' | 'type' | 'senderId'>;
}) {
  const summary = params.message.content.trim().slice(0, 72);
  // Only a committed search can change the investigation. Never project the script into public focus.
  return {
    chatPatch: { worldState: {
      ...params.conversation.worldState,
      focus: params.conversation.topic || '案件讨论',
      recentEvent: summary ? '案件讨论有新发言' : params.conversation.worldState.recentEvent,
    } },
    characterPatches: [],
    runtimeEvents: [],
  };
}

export const MYSTERY_ENGINE: SessionEngineDefinition = {
  key: 'murder_mystery',
  createInitialConfig: () => ({ structuredTurns: true, mode: 'murder_mystery', sessionFamily: 'mystery', scenarioId: 'murder-mystery' }),
  createInitialState: () => ({ phase: 'investigation', round: 0 }),
  buildParticipants,
  getPhaseDefinitions,
  getVisiblePanels,
  getAvailableActions,
  getActionSchema: getActionSchemaWithGovernance,
  buildRuntimeContextBundle,
  onMessageCommitted,
};
