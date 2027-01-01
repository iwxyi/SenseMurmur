import { allowedFor, displaySummary } from './resourcePolicy';
import { resourceParts, extractPart } from './resourceParts';
import { rankHistoryVectors } from './historySearch';
import { getUsablePreferredAIProfile } from '../types/settings';
import type { LibraryFile } from './resourceFiles';
import type { Message } from '../types/message';
import type { FileItem } from './resourceCatalog';
import type { AvatarSceneAsset } from './avatarCallScene';
import { isSharedAvatarCallMessage } from './avatarCall';
import { redactAiDiagnosticText } from './aiDiagnosticText';
import { sanitizeUserFacingText } from './displayTextSanitizer';

function clean(text: string) {
  return sanitizeUserFacingText(redactAiDiagnosticText(text.replace(/(?:https?:|data:|blob:|file:|\/uploads\/|\/api\/)\S+/gi, ' ')))
    .replace(/\s+/g, ' ').trim();
}

export function imageDescription(...fields: (string | undefined)[]) {
  return [...new Set(fields.flatMap(value => {
    const text = value && clean(value);
    return text && !/^(图片|形象图|照片|image|photo|[^ ]+\.(?:png|webp|jpeg|jpg))$/i.test(text) ? [text] : [];
  }))].join(' · ').slice(0, 280);
}

export function messageImages(messages: Message[]) {
  const visible = messages.filter(isSharedAvatarCallMessage);
  return visible.flatMap((message, index) => {
    const attachments = message.metadata?.attachments ?? [];
    return attachments.flatMap(item => {
      const url = item.resourceKey ? 'resource:' + item.resourceKey : item.url;
      if (item.kind !== 'image' || item.status !== 'ready' || !url) return [];
      const description = imageDescription(item.semanticSummary, item.promptText, item.caption, item.altText);
      if (!description) return [];
      const context = [];
      for (const near of visible.slice(index, index + 4)) {
        if (near !== message && near.metadata?.attachments?.some(a => a.kind === 'image')) break;
        if (near.content.trim()) context.push((near.type === 'user' ? '用户' : '角色') + '：' + clean(near.content).slice(0, 70));
      }
      return [{ url, description, context: context.join(' / '), time: message.timestamp }];
    });
  });
}

export function libraryImages(items: FileItem[], chatId: string, speakerId: string, visible: Set<string>) {
  return items.flatMap(item => {
    if (item.resourceKey || !item.url || item.deletedAt != null || !['image', 'background', 'character'].includes(item.category)) return [];
    if (item.characterId && item.characterId !== speakerId) return [];
    if (item.chatId && (item.chatId !== chatId || (item.sourceType !== 'chat-background' &&
        (!item.messageId || !visible.has(item.messageId))))) return [];
    const description = imageDescription(item.semanticSummary, item.description, item.promptText);
    return description ? [{ url: item.url, description, time: item.createdAt }] : [];
  });
}

// Text overlap only limits the shortlist. The model resolves references, intent and ambiguity.
export function shortlist(images: AvatarSceneAsset[], query: string, seen: Set<string>, limit = 8) {
  const terms = new Set(query.slice(0,500).toLowerCase().match(/[\p{L}\p{N}]/gu));
  const unique = new Map<string, AvatarSceneAsset>();
  for (const image of images) if (!seen.has(image.url)) unique.set(image.url, image);
  return [...unique.values()].map(image => {
    const text = [image.description, image.context].join(' ').toLowerCase();
    return { image, score: (image.boost ?? 0) + [...terms].filter(c => text.includes(c)).length };
  }).sort((a,b) => b.score - a.score || (b.image.time ?? 0) - (a.image.time ?? 0))
    .slice(0, limit).map(entry => entry.image);
}

async function onlineVectors(input: string[], signal: AbortSignal) {
  if (typeof window === 'undefined' || !navigator.onLine) return;
  const { useSettingsStore } = await import('../stores/useSettingsStore');
  const profile = getUsablePreferredAIProfile(useSettingsStore.getState().aiProfiles, 'embedding');
  if (!profile) return;
  const { generateEmbeddings } = await import('./aiClient');
  signal.throwIfAborted();
  return (await generateEmbeddings(profile, input, { signal })).embeddings;
}

// A provider outage should cost at most one timeout across all search tiers.
export function callEmbeddingSession(embed = onlineVectors) {
  let unavailable = false;
  return async (input: string[], signal: AbortSignal) => {
    if (unavailable) return;
    try {
      const vectors = await embed(input,signal);
      if (!vectors) unavailable = true;
      return vectors;
    } catch (error) {
      unavailable = true;
      throw error;
    }
  };
}

