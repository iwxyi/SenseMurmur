import { v4 as uuidv4 } from 'uuid';
import { readDataUrl } from '../utils/avatarUpload';
import { readVideoUsage, type VideoUsage } from './videoUsage';
import { isCompleteJson, preferComplete, rejectsStreaming, rememberComplete } from './callStreaming';
import { withChatPriority, withBackgroundSlot } from './chatRequestBudget';
import type { APIConfig, AIModelProfile, AIModelType } from '../types/settings';
import { normalizeAIModelAdvancedOptions, normalizeMaxOutputTokens, DEFAULT_MAX_OUTPUT_TOKENS } from '../types/settings';
import { api, ApiError } from './api';
import { backendUrl } from './backendUrl';
import { redactAiDiagnosticText, redactAiDiagnosticValue } from './aiDiagnosticText';
import { assertWorkspaceActive, getResponseWorkspaceSignal, getWorkspaceSignal, workspaceFetch as fetch } from './workspaceLifecycle';
import { assertChatExecutionLease } from './chatExecutionLease';
import { getChatExecutionFence } from './chatExecutionFence';
import { assertWorkflowBudgetChannel } from './workflowAdmission';
import { parseMediaExecutionQuote, type MediaExecutionQuote } from '../types/mediaExecutionQuote';
import { captureMediaExecutionRequest, parsePreparedMediaExecution, type PreparedMediaExecution } from './preparedMediaExecution';
import { workflowJsonDigest } from './workflowToolRequest';

type ChatRole = 'user' | 'assistant' | 'system';
export interface ChatMessageImageAttachment {
  url: string;
  mimeType?: string;
}

type ChatMessage = { role: ChatRole; content: string; attachments?: ChatMessageImageAttachment[] };
type OpenAICompatibleMessageContent = string | Array<
  | { type: 'text'; text: string }
  | { type: 'video_url'; video_url: { url: string } }
  | { type: 'image_url'; image_url: { url: string } }
>;
type MaybeTypedConfig = APIConfig & Partial<Pick<AIModelProfile, 'type'>>;
type JSONValue = string | number | boolean | null | JSONValue[] | { [key: string]: JSONValue };
type AiRequestPreflightError = Error & { requestNotDispatched: true };
export type AiUsageType =
  | 'assistant_chat'
  | 'direct_chat'
  | 'group_chat'
  | 'story_chat'
  | 'group_creation'
  | 'character_generation'
  | 'character_visual_identity'
  | 'relationship_analysis'
  | 'memory_distillation'
  | 'memory_refinement'
  | 'character_core_profile'
  | 'user_profile_memory'
  | 'companionship_assessment'
  | 'companionship_care'
  | 'companionship_phase'
  | 'companionship_ritual'
  | 'world_decision'
  | 'message_analysis'
  | 'interaction_analysis'
  | 'social_event_analysis'
  | 'chat_draft'
  | 'character_artifact'
  | 'moment_generation'
  | 'image_generation'
  | 'audio_generation'
  | 'video_generation'
  | 'video_understanding'
  | 'web_search'
  | 'model_test'
  | 'other';

export type AiUsageMetadata = {
  type: AiUsageType;
  label?: string;
  scope?: string;
  resourceId?: string;
  relatedIds?: string[];
  workflow?: import('../types/workflowUsage').WorkflowUsageReference;
};

function reportUsage(report: GenerateResponseOptions['onUsage'], data: object) {
  if (!report) return;
  const usage = 'usage' in data ? data.usage : 'usageMetadata' in data ? data.usageMetadata
    : 'message' in data && data.message && typeof data.message === 'object' && 'usage' in data.message ? data.message.usage : undefined;
  if (usage) report(usage);
}

export type GenerateResponseOptions = {
  videoRequestId?: string;
  callStreamFallback?: boolean;
  callReview?: boolean;
  onUsage?: (data: unknown) => void;
  onUploadProgress?: (percent: number) => void;
  responseFormat?: 'text' | 'json';
  maxTokens?: number;
  maxInputChars?: number;
  signal?: AbortSignal;
  aiUsage?: AiUsageMetadata;
};

const DEFAULT_MAX_TEXT_INPUT_CHARS = 600_000;
const DEFAULT_IMAGE_REQUEST_TIMEOUT_MS = 5 * 60 * 1000;
const INLINE_IMAGE_DATA_URL_PATTERN = /data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]{1024,}/i;

function createAiRequestPreflightError(message: string): AiRequestPreflightError {
  return Object.assign(new Error(message), { requestNotDispatched: true as const });
}

function isLegacyOfficialProvider(provider: APIConfig['provider']) {
  return provider === 'official' || String(provider).startsWith('official-');
}

function resolveOfficialBackendProvider(provider: APIConfig['provider']) {
  if (provider === 'official' || provider === 'official-moacode') return 'official-2';
  if (provider === 'official-deepseek') return 'official-1';
  if (provider === 'official-moacode-team') return 'official-team';
  if (provider === 'official-gpt') return 'official-4';
  if (provider === 'official-ace') return 'official-acedata';
  return provider;
}

export function usesOfficialProxy(config: APIConfig) {
  return isLegacyOfficialProvider(config.provider) || trimTrailingSlashes(config.baseUrl) === '/api/ai';
}

export interface AvailableModelInfo {
  id: string;
  label: string;
  raw?: JSONValue;
}

export interface ImageGenerationOptions {
  prompt: string;
  size?: string;
  aspectRatio?: string;
  imageSize?: '1K' | '2K' | '4K' | string;
  count?: number;
  negativePrompt?: string;
  seed?: string | number | null;
  referenceImages?: Array<{
    url: string;
    mimeType?: string;
  }>;
  signal?: AbortSignal;
  aiUsage?: AiUsageMetadata;
}

export interface GeneratedImage {
  mimeType: string;
  dataUrl: string;
  revisedPrompt?: string;
  url?: string;
}

export interface SpeechSynthesisOptions {
  input: string;
  voice?: string;
  format?: 'mp3' | 'wav' | 'opus' | 'aac' | 'flac' | 'pcm';
  language?: string;
  style?: string;
  voiceTraits?: string;
  speed?: number;
  pitch?: number;
  signal?: AbortSignal;
}

export interface SpeechSynthesisResult {
  mimeType: string;
  blob: Blob;
  objectUrl: string;
}

export interface AudioTranscriptionOptions {
  file: Blob;
  fileName?: string;
  prompt?: string;
  language?: string;
}

export interface AudioTranscriptionResult {
  text: string;
  raw?: JSONValue;
}

export type AiMediaTaskStatus = 'submitting' | 'running' | 'submission_unknown' | 'billing_pending' | 'succeeded' | 'failed';

export interface AiMediaTask {
  task_id: string;
  model: string;
  aspectRatio?: string;
  status: AiMediaTaskStatus;
  result: unknown;
  chargedAmount: number | null;
  reservedAmount: number;
  createdAt: number;
  updatedAt: number;
}

export interface AiMediaRequestOptions {
  profile: Pick<APIConfig, 'provider' | 'model'>;
  prompt: string;
  parameters?: Record<string, unknown>;
  signal?: AbortSignal;
  aiUsage?: AiUsageMetadata;
  clientRequestKey?: string;
}

function buildAiMediaRequest(options: AiMediaRequestOptions) {
  return {
    provider: options.profile.provider,
    model: options.profile.model,
    prompt: options.prompt,
    async: true,
    ...(options.clientRequestKey ? { client_request_key: options.clientRequestKey } : {}),
    ...(options.aiUsage?.scope === 'chat' && options.aiUsage.resourceId && getChatExecutionFence(options.aiUsage.resourceId)
      ? { executionFence: getChatExecutionFence(options.aiUsage.resourceId) } : {}),
    ...(options.parameters || {}),
    ...(options.aiUsage ? { metadata: { aiUsage: options.aiUsage } } : {}),
  };
}

/** Preview the same effective request without submitting a generation task. */
export async function quoteAiMediaTask(options: AiMediaRequestOptions): Promise<MediaExecutionQuote> {
  options.signal?.throwIfAborted();
  const response = await api.quoteAiMedia(buildAiMediaRequest(options), { signal: options.signal });
  options.signal?.throwIfAborted();
  return parseMediaExecutionQuote(response);
}

/** Capture once before quoting, so later settings or caller mutations cannot change the approved request. */
export async function prepareAiMediaTask(options: AiMediaRequestOptions): Promise<PreparedMediaExecution> {
  options.signal?.throwIfAborted();
  const { executionFence: transientFence, ...body } = buildAiMediaRequest(options);
  void transientFence;
  const request = captureMediaExecutionRequest(body);
  const quote = parseMediaExecutionQuote(await api.quoteAiMedia(request, { signal: options.signal }));
  options.signal?.throwIfAborted();
  return parsePreparedMediaExecution({ schemaVersion: 1, request, submittedRequestSha256: workflowJsonDigest(request), quote });
}

/** Refresh only the transient lease; the signed generation parameters remain exactly as captured. */
export async function submitPreparedAiMediaTask(value: PreparedMediaExecution, options: { signal?: AbortSignal } = {}) {
  options.signal?.throwIfAborted();
  const prepared = parsePreparedMediaExecution(value);
  const metadata = prepared.request.metadata as { aiUsage?: AiUsageMetadata } | undefined;
  const usage = metadata?.aiUsage;
  if (usage?.scope === 'chat' && usage.resourceId) assertChatExecutionLease(usage.resourceId);
  const fence = usage?.scope === 'chat' && usage.resourceId ? getChatExecutionFence(usage.resourceId) : undefined;
  return api.generateAiMedia({ ...prepared.request, ...(fence ? { executionFence: fence } : {}), execution_quote: prepared.quote }, options);
}

/** Submit an ACE media task through the authenticated backend proxy. */
export async function submitAiMediaTask(options: AiMediaRequestOptions & { executionQuote?: MediaExecutionQuote }) {
  options.signal?.throwIfAborted();
  if (options.aiUsage?.scope === 'chat' && options.aiUsage.resourceId) assertChatExecutionLease(options.aiUsage.resourceId);
  const request = { ...buildAiMediaRequest(options),
    ...(options.executionQuote ? { execution_quote: parseMediaExecutionQuote(options.executionQuote) } : {}) };
  const result = options.signal
    ? await api.generateAiMedia(request, { signal: options.signal })
    : await api.generateAiMedia(request);
  return result;
}

