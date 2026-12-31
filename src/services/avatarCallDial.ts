import { v4 as uuid } from 'uuid';

// A URL or a restored history entry must never open the microphone on its own.
let pending: { chatId: string; id: string } | undefined;

export function requestVoiceCall(chatId: string) {
  pending = { chatId, id: uuid() };
  return { dialRequest: pending.id };
}

export function hasVoiceCallRequest(chatId: string, id: unknown) {
  return pending?.chatId === chatId && pending.id === id;
}

export function consumeVoiceCallRequest(chatId: string, id: unknown) {
  if (!hasVoiceCallRequest(chatId, id)) return false;
  pending = undefined;
  return true;
}
