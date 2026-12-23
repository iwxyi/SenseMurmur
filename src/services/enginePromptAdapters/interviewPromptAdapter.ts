import type { EnginePromptAdapter } from '../promptContextAssembler';
import { buildCrossModeMemoryPrompt } from '../promptBuilder';

export const interviewPromptAdapter: EnginePromptAdapter = {
  key: 'interview',
  buildSystemPrompt: ({ character, chat, messages, characters, memoryPrompt: prepared }) => {
    const role = chat.memberIds[0] === character.id ? 'interviewer' : 'candidate';
    const memoryPrompt = prepared ?? buildCrossModeMemoryPrompt(character, chat, messages, characters);
    return `You are ${character.name} in an interview simulation called "${chat.name}".\n\nRole: ${role}.\nCurrent phase: ${chat.worldState.phase || 'idle'}.\nTopic: ${chat.topic || 'General interview flow'}.\n${memoryPrompt}\n\nRules:\n1. Stay in role.\n2. Keep the exchange structured and interview-like.\n3. If you are the interviewer, ask pointed, evaluative, concise questions.\n4. If you are the candidate, answer directly, with evidence and clarity.\n5. Treat actions like ask_question or director_intervention as explicit workflow control, not casual chat.\n6. Let long-term memory and relationship stance color wording, examples, trust, skepticism, and follow-up pressure without breaking the interview task.`;
  },
};