export function extractAiMediaResultUrl(result: unknown): string | undefined {
  const seen = new Set<unknown>();
  const visit = (value: unknown): string | undefined => {
    if (typeof value === 'string' && /^https?:\/\//i.test(value)) return value;
    if (!value || typeof value !== 'object' || seen.has(value)) return undefined;
    seen.add(value);
    if (Array.isArray(value)) return value.reduce<string | undefined>((found, item) => found || visit(item), undefined);
    const record = value as Record<string, unknown>;
    for (const key of ['url', 'video_url', 'videoUrl', 'output_url', 'outputUrl', 'file_url', 'fileUrl', 'download_url', 'downloadUrl']) {
      const found = visit(record[key]);
      if (found) return found;
    }
    return Object.values(record).reduce<string | undefined>((found, item) => found || visit(item), undefined);
  };
  return visit(result);
}

export async function waitForAiMediaTask(taskId: string, options: {
  signal?: AbortSignal;
  initialDelayMs?: number;
  maxDelayMs?: number;
  maxAttempts?: number;
  onUpdate?: (task: AiMediaTask) => void;
} = {}) {
  const signal = options.signal || getWorkspaceSignal();
  let delay = options.initialDelayMs ?? 5_000;
  const maxDelay = options.maxDelayMs ?? 30_000;
  const maxAttempts = options.maxAttempts ?? 720;
  let consecutiveRequestFailures = 0;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    signal.throwIfAborted();
    let task: Awaited<ReturnType<typeof api.getAiMediaTask>>;
    try {
      task = await api.getAiMediaTask(taskId);
      consecutiveRequestFailures = 0;
    } catch (error) {
      signal.throwIfAborted();
      const retryable = error instanceof TypeError || (error instanceof ApiError
        && (error.status === 408 || error.status === 429 || (error.status != null && error.status >= 500)));
      if (!retryable || ++consecutiveRequestFailures > 3) throw error;
      await new Promise<void>((resolve, reject) => {
        const abort = () => { clearTimeout(timer); signal.removeEventListener('abort', abort); reject(signal.reason || new DOMException('Aborted', 'AbortError')); };
        const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, Math.min(30_000, 5_000 * 2 ** (consecutiveRequestFailures - 1)));
        signal.addEventListener('abort', abort, { once: true });
      });
      continue;
    }
    options.onUpdate?.(task);
    if (task.status === 'succeeded' || task.status === 'failed') return task;
    if (task.status === 'submission_unknown') {
      throw new Error('视频提交结果尚未确认，请等待管理员核对原任务；重试不会重新提交。');
    }
    await new Promise<void>((resolve, reject) => {
      const abort = () => { clearTimeout(timer); signal.removeEventListener('abort', abort); reject(signal.reason || new DOMException('Aborted', 'AbortError')); };
      const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, delay);
      signal.addEventListener('abort', abort, { once: true });
    });
    delay = Math.min(maxDelay, Math.round(delay * 1.25));
  }
  throw new Error('媒体生成超时，请稍后重试。');
}

function trimTrailingSlashes(value: string) {
  return value.replace(/\/+$/, '');
}

function joinUrl(baseUrl: string, path: string) {
  return `${trimTrailingSlashes(baseUrl)}/${path.replace(/^\/+/, '')}`;
}

function encodeDataUrl(mimeType: string, base64: string) {
  return `data:${mimeType};base64,${base64}`;
}

function guessAudioMimeType(format?: string) {
  switch (format) {
    case 'wav': return 'audio/wav';
    case 'opus': return 'audio/ogg';
    case 'aac': return 'audio/aac';
    case 'flac': return 'audio/flac';
    case 'pcm': return 'audio/pcm';
    default: return 'audio/mpeg';
  }
}

function createObjectUrl(blob: Blob) {
  return URL.createObjectURL(blob);
}

function withTimeoutSignal(signal: AbortSignal | undefined, timeoutMs: number, timeoutReason: string) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return {
      signal,
      cleanup: () => undefined,
    };
  }

  const controller = new AbortController();
  let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
  let externalAbortHandler: (() => void) | null = null;

  if (signal?.aborted) {
    controller.abort(signal.reason || new DOMException('Aborted', 'AbortError'));
  } else {
    externalAbortHandler = () => controller.abort(signal?.reason || new DOMException('Aborted', 'AbortError'));
    signal?.addEventListener('abort', externalAbortHandler, { once: true });
    timeoutHandle = setTimeout(() => {
      controller.abort(new Error(timeoutReason));
    }, timeoutMs);
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      if (timeoutHandle) clearTimeout(timeoutHandle);
      if (externalAbortHandler && signal) signal.removeEventListener('abort', externalAbortHandler);
    },
  };
}

function splitSystemMessages(messages: ChatMessage[], systemPrompt: string) {
  const systemParts = [
    systemPrompt.trim(),
    ...messages.filter((message) => message.role === 'system').map((message) => message.content.trim()),
  ].filter(Boolean);

  const conversation = messages.filter((message) => message.role !== 'system');
  return {
    systemPrompt: systemParts.join('\n\n'),
    conversation: conversation.length > 0 ? conversation : [{ role: 'user' as const, content: 'Hello' }],
  };
}

function assertTextInputWithinBudget(systemPrompt: string, messages: ChatMessage[], options: GenerateResponseOptions = {}) {
  const textParts = [systemPrompt, ...messages.map((message) => message.content || '')];
  const inlineDataUrlPart = textParts.find((part) => INLINE_IMAGE_DATA_URL_PATTERN.test(part));
  if (inlineDataUrlPart) {
    const sample = inlineDataUrlPart.slice(0, 120).replace(/\s+/g, ' ');
    throw new Error(`AI text request contains inline image data. Store images as attachments/assets and pass lightweight references instead. Sample: ${sample}`);
  }

  const maxInputChars = options.maxInputChars ?? DEFAULT_MAX_TEXT_INPUT_CHARS;
  const totalChars = textParts.reduce((sum, part) => sum + part.length, 0);
  if (totalChars > maxInputChars) {
    throw new Error(`AI text request is too large (${totalChars} chars, limit ${maxInputChars}). Compact conversation or artifact context before calling the model.`);
  }
}

function buildAnthropicUrl(baseUrl: string) {
  const normalized = trimTrailingSlashes(baseUrl);
  if (normalized.endsWith('/messages')) return normalized;
  if (normalized.endsWith('/v1')) return `${normalized}/messages`;
  return `${normalized}/v1/messages`;
}

function buildGeminiUrl(baseUrl: string, model: string, stream: boolean) {
  const normalized = trimTrailingSlashes(baseUrl);
  const method = stream ? 'streamGenerateContent' : 'generateContent';

  if (normalized.includes('/models/')) {
    if (normalized.endsWith(`:${method}`)) return normalized;
    if (normalized.endsWith(`:${stream ? 'generateContent' : 'streamGenerateContent'}`)) {
      return normalized.replace(/:(generateContent|streamGenerateContent)$/, `:${method}`);
    }
    return `${normalized}:${method}`;
  }

  return `${normalized}/models/${model}:${method}`;
}

function buildOfficialGeminiGenerateContentUrl(baseUrl: string, model: string) {
  const normalized = trimTrailingSlashes(baseUrl || '/api/ai');
  return `${normalized}/gemini/models/${encodeURIComponent(model)}/generateContent`;
}

function buildZhipuUrl(baseUrl: string) {
  const normalized = trimTrailingSlashes(baseUrl);
  if (normalized.endsWith('/chat/completions')) return normalized;
  return `${normalized}/chat/completions`;
}

function buildQwenUrl(baseUrl: string) {
  const normalized = trimTrailingSlashes(baseUrl);
  if (normalized.endsWith('/services/aigc/text-generation/generation')) return normalized;
  return `${normalized}/services/aigc/text-generation/generation`;
}

function buildOpenAICompatibleImageUrl(baseUrl: string) {
  const normalized = trimTrailingSlashes(baseUrl);
  if (normalized.endsWith('/images/generations')) return normalized;
  return `${normalized}/images/generations`;
}

function buildOpenAICompatibleImageEditUrl(baseUrl: string) {
  const normalized = trimTrailingSlashes(baseUrl);
  if (normalized.endsWith('/images/edits')) return normalized;
  if (normalized.endsWith('/images/generations')) return normalized.replace(/\/images\/generations$/, '/images/edits');
  return `${normalized}/images/edits`;
}

function isNanoBananaImageModel(model: unknown) {
  const normalized = String(model || '').trim().toLowerCase();
  return normalized.includes('image-preview') || normalized.includes('nanobanana') || normalized.includes('nano-banana');
}

function imageSizeToGeminiConfig(size: unknown, aspectRatioOverride?: string, imageSizeOverride?: string) {
  const allowedAspectRatios = new Set(['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9']);
  const normalizedAspectRatio = typeof aspectRatioOverride === 'string' ? aspectRatioOverride.trim() : '';
  const normalizedImageSize = typeof imageSizeOverride === 'string' ? imageSizeOverride.trim().toUpperCase() : '';
  if (normalizedAspectRatio || normalizedImageSize) {
    return {
      ...(allowedAspectRatios.has(normalizedAspectRatio) ? { aspectRatio: normalizedAspectRatio } : {}),
      ...(['1K', '2K', '4K'].includes(normalizedImageSize) ? { imageSize: normalizedImageSize } : {}),
    };
  }
  const text = typeof size === 'string' ? size.trim().toLowerCase() : '';
  const match = text.match(/^(\d+)\s*x\s*(\d+)$/);
  if (!match) return {};
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return {};
  const gcd = (left: number, right: number): number => (right === 0 ? left : gcd(right, left % right));
  const divisor = gcd(width, height);
  const aspectRatio = `${width / divisor}:${height / divisor}`;
  return {
    ...(allowedAspectRatios.has(aspectRatio) ? { aspectRatio } : {}),
    imageSize: Math.max(width, height) > 2048 ? '4K' : Math.max(width, height) > 1024 ? '2K' : '1K',
  };
}

function buildOpenAICompatibleSpeechUrl(baseUrl: string) {
  const normalized = trimTrailingSlashes(baseUrl);
  if (normalized.endsWith('/audio/speech')) return normalized;
  return `${normalized}/audio/speech`;
}

function buildMicrosoftSpeechUrl(config: APIConfig) {
  const normalized = trimTrailingSlashes(config.baseUrl);
  if (normalized.includes('/cognitiveservices/v1')) return normalized;
  return `${normalized}/cognitiveservices/v1`;
}

function buildOpenAICompatibleTranscriptionUrl(baseUrl: string) {
  const normalized = trimTrailingSlashes(baseUrl);
  if (normalized.endsWith('/audio/transcriptions')) return normalized;
  return `${normalized}/audio/transcriptions`;
}

function buildOpenAICompatibleChatUrl(baseUrl: string) {
  const normalized = trimTrailingSlashes(baseUrl);
  if (normalized.endsWith('/chat/completions')) return normalized;
  return `${normalized}/chat/completions`;
}

function splitDataUrl(dataUrl: string) {
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return null;
  return { mimeType: match[1], base64: match[2] };
}

function buildOpenAICompatibleContent(message: ChatMessage): OpenAICompatibleMessageContent {
  const attachments = (message.attachments || []).filter((attachment) => attachment.url);
  if (!attachments.length) return message.content;
  return [
    ...(message.content ? [{ type: 'text' as const, text: message.content }] : []),
    ...attachments.map((attachment) => attachment.mimeType?.startsWith('video/')
      ? { type: 'video_url' as const, video_url: { url: attachment.url } }
      : { type: 'image_url' as const, image_url: { url: attachment.url } }),
  ];
}

function appendJsonInstructionToContent(content: OpenAICompatibleMessageContent): OpenAICompatibleMessageContent {
  const instruction = 'Return exactly one valid json object.';
  if (typeof content === 'string') {
    return content.trim() ? `${content}\n\n${instruction}` : instruction;
  }
  return [...content, { type: 'text', text: instruction }];
}

function buildAnthropicContent(message: ChatMessage) {
  const textParts = message.content ? [{ type: 'text', text: message.content }] : [];
  const imageParts = (message.attachments || []).flatMap((attachment) => {
    const data = splitDataUrl(attachment.url);
    if (!data) throw createAiRequestPreflightError('图片附件未能转换为 Anthropic 支持的图片数据，已停止发送请求');
    return [{
      type: 'image',
      source: {
        type: 'base64',
        media_type: attachment.mimeType || data.mimeType,
        data: data.base64,
      },
    }];
  });
  const content = [...textParts, ...imageParts];
  return content.length ? content : [{ type: 'text', text: '' }];
}

