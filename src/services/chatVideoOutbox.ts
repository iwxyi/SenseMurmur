import { usesOfficialProxy } from './aiClient';
import { getLocalDataUserId } from './authStorageScope';
import { clearChatVideos, deleteLocalVideo, localVideoPrefix, videoRecord, videoRef } from './chatVideoDb';
import { setVideoBusy } from './videoWork';
import { createStore } from 'zustand';
import type { CharacterMention, MessageAttachment } from '../types/message';
import type { AIModelProfile } from '../types/settings';
import { describeChatVideo, prepareChatVideo, recoverVideoResult, VideoStillProcessing } from './videoUnderstanding';
import { onWorkspaceShutdown } from './workspaceLifecycle';

type Phase = 'reading' | 'compressing' | 'waiting' | 'uploading' | 'recovering' | 'understanding' | 'sending' | 'failed';

export interface PendingChatItem {
  id: string;
  content: string;
  mentions: CharacterMention[];
  attachments: MessageAttachment[];
  phase: Phase;
  percent?: number;
  error?: string;
  preview?: string;
  videoInfo?: { width: number; height: number; durationMs?: number };
  source?: File;
  profile?: AIModelProfile;
  requestId?: string;
  lookup?: boolean;
  resubmit?: boolean;
  restored?: boolean;
  unconfirmed?: boolean;
  controller: AbortController;
}

interface OutboxState {
  draft?: PendingChatItem;
  items: PendingChatItem[];
  delivering: boolean;
  restoring?: boolean;
  storageError?: string;
}

export type DeliverChatItem = (item: PendingChatItem, committed: () => void) => Promise<void> | void;

function release(item: PendingChatItem) {
  item.controller.abort();
  if (item.preview) URL.revokeObjectURL(item.preview);
}

type SavedItem = Omit<PendingChatItem, 'controller' | 'preview' | 'profile'>;

function savedItem(item: PendingChatItem): SavedItem {
  return { id: item.id, content: item.content, mentions: item.mentions, attachments: item.attachments,
    phase: item.phase, videoInfo: item.videoInfo, source: item.source, requestId: item.requestId,
    lookup: item.lookup, resubmit: item.resubmit, unconfirmed: item.unconfirmed };
}

