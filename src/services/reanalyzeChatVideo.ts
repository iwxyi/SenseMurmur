import type { Message, MessageAttachment } from '../types/message';
import type { AIModelProfile } from '../types/settings';
import { useMessageStore } from '../stores/useMessageStore';
import { api } from './api';
import { refreshChatExecutionLeaseBeforeWrite } from './chatExecutionLease';
import { isLocalOnlyMediaMode } from './richMessageMedia';
import { describeChatVideo } from './videoUnderstanding';
import { setVideoBusy } from './videoWork';
import { getWorkspaceSignal } from './workspaceLifecycle';

const active = new Set<string>();

export async function reanalyzeChatVideo(message: Message, attachment: MessageAttachment, profile: AIModelProfile) {
  const signal = getWorkspaceSignal();
  const key = JSON.stringify([message.chatId, message.id, attachment.id]);
  if (active.has(key)) throw new Error('视频正在理解中');
  function latest() {
    signal.throwIfAborted();
    const state = useMessageStore.getState();
    const current = (state.messageWindowsByChatId[message.chatId]?.messages ?? state.messages)
      .find(row => row.id === message.id && row.chatId === message.chatId);
    const clip = current?.metadata?.attachments?.find(row => row.id === attachment.id);
    if (!current || current.isDeleted || current.metadata?.withdrawal?.withdrawn || current.type !== 'user'
      || current.content !== message.content || !clip || clip.kind !== 'video' || clip.updatedAt !== attachment.updatedAt
      || !clip.url || clip.url !== attachment.url) throw new Error('视频消息已变更');
    return current;
  }
  const job = {};
  active.add(key);
  setVideoBusy(job, true);
  try {
    const local = isLocalOnlyMediaMode();
    if (!latest().serverId && !local && message.id.startsWith('local-message-')) throw new Error('请等待消息同步');
    const result = await describeChatVideo(profile, attachment, message.content, signal, undefined, crypto.randomUUID());
    function updated() {
      const current = latest();
      const attachments = current.metadata?.attachments?.map(row => row.id === attachment.id ? { ...row,
        videoDescription: result.videoDescription, videoUsage: result.videoUsage, updatedAt: result.updatedAt } : row);
      return { ...current, metadata: { ...current.metadata, attachments } };
    }
    if (!local) {
      await refreshChatExecutionLeaseBeforeWrite(message.chatId);
      const next = updated();
      await api.updateMessageMetadata(next.serverId || next.id, next.metadata, next.chatId);
    }
    useMessageStore.getState().upsertMessage(updated(), { replaceAttachments: true });
  } finally {
    active.delete(key);
    setVideoBusy(job, false);
  }
}