function buildGeminiParts(message: ChatMessage) {
  const textParts = message.content ? [{ text: message.content }] : [];
  const imageParts = (message.attachments || []).flatMap((attachment) => {
    const data = splitDataUrl(attachment.url);
    if (!data) throw createAiRequestPreflightError('图片附件未能转换为 Gemini 支持的图片数据，已停止发送请求');
    return [{
      inlineData: {
        mimeType: attachment.mimeType || data.mimeType,
        data: data.base64,
      },
    }];
  });
  const parts = [...textParts, ...imageParts];
  return parts.length ? parts : [{ text: '' }];
}

async function materializeLocalChatImages(messages: ChatMessage[], signal?: AbortSignal): Promise<ChatMessage[]> {
  return Promise.all(messages.map(async (message) => {
    if (!message.attachments?.length) return message;
    const attachments = await Promise.all(message.attachments.map(async (attachment) => {
      if (!/^\/(?:uploads\/media|media)\//.test(attachment.url)) return attachment;
      signal?.throwIfAborted();
      let response: Response;
      try {
        response = await api.fetchWithAuth(backendUrl(`/api/media-assets/content?url=${encodeURIComponent(attachment.url)}`), { signal });
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw createAiRequestPreflightError(`读取聊天图片失败（${attachment.url.startsWith('/uploads/media/') ? '后端媒体文件' : '本地媒体文件'}）：${reason}`);
      }
      try {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const blob = await response.blob();
        if (!blob.type.startsWith('image/')) throw new Error(`媒体服务返回了非图片内容（${blob.type || '未知类型'}）`);
        if (blob.size > 8 * 1024 * 1024) throw new Error('图片超过 8 MB 的视觉输入限制');
        signal?.throwIfAborted();
        const mimeType = attachment.mimeType || blob.type || 'image/png';
        const data = await blobToBase64(blob);
        return { ...attachment, url: `data:${mimeType};base64,${data}`, mimeType };
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw createAiRequestPreflightError(`读取聊天图片失败：${reason}`);
      }
    }));
    return { ...message, attachments };
  }));
}

function buildQwenContent(message: ChatMessage) {
  const imageParts = (message.attachments || [])
    .filter((attachment) => attachment.url)
    .map((attachment) => ({ image: attachment.url }));
  if (!imageParts.length) return message.content;
  return [
    ...(message.content ? [{ text: message.content }] : []),
    ...imageParts,
  ];
}

function buildQwenMessages(messages: ChatMessage[], systemPrompt: string) {
  return [
    { role: 'system' as const, content: systemPrompt },
    ...messages.map((message) => ({
      role: message.role,
      content: buildQwenContent(message),
    })),
  ];
}

export function buildOpenAICompatibleMessages(messages: ChatMessage[], systemPrompt: string, includeJsonInputInstruction = false) {
  const payload = [
    { role: 'system' as const, content: systemPrompt },
    ...messages.map((message) => ({
      role: message.role,
      content: buildOpenAICompatibleContent(message),
    })),
  ];
  if (!includeJsonInputInstruction) return payload;
  for (let index = payload.length - 1; index >= 0; index -= 1) {
    if (payload[index]?.role === 'user') {
      payload[index] = {
        ...payload[index],
        content: appendJsonInstructionToContent(payload[index].content),
      };
      return payload;
    }
  }
  return [
    ...payload,
    { role: 'user' as const, content: 'Return exactly one valid json object.' },
  ];
}

function buildOfficialMessages(messages: ChatMessage[], systemPrompt: string, includeJsonInputInstruction = false) {
  return buildOpenAICompatibleMessages(messages, systemPrompt, includeJsonInputInstruction);
}

class CallStreamUnsupported extends Error {}

async function readCompleteCallReply(response: Response, options: GenerateResponseOptions) {
  if (!options.callStreamFallback) return;
  if (await rejectsStreaming(response)) throw new CallStreamUnsupported('当前模型不支持流式回复');
  if (!isCompleteJson(response)) return;
  type Text = string | { text?: string }[];
  type Choices = { choices?: { message?: { content?: Text } }[] };
  const result: Choices & {
    content?: Text;
    candidates?: { content?: { parts?: Text } }[];
    output?: Choices;
  } = await response.json();
  const content = result?.choices?.[0]?.message?.content ?? result?.content ??
    result?.candidates?.[0]?.content?.parts ?? result?.output?.choices?.[0]?.message?.content;
  const text = Array.isArray(content) ? content.map(part => part.text || '').join('') : content;
  if (!text || typeof text !== 'string') throw new Error('通话模型未返回有效回复');
  reportUsage(options.onUsage, result);
  return text;
}

async function parseOfficialProxyResponse(response: Response, onUsage?: GenerateResponseOptions['onUsage']) {
  const result = await parseJsonResponse<{
    choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>;
  } & Record<string, JSONValue>>(response, 'Official AI request failed');
  reportUsage(onUsage, result);
  const content = result.choices?.[0]?.message?.content;
  return Array.isArray(content) ? content.map((item) => item.text || '').join('') : (content || '');
}

function isOpenAICompatibleEndpoint(config: APIConfig) {
  const baseUrl = config.baseUrl.toLowerCase();
  if (config.provider === 'google') return baseUrl.includes('/openai');
  if (config.provider === 'alibaba') return baseUrl.includes('compatible-mode');
  return false;
}

function usesOpenAICompatibleChatApi(config: APIConfig) {
  if (isOpenAICompatibleEndpoint(config)) return true;
  return ['openai', 'xai', 'deepseek', 'moonshot', 'minimax', 'bytedance', 'custom'].includes(config.provider);
}

function buildOpenAICompatibleAdvancedRequestFields(config: APIConfig): Record<string, unknown> {
  const normalizedProvider = String(config.provider || '').trim().toLowerCase();
  const normalizedModel = config.model.trim().toLowerCase();
  if ((normalizedProvider === 'deepseek' || normalizedProvider === 'official-1' || normalizedProvider === 'official-deepseek')
    && (normalizedModel.startsWith('deepseek-v4') || normalizedModel.includes('deepseek-v4'))) {
    const reasoningMode = normalizeAIModelAdvancedOptions(config.provider, config.model, config.advancedOptions).reasoningMode;
    if (reasoningMode === 'disabled') return { thinking: { type: 'disabled' } };
    if (reasoningMode === 'enabled') return { thinking: { type: 'enabled' } };
  }
  return {};
}

export async function parseSSEStream(
  response: Response,
  onData: (parsed: Record<string, unknown>) => void,
  idleTimeoutMs = 120_000,
) {
  if (!response.ok || !response.body) {
    throw await createPublicAiRequestError(response, 'Streaming request failed');
  }

  const reader = response.body.getReader();
  // A failed read already terminated the stream. Cancelling it again rejects
  // with the same error, including when speech interrupts a pending reply.
  let terminated = false;
  const markTerminated = () => { terminated = true; };
  void reader.closed.then(markTerminated, markTerminated);
  const decoder = new TextDecoder();
  let buffer = '';
  const processFrame = (frame: string) => {
    const lines = frame.split('\n').map((line) => line.trim()).filter(Boolean);
    const dataLines = lines.filter((line) => line.startsWith('data:'));

    for (const line of dataLines) {
      const data = line.slice(5).trim();
      if (!data) continue;
      if (data === '[DONE]') return true;
      let parsed: Record<string, unknown>;
      try {
        const value: unknown = JSON.parse(data);
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid SSE object');
        parsed = value as Record<string, unknown>;
      } catch (error) {
        console.error('[ai-stream:invalid-frame]', { dataLength: data.length, errorType: error instanceof Error ? error.name : typeof error });
        throw new Error('AI 流式响应包含无效 JSON，本次生成未完成');
      }
      if (parsed.error || parsed.type === 'error') {
        console.error('[ai-stream:upstream-error]', {
          type: parsed.type,
          detail: redactAiDiagnosticText(JSON.stringify(parsed.error ?? parsed)),
        });
        throw new Error('AI 服务在流式回复期间返回错误，本次生成未完成');
      }
      onData(parsed);
      if (parsed.type === 'message_stop') return true;
    }
    return false;
  };

  try {
    while (true) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const { done, value } = await Promise.race([
        reader.read(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            console.error('[ai-stream:idle-timeout]', { idleTimeoutMs });
            reject(new Error('AI 流式响应长时间没有数据，本次生成已停止，请重试'));
          }, idleTimeoutMs);
        }),
      ]).finally(() => { if (timer !== undefined) clearTimeout(timer); });
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const parts = buffer.split(/\r?\n\r?\n/);
      buffer = parts.pop() || '';

      for (const part of parts) {
        if (processFrame(part)) return;
      }
    }
    if (buffer.trim()) processFrame(buffer);
  } finally {
    decoder.decode();
    // Cancel the unread tail: some providers keep the connection open after DONE.
    if (!terminated) void reader.cancel().catch((error: unknown) => {
      console.error('[ai-stream:cancel-failed]', error);
    });
    reader.releaseLock();
  }
}

async function parseJsonResponse<T>(response: Response, fallbackPrefix: string): Promise<T> {
  const signal = getResponseWorkspaceSignal(response);
  assertWorkspaceActive(signal);
  if (!response.ok) {
    throw await createPublicAiRequestError(response, fallbackPrefix);
  }
  const result = await response.json() as T;
  assertWorkspaceActive(signal);
  return result;
}

export interface AiRequestDiagnostic {
  status: number;
  statusText: string;
  upstreamStatus?: number;
  upstreamCode?: string;
  upstreamMessage?: string;
  upstreamRequestId?: string;
  code?: string;
  detail?: unknown;
  error?: string;
}

export interface PublicAiRequestError extends Error {
  diagnostic?: AiRequestDiagnostic;
}

function parseAiErrorDiagnostic(rawBody: string, response: Response): AiRequestDiagnostic {
  const diagnostic: AiRequestDiagnostic = {
    status: response.status,
    statusText: response.statusText,
  };
  const body = redactAiDiagnosticText(rawBody);
  if (!body) return diagnostic;
  try {
    const parsed = redactAiDiagnosticValue(JSON.parse(rawBody)) as Record<string, unknown>;
    if (typeof parsed.code === 'string') diagnostic.code = parsed.code;
    if (typeof parsed.error === 'string') diagnostic.error = parsed.error;
    if ('detail' in parsed) diagnostic.detail = parsed.detail;
    let detail = parsed.detail;
    if (typeof detail === 'string') {
      try { detail = JSON.parse(detail) as unknown; } catch { /* Some upstreams return plain text diagnostics. */ }
    }
    if (detail && typeof detail === 'object' && 'upstreamStatus' in detail && typeof detail.upstreamStatus === 'number') {
      diagnostic.upstreamStatus = detail.upstreamStatus;
    }
    if (detail && typeof detail === 'object') {
      const fields = detail as Record<string, unknown>;
      if (typeof fields.upstreamCode === 'string') diagnostic.upstreamCode = fields.upstreamCode;
      if (typeof fields.upstreamMessage === 'string') diagnostic.upstreamMessage = fields.upstreamMessage;
      if (typeof fields.upstreamRequestId === 'string') diagnostic.upstreamRequestId = fields.upstreamRequestId;
      const providerError = fields.error;
      if (!diagnostic.upstreamCode && providerError && typeof providerError === 'object' && 'code' in providerError
        && providerError.code === 'insufficient_balance_error') diagnostic.upstreamCode = providerError.code;
    }
  } catch {
    diagnostic.detail = body;
  }
  return diagnostic;
}

export function isAiBalanceError(error: unknown) {
  if (!(error instanceof Error)) return false;
  const diagnostic = (error as PublicAiRequestError).diagnostic;
  return diagnostic?.code === 'AI_POINTS_INSUFFICIENT' || diagnostic?.upstreamStatus === 402
    || diagnostic?.upstreamCode === 'insufficient_balance_error' || diagnostic?.status === 402;
}

