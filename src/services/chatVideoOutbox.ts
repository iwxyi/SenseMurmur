import { createStore } from 'zustand';
import type { CharacterMention, MessageAttachment } from '../types/message';
import type { AIModelProfile } from '../types/settings';
import { describeChatVideo, prepareChatVideo } from './videoUnderstanding';
import { onWorkspaceShutdown } from './workspaceLifecycle';

type Phase = 'reading' | 'compressing' | 'waiting' | 'uploading' | 'understanding' | 'sending' | 'failed';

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
  controller: AbortController;
}

interface OutboxState {
  draft?: PendingChatItem;
  items: PendingChatItem[];
  delivering: boolean;
}

export type DeliverChatItem = (item: PendingChatItem, committed: () => void) => Promise<void> | void;

function release(item: PendingChatItem) {
  item.controller.abort();
  if (item.preview) URL.revokeObjectURL(item.preview);
}

function dataUrl(file: File, signal: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    signal.throwIfAborted();
    const reader = new FileReader();
    const abort = () => reader.abort();
    reader.onabort = () => reject(signal.reason);
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(String(reader.result));
    reader.onloadend = () => signal.removeEventListener('abort', abort);
    signal.addEventListener('abort', abort, { once: true });
    reader.readAsDataURL(file);
  });
}

// Only the final, described message goes through the normal message store and sync.
export function createVideoOutbox() {
  const store = createStore<OutboxState>(() => ({ items: [], delivering: false }));
  const state = store.getState;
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
      const url = await dataUrl(prepared, signal);
      const now = Date.now();
      update(item, { phase: 'waiting', source: undefined, percent: undefined, attachments: [{
        id: item.id, kind: 'video', status: 'ready', url, mimeType: prepared.type, altText: '视频',
        sizeBytes: prepared.size, createdAt: now, updatedAt: now,
      }] });
    } catch (error) {
      if (!signal.aborted) update(item, { phase: 'failed', error: error instanceof Error ? error.message : '视频读取失败' });
    }
  }

  function select(file: File, id: string) {
    const old = state().draft;
    if (old) release(old);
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

  function remove(item: PendingChatItem) {
    release(item);
    if (state().draft?.id === item.id) store.setState({ draft: undefined });
    else store.setState({ items: state().items.filter(entry => entry.id !== item.id) });
  }

  function retry(item: PendingChatItem, profile?: AIModelProfile) {
    if (item.phase !== 'failed') return;
    update(item, { phase: item.source ? 'reading' : 'waiting', error: undefined, percent: undefined, profile });
    if (item.source) void prepare(item, item.source);
  }

  // The active composer calls this again when a job finishes or the previous AI turn settles.
  async function advance(deliver: DeliverChatItem, allowed: boolean) {
    const { items: [item], delivering } = state();
    if (!item || delivering || item.phase !== 'waiting') return;
    const video = item.attachments.find(entry => entry.kind === 'video');
    if (video && !allowed) {
      update(item, { phase: 'failed', error: '视频模型已变更或未通过测试，请检查后重试' });
      return;
    }
    if (video && !video.videoDescription) {
      update(item, { phase: 'uploading', percent: 0 });
      try {
        const result = await describeChatVideo(item.profile ?? null, video, item.content, item.controller.signal,
          percent => update(item, percent === 100 ? { phase: 'understanding', percent: undefined } : { phase: 'uploading', percent }));
        update(item, { attachments: [result], phase: 'waiting', percent: undefined });
      } catch (error) {
        if (!item.controller.signal.aborted) {
          console.warn('视频理解失败', error instanceof Error ? error.name : 'UnknownError');
          update(item, { phase: 'failed', error: '视频理解失败，请检查网络和模型配置' });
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
      remove(item);
    };
    try {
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
    const { draft, items } = state();
    if (draft) release(draft);
    items.forEach(release);
    store.setState({ draft: undefined, items: [] });
  }
  return { store, select, enqueue, remove, retry, advance, dispose, setVideoInfo };
}

export type VideoOutbox = ReturnType<typeof createVideoOutbox>;
const queues = new Map<string, VideoOutbox>();
export function chatVideoOutbox(chatId: string, branch: string) {
  const key = JSON.stringify([chatId, branch]);
  let queue = queues.get(key);
  if (!queue) {
    queue = createVideoOutbox();
    queues.set(key, queue);
  }
  return queue;
}
onWorkspaceShutdown(() => {
  queues.forEach(queue => queue.dispose());
  queues.clear();
});
