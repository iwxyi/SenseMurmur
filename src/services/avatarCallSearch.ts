import { conversationFiles as callFiles } from './conversationResources';
export { callFiles };
import { allowedFor, displaySummary } from './resourcePolicy';
import { resourceParts, extractPart } from './resourceParts';
import { historyRanker } from './historyVectorIndex';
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

export function messageImages(messages: Message[], files?: Map<string, LibraryFile>) {
  const visible = messages.filter(isSharedAvatarCallMessage);
  return visible.flatMap((message, index) => {
    const attachments = message.metadata?.attachments ?? [];
    return attachments.flatMap(item => {
      const url = item.resourceKey ? 'resource:' + item.resourceKey : item.url;
      if (item.kind !== 'image' || item.status !== 'ready' || !url) return [];
      const file = item.resourceKey && files?.get(item.resourceKey);
      const description = imageDescription(file ? displaySummary(file) || item.semanticSummary : item.semanticSummary,
        item.promptText, item.caption, item.altText);
      if (!description) return [];
      const context = [];
      for (const near of visible.slice(index, index + 4)) {
        if (near !== message && near.metadata?.attachments?.some(a => a.kind === 'image')) break;
        if (near.content.trim()) context.push((near.type === 'user' ? '用户' : '角色') + '：' + clean(near.content).slice(0, 70));
      }
      const image: AvatarSceneAsset = { url, description, context: context.join(' / '), time: message.timestamp };
      if (!file) return [image];
      image.revision = file.updatedAt;
      image.sourceKey = file.key;
      image.framing = '整图';
      return [image, ...resourceParts(file).flatMap(({ label, tags, locator }, i) => {
        if (locator.kind !== 'object') return [];
        const detail = imageDescription(label, tags.join('、'));
        return detail ? [{ ...image, url: url + '#' + i, locator, description: detail,
          framing: '矩形局部，未去背景。原图：' + description.slice(0, 120) }] : [];
      })];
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
  if (typeof indexedDB === 'undefined' || !crypto.subtle) return (await generateEmbeddings(profile, input, { signal })).embeddings;
  const { libraryOwner } = await import('./resourceFiles');
  const owner = libraryOwner();
  const rank = historyRanker({
    owner, model: JSON.stringify(['resource', profile.id, profile.provider, profile.model, profile.baseUrl]),
    check: () => {
      signal.throwIfAborted();
      if (owner !== libraryOwner()) throw new DOMException('Workspace changed', 'AbortError');
    },
    embed: async texts => (await generateEmbeddings(profile, texts, { signal })).embeddings,
  });
  return { ranks: await rank(input[0], input.slice(1)) };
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
    if (!('ranks' in vectors) && vectors.length !== pool.length + 1) throw new Error('向量数量不匹配');
    return ('ranks' in vectors ? vectors.ranks : rankHistoryVectors(vectors[0], vectors.slice(1)))
      .sort((a,b) => b.score - a.score + .012 * (a.id - b.id)).slice(0,8).map(r => pool[r.id]);
  } catch (error) {
    signal.throwIfAborted();
    console.warn('在线向量不可用，已按关键词排序', error instanceof Error ? error.name : 'UnknownError');
    return fallback;
  }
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
    if (!allowedFor(file,chat,speaker)) continue;
    const url = 'resource:' + file.key;
    const time = file.callUses?.last ?? file.updatedAt;
    const boost = Number(!!file.edits?.favorite) + Math.min(.8,(file.callUses?.count ?? 0) * .1);
    const description = imageDescription(displaySummary(file));
    const origin = { sourceKey: file.key, revision: file.updatedAt };
    const whole = file.insight?.objects?.length ? '整图，含' + file.insight.objects.map(o => o.label).join('、').slice(0, 100) : '整图';
    if (description && analysisKind(file) === 'image') assets.push({ url, description, time, boost, ...origin, framing: whole, mimeType: file.mimeType });
    resourceParts(file).forEach(({ label, tags, locator },i) => {
      if (locator.kind === 'page' && !file.documentIndex?.parts.find(p => p.number === locator.number)?.visual) return;
      const detail = imageDescription(label, tags.join('、'), file.edits?.tags?.join('、'));
      if (!detail) return;
      const framing = locator.kind === 'object' ? '矩形局部，未去背景。原图：' + description.slice(0, 120)
        : locator.kind === 'page' ? '画册第' + locator.number + '页' : '视频画面，第' + locator.frame + '秒';
      assets.push({ url: url + '#' + i, locator, ...origin, description: detail, framing, time, boost, mimeType: 'image/jpeg' });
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
  if (!file || (asset.revision !== undefined && asset.revision !== file.updatedAt) || !allowedFor(file,chat,speaker)) throw new Error('素材已失效');
  const blob = await resourceBlob(owner, key, file.mimeType);
  signal.throwIfAborted();
  const url = asset.locator ? await extractPart(blob,asset.locator,signal)
    : /^image\/(jpeg|webp|png)$/.test(blob.type) ? await readDataUrl(blob)
    : await prepareAvatarUploadDataUrl(blob, { maxSize: 1536, quality: .9, outputType: 'image/jpeg' });
  signal.throwIfAborted();
  const currentFile = await libraryRecord(owner,key);
  if (owner !== libraryOwner() || !currentFile || currentFile.updatedAt !== file.updatedAt || !allowedFor(currentFile,chat,speaker)) throw new Error('素材已失效');
  // Preparing an image can be superseded. Count only references acknowledged by the transport.
  const acknowledged = async (call: string) => {
    if (owner !== libraryOwner()) return;
    await patchLibraryFile(owner, key, current => {
      if (!chat || !speaker || !allowedFor(current, chat, speaker)) return {};
      const last = Date.now();
      const use = { chat, speaker, call, at: last, part: asset.locator && JSON.stringify(asset.locator) };
      return { callUses: { count: (current.callUses?.count ?? 0) + 1, last,
        recent: [...current.callUses?.recent ?? [], use].slice(-8) } };
    }, file);
  };
  return { ...asset, acknowledged, url, mimeType: url.slice(5, url.indexOf(';')) };
}

export type SceneFrame = { sourceKey: string; frame: number };
export function adjacentFrames(assets: AvatarSceneAsset[], previous: SceneFrame) {
  return assets.filter(asset => asset.sourceKey === previous.sourceKey &&
    asset.locator?.kind === 'clip' && asset.locator.frame > previous.frame)
    .sort((a, b) => (a.locator?.kind === 'clip' ? a.locator.frame : 0) -
      (b.locator?.kind === 'clip' ? b.locator.frame : 0)).slice(0, 3);
}

// Follow the visible branch each time, never persist what the user said in a file record.
export function withReferenceHistory(assets: AvatarSceneAsset[], files: Map<string, LibraryFile>,
  messages: Message[], chat: string, speaker: string) {
  const visible = messages.filter(m => m.chatId === chat && isSharedAvatarCallMessage(m) && m.type === 'user');
  return assets.map(asset => {
    if (!asset.sourceKey) return asset;
    const file = files.get(asset.sourceKey);
    if (!file || !allowedFor(file, chat, speaker)) return asset;
    const part = asset.locator && JSON.stringify(asset.locator);
    const use = file.callUses?.recent?.findLast(u => u.chat === chat && u.speaker === speaker && u.part === part);
    if (!use) return asset;
    const line = visible.find(m => m.timestamp > use.at && m.metadata?.avatarCall?.id === use.call);
    if (!line) return asset;
    const feedback = '此前参考图获确认后用户的下一句话，是否评价这件素材需结合语义判断：' + clean(line.content).slice(0, 100);
    return { ...asset, context: [asset.context, feedback].filter(Boolean).join(' / ') };
  });
}