async function createPublicAiRequestError(response: Response, fallbackPrefix: string): Promise<PublicAiRequestError> {
  // Official-provider failures may include routing, pricing, or upstream
  // details. They are useful for local diagnostics but must never become chat text.
  const rawBody = await response.text().catch(() => '');
  const diagnostic = parseAiErrorDiagnostic(rawBody, response);
  const imageErrorMessages: Record<string, string> = {
    AI_IMAGE_SERVICE_UNCONFIGURED: '图片服务的模型或价格配置不完整，请管理员检查配置。',
    AI_IMAGE_COUNT_UNSUPPORTED: '当前图片模型每次请求仅支持一张图片。',
    AI_IMAGE_UPSTREAM_AUTH_FAILED: '图片供应商认证或权限校验失败，请管理员检查服务配置。',
    AI_IMAGE_UPSTREAM_CONTENT_REJECTED: '图片提示词被服务商内容审核拒绝，请调整画面描述后重试。',
    AI_IMAGE_UPSTREAM_BALANCE_INSUFFICIENT: '图片供应商账户余额不足，请管理员检查供应商额度。',
    AI_IMAGE_UPSTREAM_RATE_LIMITED: '图片供应商请求限流，请稍后重试。',
    AI_IMAGE_UPSTREAM_INVALID_REQUEST: '图片供应商拒绝了生成参数，请检查模型、图片尺寸和参考图。',
    AI_IMAGE_UPSTREAM_MODEL_UNAVAILABLE: '图片供应商未找到请求的模型或接口，请管理员检查模型配置。',
    AI_IMAGE_UPSTREAM_TIMEOUT: '图片生成请求超时，请检查生成结果后再重试，避免重复扣费。',
    AI_IMAGE_UPSTREAM_UNAVAILABLE: '图片供应商连接失败或服务异常，请稍后重试。',
    AI_IMAGE_UPSTREAM_ERROR: '图片供应商未能完成生成请求，请管理员检查供应商服务状态。',
    AI_IMAGE_INVALID_RESPONSE: '图片供应商返回了无效响应，请稍后重试。',
    AI_IMAGE_EMPTY_RESPONSE: '图片供应商未返回图片，请调整提示词后重试。',
    AI_IMAGE_SIZE_UNSUPPORTED: '当前模型不支持所选图片尺寸，请调整后重试。',
  };
  const knownBusinessErrorMessages: Record<string, string> = {
    WORKFLOW_BUDGET_EXHAUSTED: '任务金额预算不足，请调整预算后继续。',
    WORKFLOW_BUDGET_UNRESOLVED: '任务有尚未核实的费用，核对完成后才能继续。',
    WORKFLOW_BUDGET_QUOTE_REQUIRED: '当前调用尚无可靠报价，未提交生成请求。',
    WORKFLOW_BUDGET_UNIT_MISMATCH: '调用计费单位与任务预算不一致。',
    WORKFLOW_BUDGET_REVISION_CONFLICT: '任务预算已更改，请刷新并确认预算后继续。',
    CHAT_EXECUTION_OWNED: '当前会话正在处理上一项任务，请稍后重试。',
    CHAT_EXECUTION_LEASE_LOST: '会话运行权已变化，请重新发起操作。',
    VIP_LIMIT_EXCEEDED: '已达到当前会员权益上限。',
    AI_POINTS_INSUFFICIENT: 'AI 点数不足，暂时无法继续生成。',
    AI_ACCESS_DISABLED: '当前账号的 AI 服务已被停用。',
    VIP_PROVIDER_ACCESS_REQUIRED: '当前账号无权使用该 AI 服务或模型。',
    AI_PROVIDER_INACTIVE: '所选 AI 服务当前已停用。',
    AI_PROVIDER_KEY_MISSING: '所选 AI 服务尚未完成服务端配置。',
    AI_PROVIDER_NOT_AVAILABLE: '所选 AI 服务当前不可用，请切换模型后重试。',
    AI_PROVIDER_PROXY_UNSUPPORTED: '所选 AI 服务不支持当前请求类型。',
    AI_MODEL_NOT_AVAILABLE: '所选模型当前不可用，请切换模型后重试。',
    NANOBANANA_SESSION_MISSING: '图片服务尚未完成服务端配置。',
    NANOBANANA_USER_ID_MISSING: '图片服务的账户配置不完整。',
    AI_UPSTREAM_TIMEOUT: 'AI 上游请求超时，请稍后重试。',
    AI_UPSTREAM_CONNECTION_FAILED: '无法连接 AI 上游服务，请管理员检查网络或服务配置。',
  };
  const upstreamMessages: Record<number, string> = {
    400: 'AI 上游拒绝了请求参数，请检查模型配置或输入内容。',
    401: 'AI 上游认证失败，请管理员检查服务密钥。',
    402: 'AI 上游账户额度不足，请管理员检查供应商余额。',
    403: 'AI 上游拒绝访问，请管理员检查账户权限或模型权限。',
    404: 'AI 上游未找到模型或接口，请管理员检查模型配置。',
    408: 'AI 上游请求超时，请稍后重试。',
    422: 'AI 上游无法处理请求参数，请检查模型配置或输入内容。',
    429: 'AI 上游请求限流或额度耗尽，请稍后重试或联系管理员检查额度。',
    502: 'AI 上游网关异常，请稍后重试。',
    503: 'AI 上游服务不可用，请稍后重试。',
    504: 'AI 上游网关等待超时，请稍后重试。',
  };
  let message: string;
  if (diagnostic.code && imageErrorMessages[diagnostic.code]) {
    message = imageErrorMessages[diagnostic.code];
    const upstreamReason = [diagnostic.upstreamCode, diagnostic.upstreamMessage]
      .filter((value): value is string => Boolean(value)).join('：');
    if (upstreamReason) message += ` 供应商反馈：${upstreamReason}`;
  }
  else if (response.status === 401) message = 'AI 服务认证已失效，请重新登录后重试。';
  else if (diagnostic.code && knownBusinessErrorMessages[diagnostic.code]) message = diagnostic.error || knownBusinessErrorMessages[diagnostic.code];
  else if (diagnostic.upstreamCode === 'insufficient_balance_error') message = upstreamMessages[402];
  else if (response.status === 402) message = diagnostic.error || 'AI 点数不足，暂时无法继续生成。';
  else if (response.status === 403) message = diagnostic.error || '当前账号无权使用该 AI 服务或模型。';
  else if (response.status === 429) message = 'AI 服务请求过于频繁，请稍后重试。';
  else if (diagnostic.upstreamStatus) message = upstreamMessages[diagnostic.upstreamStatus]
    || `AI 上游请求失败（HTTP ${diagnostic.upstreamStatus}），请管理员检查服务状态。`;
  else if (response.status === 504) message = '网关返回 HTTP 504，未指明超时环节。请先核对请求结果，避免重复扣费。';
  else if (response.status === 502) message = 'AI 服务网关或上游请求失败，请管理员查看诊断信息。';
  else if (response.status >= 400 && response.status < 500) message = '所选模型当前不可用，请切换模型后重试。';
  else message = `${fallbackPrefix}：AI 服务暂时不可用，请稍后重试。`;

  const error = new Error(message) as PublicAiRequestError;
  error.diagnostic = diagnostic;
  console.error('[ai-request:failed]', diagnostic);
  return error;
}

async function urlToBlob(value: string, fallbackMimeType = 'image/png') {
  const response = await fetch(value);
  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    throw new Error(errorText || `Failed to load reference image: ${response.status}`);
  }
  const blob = await response.blob();
  return blob.type ? blob : new Blob([blob], { type: fallbackMimeType });
}

async function blobToBase64(blob: Blob) {
  const buffer = await blob.arrayBuffer();
  let binary = '';
  const bytes = new Uint8Array(buffer);
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function getBlobExtension(mimeType: string) {
  if (mimeType.includes('jpeg') || mimeType.includes('jpg')) return 'jpg';
  if (mimeType.includes('webp')) return 'webp';
  if (mimeType.includes('gif')) return 'gif';
  return 'png';
}

async function generateAnthropicResponse(
  config: APIConfig,
  systemPrompt: string,
  messages: ChatMessage[],
  onChunk?: (chunk: string) => void,
  options: GenerateResponseOptions = {},
) {
  const payload = splitSystemMessages(messages, systemPrompt);
  const endpoint = buildAnthropicUrl(config.baseUrl);
  const maxTokensConfig = options.maxTokens === undefined ? {} : { max_tokens: options.maxTokens };

  if (onChunk) {
    let fullResponse = '';
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': config.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: config.model,
        system: payload.systemPrompt || undefined,
        messages: payload.conversation.map((message) => ({
          role: message.role,
          content: buildAnthropicContent(message),
        })),
        ...maxTokensConfig,
        temperature: 0.8,
        stream: true,
      }),
      signal: options.signal,
    });

    const complete = await readCompleteCallReply(response, options);
    if (complete !== undefined) return complete;
    await parseSSEStream(response, (parsed) => {
      if (options.onUsage) reportUsage(options.onUsage, parsed);
      const delta = parsed.delta as { text?: string } | undefined;
      if (parsed.type === 'content_block_delta' && delta?.text) {
        fullResponse += delta.text;
        onChunk(fullResponse);
      }
    });
    return fullResponse;
  }

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': config.apiKey,
      'anthropic-version': '2023-06-01',
    },
      body: JSON.stringify({
        model: config.model,
        system: payload.systemPrompt || undefined,
        messages: payload.conversation.map((message) => ({
          role: message.role,
          content: buildAnthropicContent(message),
        })),
        ...maxTokensConfig,
        temperature: 0.8,
      }),
      signal: options.signal,
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    throw new Error(errorText || `Anthropic request failed: ${response.status}`);
  }

  const result = await response.json() as { content?: Array<{ type?: string; text?: string }> };
  reportUsage(options.onUsage, result);
  return result.content?.filter((item) => item.type === 'text').map((item) => item.text || '').join('') || '';
}

async function generateGeminiResponse(
  config: APIConfig,
  systemPrompt: string,
  messages: ChatMessage[],
  onChunk?: (chunk: string) => void,
  options: GenerateResponseOptions = {},
) {
  const payload = splitSystemMessages(messages, systemPrompt);
  const query = `key=${encodeURIComponent(config.apiKey)}${onChunk ? '&alt=sse' : ''}`;
  const endpoint = `${buildGeminiUrl(config.baseUrl, config.model, Boolean(onChunk))}?${query}`;
  const maxOutputTokens = options.maxTokens === undefined ? undefined : options.maxTokens;
  const requestBody = {
    systemInstruction: payload.systemPrompt
      ? { parts: [{ text: payload.systemPrompt }] }
      : undefined,
    contents: payload.conversation.map((message) => ({
      role: message.role === 'assistant' ? 'model' : 'user',
      parts: buildGeminiParts(message),
    })),
    generationConfig: {
      temperature: 0.8,
      ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
      responseMimeType: options.responseFormat === 'json' ? 'application/json' : undefined,
    },
  };

  if (onChunk) {
    let fullResponse = '';
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(requestBody),
      signal: options.signal,
    });

    const complete = await readCompleteCallReply(response, options);
    if (complete !== undefined) return complete;
    await parseSSEStream(response, (parsed) => {
      if (options.onUsage) reportUsage(options.onUsage, parsed);
      const candidates = parsed.candidates as Array<{ content?: { parts?: Array<{ text?: string }> } }> | undefined;
      const text = candidates?.[0]?.content?.parts?.map((part) => part.text || '').join('') || '';
      if (text) {
        fullResponse += text;
        onChunk(fullResponse);
      }
    });
    return fullResponse;
  }

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(requestBody),
    signal: options.signal,
    ...(options.onUploadProgress ? { onUploadProgress: options.onUploadProgress } : {}),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    throw new Error(errorText || `Gemini request failed: ${response.status}`);
  }

  const result = await response.json() as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  reportUsage(options.onUsage, result);
  return result.candidates?.[0]?.content?.parts?.map((part) => part.text || '').join('') || '';
}

