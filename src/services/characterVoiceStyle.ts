import type { CharacterVoiceConfig } from '../types/character';

export function characterVoiceTraits(voice?: CharacterVoiceConfig) {
  const traits = voice?.voiceProfile?.traits?.map(trait => trait.trim()).filter(Boolean) || [];
  const style = voice?.style?.trim();
  return style && !traits.includes(style) ? [...traits, style] : traits;
}

// Keep provider-specific styles separate from natural language instructions.
export function characterVoiceStyle(voice?: CharacterVoiceConfig, override?: string) {
  const style = override?.trim() || voice?.style?.trim() || undefined;
  const voiceTraits = voice?.voiceProfile?.traits?.map(trait => trait.trim())
    .filter(trait => trait && trait !== style).join('、') || undefined;
  return { style, voiceTraits };
}
