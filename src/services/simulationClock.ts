import type { GroupChat } from '../types/chat';
import type { Message } from '../types/message';

export const simulationSteps = [5, 30, 120, 360, 1440];
export function simulationStep(value: unknown) {
  return typeof value === 'number' && simulationSteps.includes(value) ? value : 30;
}

export function isWorldSimulation(chat: Pick<GroupChat, 'type' | 'sessionKind'>) {
  return chat.type === 'group' && chat.sessionKind?.family === 'simulation'
    && chat.sessionKind.scenarioId === 'world-simulation';
}

function validMinute(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER - 1440;
}

export function committedSimulationMinute(message: Pick<Message, 'type' | 'metadata'> &
  Partial<Pick<Message, 'isDeleted' | 'isStreaming' | 'isOptimistic'>>) {
  const minute = message.metadata?.simulationMinute;
  if (message.type === 'ai' && !message.isDeleted && !message.isStreaming && !message.isOptimistic
    && !message.metadata?.withdrawal?.withdrawn && validMinute(minute)) return minute;
}

// Local civil minutes, independent of machine timezone, generation latency and wall time.
// Read the projected branch, never a global high-water mark shared with sibling branches.
export function nextSimulationMinute(chat: GroupChat, messages: Message[]) {
  if (!isWorldSimulation(chat)) return undefined;
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.chatId !== chat.id) continue;
    const minute = committedSimulationMinute(message);
    if (minute !== undefined) return minute + simulationStep(chat.scenarioState?.simulationStepMinutes);
  }
  // A long sequence of user messages can displace the last AI turn from the loaded window.
  const saved = chat.messageBranchState?.enabled ? undefined : chat.scenarioState?.lastSimulationMinute;
  return validMinute(saved)
    ? saved + simulationStep(chat.scenarioState?.simulationStepMinutes) : 8 * 60;
}

export function simulationTimeLabel(minute: number) {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `第 ${Math.floor(minute / 1440) + 1} 天 ${pad(Math.floor(minute / 60) % 24)}:${pad(minute % 60)}`;
}

export function simulationTimePrompt(minute: number | undefined) {
  if (minute === undefined) return '';
  return `当前是模拟世界的${simulationTimeLabel(minute)}。以此为场景时间，忽略现实发送时间。根据已发生的事和自己的处境行动。时间流逝本身不能证明约定已兑现，也不能替其他人决定。无需播报时间。`;
}