export function createVideoOutbox(chatId?: string, branch = 'main') {
  const owner = getLocalDataUserId();
  const key = chatId && typeof indexedDB !== 'undefined' ? JSON.stringify([chatId, branch]) : undefined;
  const store = createStore<OutboxState>(() => ({ items: [], delivering: false, restoring: Boolean(key) }));
  const state = store.getState;
  let disposed = false;
  let writes = Promise.resolve();
  function storageError() {
    if (!disposed) store.setState({ storageError: '本地视频缓存不可用，请检查存储空间，暂勿刷新页面' });
  }
  function persist() {
    if (!key || disposed || state().restoring) return;
    const items = state().items.map(savedItem);
    writes = writes.then(async () => {
      await videoRecord('queues', key, items.length ? items : null, owner);
    }).catch(storageError);
  }
  const missingResult = '没有查到上次结果，重新提交视频可能再次产生费用';
  const ready = key ? videoRecord<SavedItem[]>('queues', key, undefined, owner).then(saved => {
    if (disposed || !saved?.length) return;
    const restored: PendingChatItem[] = saved.map(item => ({
      ...item, controller: new AbortController(), phase: 'failed', restored: true,
      preview: item.source ? URL.createObjectURL(item.source) : undefined,
      unconfirmed: item.phase === 'sending' || item.unconfirmed,
      error: item.phase === 'sending' || item.unconfirmed ? '发送状态未确认，请先检查聊天记录'
        : item.lookup ? '上次理解中断，请先查询结果' : item.resubmit ? missingResult : '上次发送未完成，请确认后继续',
    }));
    store.setState({ items: [...restored, ...state().items] });
  }).catch(storageError).finally(() => {
    if (!disposed) store.setState({ restoring: false });
  }) : Promise.resolve();

  store.subscribe((next, previous) => {
    if (disposed) return;
    setVideoBusy(store, Boolean(next.draft || next.delivering || next.items.some(row => ['reading', 'compressing', 'uploading', 'recovering', 'understanding'].includes(row.phase)) || next.items[0]?.phase === 'waiting'));
    if (next.restoring || next.items === previous.items) return;
    if (next.items.length !== previous.items.length || next.items.some((row, i) =>
      row.phase !== previous.items[i]?.phase || row.attachments !== previous.items[i]?.attachments
      || row.videoInfo !== previous.items[i]?.videoInfo)) persist();
  });

  function update(item: PendingChatItem, patch: Partial<PendingChatItem>) {
    if (item.controller.signal.aborted) return;
    const { draft, items } = state();
    if (draft?.id === item.id) store.setState({ draft: { ...draft, ...patch } });
    else store.setState({ items: items.map(entry => entry.id === item.id ? { ...entry, ...patch } : entry) });
  }

  async function prepare(item: PendingChatItem, file: File) {
    const { signal } = item.controller;
    try {
      const prepared = await prepareChatVideo(file, signal, percent => update(item, { phase: 'compressing', percent }));
      signal.throwIfAborted();
      const url = videoRef(chatId ?? '', item.id);
      await videoRecord('videos', url, prepared, owner);
      if (signal.aborted) {
        await deleteLocalVideo(url, owner);
        return;
      }
      if (item.preview) URL.revokeObjectURL(item.preview);
      const now = Date.now();
      update(item, { phase: 'waiting', preview: undefined, source: undefined, percent: undefined, attachments: [{
        id: item.id, kind: 'video', status: 'ready', url, mimeType: prepared.type, altText: '视频',
        sizeBytes: prepared.size, createdAt: now, updatedAt: now,
      }] });
    } catch (error) {
      if (!signal.aborted) update(item, { phase: 'failed', error: error instanceof DOMException ? '本地存储失败，请检查设备空间' : error instanceof Error ? error.message : '视频读取失败' });
    }
  }

  function select(file: File, id: string) {
    const old = state().draft;
    if (old) remove(old);
    const draft: PendingChatItem = { id, source: file, preview: URL.createObjectURL(file), controller: new AbortController(),
      phase: 'reading', content: '', attachments: [], mentions: [] };
    store.setState({ draft });
    void prepare(draft, file);
  }

  function enqueue(id: string, content: string, attachments: MessageAttachment[], mentions: CharacterMention[], profile?: AIModelProfile) {
    const { draft, items } = state();
    const item: PendingChatItem = draft
      ? { ...draft, content, mentions, profile }
      : { id, content, attachments, mentions, profile, phase: 'waiting', controller: new AbortController() };
    store.setState({ draft: undefined, items: [...items, item] });
  }

  function setVideoInfo(item: PendingChatItem, info: NonNullable<PendingChatItem['videoInfo']>) {
    const old = item.videoInfo;
    if (old?.width === info.width && old.height === info.height && old.durationMs === info.durationMs) return;
    update(item, { videoInfo: info });
  }

  function remove(item: PendingChatItem, committed = false) {
    const ref = item.attachments.find(entry => entry.kind === 'video' && !entry.libraryId)?.url;
    if (!committed && !item.unconfirmed && ref?.startsWith(localVideoPrefix)) void deleteLocalVideo(ref, owner).catch(storageError);
    release(item);
    if (state().draft?.id === item.id) store.setState({ draft: undefined });
    else store.setState({ items: state().items.filter(entry => entry.id !== item.id) });
  }

  function retry(item: PendingChatItem, profile?: AIModelProfile) {
    if (item.phase !== 'failed') return;
    update(item, { phase: item.source ? 'reading' : 'waiting', error: undefined, percent: undefined, profile, restored: false });
    if (item.source) void prepare(item, item.source);
  }

  // The active composer calls this again when a job finishes or the previous AI turn settles.
  async function advance(deliver: DeliverChatItem, allowed: boolean) {
    const { items: [item], delivering } = state();
    if (disposed || state().restoring || !item || delivering || item.phase !== 'waiting') return;
    const video = item.attachments.find(entry => entry.kind === 'video');
    if (video && !video.videoDescription && item.lookup) {
      // The previous official request belongs to this account even if its model was changed or removed.
      const signal = item.controller.signal;
      update(item, { phase: 'recovering' });
      try {
        const result = await recoverVideoResult(video, item.requestId || item.id, signal);
        if (result) update(item, { attachments: [result], phase: 'waiting', lookup: false });
        else update(item, { phase: 'failed', lookup: false, resubmit: true, error: missingResult });
      } catch (error) {
        if (!signal.aborted) update(item, { phase: 'failed', error: error instanceof VideoStillProcessing
          ? error.message : '查询上次结果失败，请稍后再查。视频未重新上传' });
      }
      return;
    }
    if (video && !video.videoDescription && !allowed) {
      update(item, { phase: 'failed', error: '视频模型已变更或未通过测试，请检查后重试' });
      return;
    }
    if (video && !video.videoDescription) {
      const official = item.profile && usesOfficialProxy(item.profile);
      const requestId = item.requestId || item.id;
      const signal = item.controller.signal;
      update(item, { phase: 'uploading', percent: 0, requestId, lookup: Boolean(official), resubmit: false });
      try {
        await writes;
        signal.throwIfAborted();
        const result = await describeChatVideo(item.profile ?? null, video, item.content, signal,
          percent => update(item, percent === 100 ? { phase: 'understanding', percent: undefined } : { phase: 'uploading', percent }), requestId);
        update(item, { attachments: [result], phase: 'waiting', lookup: false, percent: undefined });
      } catch (error) {
        if (!item.controller.signal.aborted) {
          console.warn('视频理解失败', error instanceof Error ? error.name : 'UnknownError');
          update(item, { phase: 'failed', error: official ? '视频理解未完成，请先查询结果' : '视频理解失败，请检查网络和模型配置' });
        }
      }
      return;
    }
    store.setState({ delivering: true });
    update(item, { phase: 'sending' });
    let committed = false;
    const acknowledge = () => {
      if (committed) return;
      committed = true;
      remove(item, true);
    };
    try {
      await writes;
      item.controller.signal.throwIfAborted();
      const outgoing = video && item.videoInfo ? { ...item, attachments: [{ ...video, ...item.videoInfo }] } : item;
      await deliver(outgoing, acknowledge);
      acknowledge();
    } catch (error) {
      if (!committed) update(item, { phase: 'failed', error: '消息发送失败' });
      else throw error;
    } finally {
      store.setState({ delivering: false });
    }
  }

  function dispose() {
    disposed = true;
    setVideoBusy(store, false);
    const { draft, items } = state();
    if (draft) {
      release(draft);
      const ref = draft.attachments[0]?.url;
      if (ref) void deleteLocalVideo(ref, owner).catch(() => console.warn('清理视频草稿失败'));
    }
    items.forEach(release);
    store.setState({ draft: undefined, items: [] });
  }
  return { store, ready, flushed: () => writes, select, enqueue, remove, retry, advance, dispose, setVideoInfo };
}

export type VideoOutbox = ReturnType<typeof createVideoOutbox>;
const queues = new Map<string, VideoOutbox>();
export function chatVideoOutbox(chatId: string, branch: string) {
  const key = JSON.stringify([getLocalDataUserId(), chatId, branch]);
  let queue = queues.get(key);
  if (!queue) {
    queue = createVideoOutbox(chatId, branch);
    queues.set(key, queue);
  }
  return queue;
}
export async function purgeVideoOutboxes(chats: string[], owner: string) {
  const ids = new Set(chats);
  const pending: Promise<void>[] = [];
  for (const [key, queue] of queues) {
    const [user, chat] = JSON.parse(key);
    if (user !== owner || !ids.has(chat)) continue;
    queue.dispose();
    queues.delete(key);
    pending.push(queue.flushed());
  }
  await Promise.all(pending);
  await Promise.all(chats.map(chat => clearChatVideos(chat, owner)));
}

onWorkspaceShutdown(() => {
  queues.forEach(queue => queue.dispose());
  queues.clear();
});
