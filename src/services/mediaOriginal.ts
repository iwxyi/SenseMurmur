import { getLocalDataUserId } from './authStorageScope';
import { backendUrl } from './backendUrl';
import { readReferenceImage, cacheKey, originalBlob } from './referenceImageCache';
import { readOriginal, saveOriginal, removeOriginal } from './resourceStorage';
import { assertWorkspaceActive, getWorkspaceSignal } from './workspaceLifecycle';

type Kind = 'image' | 'audio' | 'video';
const loading = new Map<string, Promise<Blob>>();
export function mediaPath(source?: string) {
  const prefix = backendUrl('/uploads/media/');
  return source?.startsWith('/uploads/media/') ? source
    : source?.startsWith(prefix) ? '/uploads/media/' + source.slice(prefix.length) : undefined;
}

// The managed TTS response already includes the exact bytes stored on the server.
export async function cacheSynthesizedAudio(url: string, dataUrl: string, checksum?: string) {
  const path = mediaPath(url);
  if (!path || !checksum || typeof indexedDB === 'undefined') return;
  const blob = originalBlob(dataUrl);
  if (!blob?.type.startsWith('audio/')) return;
  await saveOriginal(getLocalDataUserId(), 'audio/' + cacheKey(path), blob, checksum).catch(reportOriginalStorageError);
}

export async function readMediaOriginal(path: string, kind: Kind, checksum?: string) {
  if (kind === 'image') return readReferenceImage(path, undefined, checksum);
  const owner = getLocalDataUserId();
  const signal = getWorkspaceSignal();
  assertWorkspaceActive(signal);
  const link = kind + '/' + cacheKey(path);
  const key = JSON.stringify([owner, link, checksum]);
  let task = loading.get(key);
  if (!task) {
    task = (async () => {
      if (typeof indexedDB !== 'undefined') {
        try {
          const blob = await readOriginal(owner, link, checksum);
          if (blob) return blob;
        } catch (error) { reportOriginalStorageError(error); }
      }
      const { fetchMediaAssetContent } = await import('./mediaAssetContent');
      assertWorkspaceActive(signal);
      const response = await fetchMediaAssetContent(path, kind, AbortSignal.timeout(180_000));
      if (!response.ok) throw new Error('读取媒体失败（HTTP ' + response.status + '）');
      const blob = await response.blob();
      if (!blob.size || !blob.type.startsWith(kind + '/')) throw new Error('媒体文件为空或格式错误');
      assertWorkspaceActive(signal);
      if (typeof indexedDB !== 'undefined') await saveOriginal(owner, link, blob, checksum).catch(reportOriginalStorageError);
      return blob;
    })().finally(() => loading.delete(key));
    loading.set(key, task);
  }
  const blob = await task;
  assertWorkspaceActive(signal);
  return blob;
}

export function reportOriginalStorageError(error: unknown) {
  console.warn('[resource-original]', error instanceof Error ? error.name : 'StorageError');
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('resource-library-error'));
}

export async function forgetMediaOriginal(path: string, kind: 'audio' | 'video') {
  const owner = getLocalDataUserId();
  const link = kind + '/' + cacheKey(path);
  const prefix = JSON.stringify([owner, link]).slice(0, -1) + ',';
  await Promise.allSettled([...loading].filter(([key]) => key.startsWith(prefix)).map(([, task]) => task));
  await removeOriginal(owner, link);
}

// Preserve the source before creating smaller avatars, previews or posters.
export async function archiveWork(content: string | Blob, chatId?: string) {
  if (typeof indexedDB === 'undefined') return;
  const signal = getWorkspaceSignal();
  try {
    const blob = typeof content === 'string' ? originalBlob(content) : content;
    if (!blob) return;
    const { libraryOwner, saveGeneratedWork } = await import('./resourceFiles');
    assertWorkspaceActive(signal);
    return await saveGeneratedWork(libraryOwner(), chatId, blob);
  } catch (error) {
    if (!signal.aborted) reportOriginalStorageError(error);
  }
}
