import { getCharacterModelProfileId, type AICharacter } from '../types/character';
import { getUsablePreferredAIProfile, isAIProfileUsable, type AIModelProfile, type AIModelType } from '../types/settings';
import { synthesizeSpeechWithAdapter } from './aiGenerationAdapter';
import { synthesizeSpeech, usesManagedSpeechProfile } from './speech';

export function avatarCallProfile(character: AICharacter | undefined, profiles: AIModelProfile[], type: AIModelType = 'call') {
  const assignedId = character && getCharacterModelProfileId(character, type);
  const assigned = assignedId && profiles.find((profile) => profile.id === assignedId && profile.type === type);
  return assigned && isAIProfileUsable(assigned) ? assigned : getUsablePreferredAIProfile(profiles, type);
}

export function avatarCallPreview(character: AICharacter) {
  const references = character.visualIdentity?.referenceImages || [];
  return references.find((image) => image.isPrimary)?.url || references[0]?.url || character.avatar;
}

export async function synthesizeAvatarPcm(
  profile: AIModelProfile, character: AICharacter, text: string, language: string, signal: AbortSignal,
) {
  const voice = character.voiceConfig;
  const options = {
    language,
    voice: voice?.voiceName || undefined,
    style: voice?.instructions || voice?.style || undefined,
  };
  let source: ArrayBuffer;
  if (usesManagedSpeechProfile(profile)) {
    const audio = await synthesizeSpeech({
      ...options, text, modelId: profile.model,
      providerCode: profile.provider.startsWith('managed:') ? profile.provider.slice('managed:'.length) : undefined,
    }, { signal });
    source = await (await fetch(audio.audioDataUrl, { signal })).arrayBuffer();
  } else {
    const audio = await synthesizeSpeechWithAdapter({ ...options, profile, input: text, format: 'wav', intent: 'chat-audio' });
    try {
      source = await audio.blob.arrayBuffer();
    } finally {
      URL.revokeObjectURL(audio.objectUrl);
    }
  }
  signal.throwIfAborted();
  const decoder = new OfflineAudioContext(1, 1, 24_000);
  const decoded = await decoder.decodeAudioData(source);
  if (decoded.duration > 60) throw new Error('这轮语音超过 60 秒，请缩短回复后重试');
  const context = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * 24_000)), 24_000);
  const node = context.createBufferSource();
  node.buffer = decoded;
  node.connect(context.destination);
  node.start();
  const mono = (await context.startRendering()).getChannelData(0);
  signal.throwIfAborted();
  const bytes = new Uint8Array(mono.length * 2);
  const view = new DataView(bytes.buffer);
  mono.forEach((sample, index) => view.setInt16(index * 2, Math.round(Math.max(-1, Math.min(1, sample)) * (sample < 0 ? 32768 : 32767)), true));
  const base64 = [];
  for (let offset = 0; offset < bytes.length; offset += 24_576) {
    base64.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + 24_576))));
  }
  return base64.join('');
}
