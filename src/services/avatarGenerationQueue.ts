import { archiveWork } from './mediaOriginal';
import { shouldSkipCloudSync } from '../stores/storeSyncHelpers';
import type { AIModelProfile } from '../types/settings';
import { generateImageWithAdapter, type ImageReferenceInput } from './aiGenerationAdapter';
import { useCharacterStore } from '../stores/useCharacterStore';
import { useAuthStore } from '../stores/useAuthStore';
import { describeSheetFailure, sheetFailureMessage, type SheetFailure, type SheetRequest } from './characterSheet';
import type { CharacterSheet, CharacterVisualReferenceImage } from '../types/character';
import { api } from './api';
import { logRecoverableError } from './diagnostics';
import { prepareAvatarUploadDataUrl, prepareGeneratedPortraitUpload, prepareGeneratedSheet } from '../utils/avatarUpload';
import { assertWorkspaceActive, isWorkspaceActive, onWorkspaceShutdown } from './workspaceLifecycle';

export type AvatarGenerationStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface AvatarGenerationTaskState {
  id: string;
  createdAt: number;
  targetKey: string;
  status: AvatarGenerationStatus;
  error: string | null;
  imageDataUrl: string | null;
  isVariation?: boolean;
  generatedSheet?: CharacterSheet;
  generatingSheet?: boolean;
  sheetFailure?: SheetFailure;
  generationPrompt?: string;
  characterId?: string | null;
  accountAvatar?: boolean;
  description?: string;
  negativePrompt?: string;
  seed?: string | number | null;
}

interface AvatarGenerationTask extends AvatarGenerationTaskState {
  errorReporting?: 'queue' | 'caller';
  portrait?: boolean;
  galleryCharacterId?: string;
  primaryPortrait?: { label?: string; previousId?: string | null };
  referenceImage?: ImageReferenceInput;
  sheet?: SheetRequest;
  appearanceState?: string;
  prompt: string;
  profile: AIModelProfile;
  negativePrompt?: string;
  seed?: string | number | null;
  controller: AbortController | null;
  description?: string;
}

type TaskListener = (state: AvatarGenerationTaskState) => void;
type QueueSummaryListener = (summary: AvatarGenerationQueueSummary) => void;

export interface AvatarGenerationQueueSummary {
  queued: number;
  running: number;
  active: number;
  current?: string;
  recentErrors: AvatarGenerationRecentError[];
}

export interface AvatarGenerationRecentError {
  id: string;
  title: string;
  message: string;
  createdAt: number;
}

class AvatarGenerationQueueService {
  private queue: string[] = [];
  private tasks = new Map<string, AvatarGenerationTask>();
  private listenersByTask = new Map<string, Set<TaskListener>>();
  private listenersByTarget = new Map<string, Set<TaskListener>>();
  private summaryListeners = new Set<QueueSummaryListener>();
  private latestTaskIdByTarget = new Map<string, string>();
  private dismissedErrorIds = new Set<string>();
  private draftSaves = new Map<string, Promise<void>>();
  private runningTaskId: string | null = null;

