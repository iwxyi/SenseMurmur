import { textUnits } from './chatContextBudget';
import type { GroupChat } from '../types/chat';
import { resolveSessionFamilyKey } from './sessionEngineKeys';

export type PromptBlockLayer =
  | 'core'
  | 'scene'
  | 'task'
  | 'character'
  | 'social'
  | 'memory'
  | 'runtime'
  | 'style'
  | 'output'
  | 'suffix';

export type PromptPlayModeId =
  | 'analysis_room'
  | 'story_reader'
  | 'direct_private'
  | 'general_group'
  | 'general_chat';

export interface PromptBlock {
  id: string;
  layer: PromptBlockLayer;
  priority: number;
  content: string | (() => string);
  /** Higher values survive longer when optional presentation hints compete for space. */
  retention?: number;
  applies?: boolean;
  conflictsWith?: string[];
}

export interface PromptPlayModePolicy {
  id: PromptPlayModeId;
  disabledBlocks: string[];
  notes: string[];
}

const LAYER_ORDER: Record<PromptBlockLayer, number> = {
  core: 0,
  character: 10,
  memory: 20,
  scene: 30,
  task: 40,
  social: 50,
  runtime: 60,
  style: 70,
  output: 80,
  suffix: 90,
};

export function resolvePromptPlayMode(chat: GroupChat): PromptPlayModePolicy {
  if (chat.sessionKind?.scenarioId === 'story-reader') {
    return {
      id: 'story_reader',
      disabledBlocks: [],
      notes: [
        'Story reader prioritizes committed scene continuation, storyEvents structure, branch consequences, and character dialogue boundaries.',
        'Character personality shapes speech and choices, but never turns the narrator into an ordinary chat participant.',
      ],
    };
  }
  if (resolveSessionFamilyKey(chat) === 'analysis') {
    return {
      id: 'analysis_room',
      disabledBlocks: [
        'expression_feedback',
        'natural_chat_rhythm',
        'current_intent',
        'expression_surface_choice',
        'turn_length_variety',
        'turn_format_variety',
        'response_surface',
      ],
      notes: [
        'Analysis rooms are not ordinary group chat. Deliberation structure, topic progress, and evidence pressure override social alliance pressure.',
        'Characters retain immediate feelings and personal stakes while performing the deliberation job; emotions affect phrasing, not the validity of evidence.',
        'If the room has drifted into farewell, praise, or poetic continuation, stop extending that thread and either synthesize or state that no new deliberation point follows.',
      ],
    };
  }
  if (chat.type === 'direct' || chat.type === 'ai_direct') {
    return {
      id: 'direct_private',
      disabledBlocks: resolveSessionFamilyKey(chat) === 'conversation'
        ? resolvePromptPlayMode({ ...chat, type: 'group' }).disabledBlocks
        : [],
      notes: [
        'Direct rooms prioritize the current user or private counterpart request before ambient banter.',
        'Companionship and relationship memory shape care, restraint, and wording; they must not override a concrete task.',
      ],
    };
  }
  if (chat.type === 'group') {
    if (resolveSessionFamilyKey(chat) === 'conversation') {
      return {
        id: 'general_group',
        // Ordinary group chat uses the Turn Directive as its social spine.
        // Speech and inner-life blocks carry evidence; the directive owns
        // expression guidance and the inline contract owns send boundaries.
        disabledBlocks: [
          'current_intent',
          'response_surface',
          'runtime_role_constraint',
          'focused_situational_job_contract',
          'natural_chat_surface_contract',
          // The unified Turn Directive already contains the room-level move,
          // attention, and visible-expression guidance. Keeping the second
          // move/surface chooser here makes the model optimize a checklist
          // instead of speaking from the character's actual position.
          'conversation_move',
          'expression_surface_choice',
          'natural_chat_rhythm',
          'turn_plan',
          'style_quarantine',
          'turn_length_variety',
          'turn_format_variety',
        ],
        notes: [
          'General group rooms keep social momentum, relationships, and room pressure available.',
          'Ordinary group turns use one compact first-person situation frame so facts become character-specific attention, social risk, emotion, and expression instead of a checklist of required moves.',
        ],
      };
    }
    return {
      id: 'general_group',
      disabledBlocks: [],
      notes: ['General group rooms keep social momentum, relationships, and room pressure available.'],
    };
  }
  return {
    id: 'general_chat',
    disabledBlocks: [],
    notes: ['Default chat mode keeps broad conversational behavior available.'],
  };
}

export function buildPromptPlayModeBlock(policy: PromptPlayModePolicy): PromptBlock {
  return {
    id: 'prompt_play_mode',
    layer: 'scene',
    priority: -10,
    content: `\n## Prompt Play Mode\n- Mode: ${policy.id}\n${policy.notes.map((note) => `- ${note}`).join('\n')}`,
    applies: policy.notes.length > 0,
  };
}

export function composePromptBlocks(blocks: PromptBlock[], policy: PromptPlayModePolicy, budget?: number): string {
  const disabled = new Set(policy.disabledBlocks);
  const accepted = new Map<string, { text: string; retention?: number }>();
  const ordered = blocks
    .filter((block) => block.applies !== false)
    .filter(block => !disabled.has(block.id))
    .sort((left, right) => {
      const layerDelta = LAYER_ORDER[left.layer] - LAYER_ORDER[right.layer];
      if (layerDelta !== 0) return layerDelta;
      const priorityDelta = left.priority - right.priority;
      if (priorityDelta !== 0) return priorityDelta;
      return left.id.localeCompare(right.id);
    });

  for (const block of ordered) {
    if (block.conflictsWith?.some((id) => accepted.has(id))) continue;
    const text = typeof block.content === 'function' ? block.content() : block.content;
    if (text.trim()) accepted.set(block.id, { text, retention: block.retention });
  }

  const items = [...accepted.values()];
  if (budget === undefined) return items.map(block => block.text).join('');
  const optional = items.filter(item => item.retention !== undefined).sort((a, b) => b.retention! - a.retention!);
  let left = budget;
  for (const item of items) if (item.retention === undefined) left -= textUnits(item.text);
  for (const item of optional) {
    const units = textUnits(item.text);
    if (units > left) item.text = '';
    else left -= units;
  }
  return items.map(item => item.text).join('');
}