export async function rankedImages(images: AvatarSceneAsset[], query: string, seen: Set<string>, signal: AbortSignal, embed = onlineVectors) {
  signal.throwIfAborted();
  const pool = shortlist(images, query, seen, 15);
  const fallback = pool.slice(0,8);
  if (pool.length < 2 || !query.trim()) return fallback;
  try {
    const request = AbortSignal.any([signal, AbortSignal.timeout(1800)]);
    const vectors = await embed([clean(query).slice(0,500), ...pool.map(image => clean(image.description).slice(0,280))], request);
    request.throwIfAborted();
    if (!vectors) return fallback;
    if (vectors.length !== pool.length + 1) throw new Error('向量数量不匹配');
    return rankHistoryVectors(vectors[0], vectors.slice(1))
      .sort((a,b) => b.score - a.score + .012 * (a.id - b.id)).slice(0,8).map(r => pool[r.id]);
  } catch (error) {
    signal.throwIfAborted();
    console.warn('在线向量不可用，已按关键词排序', error instanceof Error ? error.name : 'UnknownError');
    return fallback;
  }
}

export async function callFiles() {
  const files = new Map<string, LibraryFile>();
  if (typeof indexedDB === 'undefined') return files;
  const { libraryOwner, listLocalFiles } = await import('./resourceFiles');
  const owner = libraryOwner();
  const { useResourceSync } = await import('./resourceSync');
  const state = useResourceSync.getState();
  const rows = state.owner === owner ? state.summary?.items ?? [] : [];
  for (const file of await listLocalFiles(owner)) files.set(file.key,file);
  for (const row of rows) if (row.kind === 'file' && (row.deletedAt || (row.analysisRevision ?? 0) > (files.get(row.key)?.sharedRevision ?? 0))) files.delete(row.key);
  return files;
}

export function authorizedImages(images: AvatarSceneAsset[], files: Map<string,LibraryFile>, chat: string, speaker: string) {
  return images.filter(image => {
    if (!image.url.startsWith('resource:')) return true;
    const file = files.get(image.url.slice(9).split('#')[0]);
    return !!file && allowedFor(file,chat,speaker);
  });
}

export async function standaloneCallImages(chat?: string, speaker?: string, records?: Map<string,LibraryFile>) {
  const files = records ?? await callFiles();
  const { analysisKind } = await import('./resourceFiles');
  const assets: AvatarSceneAsset[] = [];
  for (const file of files.values()) {
    if (!allowedFor(file,chat,speaker) || !file.semanticSummary) continue;
    const url = 'resource:' + file.key;
    const time = file.callUses?.last ?? file.updatedAt;
    const boost = Number(!!file.edits?.favorite) + Math.min(.8,(file.callUses?.count ?? 0) * .1);
    const description = imageDescription(displaySummary(file));
    if (description && analysisKind(file) === 'image') assets.push({ url, description, time, boost, mimeType: file.mimeType });
    resourceParts(file).forEach(({ label, tags, locator },i) => {
      if (locator.kind === 'page' && !file.documentIndex?.parts.find(p => p.number === locator.number)?.visual) return;
      assets.push({ url: url + '#' + i, locator, description: imageDescription(label,tags.join('、'),file.edits?.tags?.join('、')),
        time, boost, mimeType: 'image/jpeg' });
    });
  }
  return assets;
}

export async function resolveCallImage(asset: AvatarSceneAsset, signal: AbortSignal, chat?: string, speaker?: string) {
  if (!asset.url.startsWith('resource:')) return asset;
  const { libraryOwner, resourceBlob, libraryRecord, patchLibraryFile } = await import('./resourceFiles');
  const { readDataUrl, prepareAvatarUploadDataUrl } = await import('../utils/avatarUpload');
  signal.throwIfAborted();
  const owner = libraryOwner();
  const key = asset.url.slice(9).split('#')[0];
  const file = await libraryRecord(owner,key);
  if (!file || !allowedFor(file,chat,speaker)) throw new Error('素材已失效');
  const blob = await resourceBlob(owner, key, file.mimeType);
  signal.throwIfAborted();
  const url = asset.locator ? await extractPart(blob,asset.locator,signal)
    : /^image\/(jpeg|webp|png)$/.test(blob.type) ? await readDataUrl(blob)
    : await prepareAvatarUploadDataUrl(blob, { maxSize: 1536, quality: .9, outputType: 'image/jpeg' });
  signal.throwIfAborted();
  const currentFile = await libraryRecord(owner,key);
  if (owner !== libraryOwner() || !currentFile || currentFile.updatedAt !== file.updatedAt || !allowedFor(currentFile,chat,speaker)) throw new Error('素材已失效');
  await patchLibraryFile(owner,key,current => ({ callUses: { count: (current.callUses?.count ?? 0) + 1, last: Date.now() } }),file);
  return { ...asset, url, mimeType: url.slice(5, url.indexOf(';')) };
}