  enqueue(profile: AIModelProfile, prompt: string, options: { primaryPortrait?: AvatarGenerationTask['primaryPortrait']; sheet?: SheetRequest; isVariation?: boolean; appearanceState?: string; galleryCharacterId?: string; targetKey: string; referenceImage?: ImageReferenceInput; characterId?: string | null; accountAvatar?: boolean; negativePrompt?: string; seed?: string | number | null; description?: string; portrait?: boolean; errorReporting?: 'queue' | 'caller' }) {
    assertWorkspaceActive();
    if (options.referenceImage && (!profile.imageCapabilities?.referenceImage || !options.referenceImage.url.trim())) {
      throw new Error('A primary image and reference-image support are required.');
    }
    const previous = this.getLatestTaskForTarget(options.targetKey);
    if (previous && (previous.status === 'queued' || previous.status === 'running')) {
      this.cancel(previous.id);
    }

    const id = `avatar-task-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const task: AvatarGenerationTask = {
      id,
      createdAt: Date.now(),
      targetKey: options.targetKey,
      galleryCharacterId: options.galleryCharacterId,
      primaryPortrait: options.primaryPortrait,
      portrait: options.portrait,
      characterId: options.characterId || null,
      accountAvatar: options.accountAvatar === true,
      prompt,
      profile,
      referenceImage: options.referenceImage,
      isVariation: options.isVariation ?? Boolean(options.referenceImage),
      sheet: options.sheet,
      generatingSheet: !!options.sheet,
      appearanceState: options.appearanceState,
      negativePrompt: options.negativePrompt,
      seed: options.seed,
      status: 'queued',
      error: null,
      imageDataUrl: null,
      description: options.description,
      errorReporting: options.errorReporting,
      controller: null,
    };

    this.tasks.set(id, task);
    this.latestTaskIdByTarget.set(options.targetKey, id);
    this.queue.push(id);
    this.emit(task);
    void this.processNext();
    return id;
  }

  // Results arriving after the form took its save snapshot must go to the new
  // character, or back to the open draft if saving failed.
  beginDraftSave(...keys: string[]) {
    let resume!: () => void;
    const pending = new Promise<void>(resolve => { resume = resolve; });
    for (const key of keys) this.draftSaves.set(key, pending);
    return () => {
      for (const key of keys) {
        if (this.draftSaves.get(key) === pending) this.draftSaves.delete(key);
      }
      resume();
    };
  }

  discardDraft(...keys: string[]) {
    for (const key of keys) {
      const id = this.latestTaskIdByTarget.get(key);
      if (!id) continue;
      this.cancel(id);
      this.latestTaskIdByTarget.delete(key);
      this.tasks.delete(id);
    }
  }

  bindDraft(avatarKey: string, portraitKey: string, id: string) {
    for (const key of [avatarKey, portraitKey]) {
      const task = this.tasks.get(this.latestTaskIdByTarget.get(key) || '');
      if (!task) continue;
      this.latestTaskIdByTarget.delete(key);
      if (task.status !== 'queued' && task.status !== 'running') continue;
      if (key === avatarKey) {
        task.characterId = id;
        task.targetKey = `character:${id}`;
      } else {
        task.galleryCharacterId = id;
        task.targetKey = `character-visual:${id}`;
      }
      this.latestTaskIdByTarget.set(task.targetKey, task.id);
      this.emit(task);
    }
  }

  private async saveVisualAsset(id: string, task: AvatarGenerationTask, url: string, signal: AbortSignal, sheet?: CharacterSheet) {
    const current = () => useCharacterStore.getState().characters.find((item) => item.id === id && !item.deletedAt);
    if (!current()) return;
    const pending = () => useCharacterStore.getState().pendingOperations.find((op) => op.kind === 'create' && op.entityId === id);
    if (!shouldSkipCloudSync() && pending()) {
      await new Promise<void>((resolve, reject) => {
        const stop = useCharacterStore.subscribe(check);
        function check() {
          const operation = pending();
          if (!signal.aborted && operation && operation.status !== 'failed' && current()) return;
          stop();
          signal.removeEventListener('abort', check);
          if (operation?.status === 'failed') reject(new Error('角色同步失败，无法保存形象图'));
          else resolve();
        }
        signal.addEventListener('abort', check);
        check();
      });
    }
    signal.throwIfAborted();
    if (!current()) return;
    if (sheet) {
      const saved = shouldSkipCloudSync() ? sheet : await api.createCharacterVisualAsset(id, {
        dataUrl: url, label: sheet.label, generationPrompt: sheet.generationPrompt, source: 'sheet',
      });
      signal.throwIfAborted();
      if (!current()) return;
      const sheets = current()?.visualIdentity?.sheets || [];
      useCharacterStore.getState().applyCharacterSheets(id, [...sheets.filter(item => item.id !== saved.id),
        { id: saved.id, url: saved.url, label: saved.label || undefined, generationPrompt: saved.generationPrompt, mimeType: saved.mimeType, createdAt: saved.createdAt }]);
      return;
    }
    const assets = () => current()?.visualIdentity?.referenceImages || current()?.visualReferenceImages || [];
    const shouldPromote = () => task.primaryPortrait
      ? !assets().length || (current()?.visualIdentity?.primaryReferenceImageId ?? null) === (task.primaryPortrait.previousId ?? null)
      : !task.isVariation && !assets().length;
    const label = task.primaryPortrait?.label || task.description;
    const localId = 'local-visual-' + task.id;
    let asset: CharacterVisualReferenceImage = {
      id: localId, assetId: localId, url, mimeType: 'image/png', source: 'generated',
      label, generationPrompt: task.prompt, isPrimary: shouldPromote(), createdAt: Date.now(),
    };
    if (!shouldSkipCloudSync()) {
      const dataUrl = await prepareGeneratedPortraitUpload(url);
      signal.throwIfAborted();
      if (!current()) return;
      const saved = await api.createCharacterVisualAsset(id, {
        dataUrl, generationPrompt: task.prompt, label: label || '形象图', source: 'generated', isPrimary: shouldPromote(),
      });
      asset = { ...saved, assetId: saved.assetId || saved.id, label: saved.label || undefined, generationPrompt: saved.generationPrompt || task.prompt };
    }
    signal.throwIfAborted();
    if (!current()) return;
    useCharacterStore.getState().applyLocalCharacterVisualAssets(id,
      [...assets().filter((item) => item.id !== asset.id), asset],
      asset.isPrimary ? asset.id : current()?.visualIdentity?.primaryReferenceImageId || null);
  }

  getLatestTaskForTarget(targetKey: string) {
    const taskId = this.latestTaskIdByTarget.get(targetKey);
    return taskId ? this.toPublicState(this.tasks.get(taskId)) : null;
  }

  // A saved gallery result must not be uploaded again when the editor reopens.
  acknowledgeGalleryImage(targetKey: string, taskId: string) {
    if (this.latestTaskIdByTarget.get(targetKey) === taskId && this.tasks.get(taskId)?.status === 'succeeded') {
      this.latestTaskIdByTarget.delete(targetKey);
    }
  }

  subscribe(taskId: string, listener: TaskListener) {
    return this.subscribeInternal(this.listenersByTask, taskId, listener, this.tasks.get(taskId) || null);
  }

  waitForTask(taskId: string) {
    return new Promise<AvatarGenerationTaskState>((resolve, reject) => {
      let unsubscribe: () => void = () => {};
      let settled = false;
      const finish = (callback: () => void) => {
        if (settled) return;
        settled = true;
        callback();
        unsubscribe();
      };
      unsubscribe = this.subscribe(taskId, (state) => {
        if (state.status === 'succeeded') {
          finish(() => resolve(state));
        } else if (state.status === 'failed' || state.status === 'cancelled') {
          finish(() => reject(new Error(state.error || '图片生成失败')));
        }
      });
      if (settled) unsubscribe();
    });
  }

  subscribeTarget(targetKey: string, listener: TaskListener) {
    const current = this.getLatestTaskForTarget(targetKey);
    return this.subscribeInternal(this.listenersByTarget, targetKey, listener, current ? (this.tasks.get(current.id) || null) : null);
  }

  getSummary(): AvatarGenerationQueueSummary {
    let queued = 0;
    let running = 0;
    this.tasks.forEach((task) => {
      if (task.status === 'queued') queued += 1;
      if (task.status === 'running') running += 1;
    });
    return {
      queued,
      running,
      active: queued + running,
      current: this.runningTaskId ? this.tasks.get(this.runningTaskId)?.description : undefined,
      recentErrors: [...this.tasks.values()]
        .filter((task) => task.status === 'failed' && task.error && task.errorReporting !== 'caller' && !this.dismissedErrorIds.has(task.id))
        .map((task) => ({ id: task.id, title: task.description || '图片生成', message: task.error || '图片生成失败', createdAt: task.createdAt }))
        .sort((a, b) => b.createdAt - a.createdAt),
    };
  }

  dismissError(taskId: string) {
    this.dismissedErrorIds.add(taskId);
    const summary = this.getSummary();
    this.summaryListeners.forEach((listener) => listener(summary));
  }

  dismissAllErrors() {
    this.tasks.forEach((task) => {
      if (task.status === 'failed') this.dismissedErrorIds.add(task.id);
    });
    const summary = this.getSummary();
    this.summaryListeners.forEach((listener) => listener(summary));
  }

  subscribeSummary(listener: QueueSummaryListener) {
    this.summaryListeners.add(listener);
    listener(this.getSummary());
    return () => {
      this.summaryListeners.delete(listener);
    };
  }

  cancel(taskId: string) {
    const task = this.tasks.get(taskId);
    if (!task) return;

    if (task.status === 'queued') {
      this.queue = this.queue.filter((id) => id !== taskId);
      task.status = 'cancelled';
      task.sheet = undefined;
      task.referenceImage = undefined;
      this.emit(task);
      return;
    }

    if (task.status === 'running' && task.controller) {
      task.controller.abort();
    }
  }

  stopForAccountBoundary() {
    this.queue = [];
    for (const task of this.tasks.values()) {
      if (task.status === 'queued' || task.status === 'running') {
        task.controller?.abort();
        task.status = 'cancelled';
        task.imageDataUrl = null;
        task.error = null;
        this.emit(task);
      }
    }
    this.tasks.clear();
    this.latestTaskIdByTarget.clear();
    this.dismissedErrorIds.clear();
    this.summaryListeners.forEach((listener) => listener(this.getSummary()));
  }

  private subscribeInternal(
    bucketMap: Map<string, Set<TaskListener>>,
    key: string,
    listener: TaskListener,
    task: AvatarGenerationTaskState | AvatarGenerationTask | null,
  ) {
    const bucket = bucketMap.get(key) || new Set<TaskListener>();
    bucket.add(listener);
    bucketMap.set(key, bucket);

    const publicTask = this.toPublicState(task);
    if (publicTask) {
      listener(publicTask);
    }

    return () => {
      const current = bucketMap.get(key);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        bucketMap.delete(key);
      }
    };
  }

  private async processNext() {
    if (!isWorkspaceActive()) return;
    if (this.runningTaskId) return;
    const nextTaskId = this.queue.shift();
    if (!nextTaskId) return;

    const task = this.tasks.get(nextTaskId);
    if (!task || task.status !== 'queued') {
      void this.processNext();
      return;
    }

    this.runningTaskId = nextTaskId;
    task.status = 'running';
    task.error = null;
    task.controller = new AbortController();
    this.emit(task);

    let sheetStep: SheetFailure['step'] = 'generate';
    try {
      if (task.sheet) {
        const [image] = await generateImageWithAdapter({
          profile: task.profile, prompt: task.sheet.prompt, count: 1, intent: 'character-reference',
          aiUsage: { type: 'character_visual_identity', label: '角色设定卡生成' },
          ...(/^gpt-image-/i.test(task.profile.model) ? { size: '1024x1536' } : { aspectRatio: '3:4' }),
          referenceImages: task.sheet.references ?? (task.sheet.previous ? [task.sheet.previous] : undefined),
          seed: task.seed, signal: task.controller.signal,
        });
        task.controller.signal.throwIfAborted();
        if (!image?.dataUrl) throw Object.assign(new Error('No character sheet returned'), { code: 'AI_IMAGE_EMPTY_RESPONSE' });
        await archiveWork(image.dataUrl);
        task.controller.signal.throwIfAborted();
        sheetStep = 'prepare';
        const prepared = await prepareGeneratedSheet(image.dataUrl, task.controller.signal);
        task.controller.signal.throwIfAborted();
        sheetStep = 'save';
        const saving = this.draftSaves.get(task.targetKey);
        if (saving) await saving;
        task.controller.signal.throwIfAborted();
        const sheet = { id: 'local-sheet-' + task.id, url: prepared.dataUrl, mimeType: prepared.mimeType, label: task.sheet.label, generationPrompt: task.sheet.prompt, createdAt: Date.now() };
        if (task.galleryCharacterId) await this.saveVisualAsset(task.galleryCharacterId, task, sheet.url, task.controller.signal, sheet);
        else task.generatedSheet = sheet;
        task.controller.signal.throwIfAborted();
        task.generatingSheet = false;
        if (task.sheet.only) {
          task.status = 'succeeded';
          this.emit(task);
          return;
        }
        // The portrait needs only the newly generated sheet, never the creation photos.
        task.sheet = undefined;
        if (task.profile.imageCapabilities?.referenceImage) {
          task.referenceImage = { url: sheet.url, mimeType: sheet.mimeType, sheet: true };
        }
        this.emit(task);
        task.controller.signal.throwIfAborted();
      }
      const images = await generateImageWithAdapter({
        profile: task.profile,
        prompt: task.appearanceState ? task.prompt + '\nCurrent appearance (overrides reference): ' + task.appearanceState : task.prompt,
        count: 1,
        referenceImages: task.referenceImage ? [task.referenceImage] : undefined,
        ...(task.portrait
          ? (/^gpt-image-/i.test(task.profile.model) ? { size: '1024x1536' } : { aspectRatio: '3:4' })
          : { size: '1024x1024' }),
        intent: 'character-reference',
        negativePrompt: task.negativePrompt,
        seed: task.seed,
        signal: task.controller.signal,
      });
      const firstImage = images[0];
      const saving = this.draftSaves.get(task.targetKey);
      if (saving) await saving;
      task.controller.signal.throwIfAborted();
      if (!firstImage?.dataUrl) {
        throw new Error('No image returned');
      }

      await archiveWork(firstImage.dataUrl);
      task.controller.signal.throwIfAborted();
      task.imageDataUrl = firstImage.dataUrl;
      task.error = null;

      if (task.characterId) {
        const avatarForUpload = await prepareAvatarUploadDataUrl(firstImage.dataUrl);
        task.controller.signal.throwIfAborted();
        const character = useCharacterStore.getState().characters.find(item => item.id === task.characterId && !item.deletedAt);
        if (character) {
          const identity = character.visualIdentity;
          await useCharacterStore.getState().updateCharacter(task.characterId, {
            avatar: avatarForUpload,
            ...(identity?.defaults?.usePrimaryAsAvatar ? {
              visualIdentity: { ...identity, defaults: { ...identity.defaults, usePrimaryAsAvatar: false } },
            } : {}),
          });
        }
      }
      if (task.galleryCharacterId) {
        await this.saveVisualAsset(task.galleryCharacterId, task, firstImage.dataUrl, task.controller.signal);
      }
      if (task.accountAvatar) {
        const avatarForUpload = await prepareAvatarUploadDataUrl(firstImage.dataUrl);
        task.controller.signal.throwIfAborted();
        await useAuthStore.getState().updateProfile({ avatar: avatarForUpload });
      }

      task.controller.signal.throwIfAborted();
      task.status = 'succeeded';
      this.emit(task);
    } catch (error) {
      const aborted = task.controller.signal.aborted || (error instanceof DOMException && error.name === 'AbortError');
      task.status = aborted ? 'cancelled' : 'failed';
      task.error = aborted ? null : (error instanceof Error ? error.message : String(error));
      task.imageDataUrl = null;
      if (!aborted && task.generatingSheet) {
        task.sheetFailure = describeSheetFailure(sheetStep, error);
        task.error = sheetFailureMessage(task.sheetFailure, true);
      }
      if (!aborted) {
        logRecoverableError({
          location: 'avatar-generation-queue.process',
          error,
          extra: {
            taskId: task.id,
            targetKey: task.targetKey,
            characterId: task.characterId,
            provider: task.profile.provider,
            model: task.profile.model,
            intent: 'character-reference',
          },
        });
      }
      this.emit(task);
    } finally {
      task.sheet = undefined;
      task.referenceImage = undefined;
      task.controller = null;
      if (this.runningTaskId === task.id) this.runningTaskId = null;
      void this.processNext();
    }
  }

  private emit(task: AvatarGenerationTask) {
    const publicState = this.toPublicState(task);
    if (!publicState) return;
    this.listenersByTask.get(task.id)?.forEach((listener) => listener(publicState));
    this.listenersByTarget.get(task.targetKey)?.forEach((listener) => listener(publicState));
    const summary = this.getSummary();
    this.summaryListeners.forEach((listener) => listener(summary));
  }

  private toPublicState(task?: AvatarGenerationTask | AvatarGenerationTaskState | null): AvatarGenerationTaskState | null {
    if (!task) return null;
    return {
      id: task.id,
      createdAt: task.createdAt,
      targetKey: task.targetKey,
      status: task.status,
      error: task.error,
      imageDataUrl: task.imageDataUrl,
      isVariation: task.isVariation,
      generatedSheet: task.generatedSheet,
      generatingSheet: task.generatingSheet,
      sheetFailure: task.sheetFailure,
      generationPrompt: task.status === 'succeeded' && 'prompt' in task && (task.targetKey.startsWith('character-visual:') || task.targetKey.startsWith('character-form:visual-draft:'))
        ? task.prompt : undefined,
      characterId: task.characterId || null,
      description: task.description,
    };
  }
}

export const avatarGenerationQueue = new AvatarGenerationQueueService();
onWorkspaceShutdown(() => avatarGenerationQueue.stopForAccountBoundary());
