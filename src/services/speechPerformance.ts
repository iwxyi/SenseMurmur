import type { AICharacter } from '../types/character';
import type { AIModelProfile } from '../types/settings';
import type { Message } from '../types/message';
import { voiceDirectionPrompt, readAvatarCallPerformance, type AvatarCallPerformance } from './avatarCall';
import { characterVoiceStyle } from './characterVoiceStyle';
import { modelVoiceName } from './modelVoice';

export type SpeechPerformance = Pick<AvatarCallPerformance, 'voiceStyle' | 'voiceDelivery'>;

export const chatVoicePrompt = '语音消息在 mediaDecision.audio 内填写 style 和 voiceDelivery。只对实际发送的语音设计演绎，标记只放在 style，定位短语必须来自 audio.text，不能写进正文。'
  + voiceDirectionPrompt('style');

export function speechPerformance(value: unknown): SpeechPerformance {
  const { voiceStyle, voiceDelivery } = readAvatarCallPerformance(value);
  return { voiceStyle, voiceDelivery };
}

export function messagePerformance(message: Message): SpeechPerformance {
  const audio = message.metadata?.attachments?.find(item => item.kind === 'audio' && item.status === 'ready'
    && item.audioPurpose !== 'music_generation' && item.transcriptVisibility !== 'hidden');
  return speechPerformance({
    voiceStyle: message.metadata?.callExpression?.voiceStyle || audio?.ttsStyle,
    voiceDelivery: message.metadata?.callExpression?.voiceDelivery || audio?.ttsDelivery,
  });
}

export function avatarCallSpeechSpeed(rate?: string, pace?: NonNullable<AvatarCallPerformance['voiceDelivery']>['pace']) {
  const value = rate?.trim() || '';
  const signedPercent = /^[+-]\d+(?:\.\d+)?%$/.test(value);
  const percent = /^\d+(?:\.\d+)?%$/.test(value);
  const ratio = /^\d+(?:\.\d+)?$/.test(value);
  const input = Number.parseFloat(value);
  const base = signedPercent ? 1 + input / 100 : percent ? input / 100 : ratio ? input : undefined;
  const configuredSpeed = base !== undefined && Number.isFinite(base) && base > 0 ? base : undefined;
  if (!configuredSpeed && (!pace || pace === 'normal')) return undefined;
  const multiplier = pace === 'slow' ? 0.85 : pace === 'fast' ? 1.15 : 1;
  return Math.max(0.65, Math.min(1.45, (configuredSpeed ?? 1) * multiplier));
}

export function speechRequest(profile: AIModelProfile, character: AICharacter | null | undefined, text: string,
  language: string | undefined, expression: SpeechPerformance,
  overrides: { voice?: string; speed?: number; pitch?: number } = {}) {
  const voice = character?.voiceConfig;
  const { style, voiceTraits } = characterVoiceStyle(voice);
  const options = {
    language,
    voice: overrides.voice || modelVoiceName(voice, profile) || undefined,
    voiceTraits,
    style: [style, expression.voiceStyle].filter(Boolean).join('；') || undefined,
    speed: overrides.speed ?? avatarCallSpeechSpeed(profile.model.endsWith(':seed3') ? undefined : voice?.rate, expression.voiceDelivery?.pace),
    ...(overrides.pitch !== undefined ? { pitch: overrides.pitch } : {}),
  };
  return { options, request: {
    ...options, text, modelId: profile.model,
    providerCode: profile.provider.startsWith('managed:') ? profile.provider.slice('managed:'.length) : undefined,
    emotion: voice?.emotion || undefined,
  } };
}