async function generateZhipuResponse(
  config: APIConfig,
  systemPrompt: string,
  messages: ChatMessage[],
  onChunk?: (chunk: string) => void,
  options: GenerateResponseOptions = {},
) {
  const endpoint = buildZhipuUrl(config.baseUrl);
  const maxTokensConfig = options.maxTokens === undefined ? {} : { max_tokens: options.maxTokens };
  const requestBody = {
    model: config.model,
    messages: buildOpenAICompatibleMessages(messages, systemPrompt, options.responseFormat === 'json'),
    temperature: 0.8,
    ...maxTokensConfig,
    stream: Boolean(onChunk),
    response_format: options.responseFormat === 'json' ? { type: 'json_object' } : undefined,
  };

  if (onChunk) {
    let fullResponse = '';
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify(requestBody),
      signal: options.signal,
    });

    const complete = await readCompleteCallReply(response, options);
    if (complete !== undefined) return complete;
    await parseSSEStream(response, (parsed) => {
      if (options.onUsage) reportUsage(options.onUsage, parsed);
      const choices = parsed.choices as Array<{ delta?: { content?: string } }> | undefined;
      const content = choices?.[0]?.delta?.content || '';
      if (content) {
        fullResponse += content;
        onChunk(fullResponse);
      }
    });
    return fullResponse;
  }

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify(requestBody),
    signal: options.signal,
    ...(options.onUploadProgress ? { onUploadProgress: options.onUploadProgress } : {}),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    throw new Error(errorText || `Zhipu request failed: ${response.status}`);
  }

  const result = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
  reportUsage(options.onUsage, result);
  return result.choices?.[0]?.message?.content || '';
}

async function generateQwenResponse(
  config: APIConfig,
  systemPrompt: string,
  messages: ChatMessage[],
  onChunk?: (chunk: string) => void,
  options: GenerateResponseOptions = {},
) {
  const endpoint = buildQwenUrl(config.baseUrl);
  const maxTokensConfig = options.maxTokens === undefined ? {} : { max_tokens: options.maxTokens };
  const requestBody = {
    model: config.model,
    input: {
      messages: buildQwenMessages(messages, systemPrompt),
    },
    parameters: {
      temperature: 0.8,
      ...maxTokensConfig,
      incremental_output: Boolean(onChunk),
      result_format: 'message',
      response_format: options.responseFormat === 'json' ? { type: 'json_object' } : undefined,
    },
  };

  if (onChunk) {
    let fullResponse = '';
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
        'X-DashScope-SSE': 'enable',
      },
      body: JSON.stringify(requestBody),
      signal: options.signal,
    });

    const complete = await readCompleteCallReply(response, options);
    if (complete !== undefined) return complete;
    await parseSSEStream(response, (parsed) => {
      if (options.onUsage) reportUsage(options.onUsage, parsed);
      const output = parsed.output as {
        choices?: Array<{ message?: { content?: Array<{ text?: string }> | string } }>;
      } | undefined;
      const content = output?.choices?.[0]?.message?.content;
      const text = Array.isArray(content)
        ? content.map((item) => item.text || '').join('')
        : (typeof content === 'string' ? content : '');
      if (text) {
        fullResponse = text;
        onChunk(fullResponse);
      }
    });
    return fullResponse;
  }

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify(requestBody),
    signal: options.signal,
    ...(options.onUploadProgress ? { onUploadProgress: options.onUploadProgress } : {}),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    throw new Error(errorText || `Qwen request failed: ${response.status}`);
  }

  const result = await response.json() as {
    output?: { choices?: Array<{ message?: { content?: Array<{ text?: string }> | string } }> };
  };
  reportUsage(options.onUsage, result);
  const content = result.output?.choices?.[0]?.message?.content;
  return Array.isArray(content) ? content.map((item) => item.text || '').join('') : (typeof content === 'string' ? content : '');
}

async function generateOpenAICompatibleResponse(
  config: APIConfig,
  systemPrompt: string,
  messages: ChatMessage[],
  onChunk?: (chunk: string) => void,
  options: GenerateResponseOptions = {},
) {
  const endpoint = buildOpenAICompatibleChatUrl(config.baseUrl);
  const maxTokensConfig = options.maxTokens === undefined ? {} : { max_tokens: options.maxTokens };
  const requestBody = {
    model: config.model,
    messages: buildOpenAICompatibleMessages(messages, systemPrompt, options.responseFormat === 'json'),
    stream: Boolean(onChunk),
    ...maxTokensConfig,
    temperature: 0.8,
    ...buildOpenAICompatibleAdvancedRequestFields(config),
    response_format: options.responseFormat === 'json' ? { type: 'json_object' } : undefined,
  };

  if (onChunk) {
    let fullResponse = '';
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify(requestBody),
      signal: options.signal,
    });

    const complete = await readCompleteCallReply(response, options);
    if (complete !== undefined) return complete;
    await parseSSEStream(response, (parsed) => {
      if (options.onUsage) reportUsage(options.onUsage, parsed);
      const choices = parsed.choices as Array<{ delta?: { content?: string } }> | undefined;
      const content = choices?.[0]?.delta?.content || '';
      if (content) {
        fullResponse += content;
        onChunk(fullResponse);
      }
    });
    return fullResponse;
  }

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify(requestBody),
    signal: options.signal,
    ...(options.onUploadProgress ? { onUploadProgress: options.onUploadProgress } : {}),
  });

  const result = await parseJsonResponse<{
    choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>;
  } & Record<string, JSONValue>>(response, 'OpenAI-compatible request failed');
  reportUsage(options.onUsage, result);
  const content = result.choices?.[0]?.message?.content;
  return Array.isArray(content) ? content.map((item) => item.text || '').join('') : (content || '');
}

async function generateOfficialResponse(
  config: APIConfig,
  systemPrompt: string,
  messages: ChatMessage[],
  onChunk?: (chunk: string) => void,
  options: GenerateResponseOptions = {},
) {
  const requestBody = {
    provider: resolveOfficialBackendProvider(config.provider),
    ...(options.videoRequestId ? { videoRequestId: options.videoRequestId } : {}),
    model: config.model.trim(),
    messages: buildOfficialMessages(messages, systemPrompt, options.responseFormat === 'json'),
    stream: Boolean(onChunk),
    max_tokens: options.maxTokens,
    response_format: options.responseFormat === 'json' ? { type: 'json_object' } : undefined,
    ...buildOpenAICompatibleAdvancedRequestFields(config),
    metadata: options.aiUsage ? { aiUsage: options.aiUsage } : undefined,
    ...(options.aiUsage?.scope === 'chat' && options.aiUsage.resourceId && getChatExecutionFence(options.aiUsage.resourceId)
      ? { executionFence: getChatExecutionFence(options.aiUsage.resourceId) } : {}),
  };
  const response = await api.fetchWithAuth(backendUrl('/api/ai/v1/chat/completions'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(requestBody),
    signal: options.signal,
    ...(options.onUploadProgress ? { onUploadProgress: options.onUploadProgress } : {}),
  });

  if (onChunk) {
    let fullResponse = '';
    const complete = await readCompleteCallReply(response, options);
    if (complete !== undefined) return complete;
    await parseSSEStream(response, (parsed) => {
      if (options.onUsage) reportUsage(options.onUsage, parsed);
      const choices = parsed.choices as Array<{ delta?: { content?: string } }> | undefined;
      const content = choices?.[0]?.delta?.content || '';
      if (content) {
        fullResponse += content;
        onChunk(fullResponse);
      }
    });
    return fullResponse;
  }

  return parseOfficialProxyResponse(response, options.onUsage);
}

const providerHandlers: Partial<Record<APIConfig['provider'], typeof generateOpenAICompatibleResponse>> = {
  official: generateOfficialResponse,
  'official-deepseek': generateOfficialResponse,
  'official-gpt': generateOfficialResponse,
  'official-moacode': generateOfficialResponse,
  'official-moacode-team': generateOfficialResponse,
  openai: generateOpenAICompatibleResponse,
  anthropic: generateAnthropicResponse,
  google: generateGeminiResponse,
  xai: generateOpenAICompatibleResponse,
  deepseek: generateOpenAICompatibleResponse,
  alibaba: generateQwenResponse,
  zhipu: generateZhipuResponse,
  moonshot: generateOpenAICompatibleResponse,
  minimax: generateOpenAICompatibleResponse,
  bytedance: generateOpenAICompatibleResponse,
  custom: generateOpenAICompatibleResponse,
};

async function listOpenAICompatibleModels(config: APIConfig) {
  const normalizedBase = trimTrailingSlashes(config.baseUrl);
  const modelUrl = normalizedBase.endsWith('/models')
    ? normalizedBase
    : normalizedBase.endsWith('/chat/completions')
      ? normalizedBase.replace(/\/chat\/completions$/, '/models')
      : joinUrl(normalizedBase, '/models');
  const response = await fetch(modelUrl, {
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
    },
  });
  const result = await parseJsonResponse<{ data?: Array<{ id?: string }> }>(response, 'Model list request failed');
  return (result.data || [])
    .map((item) => item.id)
    .filter((id): id is string => Boolean(id))
    .map((id) => ({ id, label: id }));
}

function modelFamilyForType(type?: AIModelType) {
  if (!type) return '';
  if (type === 'text' || type === 'videoUnderstanding' || type === 'document') return 'chat';
  if (type === 'image') return 'images';
  if (type === 'embedding') return 'embeddings';
  if (type === 'tts' || type === 'stt' || type === 'audio') return 'audio';
  return type;
}

async function listOfficialModels(config: APIConfig, type?: AIModelType): Promise<AvailableModelInfo[]> {
  const provider = resolveOfficialBackendProvider(config.provider);
  const family = modelFamilyForType(type);
  const query = new URLSearchParams({ provider });
  if (family) query.set('family', family);
  const response = await api.fetchWithAuth(backendUrl(`/api/ai/models?${query.toString()}`));
  const result = await parseJsonResponse<{ items?: Array<{ id?: string; label?: string; family?: string; tier?: string | null; metadata?: JSONValue }> }>(response, 'Official model list request failed');
  return (result.items || [])
    .filter((item): item is { id: string; label?: string; family?: string; tier?: string | null; metadata?: JSONValue } => Boolean(item.id))
    .map((item) => {
      const raw: Record<string, JSONValue> = item.metadata && typeof item.metadata === 'object' && !Array.isArray(item.metadata)
        ? { ...(item.metadata as Record<string, JSONValue>) }
        : {};
      if (item.family) raw.family = item.family;
      if (item.tier) raw.tier = item.tier;
      return { id: item.id, label: item.label || item.id, raw };
    });
}

async function listAnthropicModels(config: APIConfig) {
  const response = await fetch(joinUrl(config.baseUrl, '/models'), {
    headers: {
      'x-api-key': config.apiKey,
      'anthropic-version': '2023-06-01',
    },
  });
  const result = await parseJsonResponse<{ data?: Array<{ id?: string; display_name?: string }> }>(response, 'Anthropic model list request failed');
  return (result.data || [])
    .filter((item): item is { id: string; display_name?: string } => Boolean(item.id))
    .map((item) => ({ id: item.id, label: item.display_name || item.id }));
}

