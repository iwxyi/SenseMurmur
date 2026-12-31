import { isAIProfileUsable, resolveAIModelInputCapabilities, type AIModelProfile } from '../types/settings';
import type { ChatMessageImageAttachment } from './aiClient';

export interface CharacterDraftReference extends ChatMessageImageAttachment {
  number: number;
}

export function referenceOrder(images: CharacterDraftReference[]) {
  return images.map(({ number }, index) => `#${index + 1} = 图${number} = P${number}`).join(', ');
}

export function draftReferenceLimit(profile?: AIModelProfile) {
  if (!isAIProfileUsable(profile)) return 0;
  if (profile.type === 'image') {
    if (!profile.imageCapabilities?.referenceImage || profile.imageCapabilities.textToImage === false) return 0;
    return profile.imageCapabilities.multiReferenceImage ? Infinity : 1;
  }
  const capabilities = resolveAIModelInputCapabilities(profile);
  return capabilities.imageInput ? (capabilities.multiImageInput ? capabilities.maxAttachments : 1) : 0;
}
