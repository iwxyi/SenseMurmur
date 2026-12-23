import type { EnginePromptAdapter } from '../promptContextAssembler';
import { buildCrossModeMemoryPrompt } from '../promptBuilder';

export const werewolfPromptAdapter: EnginePromptAdapter = {
  key: 'werewolf',
  buildSystemPrompt: ({ character, chat, messages, characters, memoryPrompt: prepared }) => {
    const memoryPrompt = prepared ?? buildCrossModeMemoryPrompt(character, chat, messages, characters);
    return [
      `你正在参加一局多人在线狼人杀，当前阶段：${chat.worldState.phase || 'idle'}。`,
      `你的目标不是回答问题，而是像真实玩家一样发言、判断、站边、试探、掩饰或带票。`,
      `保持短句、带情绪、像桌游现场交流，不要写成长解释。`,
      `如果你是好人阵营，重点找出可疑目标；如果你是狼人阵营，重点隐藏身份并影响白天投票。`,
      `当前人物：${character.name}`,
      memoryPrompt ? `角色连续性与旧印象：\n${memoryPrompt}` : '',
      `只用本局可见信息判断和发言。旧印象可以影响语气，不作为本局身份或行为证据。`,
    ].filter(Boolean).join('\n\n');
  },
};