async function listGeminiModels(config: APIConfig) {
  const response = await fetch(`${joinUrl(config.baseUrl, '/models')}?key=${encodeURIComponent(config.apiKey)}`);
  const result = await parseJsonResponse<{ models?: Array<{ name?: string; displayName?: string }> }>(response, 'Gemini model list request failed');
  return (result.models || [])
    .filter((item): item is { name: string; displayName?: string } => Boolean(item.name))
    .map((item) => {
      const id = item.name.replace(/^models\//, '');
      return { id, label: item.displayName || id };
    });
}

async function listQwenModels(config: APIConfig) {
  return listOpenAICompatibleModels({
    ...config,
    baseUrl: config.baseUrl.includes('compatible-mode') ? config.baseUrl : joinUrl(config.baseUrl, '/compatible-mode/v1'),
  });
}

export async function listAvailableModels(config: APIConfig, type?: AIModelType): Promise<AvailableModelInfo[]> {
  if (usesOfficialProxy(config)) {
    return listOfficialModels(config, type);
  }
  if (config.provider === 'microsoft') {
    return [
      { id: 'zh-CN-XiaoxiaoNeural', label: 'zh-CN-XiaoxiaoNeural' },
      { id: 'zh-CN-YunxiNeural', label: 'zh-CN-YunxiNeural' },
      { id: 'zh-CN-YunjianNeural', label: 'zh-CN-YunjianNeural' },
      { id: 'zh-CN-XiaoyiNeural', label: 'zh-CN-XiaoyiNeural' },
      { id: 'en-US-JennyNeural', label: 'en-US-JennyNeural' },
      { id: 'en-US-GuyNeural', label: 'en-US-GuyNeural' },
    ];
  }
  if (isOpenAICompatibleEndpoint(config)) {
    return listOpenAICompatibleModels(config);
  }

  switch (config.provider) {
    case 'anthropic':
      return listAnthropicModels(config);
    case 'google':
      return listGeminiModels(config);
    case 'alibaba':
      return listQwenModels(config);
    default:
      return listOpenAICompatibleModels(config);
  }
}

async function generateOpenAICompatibleImage(config: APIConfig, options: ImageGenerationOptions): Promise<GeneratedImage[]> {
  const officialProxy = usesOfficialProxy(config);
  const provider = officialProxy ? resolveOfficialBackendProvider(config.provider) : undefined;
  const resolution = options.imageSize?.trim().toUpperCase();
  const pixelSize = resolution === '4K' ? '4096x4096' : resolution === '2K' ? '2048x2048' : resolution === '1K' ? '1024x1024' : undefined;
  const size = pixelSize || options.size || '1024x1024';
  const timed = withTimeoutSignal(options.signal, DEFAULT_IMAGE_REQUEST_TIMEOUT_MS, '图片生成超时，请稍后重试。');
  if (options.referenceImages?.length) {
    const formData = new FormData();
    formData.append('model', config.model);
    if (provider) formData.append('provider', provider);
    formData.append('prompt', options.prompt);
    formData.append('n', String(options.count || 1));
    formData.append('size', size);
    formData.append('response_format', 'b64_json');
    if (officialProxy && options.aiUsage) formData.append('metadata', JSON.stringify({ aiUsage: options.aiUsage }));

    for (const [index, reference] of options.referenceImages.entries()) {
      const blob = await urlToBlob(reference.url, reference.mimeType || 'image/png');
      formData.append('image[]', blob, `reference-${index + 1}.${getBlobExtension(reference.mimeType || blob.type || 'image/png')}`);
    }

    try {
      const response = await (officialProxy ? api.fetchWithAuth.bind(api) : fetch)(buildOpenAICompatibleImageEditUrl(config.baseUrl), {
        method: 'POST',
        headers: officialProxy ? {} : { Authorization: `Bearer ${config.apiKey}` },
        signal: timed.signal,
        body: formData,
      });
      const result = await parseJsonResponse<{
        data?: Array<{ b64_json?: string; revised_prompt?: string; url?: string }>;
      }>(response, 'Image edit request failed');

      const images: GeneratedImage[] = [];
      for (const item of result.data || []) {
        if (item.b64_json) {
          images.push({
            mimeType: 'image/png',
            dataUrl: encodeDataUrl('image/png', item.b64_json),
            revisedPrompt: item.revised_prompt,
            url: item.url,
          });
          continue;
        }

        if (item.url) {
          images.push({
            mimeType: 'image/png',
            dataUrl: item.url,
            revisedPrompt: item.revised_prompt,
            url: item.url,
          });
        }
      }
      return images;
    } finally {
      timed.cleanup();
    }
  }

  try {
    const response = await (officialProxy ? api.fetchWithAuth.bind(api) : fetch)(buildOpenAICompatibleImageUrl(config.baseUrl), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(officialProxy ? {} : { Authorization: `Bearer ${config.apiKey}` }),
      },
      signal: timed.signal,
      body: JSON.stringify({
        provider,
        model: config.model,
        prompt: options.prompt,
        n: options.count || 1,
        size,
        response_format: 'b64_json',
        negative_prompt: options.negativePrompt || undefined,
        seed: options.seed ?? undefined,
        metadata: officialProxy && options.aiUsage ? { aiUsage: options.aiUsage } : undefined,
        ...(officialProxy && options.aiUsage?.scope === 'chat' && options.aiUsage.resourceId && getChatExecutionFence(options.aiUsage.resourceId)
          ? { executionFence: getChatExecutionFence(options.aiUsage.resourceId) } : {}),
      }),
    });
    const result = await parseJsonResponse<{
      data?: Array<{ b64_json?: string; revised_prompt?: string; url?: string }>;
    }>(response, 'Image generation request failed');

    const images: GeneratedImage[] = [];
    for (const item of result.data || []) {
      if (item.b64_json) {
        images.push({
          mimeType: 'image/png',
          dataUrl: encodeDataUrl('image/png', item.b64_json),
          revisedPrompt: item.revised_prompt,
          url: item.url,
        });
        continue;
      }

      if (item.url) {
        images.push({
          mimeType: 'image/png',
          dataUrl: item.url,
          revisedPrompt: item.revised_prompt,
          url: item.url,
        });
      }
    }
    return images;
  } finally {
    timed.cleanup();
  }
}

function aceCharacterImageFailure(reason: string) {
  const status = reason.match(/(?:上游返回 HTTP |ACE 请求失败 \()([45]\d\d)/)?.[1];
  const code = reason.match(/错误码 ([a-zA-Z0-9_.-]+)/)?.[1]?.toLowerCase();
  const param = reason.match(/参数 ([a-zA-Z0-9_.-]+)/)?.[1];
  // Never show raw task responses, which may include prompts or signed URLs.
  const message = code === 'used_up' || status === '402' || reason.includes('上游可用余额不足') ? '图片供应商账户余额不足。'
    : code === 'content_policy_violation' ? '图片服务未通过内容审核，请调整描述。'
    : status === '429' ? '图片服务请求过于频繁，请稍后重试。'
    : status === '504' ? '图片供应商处理任务时超时，请先核对生成记录，避免重复扣费。'
    : reason.includes('仅 nano-banana-3 支持图层和背景参数') ? '当前图片模型不支持图层或背景参数。'
    : param === 'aspect_ratio' ? '图片服务拒绝了所选画幅比例。'
    : param === 'resolution' ? '图片服务拒绝了所选分辨率。'
    : param === 'prompt' ? '图片服务拒绝了提示词，请调整描述。'
    : param === 'image_urls' || param === 'image_url' ? '图片服务拒绝了参考图。'
    : reason.includes('任务已取消') ? '上游图片任务已取消。'
    : reason.includes('没有返回媒体地址') ? '上游任务已完成，但未返回图片地址。'
    : code === 'bad_request' || status === '400' || status === '422' ? '图片服务拒绝了请求，未说明具体原因。'
    : '上游图片任务失败，未提供更具体的原因。';
  return new ApiError(message, { status: status ? Number(status) : undefined });
}

// A gateway timeout does not tell us whether the provider accepted a paid request.
// Only query the original key after an ambiguous submission, never submit again.
async function generateAceCharacterImage(config: APIConfig, options: ImageGenerationOptions, references: string[]): Promise<GeneratedImage[]> {
  const signal = options.signal ?? getWorkspaceSignal();
  const clientRequestKey = uuidv4();
  const startedAt = Date.now();
  const interrupted = (error: unknown, stage: string) => {
    signal.throwIfAborted();
    const seconds = Math.round((Date.now() - startedAt) / 1000);
    const timeout = error instanceof ApiError && error.status === 504 ? '，网关返回超时' : '';
    return new ApiError(`${stage}${timeout}，已等待${seconds}秒，请先核对生成记录，避免重复扣费。`,
      { status: error instanceof ApiError ? error.status : undefined });
  };
  const image = imageSizeToGeminiConfig(options.size, options.aspectRatio, options.imageSize);
  let task: AiMediaTask;
  try {
    task = await submitAiMediaTask({
      profile: { provider: 'official-acedata', model: config.model },
      prompt: options.prompt, signal, clientRequestKey, aiUsage: options.aiUsage,
      parameters: {
        count: 1, resolution: image.imageSize ?? '1K', aspect_ratio: image.aspectRatio ?? '1:1',
        ...(references.length ? { action: 'edit', image_urls: references } : { action: 'generate' }),
      },
    });
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof ApiError && error.code === 'ACE_UPSTREAM_REJECTED') {
      throw aceCharacterImageFailure(error.message);
    }
    if (!(error instanceof TypeError || error instanceof SyntaxError || (error instanceof ApiError &&
      (error.status === 408 || (error.status ?? 0) >= 500)))) throw error;
    try {
      task = await api.getAiMediaTaskByRequestKey(clientRequestKey);
    } catch {
      throw interrupted(error, '提交图片后未能找回原任务');
    }
  }
  signal.throwIfAborted();
  if (task.status === 'submission_unknown') throw new Error('图片提交结果尚未确认，请先核对生成记录，避免重复扣费。');
  if (task.status !== 'succeeded' && task.status !== 'failed') {
    try {
      task = await waitForAiMediaTask(task.task_id, { signal, initialDelayMs: 3000, maxDelayMs: 10000, maxAttempts: 90 });
    } catch (error) {
      throw interrupted(error, '图片任务已提交，但未能查询到最终结果');
    }
  }
  signal.throwIfAborted();
  if (task.status === 'failed') {
    const detail = task.result && typeof task.result === 'object' && 'error' in task.result ? task.result.error : undefined;
    throw aceCharacterImageFailure(typeof detail === 'string' ? detail : '');
  }
  try {
    const blob = await api.downloadAiMediaTaskContent(task.task_id, 'image');
    signal.throwIfAborted();
    if (!blob.size || !blob.type.startsWith('image/')) throw new Error('Invalid image response');
    const dataUrl = await readDataUrl(blob);
    signal.throwIfAborted();
    return [{ mimeType: blob.type, dataUrl }];
  } catch (error) {
    throw interrupted(error, '图片已生成，但下载或读取失败');
  }
}

