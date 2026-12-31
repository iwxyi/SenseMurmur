import type { AICharacter, CharacterVoiceConfig } from '../types/character';

type Target = { provider: string; model: string };

export function voiceKey(target?: Target) {
  if (!target?.model) return '';
  if (target.model === 'tts-volcengine') return 'managed/tts-volcengine:seed3';
  const managed = target.provider === 'official' || target.provider.startsWith('official-') || target.provider.startsWith('managed:');
  const model = managed ? target.model.replace(/:hd28$/, '') : target.model;
  return (managed ? 'managed' : target.provider) + '/' + model;
}

export function selectVoiceModel(config: CharacterVoiceConfig, key: string): CharacterVoiceConfig {
  if (!key || config.voiceModelKey === key) return config;
  const modelVoices = { ...config.modelVoices };
  const old = config.voiceModelKey?.replace(/^(managed\/.+):hd28$/, '$1');
  if (old === key) return { ...config, voiceModelKey: key };
  if (!old) {
    const previous = config.providerCode?.replace(/^managed:/, '');
    const different = previous && previous !== 'official' && key.startsWith('managed/tts-') && !key.startsWith('managed/tts-' + previous);
    const legacySeed = key.endsWith(':seed3') && config.voiceName && !config.voiceName.includes('_v3_');
    if (!different && !legacySeed) return { ...config, voiceModelKey: key };
    if (config.voiceName) {
      const legacyKey = previous && previous !== 'official' ? 'managed/tts-' + previous : 'legacy';
      modelVoices[legacyKey] ??= { voiceName: config.voiceName, role: config.role, providerCode: previous,
        voiceSource: config.voiceSource === 'auto' ? 'auto' : 'manual' };
    }
  } else if (config.voiceName) {
    modelVoices[old] = { voiceName: config.voiceName, role: config.role, providerCode: config.providerCode,
      voiceSource: config.voiceSource === 'auto' ? 'auto' : 'manual' };
  } else {
    delete modelVoices[old];
  }
  const alias = key + ':hd28';
  const saved = modelVoices[key] ?? (key.startsWith('managed/') ? modelVoices[alias] : undefined);
  if (saved && key.startsWith('managed/')) delete modelVoices[alias];
  return { ...config, voiceModelKey: key, modelVoices, voiceName: saved?.voiceName, role: saved?.role,
    providerCode: saved?.providerCode, voiceSource: saved?.voiceSource, assignmentStatus: saved ? 'assigned' : undefined };
}

export function modelVoiceName(config: CharacterVoiceConfig | undefined, profile: Target) {
  return config && selectVoiceModel(config, voiceKey(profile)).voiceName;
}

export function usedCharacterVoiceIds(characters: Pick<AICharacter, 'voiceConfig'>[], target?: Target) {
  const used = new Set<string>();
  for (const { voiceConfig } of characters) {
    if (!voiceConfig) continue;
    const id = target ? modelVoiceName(voiceConfig, target) : voiceConfig.voiceName;
    if (id) used.add(id);
    if (!target) {
      for (const saved of Object.values(voiceConfig.modelVoices || {})) {
        if (saved.voiceName) used.add(saved.voiceName);
      }
    }
  }
  return [...used];
}
