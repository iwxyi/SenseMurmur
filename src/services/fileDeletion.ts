import type { Message, MessageAttachment } from '../types/message';
import type { FileItem } from './resourceCatalog';
import { api } from './api';
import { useAuthStore } from '../stores/useAuthStore';
import { useMessageStore } from '../stores/useMessageStore';
import { useCharacterStore } from '../stores/useCharacterStore';
import { getVisualReferenceImages } from '../types/character';

export type DeletableFile = Pick<FileItem, 'id'> & Partial<FileItem>;

function placeholder(a: MessageAttachment): MessageAttachment {
  return { id: a.id, slotId: a.slotId, kind: a.kind, status: 'deleted', altText: '此文件已删除',
    createdAt: a.createdAt, updatedAt: Date.now() };
}

async function deleteLibraryEntry(item: DeletableFile) {
  const file = item.libraryFile!;
  const { libraryOwner, resourceOwner, removeWorkspaceCopy, resourceEvent } = await import('./resourceFiles');
  const owner = libraryOwner();
  let removed: string[];
  if (resourceOwner()) {
    const { removeResource } = await import('./resourceSync');
    removed = await removeResource(owner, file);
  } else {
    await removeWorkspaceCopy(file);
    const { removeIndex } = await import('./resourceVersions');
    removed = await removeIndex(owner, file);
  }
  window.dispatchEvent(new Event(resourceEvent));
  return removed;
}

async function deleteArtifact(item: DeletableFile) {
  const { useAssistantArtifactStore } = await import('../stores/useAssistantArtifactStore');
  const id = item.artifactId!;
  if (!useAssistantArtifactStore.getState().items.some(a => a.id === id) && item.chatId) {
    await useAssistantArtifactStore.getState().refreshArtifactsFromCloud(item.chatId);
  }
  const state = useAssistantArtifactStore.getState();
  if (!state.items.some(a => a.id === id)) throw new Error('请开启 AI 产物同步后重试');
  state.deleteArtifact(id);
}

export async function deleteFileItems(items: DeletableFile[]) {
  const messageState = useMessageStore.getState();
  const messages = new Map<string, Message>([
    ...Object.values(messageState.messageWindowsByChatId).flatMap(window => window.messages),
    ...messageState.messages,
  ].map(message => [message.id, message]));
  const cloud = useAuthStore.getState().authMode === 'cloud';
  const cloudIds = new Set<string>();
  const keys = new Set<string>();
  const localIds = new Set<string>();
  for (const item of items) {
    if (item.libraryFile) {
      for (const key of await deleteLibraryEntry(item)) keys.add(key);
    } else if (item.artifactId) {
      await deleteArtifact(item);
    } else if (item.id.startsWith('local-') && item.messageId) {
      const attachment = messages.get(item.messageId)?.metadata?.attachments?.find(a => a.id === item.attachmentId);
      if (!attachment || attachment.assetId || item.id !== `local-${item.messageId}-${attachment.id}`) throw new Error('附件已变化，请刷新后重试');
      localIds.add(item.id);
    } else if (item.syncStatus === 'local-only' && item.id.startsWith('group/')) {
      localIds.add(item.id);
    } else if (item.syncStatus === 'local-only' && item.characterId) {
      const character = useCharacterStore.getState().characters.find(c => c.id === item.characterId);
      if (!character || (item.category === 'avatar' && character.avatar !== item.url)) throw new Error('素材已变化，请刷新后重试');
      localIds.add(item.id);
    } else {
      cloudIds.add(item.id);
    }
  }
  const ids = [...cloudIds];
  for (let start = 0; start < ids.length; start += 100) {
    const batch = ids.slice(start, start + 100);
    const result = await api.deleteFiles(batch);
    if (!result.success || result.deleted !== batch.length) throw new Error('部分文件未删除，请刷新后重试');
  }
  for (const current of messages.values()) {
    let changed = false;
    let persist = false;
    const attachments = current.metadata?.attachments?.map(a => {
      const local = (a.resourceKey && keys.has(a.resourceKey)) || (a.libraryId && localIds.has(a.libraryId)) || localIds.has(`local-${current.id}-${a.id}`) || (a.kind === 'file' && a.checksum && keys.has(a.checksum));
      if (!local && !(a.libraryId && cloudIds.has(a.libraryId)) && !(a.assetId && cloudIds.has(a.assetId))) return a;
      if (local) persist = true;
      changed = true;
      return placeholder(a);
    });
    if (!changed) continue;
    if (cloud && persist) {
      if (current.serverId) {
        await api.updateMessageMetadata(current.serverId, { attachments }, current.chatId);
      } else if (!messageState.pendingOperations.some(operation => operation.kind === 'create' && (
        operation.localMessageId === current.id || operation.payload?.clientKey === (current.clientKey || current.id)
      ))) throw new Error('消息尚未完成同步，请同步后重试删除');
    }
    messageState.upsertMessage({ ...current, metadata: { ...current.metadata, attachments } }, { replaceAttachments: true });
  }
  const removed = new Set([...ids, ...localIds]);
  if (typeof indexedDB !== 'undefined') {
    const { forgetReferenceImage } = await import('./referenceImageCache');
    const { forgetMediaOriginal } = await import('./mediaOriginal');
    for (const item of items) {
      if (!removed.has(item.id) || !item.url) continue;
      if (item.url.startsWith('local-video:')) {
        const { deleteLocalVideo } = await import('./chatVideoDb');
        await deleteLocalVideo(item.url);
      } else if (item.mimeType?.startsWith('video/')) await forgetMediaOriginal(item.url, 'video');
      else if (item.mimeType?.startsWith('audio/')) await forgetMediaOriginal(item.url, 'audio');
      else if (item.mimeType?.startsWith('image/') || item.category === 'image') await forgetReferenceImage(item.url);
    }
  }
  const urls = new Set(items.filter(item => removed.has(item.id) && item.url && item.chatId && ['avatar','background'].includes(item.category || '')).map(item => item.url));
  const state = useCharacterStore.getState();
  for (const character of state.characters) {
    const images = getVisualReferenceImages(character);
    const kept = images.filter(image => !removed.has(image.assetId || image.id));
    const identity = character.visualIdentity;
    const sheets = identity?.sheets?.filter(sheet => !removed.has(sheet.id));
    const avatar = items.some(item => item.characterId === character.id && removed.has(item.id) && item.url === character.avatar);
    const visuals = kept.length !== images.length || sheets?.length !== identity?.sheets?.length;
    if (!avatar && !visuals) continue;
    await state.updateCharacter(character.id, {
      ...(avatar && { avatar: '' }),
      ...(visuals && { visualReferenceImages: kept, visualIdentity: {
        ...identity, referenceImages: kept, sheets,
        activeSheetId: sheets?.find(sheet => sheet.id === identity?.activeSheetId)?.id,
        primaryReferenceImageId: kept.find(image => image.id === identity?.primaryReferenceImageId)?.id ?? null,
      } }),
    });
  }
  if (urls.size) {
    const { useChatStore } = await import('../stores/useChatStore');
    const chats = useChatStore.getState();
    for (const chat of chats.chats) {
      const visual = chat.groupVisual;
      if (!visual || (!urls.has(visual.avatarUrl || '') && !urls.has(visual.backgroundUrl || ''))) continue;
      await chats.updateChat(chat.id, { groupVisual: { ...visual,
        ...(urls.has(visual.avatarUrl || '') && { avatarUrl: null }),
        ...(urls.has(visual.backgroundUrl || '') && { backgroundUrl: null }),
      } });
    }
  }
}