async function generateGeminiImage(config: APIConfig, options: ImageGenerationOptions): Promise<GeneratedImage[]> {
  const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [{ text: options.prompt }];
  for (const reference of options.referenceImages || []) {
    const dataUrl = reference.url.startsWith('data:')
      ? reference.url
      : encodeDataUrl(reference.mimeType || 'image/png', await blobToBase64(await urlToBlob(reference.url, reference.mimeType || 'image/png')));
    const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
    if (match) {
      parts.push({ inlineData: { mimeType: match[1], data: match[2] } });
    }
  }

  const provider = resolveOfficialBackendProvider(config.provider);
  if (options.aiUsage?.type === 'character_visual_identity' && /^nano-banana(?:-|$)/i.test(config.model)
    && (provider === 'official-acedata' || provider === 'official-ace-nanobanana')) {
    return generateAceCharacterImage(config, options, parts.flatMap(part => 'inlineData' in part
      ? [encodeDataUrl(part.inlineData.mimeType, part.inlineData.data)] : []));
  }

  const officialProxy = usesOfficialProxy(config);
  const timed = withTimeoutSignal(options.signal, DEFAULT_IMAGE_REQUEST_TIMEOUT_MS, '图片生成超时，请稍后重试。');
  try {
    const response = await (officialProxy ? api.fetchWithAuth.bind(api) : fetch)(officialProxy
      ? backendUrl(buildOfficialGeminiGenerateContentUrl(config.baseUrl || '/api/ai', config.model))
      : `${buildGeminiUrl(config.baseUrl, config.model, false)}?key=${encodeURIComponent(config.apiKey)}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      signal: timed.signal,
      body: JSON.stringify({
        ...(officialProxy ? { provider: resolveOfficialBackendProvider(config.provider), model: config.model } : {}),
        ...(officialProxy && options.aiUsage ? { metadata: { aiUsage: options.aiUsage } } : {}),
        ...(officialProxy && options.aiUsage?.scope === 'chat' && options.aiUsage.resourceId && getChatExecutionFence(options.aiUsage.resourceId)
          ? { executionFence: getChatExecutionFence(options.aiUsage.resourceId) } : {}),
        contents: [{ role: 'user', parts }],
        generationConfig: {
          responseModalities: ['IMAGE'],
          imageConfig: imageSizeToGeminiConfig(options.size, options.aspectRatio, options.imageSize),
        },
      }),
    });
    const result = await parseJsonResponse<{
      candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { mimeType?: string; data?: string }; inline_data?: { mime_type?: string; data?: string } }> } }>;
    }>(response, 'Gemini image generation request failed');

    const images: GeneratedImage[] = [];
    for (const candidate of result.candidates || []) {
      for (const part of candidate.content?.parts || []) {
        const mimeType = part.inlineData?.mimeType || part.inline_data?.mime_type;
        const data = part.inlineData?.data || part.inline_data?.data;
        if (mimeType && data) {
          images.push({
            mimeType,
            dataUrl: encodeDataUrl(mimeType, data),
          });
        }
      }
    }
    return images;
  } finally {
    timed.cleanup();
  }
}

export async function generateImage(config: APIConfig, options: ImageGenerationOptions): Promise<GeneratedImage[]> {
  assertWorkflowBudgetChannel(options.aiUsage?.workflow, usesOfficialProxy(config));
  if (options.aiUsage?.scope === 'chat' && options.aiUsage.resourceId) assertChatExecutionLease(options.aiUsage.resourceId);
  if (usesOfficialProxy(config) && (config.provider === 'official-ace-nanobanana' || isNanoBananaImageModel(config.model))) {
    return generateGeminiImage(config, options);
  }
  if (isOpenAICompatibleEndpoint(config)) {
    return generateOpenAICompatibleImage(config, options);
  }

  switch (config.provider) {
    case 'google':
      return generateGeminiImage(config, options);
    default:
      return generateOpenAICompatibleImage(config, options);
  }
}

async function synthesizeOpenAICompatibleSpeech(config: APIConfig, options: SpeechSynthesisOptions): Promise<SpeechSynthesisResult> {
  const instructions = [options.style, options.voiceTraits].filter(Boolean).join('；');
  const response = await fetch(buildOpenAICompatibleSpeechUrl(config.baseUrl), {
    method: 'POST',
    signal: options.signal,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify({
      model: config.model,
      input: options.input,
      ...(instructions && config.model.startsWith('gpt-4o-mini-tts') ? { instructions } : {}),
      voice: options.voice || 'alloy',
      response_format: options.format || 'mp3',
      ...(typeof options.speed === 'number' ? { speed: options.speed } : {}),
    }),
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    throw new Error(errorText || `Speech synthesis request failed: ${response.status}`);
  }

  const blob = await response.blob();
  return {
    mimeType: blob.type || guessAudioMimeType(options.format),
    blob,
    objectUrl: createObjectUrl(blob),
  };
}

function escapeXml(value: string) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

async function synthesizeMicrosoftSpeech(config: APIConfig, options: SpeechSynthesisOptions): Promise<SpeechSynthesisResult> {
  const voice = options.voice || config.model || 'zh-CN-XiaoxiaoNeural';
  const language = options.language || 'zh-CN';
  const rate = typeof options.speed === 'number' ? `${Math.round(options.speed * 100)}%` : '100%';
  const pitch = typeof options.pitch === 'number' ? `${options.pitch >= 0 ? '+' : ''}${options.pitch}Hz` : '0Hz';
  const prosody = `<prosody rate="${escapeXml(rate)}" pitch="${escapeXml(pitch)}">${escapeXml(options.input)}</prosody>`;
  const ssml = `<speak version="1.0" xml:lang="${escapeXml(language)}"><voice name="${escapeXml(voice)}">${prosody}</voice></speak>`;
  const response = await fetch(buildMicrosoftSpeechUrl(config), {
    method: 'POST',
    signal: options.signal,
    headers: {
      'Content-Type': 'application/ssml+xml',
      'Ocp-Apim-Subscription-Key': config.apiKey,
      'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
      'User-Agent': 'SenseMurmur',
    },
    body: ssml,
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    throw new Error(errorText || `Microsoft speech request failed: ${response.status}`);
  }

  const blob = await response.blob();
  return {
    mimeType: blob.type || 'audio/mpeg',
    blob,
    objectUrl: createObjectUrl(blob),
  };
}

async function synthesizeGeminiSpeech(config: APIConfig, options: SpeechSynthesisOptions): Promise<SpeechSynthesisResult> {
  const response = await fetch(`${buildGeminiUrl(config.baseUrl, config.model, false)}?key=${encodeURIComponent(config.apiKey)}`, {
    method: 'POST',
    signal: options.signal,
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: options.input }] }],
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: options.voice ? { voiceConfig: { prebuiltVoiceConfig: { voiceName: options.voice } } } : undefined,
      },
    }),
  });

  const result = await parseJsonResponse<{
    candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { mimeType?: string; data?: string } }> } }>;
  }>(response, 'Gemini speech request failed');

  const audioPart = result.candidates?.flatMap((candidate) => candidate.content?.parts || []).find((part) => part.inlineData?.data);
  const mimeType = audioPart?.inlineData?.mimeType || guessAudioMimeType(options.format);
  const base64 = audioPart?.inlineData?.data;
  if (!base64) {
    throw new Error('Gemini speech request returned no audio data');
  }

  const blob = await fetch(encodeDataUrl(mimeType, base64), { signal: options.signal }).then((res) => res.blob());
  return {
    mimeType,
    blob,
    objectUrl: createObjectUrl(blob),
  };
}

export async function synthesizeSpeech(config: APIConfig, options: SpeechSynthesisOptions): Promise<SpeechSynthesisResult> {
  if (config.provider === 'microsoft') {
    return synthesizeMicrosoftSpeech(config, options);
  }
  if (isOpenAICompatibleEndpoint(config)) {
    return synthesizeOpenAICompatibleSpeech(config, options);
  }

  switch (config.provider) {
    case 'google':
      return synthesizeGeminiSpeech(config, options);
    default:
      return synthesizeOpenAICompatibleSpeech(config, options);
  }
}

export async function transcribeAudio(config: APIConfig, options: AudioTranscriptionOptions): Promise<AudioTranscriptionResult> {
  const formData = new FormData();
  formData.append('model', config.model);
  formData.append('file', options.file, options.fileName || 'audio.webm');
  if (options.prompt) formData.append('prompt', options.prompt);
  if (options.language) formData.append('language', options.language);

  const response = await fetch(buildOpenAICompatibleTranscriptionUrl(config.baseUrl), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: formData,
  });

  const result = await parseJsonResponse<{ text?: string } & Record<string, JSONValue>>(response, 'Audio transcription request failed');
  return {
    text: result.text || '',
    raw: result,
  };
}

async function withTextRequestDeadline<T>(
  config: APIConfig,
  options: GenerateResponseOptions,
  task: (options: GenerateResponseOptions) => Promise<T>,
): Promise<T> {
  const call = options.callStreamFallback || options.callReview;
  const timeoutMs = call ? 30_000 : 300_000;
  const timed = withTimeoutSignal(options.signal, timeoutMs, call
    ? `通话回复${options.callReview ? '校验' : '生成'}超过 30 秒未完成，已停止，请重试`
    : 'AI 请求超过五分钟未完成，已停止，请重试');
  const signal = timed.signal;
  let onAbort: (() => void) | undefined;
  const startedAt = Date.now();
  try {
    if (!call || !signal) return await task({ ...options, signal });
    // A wrapped fetch may not settle on abort. Free the turn even in that case,
    // while observing any later rejection and keeping the provider signal aborted.
    signal.throwIfAborted();
    const stopped = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    return await Promise.race([task({ ...options, signal }), stopped]);
  } catch (error) {
    if (timed.signal?.aborted && !options.signal?.aborted) {
      console.error('[ai-request:timeout]', { provider: config.provider, model: config.model, timeoutMs });
      throw timed.signal.reason;
    }
    if (!options.signal?.aborted) {
      console.error('[ai-request:context]', {
        provider: config.provider,
        model: config.model,
        stage: options.aiUsage?.label,
        maxTokens: options.maxTokens,
        responseFormat: options.responseFormat,
        elapsedMs: Date.now() - startedAt,
        diagnostic: error instanceof Error ? (error as PublicAiRequestError).diagnostic : undefined,
        message: error instanceof Error ? redactAiDiagnosticText(error.message) : 'Unknown AI request failure',
      });
    }
    throw error;
  } finally {
    if (onAbort) signal?.removeEventListener('abort', onAbort);
    timed.cleanup();
  }
}

const priorityChatTypes = new Set(['direct_chat', 'group_chat', 'story_chat']);
const backgroundMemoryTypes = new Set(['memory_distillation', 'character_core_profile', 'companionship_assessment']);

export const generateResponse = async (
  config: APIConfig,
  systemPrompt: string,
  messages: ChatMessage[],
  onChunk?: (chunk: string) => void,
  options: GenerateResponseOptions = {},
): Promise<string> => {
  assertWorkflowBudgetChannel(options.aiUsage?.workflow, usesOfficialProxy(config));
  if (options.aiUsage?.scope === 'chat' && options.aiUsage.resourceId) assertChatExecutionLease(options.aiUsage.resourceId);
  const effectiveOptions = { ...options, maxTokens: options.maxTokens === undefined ? normalizeMaxOutputTokens(config.maxOutputTokens, DEFAULT_MAX_OUTPUT_TOKENS) : Math.min(options.maxTokens, normalizeMaxOutputTokens(config.maxOutputTokens, DEFAULT_MAX_OUTPUT_TOKENS)) };
  const effectiveSystemPrompt = effectiveOptions.responseFormat === 'json'
    ? `${systemPrompt}\n\nReturn exactly one valid json object. Do not wrap it in markdown.`
    : systemPrompt;
  const preparedMessages = await materializeLocalChatImages(messages, effectiveOptions.signal);
  assertTextInputWithinBudget(effectiveSystemPrompt, preparedMessages, effectiveOptions);
  const send = () => withTextRequestDeadline(config, effectiveOptions, async (timedOptions) => {
    const handler = usesOfficialProxy(config) ? generateOfficialResponse
      : isOpenAICompatibleEndpoint(config) ? generateOpenAICompatibleResponse
      : providerHandlers[config.provider] || generateOpenAICompatibleResponse;
    const request = (chunk?: typeof onChunk) => handler(config, effectiveSystemPrompt, preparedMessages, chunk, timedOptions);
    if (!onChunk || !options.callStreamFallback) return request(onChunk);
    const key = JSON.stringify(['text', config.provider, config.baseUrl.split(/[?#]/)[0], config.model, options.responseFormat]);
    let emitted = false;
    const deliver = async (stream: boolean) => {
      const result = await request(stream ? chunk => {
        timedOptions.signal?.throwIfAborted();
        emitted = true;
        onChunk(chunk);
      } : undefined);
      timedOptions.signal?.throwIfAborted();
      if (!emitted && result) {
        if (stream) rememberComplete(key);
        onChunk(result);
      }
      return result;
    };
    if (preferComplete(key)) return deliver(false);
    try {
      return await deliver(true);
    } catch (error) {
      // Only raised while inspecting the initial HTTP response, before any delta.
      if (emitted || !(error instanceof CallStreamUnsupported)) throw error;
      timedOptions.signal?.throwIfAborted();
      rememberComplete(key);
      return deliver(false);
    }
  });
  return priorityChatTypes.has(options.aiUsage?.type || '') ? withChatPriority(send) : send();
};

export const generateJsonResponse = async (
  config: APIConfig,
  systemPrompt: string,
  messages: ChatMessage[],
  options: GenerateResponseOptions = {},
): Promise<string> => {
  assertWorkflowBudgetChannel(options.aiUsage?.workflow, usesOfficialProxy(config));
  const send = () => {
    if (options.aiUsage?.scope === 'chat' && options.aiUsage.resourceId) assertChatExecutionLease(options.aiUsage.resourceId);
    return withTextRequestDeadline(config, options, (timedOptions) =>
      generateJsonResponseWithinDeadline(config, systemPrompt, messages, timedOptions));
  };
  if (priorityChatTypes.has(options.aiUsage?.type || '')) return withChatPriority(send);
  if (!backgroundMemoryTypes.has(options.aiUsage?.type || '')) return send();
  const workspace = getWorkspaceSignal();
  return withBackgroundSlot(send, options.signal ? AbortSignal.any([options.signal, workspace]) : workspace);
};

const generateJsonResponseWithinDeadline = async (
  config: APIConfig,
  systemPrompt: string,
  messages: ChatMessage[],
  options: GenerateResponseOptions = {},
): Promise<string> => {
  const jsonPrompt = `${systemPrompt}\n\nThe response must be exactly one valid JSON object. Do not wrap it in markdown.`;
  const jsonOptions: GenerateResponseOptions = { ...options, responseFormat: 'json' };
  assertTextInputWithinBudget(jsonPrompt, messages, jsonOptions);

  try {
    if (usesOfficialProxy(config)) {
      return await generateOfficialResponse(config, jsonPrompt, messages, undefined, jsonOptions);
    }

    if (usesOpenAICompatibleChatApi(config)) {
      return await generateOpenAICompatibleResponse(config, jsonPrompt, messages, undefined, jsonOptions);
    }

    if (config.provider === 'zhipu') {
      return await generateZhipuResponse(config, jsonPrompt, messages, undefined, jsonOptions);
    }

    if (config.provider === 'alibaba') {
      return await generateQwenResponse(config, jsonPrompt, messages, undefined, jsonOptions);
    }

    if (config.provider === 'google') {
      return await generateGeminiResponse(config, jsonPrompt, messages, undefined, jsonOptions);
    }
  } catch (error) {
    if (options.signal?.aborted) throw error;
    const message = error instanceof Error ? error.message : String(error);
    if (!/response_format|json_object|json/i.test(message)) throw error;
  }

  if (usesOfficialProxy(config)) {
    return generateOfficialResponse(config, jsonPrompt, messages, undefined, options);
  }
  const handler = providerHandlers[config.provider] || generateOpenAICompatibleResponse;
  return handler(config, jsonPrompt, messages, undefined, options);
};

async function testTextLikeConnection(config: APIConfig) {
  await generateResponse(config, 'You are a connection test.', [{ role: 'user', content: 'Hello' }], undefined, {
    aiUsage: { type: 'model_test', label: '测试连接' },
  });
}

async function testMetadataConnection(config: APIConfig) {
  await listAvailableModels(config);
}

export interface EmbeddingResult {
  embeddings: number[][];
  usage?: { prompt_tokens?: number; total_tokens?: number };
}

/** OpenAI-compatible text embeddings; keeps vector validation out of the UI. */
export async function generateEmbeddings(config: APIConfig, input: string | string[], options: { signal?: AbortSignal } = {}): Promise<EmbeddingResult> {
  const texts = typeof input === 'string' ? [input] : input;
  if (!texts.length || texts.some((text) => typeof text !== 'string' || !text.trim())) throw new Error('向量输入不能为空');
  if (!config.model.trim()) throw new Error('请先选择向量模型');
  const official = usesOfficialProxy(config);
  if (!official && !config.apiKey.trim()) throw new Error('请先填写 API Key');
  const endpoint = official ? backendUrl('/api/ai/v1/embeddings')
    : `${trimTrailingSlashes(config.baseUrl).replace(/\/(?:chat\/completions|embeddings)$/i, '')}/embeddings`;
  const timed = withTimeoutSignal(options.signal, 30_000, '向量请求超时，请稍后重试。');
  try {
    const response = await (official ? api.fetchWithAuth.bind(api) : fetch)(endpoint, {
      method: 'POST', signal: timed.signal,
      headers: { 'Content-Type': 'application/json', ...(official ? {} : { Authorization: `Bearer ${config.apiKey}` }) },
      body: JSON.stringify({ model: config.model, input, encoding_format: 'float',
        ...(official ? { provider: resolveOfficialBackendProvider(config.provider) } : {}) }),
    });
    const result = await parseJsonResponse<{ data?: Array<{ index?: number; embedding?: unknown }>; usage?: EmbeddingResult['usage'] }>(response, 'Embedding request failed');
    if (!Array.isArray(result.data) || result.data.length !== texts.length) throw new Error('向量接口返回数量不匹配');
    const vectors = new Map<number, number[]>();
    let dimensions = 0;
    for (const item of result.data) {
      if (!item || !Number.isInteger(item.index) || item.index! < 0 || item.index! >= texts.length || vectors.has(item.index!)) throw new Error('向量接口返回索引无效');
      const vector = item.embedding;
      if (!Array.isArray(vector) || !vector.length || vector.some((value) => typeof value !== 'number' || !Number.isFinite(value))) throw new Error('向量接口未返回有效的数值向量');
      if (dimensions && dimensions !== vector.length) throw new Error('向量接口返回维度不一致');
      dimensions = vector.length;
      vectors.set(item.index!, vector);
    }
    return { embeddings: texts.map((_text, index) => vectors.get(index)!), usage: result.usage };
  } finally { timed.cleanup(); }
}

export interface AIConnectionTestResult {
  success: boolean;
  embeddingDimensions?: number;
  videoUsage?: VideoUsage;
  error?: unknown;
}

export const testConnection = async (config: MaybeTypedConfig): Promise<AIConnectionTestResult> => {
  try {
    if (config.type === 'videoUnderstanding') {
      if (!config.model.trim() || (!usesOfficialProxy(config) && (!config.apiKey.trim() || !/^https?:\/\//i.test(config.baseUrl.trim())))) {
        throw new Error('请填写视频理解模型、接口地址和 API Key');
      }
      const { default: url } = await import('../assets/video-input-test.mp4?inline');
      let videoUsage: VideoUsage | undefined;
      const result = await generateResponse(config, '仅根据实际视频回答，无法读取时回答 unknown。',
        [{ role: 'user', content: '视频画面的主色是什么？只返回一个英文颜色名。',
          attachments: [{ url, mimeType: 'video/mp4' }] }], undefined, { maxTokens: 1600, aiUsage: { type: 'model_test', label: '视频理解测试' },
            onUsage: usage => { videoUsage = readVideoUsage(usage, usesOfficialProxy(config)); } });
      if (!result.trim()) {
        return { success: false, videoUsage, error: new Error('模型已响应，但没有返回视频识别文字，请检查模型的推理设置或更换模型') };
      }
      const color = result.trim().replace(/[*_`"“”]/g, '').trim();
      if (!/^(red|红色)[.。!！]?$/i.test(color)) {
        return { success: false, videoUsage, error: new Error('视频样片识别失败，请检查模型是否支持视频输入') };
      }
      return { success: true, videoUsage };
    }
    if (config.type === 'embedding') {
      const result = await generateEmbeddings(config, '向量连接测试');
      return { success: true, embeddingDimensions: result.embeddings[0].length };
    }
    if (config.provider === 'microsoft') {
      await synthesizeMicrosoftSpeech(config, { input: 'connection test', voice: config.model });
      return { success: true };
    }
    if (config.type === 'video') {
      const models = await listAvailableModels(config, 'video');
      if (!models.some((model) => model.id === config.model.trim())) {
        throw new Error('所选视频模型未在当前渠道的视频模型列表中，请重新拉取并选择模型');
      }
    } else if (config.type === 'image' || config.type === 'audio') {
      await testMetadataConnection(config);
    } else {
      await testTextLikeConnection(config);
    }
    return { success: true };
  } catch (error) {
    if (config.type === 'videoUnderstanding') {
      const diagnostic = error instanceof Error ? (error as PublicAiRequestError).diagnostic : undefined;
      const status = diagnostic?.upstreamStatus ?? diagnostic?.status;
      let reason = '视频理解服务连接失败，请稍后重试';
      if (error instanceof Error && error.message.startsWith('请填写视频理解模型')) reason = error.message;
      else if (isAiBalanceError(error)) reason = '视频理解额度不足';
      else if (diagnostic?.code === 'AI_MODEL_PRICING_UNAVAILABLE') reason = '服务器暂无此模型的可用价格，请检查渠道价格同步';
      else if (diagnostic?.code === 'AI_MODEL_DISABLED') reason = '服务器已禁用此模型，请重新选择';
      else if (diagnostic?.code === 'AI_VIDEO_DESCRIPTION_INVALID') reason = '视频模型返回了无法解析的结果，请检查渠道和模型';
      else if (status === 401) reason = diagnostic?.upstreamStatus || !usesOfficialProxy(config)
        ? '视频理解服务认证失败，请检查渠道 API Key' : '登录已失效，请重新登录';
      else if (status === 403) reason = '当前账号或渠道无权调用此模型';
      else if (status === 404) reason = '未找到所选视频理解模型或接口';
      else if (status === 400 || status === 422) reason = '服务商拒绝了视频请求，请检查模型与输入格式';
      else if (status === 413) reason = '服务器拒绝了视频样片，请检查代理的请求大小限制';
      else if (status === 429) reason = '视频理解请求过于频繁，请稍后重试';
      else if (status === 504 || status === 408 || diagnostic?.code === 'AI_UPSTREAM_TIMEOUT' || (error instanceof Error && error.message.startsWith('AI 请求超过五分钟'))) reason = '视频理解请求超时，请稍后重试';
      else if (status && status >= 500) reason = '视频理解渠道暂时不可用（HTTP ' + status + '），请检查服务端渠道配置';
      else if (isLikelyBrowserCorsError(error)) reason = '无法连接视频理解接口，请检查网络和跨域设置';
      return { success: false, error: new Error(reason) };
    }
    console.error('AI connection test failed:', error);
    return { success: false, error };
  }
};

export function isLikelyBrowserCorsError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error || '');
  return /failed to fetch/i.test(message) || /cors/i.test(message);
}
