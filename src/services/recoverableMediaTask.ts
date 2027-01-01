import type { MessageAttachment } from '../types/message';

export function isRecoverableMediaAttachment(attachment: MessageAttachment) {
  if (attachment.kind === 'image' && attachment.pendingImageUpload && attachment.generationJobId) {
    return attachment.status === 'generating' || attachment.status === 'failed' || attachment.status === 'queued';
  }
  const supported = attachment.kind === 'video'
    || (attachment.kind === 'audio' && attachment.audioPurpose === 'music_generation')
    || (attachment.kind === 'image' && Boolean(attachment.executionQuoteId || attachment.mediaTaskId));
  return supported && Boolean(attachment.mediaTaskId || attachment.generationJobId)
    && (attachment.status === 'generating' || (attachment.status === 'queued' && Boolean(attachment.mediaTaskId)));
}
