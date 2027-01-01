import { estimateDataUrlBytes, prepareAvatarUploadDataUrl, readDataUrl } from '../../utils/avatarUpload';
import LibraryMedia from './LibraryMedia';
import { existingMediaAttachment, libraryAttachment } from '../../services/libraryAttachments';
import { useChatFileDrop } from './useChatFileDrop';
import { useStore } from 'zustand';
import { createVideoOutbox, type VideoOutbox } from '../../services/chatVideoOutbox';
import { VideoQueueItem } from './ChatVideoQueue';
import { imageAccept, mediaFile, videoAccept } from '../../services/resourceFormats';
import { libraryOwner, saveLibraryFile, syncOptions } from '../../services/resourceFiles';
import { clipboardImages } from '../../utils/clipboardImages';
import { FlowEditor } from './ReplyFlow';
import { flowFeedback } from '../../services/replyFlow';
import OfficeDialog from './OfficeDialog';
import { ReplyContext } from './replyContext';
import BoardDialog from './BoardDialog';
import { lazy, Suspense, useContext, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ChangeEvent, type ReactNode, type Ref } from 'react';
import { Button, Fade, Menu, MenuItem, Box, ButtonBase, IconButton, Chip, CircularProgress, Tooltip, Alert, Paper, Typography } from '@mui/material';
import {
  SendIcon,
  SquareIcon as StopRoundedIcon,
  XIcon as CloseIcon,
  ImageIcon,
  PaperclipIcon as AttachFileIcon,
} from '../../icons';
import { composerGlass } from './composerGlass';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import { useUIStore } from '../../stores/useUIStore';
import type { UserDraftActivity } from '../../services/userInputBuffer';
import type { CharacterMention, MessageAttachment } from '../../types/message';
import type { AICharacter } from '../../types/character';
import MentionTextInput from './MentionTextInput';
import { bindCompletedMentions, reconcileMentionEdit, replaceMentionText, trimMentionDraft } from '../../services/characterMentions';
import { readComposerDraft, saveComposerDraft } from '../../services/composerDrafts';
import type { AIModelInputCapabilities } from '../../types/settings';
import { buildImageAttachmentHoverInfo } from '../../services/messageAttachmentHoverInfo';
import { getUsablePreferredAIProfile, isShortSendAnimation, normalizeInputCapabilities } from '../../types/settings';
import { resolveComposerControls, type ComposerState } from '../../types/composerState';
import { getChatSendAnimation, useSettingsStore } from '../../stores/useSettingsStore';
import { readUploadedChatFiles } from '../../services/chatFileTransfer';
import VoiceInputButton from '../common/VoiceInputButton';
import HoldToTalk, { VoiceArcs, type VoicePreview } from './HoldToTalk';
import { useSpeechInput } from '../../hooks/useSpeechInput';
import { toolPanelEnterSx } from '../../styles/interaction';
import { motion, prefersReducedMotion } from '../../styles/motion';
import { captureComposerSendOrigin, type ComposerSendOrigin } from './outgoingMessageMotion';
import { prepareJellyComposer, type JellyComposerLaunch } from './jellySendMotion';
import { shouldUseRichMarkdown } from '../common/MarkdownText';

const ResourcePicker = lazy(() => import('../../pages/FilesPage').then(module => ({ default: module.ResourcePicker })));

type Feedback = string | { kind: 'board' | 'snapshot'; url: string; size: number };

export interface ChatInputHandle {
  focus: () => void;
  insertImageRequest: (image: MessageAttachment, request: string) => boolean;
  editFlow: (source: string) => void;
  addFeedback: (value: Feedback) => boolean;
  insertText: (value: string) => boolean;
  insertMention: (character: AICharacter) => boolean;
}

export interface ChatSlashCommand {
  name: string;
  description: string;
  runOnSelect?: boolean;
}

interface ChatInputProps {
  chatId?: string;
  slashCommands?: ChatSlashCommand[];
  inputHandleRef?: Ref<ChatInputHandle>;
  mentionCharacters?: AICharacter[];
  draftKey?: string;
  videoOutbox?: VideoOutbox;
  mode: 'guide' | 'speakAs' | 'memberSpeak';
  characterName?: string;
  onSend: (content: string, attachments?: MessageAttachment[], mentions?: CharacterMention[], origin?: ComposerSendOrigin, committed?: () => void) => void | Promise<void>;
  onClose?: () => void;
  placeholderOverride?: string;
  isStoryRoom?: boolean;
  sendingLabel?: string;
  hideSpeakAsChip?: boolean;
  onSendError?: (message: string) => void;
  onOpenPanel?: () => void;
  onDraftActivity?: (activity: UserDraftActivity) => void;
  inputCapabilities?: Partial<AIModelInputCapabilities> | null;
  inputCapabilityWarning?: string;
  autoFocus?: boolean;
  topContent?: ReactNode;
  injectedAttachments?: MessageAttachment[];
  onInjectedAttachmentsConsumed?: () => void;
  isReplyPending?: boolean;
  onStopReply?: () => void;
  disabled?: boolean;
  disabledReason?: string;
  composerState?: ComposerState;
}

function getMobilePanelTravelDistance() {
  if (typeof window === 'undefined') return 640;
  return Math.max(320, window.innerHeight * 0.8);
}

const PANEL_OFFSET_VAR = '--pneumata-right-panel-offset';
const PANEL_BACKDROP_OPACITY_VAR = '--pneumata-right-panel-backdrop-opacity';
const PANEL_BACKDROP_MAX_OPACITY = 0.34;
const PANEL_GESTURE_SETTLE_MS = 370;

function setPanelGestureCss(offset: number) {
  if (typeof document === 'undefined') return;
  const travelDistance = getMobilePanelTravelDistance();
  const progress = 1 - Math.min(1, Math.max(0, offset) / travelDistance);
  document.documentElement.style.setProperty(PANEL_OFFSET_VAR, `${Math.max(0, offset)}px`);
  document.documentElement.style.setProperty(PANEL_BACKDROP_OPACITY_VAR, String(PANEL_BACKDROP_MAX_OPACITY * progress));
}

function clearPanelGestureCss() {
  if (typeof document === 'undefined') return;
  document.documentElement.style.removeProperty(PANEL_OFFSET_VAR);
  document.documentElement.style.removeProperty(PANEL_BACKDROP_OPACITY_VAR);
}

function buildAttachmentId() {
  return `att_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export default function ChatInput({ videoOutbox, chatId, slashCommands, inputHandleRef, mentionCharacters = [], draftKey, mode, characterName, onSend, onClose, placeholderOverride, isStoryRoom = false, sendingLabel, hideSpeakAsChip, onSendError, onOpenPanel, onDraftActivity, inputCapabilities, inputCapabilityWarning, autoFocus, topContent, injectedAttachments, onInjectedAttachmentsConsumed, isReplyPending = false, onStopReply, disabled = false, disabledReason, composerState }: ChatInputProps) {
  const [text, setText] = useState(() => readComposerDraft(draftKey).text);
  const [mentions, setMentions] = useState<CharacterMention[]>(() => readComposerDraft(draftKey).mentions);
  const [attachments, setAttachments] = useState<MessageAttachment[]>(() => readComposerDraft(draftKey).attachments);
  const draftRef = useRef({ text, mentions, attachments });
  useEffect(() => { draftRef.current = { text, mentions, attachments }; }, [text, mentions, attachments]);
  const [isSending, setIsSending] = useState(false);
  const [inputFocused, setInputFocused] = useState(false);
  const [dismissedSlash, setDismissedSlash] = useState('');
  const [slashIndex, setSlashIndex] = useState(0);
  const slashQuery = /^\/([a-z0-9-]*)$/i.exec(text)?.[1]?.toLowerCase();
  const slashMatches = inputFocused && !disabled && slashQuery !== undefined && dismissedSlash !== text
    ? (slashCommands?.filter((command) => command.name.startsWith(slashQuery)) ?? [])
    : [];
  const selectedSlash = Math.min(slashIndex, slashMatches.length - 1);
  const { t } = useTranslation();
  const { setRightPanelGestureOffset, setRightPanelGestureDragging } = useUIStore(useShallow((state) => ({
    setRightPanelGestureOffset: state.setRightPanelGestureOffset,
    setRightPanelGestureDragging: state.setRightPanelGestureDragging,
  })));
  const capabilities = normalizeInputCapabilities(inputCapabilities);
  const canAttachImages = capabilities.imageInput;
  const canAttachVideo = Boolean(composerState?.canAttachVideo);
  const mediaLabel = canAttachVideo ? (canAttachImages ? '添加图片或视频' : '添加视频') : '添加图片';
  const pendingVideo = attachments.find(item => item.kind === 'video');
  const [localQueue] = useState(createVideoOutbox);
  const queue = videoOutbox ?? localQueue;
  const draftVideo = useStore(queue.store, state => mode === 'speakAs' ? undefined : state.draft);
  const head = useStore(queue.store, state => state.items[0]);
  const restoring = useStore(queue.store, state => state.restoring);
  const storageError = useStore(queue.store, state => state.storageError);
  const delivering = useStore(queue.store, state => state.delivering);
  const replies = useContext(ReplyContext);
  const boardEnabled = replies?.canAttach && replies.enabled('board');
  const [libraryOpen, setLibraryOpen] = useState(false);
  const toolMenuProps = {
    slots: { transition: Fade },
    transitionDuration: prefersReducedMotion() ? 0 : { enter: motion.durations.fast, exit: motion.durations.instant },
    slotProps: { list: { sx: toolPanelEnterSx } },
  };
  const [imageMenu, setImageMenu] = useState<HTMLElement | null>(null);
  const [boardOpen, setBoardOpen] = useState(false);
  const canAttachFiles = capabilities.fileInput;
  // Keep the editor mounted when a Markdown block rerenders or scrolls out of view.
  const [flow, setFlow] = useState<string>();
  const [receipt, setReceipt] = useState<{ before: string; after: string; attachmentId?: string }>();
  useEffect(() => {
    if (!receipt) return;
    const timer = window.setTimeout(() => setReceipt(undefined), 6000);
    return () => window.clearTimeout(timer);
  }, [receipt]);
  const officeEnabled = replies?.enabled('office');
  const fileActionLabel = officeEnabled ? (canAttachFiles ? '附件与办公文件' : '办公文件') : '添加文件';
  const [officeOpen, setOfficeOpen] = useState(false);
  const [fileMenu, setFileMenu] = useState<HTMLElement | null>(null);
  const uploadRef = useRef<HTMLInputElement>(null);
  const maxAttachments = draftVideo ? 0 : !pendingVideo && capabilities.multiImageInput ? capabilities.maxAttachments : 1;
  const imageDisabled = disabled || isSending || attachments.length >= maxAttachments;
  const imagePress = useRef<{ timer: number; x: number; y: number } | null>(null);
  const suppressImageClick = useRef(false);
  const cancelImagePress = useCallback(() => {
    if (imagePress.current) window.clearTimeout(imagePress.current.timer);
    imagePress.current = null;
  }, []);
  useEffect(() => cancelImagePress, [boardEnabled, canAttachImages, imageDisabled, draftKey, cancelImagePress]);
  const acceptMimeTypes = capabilities.supportedMimeTypes.join(',');
  const hasDraftContent = Boolean(draftVideo || text.trim() || attachments.length > 0);
  const { pending: effectivePending, showStop: showStopReply, sendDisabled: effectiveDisabled, buttonDisabled } = resolveComposerControls({
    state: composerState, legacyPending: isReplyPending, canStop: Boolean(onStopReply),
    disabled, submitting: isSending, hasDraft: hasDraftContent,
  });
  const submit = useCallback(async (content: string, outgoingAttachments: MessageAttachment[], outgoingMentions: CharacterMention[],
    origin?: ComposerSendOrigin, committed?: () => void) => {
    const owner = libraryOwner();
    const prepared = await Promise.all(outgoingAttachments.map(async file => {
      if (file.kind !== 'file' || file.resourceKey || !file.url?.startsWith('blob:')) return file;
      const response = await fetch(file.url);
      if (!response.ok) throw new Error('无法读取待发送文件，请重新选择');
      const stored = await saveLibraryFile(owner, file.fileName || file.altText, await response.blob(),
        owner !== 'local' && syncOptions(owner).files, { source: 'chat', chatId });
      return { ...file, resourceId: stored.resourceId, versionId: stored.versionId, resourceKey: stored.key, checksum: stored.key };
    }));
    if (libraryOwner() !== owner) throw new Error('账号已切换，请重新选择文件');
    await onSend(content, prepared.length ? prepared : undefined, outgoingMentions.length ? outgoingMentions : undefined, origin, committed);
  }, [chatId, onSend]);

  useEffect(() => {
    if (restoring || head?.phase !== 'waiting' || delivering || disabled || effectiveDisabled || effectivePending || isSending || mode === 'speakAs') return;
    const current = getUsablePreferredAIProfile(useSettingsStore.getState().aiProfiles, 'videoUnderstanding');
    const unchanged = head.profile && current && (['id', 'provider', 'model', 'baseUrl', 'apiKey'] as const)
      .every(key => head.profile?.[key] === current[key]);
    void queue.advance((item, committed) => submit(item.content, item.attachments, item.mentions, undefined, committed),
      canAttachVideo && Boolean(unchanged))
      .catch(() => onSendError?.('消息已发送，AI 回复失败'));
  }, [queue, head, restoring, delivering, disabled, effectiveDisabled, effectivePending, isSending, mode, canAttachVideo, submit, onSendError]);
  const panelHandleDragRef = useRef<{ startY: number; latestY: number; moved: boolean; lastDirection: 'up' | 'down' | null } | null>(null);
  const textInputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const pendingInsertionCaretRef = useRef<number | null>(null);
  useLayoutEffect(() => {
    const caret = pendingInsertionCaretRef.current;
    if (caret === null) return;
    pendingInsertionCaretRef.current = null;
    textInputRef.current?.focus({ preventScroll: true });
    textInputRef.current?.setSelectionRange(caret, caret);
  });
  useEffect(() => { saveComposerDraft(draftKey, { text, mentions, attachments }); }, [draftKey, text, mentions, attachments]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const panelGestureTimerRef = useRef<number | null>(null);
  const panelGestureRafRef = useRef<number | null>(null);
  const pendingPanelOffsetRef = useRef<number | null>(null);
  const panelHandleCleanupRef = useRef<(() => void) | null>(null);
  const panelHandleClickSuppressedRef = useRef(false);
  const sttModel = useSettingsStore((state) => state.aiProfiles.find((profile) => profile.type === 'stt' && (profile.isDefault || profile.provider))
    || state.aiProfiles.find((profile) => profile.type === 'audio' && (profile.audioCapability === 'stt' || profile.audioCapability === 'both')));

  useEffect(() => {
    if (!autoFocus) return;
    const frame = window.requestAnimationFrame(() => {
      textInputRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [autoFocus]);

  useEffect(() => {
    if (!injectedAttachments?.length || draftVideo) return;
    setAttachments((current) => {
      const existingKeys = new Set(current.map((item) => item.url || item.assetId || item.id));
      const next = [...current];
      for (const attachment of injectedAttachments) {
        const key = attachment.url || attachment.assetId || attachment.id;
        if (existingKeys.has(key)) continue;
        existingKeys.add(key);
        next.push(attachment);
        if (next.length >= maxAttachments) break;
      }
      return next.slice(0, maxAttachments);
    });
    onInjectedAttachmentsConsumed?.();
    window.requestAnimationFrame(() => {
      textInputRef.current?.focus({ preventScroll: true });
    });
  }, [injectedAttachments, maxAttachments, onInjectedAttachmentsConsumed, draftVideo]);

  const cleanupPanelHandleListeners = useCallback(() => {
    panelHandleCleanupRef.current?.();
    panelHandleCleanupRef.current = null;
  }, []);

  const publishDraftActivity = useCallback((nextText: string, focused = inputFocused) => {
    onDraftActivity?.({
      hasDraft: Boolean(nextText.trim()),
      updatedAt: Date.now(),
      focused,
    });
  }, [inputFocused, onDraftActivity]);

  const addFeedback = useCallback((value: Feedback) => {
    if (disabled || (effectiveDisabled && !composerState?.canDraft) || isSending) return false;
    let after = text;
    let attachmentId: string | undefined;
    if (typeof value !== 'string') {
      if (!replies?.canAttach || !canAttachImages || showStopReply || attachments.length >= maxAttachments ||
          (acceptMimeTypes && !acceptMimeTypes.split(',').includes('image/png'))) return false;
      const now = Date.now();
      const id = buildAttachmentId();
      attachmentId = id;
      setAttachments(current => [...current, {
        id, kind: 'image' as const, status: 'ready' as const, altText: value.kind === 'board' ? '白板.png' : '绘图快照.png',
        url: value.url, mimeType: 'image/png', sizeBytes: value.size, createdAt: now, updatedAt: now,
      }]);
    } else {
      if (!value.trim()) return false;
      after = text ? text + '\n' + value : value;
      setText(after);
      pendingInsertionCaretRef.current = after.length;
      publishDraftActivity(after, true);
    }
    setReceipt({ before: text, after, attachmentId });
    return true;
  }, [acceptMimeTypes, attachments.length, canAttachImages, composerState?.canDraft, disabled, effectiveDisabled,
    isSending, maxAttachments, publishDraftActivity, replies, showStopReply, text]);

  useImperativeHandle(inputHandleRef, () => ({
    focus: () => textInputRef.current?.focus({ preventScroll: true }),
    insertImageRequest: (image, request) => {
      if (!canAttachImages || disabled || isSending || (effectiveDisabled && !composerState?.canDraft)) return false;
      if (attachments.some(item => item.url !== image.url) || !image.url || !maxAttachments) return false;
      const nextText = text ? text + '\n' + request : request;
      if (!attachments.length) setAttachments([image]);
      setText(nextText);
      pendingInsertionCaretRef.current = nextText.length;
      publishDraftActivity(nextText, true);
      return true;
    },
    addFeedback,
    editFlow: setFlow,
    insertText: (value) => {
      if (disabled || (effectiveDisabled && !composerState?.canDraft) || isSending) return false;
      const input = textInputRef.current;
      const start = input?.selectionStart ?? text.length;
      const end = input?.selectionEnd ?? start;
      const prefix = start > 0 && !/\s/.test(text[start - 1]) ? ' ' : '';
      const insertion = prefix + value;
      const result = replaceMentionText(text, mentions, start, end, insertion);
      pendingInsertionCaretRef.current = result.caret;
      const nextText = result.text;
      setText(nextText);
      setMentions(bindCompletedMentions(nextText, result.mentions, mentionCharacters));
      publishDraftActivity(nextText, true);
      return true;
    },
    insertMention: (character) => {
      if (disabled || (effectiveDisabled && !composerState?.canDraft) || isSending) return false;
      const input = textInputRef.current;
      let start = input?.selectionStart ?? text.length;
      const end = input?.selectionEnd ?? start;
      if (start === end && mentions.some((mention) => mention.characterId === character.id && mention.end <= start && !text.slice(mention.end, start).trim())) {
        input?.focus({ preventScroll: true }); return true;
      }
      const prefix = start > 0 && !/\s/.test(text[start - 1]) ? ' ' : '';
      let result = replaceMentionText(text, mentions, start, end, prefix);
      start = result.caret;
      result = replaceMentionText(result.text, result.mentions, start, start, `@${character.name} `, character);
      pendingInsertionCaretRef.current = result.caret;
      setText(result.text); setMentions(result.mentions); publishDraftActivity(result.text, true);
      return true;
    },
  }), [disabled, effectiveDisabled, composerState?.canDraft, isSending, publishDraftActivity, text, mentions, mentionCharacters, canAttachImages, attachments, maxAttachments, addFeedback]);

  const [voicePreview, setVoicePreview] = useState<VoicePreview | null>(null);
  const [voiceStart, setVoiceStart] = useState(0);
  const clickBase = useRef('');
  const micRef = useRef<HTMLDivElement>(null);
  const lastLevelAt = useRef(0);
  const updateMicLevel = useCallback((level: number) => {
    const now = performance.now();
    if (now - lastLevelAt.current < 70 || prefersReducedMotion()) return;
    lastLevelAt.current = now;
    const scale = 1 + Math.min(0.17, level * 1.8);
    micRef.current?.style.setProperty('--voice-scale', scale.toFixed(2));
  }, []);
  const speechInput = useSpeechInput({
    profile: sttModel,
    disabled: disabled || isSending,
    onLevel: updateMicLevel,
    getBaseText: () => {
      clickBase.current = text.trim();
      setVoiceStart(clickBase.current.length);
      return text;
    },
    onTranscript: (nextText) => {
      if (nextText === clickBase.current) return;
      const result = reconcileMentionEdit(text, mentions, nextText);
      setText(result.text);
      setMentions(result.mentions);
      publishDraftActivity(result.text, inputFocused);
    },
    onError: (message) => onSendError?.(message),
  });

  const composerRef = useRef<HTMLDivElement>(null);
  const sendButtonRef = useRef<HTMLButtonElement>(null);
  const sendPressAnimation = useRef<Animation | null>(null);
  const jellyLaunchRef = useRef<JellyComposerLaunch | undefined>(undefined);
  useEffect(() => () => jellyLaunchRef.current?.cancel(), []);

  const handleSend = async (commandText?: string, fromHold = false) => {
    const { content, mentions: outgoingMentions } = trimMentionDraft(commandText ?? text, commandText === undefined || fromHold ? mentions : []);
    const outgoingAttachments = attachments;
    if (restoring) return onSendError?.('正在恢复未发送的消息，请稍候');
    if (effectiveDisabled || (!content && !draftVideo && !attachments.length) || isSending || effectivePending) return;
    if (pendingVideo || draftVideo) {
      if (!canAttachVideo) return onSendError?.('当前无法添加视频');
      if (attachments.length + Number(Boolean(draftVideo)) !== 1) return onSendError?.('视频请单独发送，可附带文字');
    }
    if (mode === 'speakAs' && queue.store.getState().items.length) return onSendError?.('请先返回本人身份完成视频发送');
    const queued = Boolean(pendingVideo || draftVideo || queue.store.getState().items.length || delivering);
    let origin: ComposerSendOrigin | undefined;
    const animation = getChatSendAnimation();
    const shortSend = isShortSendAnimation(animation);
    const composerFlight = animation === 'jelly' || shortSend;
    const reduce = prefersReducedMotion();
    const button = sendButtonRef.current;
    const composer = composerRef.current;
    const editor = textInputRef.current;
    jellyLaunchRef.current?.cancel();
    if (!queued && animation !== 'off' && (!reduce || composerFlight)) {
      if (commandText === undefined && mode !== 'speakAs' && composer && editor) {
        const plainText = !reduce && !outgoingAttachments.length && !outgoingMentions.length
          && (!composerFlight || !shouldUseRichMarkdown(content)) ? content : '';
        origin = captureComposerSendOrigin(composer, editor, plainText);
        if (origin) {
          origin.animation = animation;
          if (composerFlight && !reduce && button) {
            origin.jelly = prepareJellyComposer(composer, editor, button, origin);
            jellyLaunchRef.current = origin.jelly;
          }
        }
      }
      if (!reduce && !origin?.jelly && !(shortSend && origin?.wasAtTail === false) && typeof button?.animate === 'function') {
        sendPressAnimation.current?.cancel();
        sendPressAnimation.current = button.animate([
          { transform: 'scale(.96)' },
          { transform: 'scale(1)' },
        ], { duration: 130, easing: 'cubic-bezier(.2,.63,.28,1)' });
      } else if (reduce && animation === 'glow' && origin?.wasAtTail && typeof button?.animate === 'function') {
        sendPressAnimation.current?.cancel();
        sendPressAnimation.current = button.animate([{ opacity: .8 }, { opacity: 1 }], { duration: 160, easing: 'ease-out' });
      }
    }
    setReceipt(undefined);
    if (!queued) setIsSending(true);
    setText('');
    setMentions([]);
    setAttachments([]);
    draftRef.current = { text: '', mentions: [], attachments: [] };
    publishDraftActivity('', inputFocused);
    if (!fromHold) window.requestAnimationFrame(() => {
      textInputRef.current?.focus({ preventScroll: true });
    });
    if (queued) {
      const profile = draftVideo || pendingVideo
        ? getUsablePreferredAIProfile(useSettingsStore.getState().aiProfiles, 'videoUnderstanding') : null;
      queue.enqueue(buildAttachmentId(), content, outgoingAttachments, outgoingMentions, profile ?? undefined);
      return;
    }
    try {
      await submit(content, outgoingAttachments, outgoingMentions, origin);
    } catch (error) {
      origin?.jelly?.cancel();
      if (!draftRef.current.text) {
        draftRef.current = { ...draftRef.current, text: content, mentions: outgoingMentions };
        setText(content); setMentions(outgoingMentions);
      }
      setAttachments((current) => current.length ? current : outgoingAttachments);
      publishDraftActivity(draftRef.current.text || content, inputFocused);
      const message = error instanceof Error ? error.message : String(error);
      onSendError?.(message || '发送失败，请稍后重试');
    } finally {
      setIsSending(false);
      if (!fromHold) window.requestAnimationFrame(() => {
        textInputRef.current?.focus({ preventScroll: true });
      });
    }
  };

  const selectSlash = (command: ChatSlashCommand) => {
    if (command.runOnSelect && !attachments.length && !effectiveDisabled && !isSending && !effectivePending) {
      void handleSend(`/${command.name}`);
      return;
    }
    const value = `/${command.name} `;
    pendingInsertionCaretRef.current = value.length;
    setText(value);
    setMentions([]);
    setDismissedSlash('');
    publishDraftActivity(value, true);
    textInputRef.current?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (slashMatches.length && ['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(e.key) && !e.shiftKey) {
      e.preventDefault();
      if (e.key === 'Escape') setDismissedSlash(text);
      else if (e.key === 'Enter' || e.key === 'Tab') selectSlash(slashMatches[selectedSlash]!);
      else setSlashIndex((selectedSlash + (e.key === 'ArrowDown' ? 1 : slashMatches.length - 1)) % slashMatches.length);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  };

  const addAttachments = useCallback(async (selected: File[], mode: 'images' | 'files' | 'drop') => {
    if (disabled || isSending || showStopReply || !selected.length) return;
    const remaining = maxAttachments - attachments.length;
    if (remaining <= 0) return onSendError?.('附件数量已达上限');
    const allowed = new Set(capabilities.supportedMimeTypes);
    const asImage = (file: File) => mode !== 'files' && file.type.startsWith('image/');
    const outputType = ['image/webp', 'image/jpeg', 'image/png'].find(type => allowed.has(type));
    const supported = selected.map(mediaFile).filter(file => asImage(file)
      ? canAttachImages && (!allowed.size || allowed.has(file.type) || (outputType && file.type !== 'image/svg+xml'))
      : mode !== 'images' && canAttachFiles);
    if (supported.length < selected.length) {
      onSendError?.(inputCapabilityWarning || t('common.unsupportedFileType', { defaultValue: '不支持的文件类型' }));
    } else if (supported.length > remaining) onSendError?.(`最多只能添加 ${maxAttachments} 个附件`);
    const now = Date.now();
    try {
      const next: MessageAttachment[] = [];
      for (const file of supported.slice(0, remaining)) {
        if (asImage(file)) {
          const existing = await existingMediaAttachment(file, buildAttachmentId());
          if (existing) { next.push(existing); continue; }
          const convert = outputType && allowed.size && !allowed.has(file.type) ? outputType : undefined;
          const url = convert ? await prepareAvatarUploadDataUrl(file,
            { maxSize: 2048, quality: .9, outputType: convert }) : await readDataUrl(file);
          next.push({ id: buildAttachmentId(), kind: 'image', status: 'ready', altText: file.name || `image-${next.length + 1}`,
            url, mimeType: convert || file.type, sizeBytes: convert ? estimateDataUrlBytes(url) : file.size, createdAt: now, updatedAt: now });
        } else {
          const [upload] = await readUploadedChatFiles([file]);
          if (!upload) {
            onSendError?.('文件超过大小限制，未添加到附件');
            continue;
          }
          next.push({ id: upload.id, checksum: upload.checksum, kind: 'file', status: 'ready', altText: upload.name,
            fileName: upload.name, textContent: upload.textContent, url: upload.url, mimeType: upload.mimeType,
            sizeBytes: upload.sizeBytes, createdAt: now, updatedAt: now });
        }
      }
      if (next.length) setAttachments(current => [...current, ...next].slice(0, maxAttachments));
    } catch (error) {
      onSendError?.(error instanceof Error ? error.message : '读取附件失败');
    }
  }, [attachments.length, canAttachFiles, canAttachImages, capabilities.supportedMimeTypes, disabled, inputCapabilityWarning,
    isSending, maxAttachments, onSendError, showStopReply, t]);

  const addChatMedia = useCallback(async (selectedFiles: File[], mode: 'images' | 'drop' = 'images') => {
    const video = selectedFiles.map(mediaFile).find(file => file.type.startsWith('video/'));
    if (!video) return addAttachments(selectedFiles, mode);
    if (!canAttachVideo || disabled || isSending || showStopReply) return onSendError?.('当前无法添加视频');
    if (selectedFiles.length > 1 || attachments.length) return onSendError?.('一次只能发送一个视频，可附带文字');
    if (queue.store.getState().draft) return onSendError?.('一次只能发送一个视频，可附带文字');
    try {
      const existing = await existingMediaAttachment(video, buildAttachmentId());
      if (existing) setAttachments([existing]);
      else queue.select(video, buildAttachmentId());
    } catch (error) {
      onSendError?.(error instanceof Error ? error.message : '读取视频失败');
    }
  }, [addAttachments, attachments.length, canAttachVideo, disabled, isSending, onSendError, queue, showStopReply]);

  const handlePickImages = (event: ChangeEvent<HTMLInputElement>) => {
    const selectedFiles = Array.from(event.target.files || []);
    event.target.value = '';
    void addChatMedia(selectedFiles);
  };

  const isFileDragActive = useChatFileDrop(composerRef,
    !imageDisabled && !showStopReply && (canAttachFiles || canAttachImages || canAttachVideo),
    files => addChatMedia(files, 'drop'), onSendError);

  useEffect(() => () => {
    cleanupPanelHandleListeners();
    if (panelGestureTimerRef.current !== null) {
      window.clearTimeout(panelGestureTimerRef.current);
    }
    if (panelGestureRafRef.current !== null) {
      window.cancelAnimationFrame(panelGestureRafRef.current);
    }
    clearPanelGestureCss();
  }, [cleanupPanelHandleListeners]);

  const schedulePanelGestureCss = useCallback((offset: number) => {
    pendingPanelOffsetRef.current = offset;
    if (panelGestureRafRef.current !== null) return;
    panelGestureRafRef.current = window.requestAnimationFrame(() => {
      panelGestureRafRef.current = null;
      const nextOffset = pendingPanelOffsetRef.current;
      if (nextOffset !== null) setPanelGestureCss(nextOffset);
    });
  }, []);

  const placeholder = disabled ? (disabledReason || placeholderOverride || '当前会话不可继续') : placeholderOverride || (
    mode === 'speakAs'
      ? t('controls.speakAsPlaceholder', { name: characterName })
      : mode === 'memberSpeak'
        ? t('controls.memberSpeakPlaceholder')
        : isStoryRoom ? t('controls.topicGuidePlaceholder') : ''
  );

  const inputHasTextSelection = useCallback(() => {
    const input = textInputRef.current;
    if (!input) return false;
    return input.selectionStart !== null && input.selectionEnd !== null && input.selectionStart !== input.selectionEnd;
  }, []);

  const updatePanelHandleDrag = useCallback((clientY: number) => {
    const state = panelHandleDragRef.current;
    if (!state) return;
    if (inputHasTextSelection()) {
      panelHandleDragRef.current = null;
      setRightPanelGestureDragging(false);
      setRightPanelGestureOffset(null);
      clearPanelGestureCss();
      return;
    }
    const stepDeltaY = state.latestY - clientY;
    if (Math.abs(stepDeltaY) > 2) {
      state.lastDirection = stepDeltaY > 0 ? 'up' : 'down';
    }
    state.latestY = clientY;
    const deltaY = state.startY - clientY;
    if (deltaY > 6) {
      if (!state.moved) {
        setRightPanelGestureDragging(true);
        setRightPanelGestureOffset(getMobilePanelTravelDistance());
      }
      state.moved = true;
      schedulePanelGestureCss(Math.max(0, getMobilePanelTravelDistance() - deltaY));
    }
  }, [inputHasTextSelection, schedulePanelGestureCss, setRightPanelGestureDragging, setRightPanelGestureOffset]);

  const finishPanelHandleDrag = useCallback(() => {
    const state = panelHandleDragRef.current;
    panelHandleDragRef.current = null;
    if (!state) return;
    cleanupPanelHandleListeners();
    const travelDistance = getMobilePanelTravelDistance();
    const shouldOpen = state.moved && state.lastDirection === 'up';
    if (state.moved) {
      panelHandleClickSuppressedRef.current = true;
      window.setTimeout(() => {
        panelHandleClickSuppressedRef.current = false;
      }, PANEL_GESTURE_SETTLE_MS);
    }
    if (shouldOpen) {
      setRightPanelGestureDragging(false);
      setRightPanelGestureOffset(0);
      schedulePanelGestureCss(0);
      onOpenPanel?.();
      panelGestureTimerRef.current = window.setTimeout(() => {
        setRightPanelGestureOffset(null);
        clearPanelGestureCss();
        panelGestureTimerRef.current = null;
      }, PANEL_GESTURE_SETTLE_MS);
      return;
    }
    if (state.moved) {
      setRightPanelGestureDragging(false);
      setRightPanelGestureOffset(travelDistance);
      schedulePanelGestureCss(travelDistance);
      panelGestureTimerRef.current = window.setTimeout(() => {
        setRightPanelGestureOffset(null);
        clearPanelGestureCss();
        panelGestureTimerRef.current = null;
      }, PANEL_GESTURE_SETTLE_MS);
    }
  }, [cleanupPanelHandleListeners, onOpenPanel, schedulePanelGestureCss, setRightPanelGestureDragging, setRightPanelGestureOffset]);

  const startPanelHandleDrag = useCallback((clientY: number, input: 'pointer' | 'touch') => {
    if (!onOpenPanel || inputHasTextSelection()) {
      panelHandleDragRef.current = null;
      return;
    }
    if (panelGestureTimerRef.current !== null) {
      window.clearTimeout(panelGestureTimerRef.current);
      panelGestureTimerRef.current = null;
    }
    if (panelGestureRafRef.current !== null) {
      window.cancelAnimationFrame(panelGestureRafRef.current);
      panelGestureRafRef.current = null;
    }
    cleanupPanelHandleListeners();
    pendingPanelOffsetRef.current = null;
    panelHandleDragRef.current = { startY: clientY, latestY: clientY, moved: false, lastDirection: null };

    if (input === 'pointer') {
      const handleMove = (moveEvent: PointerEvent) => {
        moveEvent.preventDefault();
        updatePanelHandleDrag(moveEvent.clientY);
      };
      const handleEnd = (endEvent: PointerEvent) => {
        endEvent.preventDefault();
        cleanupPanelHandleListeners();
        finishPanelHandleDrag();
      };
      window.addEventListener('pointermove', handleMove, { passive: false });
      window.addEventListener('pointerup', handleEnd, { passive: false });
      window.addEventListener('pointercancel', handleEnd, { passive: false });
      panelHandleCleanupRef.current = () => {
        window.removeEventListener('pointermove', handleMove);
        window.removeEventListener('pointerup', handleEnd);
        window.removeEventListener('pointercancel', handleEnd);
      };
      return;
    }

    const handleTouchMove = (moveEvent: TouchEvent) => {
      const touch = moveEvent.touches[0];
      if (!touch) return;
      moveEvent.preventDefault();
      updatePanelHandleDrag(touch.clientY);
    };
    const handleTouchEnd = (endEvent: TouchEvent) => {
      endEvent.preventDefault();
      cleanupPanelHandleListeners();
      finishPanelHandleDrag();
    };
    window.addEventListener('touchmove', handleTouchMove, { passive: false });
    window.addEventListener('touchend', handleTouchEnd, { passive: false });
    window.addEventListener('touchcancel', handleTouchEnd, { passive: false });
    panelHandleCleanupRef.current = () => {
      window.removeEventListener('touchmove', handleTouchMove);
      window.removeEventListener('touchend', handleTouchEnd);
      window.removeEventListener('touchcancel', handleTouchEnd);
    };
  }, [cleanupPanelHandleListeners, finishPanelHandleDrag, inputHasTextSelection, onOpenPanel, updatePanelHandleDrag]);

  useEffect(() => {
    if (speechInput.isRecording) navigator.vibrate?.(10);
  }, [speechInput.isRecording]);
  const micActive = speechInput.isRecording || !!voicePreview;
  useEffect(() => {
    if (!micActive) micRef.current?.style.removeProperty('--voice-scale');
  }, [micActive]);
  const appendVoice = (speech: string) => text && speech && !/\s$/.test(text) ? text + ' ' + speech : text + speech;
  const holdGesture = (source: 'button' | 'editor') => {
    if (disabled || effectiveDisabled || effectivePending || isSending || restoring
      || speechInput.isStarting || speechInput.isRecording || speechInput.isTranscribing) return null;
    return <HoldToTalk
      key={JSON.stringify([chatId, draftKey, mode, sttModel?.id])}
      source={source}
      onPreview={setVoicePreview}
      onLevel={updateMicLevel}
      profile={sttModel}
      onTap={source === 'button' ? speechInput.startRecording : () => textInputRef.current?.focus({ preventScroll: true })}
      onError={onSendError}
      onResult={(result, send) => {
        const nextText = appendVoice(result);
        if (send) {
          void handleSend(nextText, true);
          return;
        }
        setVoiceStart(text.length);
        setText(nextText);
        textInputRef.current?.focus({ preventScroll: true });
        publishDraftActivity(nextText, true);
      }}
    />;
  };

  return (
    <Box
      sx={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        px: { xs: 1.5, sm: 2.5, md: 3 },
        pt: 1,
        pb: onOpenPanel ? 'calc(env(safe-area-inset-bottom, 0px) + 7px)' : 'calc(env(safe-area-inset-bottom, 0px) + 14px)',
        bgcolor: 'transparent',
        flexShrink: 0,
        opacity: 1,
        pointerEvents: 'auto',
        position: 'relative',
        overflow: 'visible',
        isolation: 'isolate',
        '& > *': {
          position: 'relative',
          zIndex: 1,
        },
      }}
    >
      {slashMatches.length > 0 && (
        <Paper role="listbox" aria-label="聊天命令和技能" elevation={0} sx={{
          ...composerGlass, ...toolPanelEnterSx, backgroundImage: 'none',
          position: 'absolute', bottom: 'calc(100% - 4px)', left: '50%', transform: 'translateX(-50%)',
          width: 'min(440px, calc(100% - 24px))', maxHeight: 220, overflowY: 'auto', '&&': { zIndex: 4 }, py: 0.5,
        }}>
          {slashMatches.map((command, index) => (
            <ButtonBase key={command.name} role="option" tabIndex={-1} aria-selected={index === selectedSlash}
              ref={(element) => { if (element && index === selectedSlash) element.scrollIntoView({ block: 'nearest' }); }}
              onMouseDown={(event) => event.preventDefault()} onClick={() => selectSlash(command)}
              sx={{
                display: 'grid', gridTemplateColumns: 'minmax(0, max-content) minmax(0, 1fr)',
                width: '100%', minHeight: 36, px: 2, py: 0.75, gap: 1.5, textAlign: 'left',
                '&:hover': { bgcolor: 'action.hover' },
                '&[aria-selected="true"]': { bgcolor: 'action.selected' },
              }}>
              <Typography variant="body2" noWrap>/{command.name}</Typography>
              <Typography variant="caption" color="text.secondary" noWrap>{command.description}</Typography>
            </ButtonBase>
          ))}
        </Paper>
      )}
      <Box
        ref={composerRef}
        data-chat-composer-surface
        data-voice-session={voicePreview ? true : undefined}
        onClickCapture={event => {
          if (voicePreview?.finishing) {
            event.preventDefault();
            event.stopPropagation();
          }
        }}
        onPaste={event => {
          if (event.defaultPrevented || disabled || isSending || showStopReply) return;
          try {
            const files = clipboardImages(event.clipboardData, maxAttachments);
            if (!files.length) return;
            event.preventDefault();
            void addAttachments(files, 'images');
          } catch {
            onSendError?.('无法读取剪贴板图片，请尝试上传图片文件');
          }
        }}
        sx={{
          width: '100%',
          maxWidth: 760,
          mx: 'auto',
          p: attachments.length || inputCapabilityWarning ? { xs: 0.85, sm: 1 } : { xs: 0.65, sm: 0.75 },
          ...composerGlass,
          bgcolor: (theme) => {
            if (isSending) return theme.palette.mode === 'light' ? 'rgba(255,255,255,0.70)' : 'rgba(20,22,30,0.54)';
            return composerGlass.bgcolor(theme);
          },
          outline: isFileDragActive ? '1px solid' : '1px solid transparent',
          outlineColor: isFileDragActive ? 'primary.main' : 'transparent',
          outlineOffset: 3,
          transition: 'outline-color 160ms ease, background-color 160ms ease',
        }}
      >
        <VoiceArcs action={voicePreview?.action ?? null} />
        {receipt && (receipt.attachmentId ? attachments.some(file => file.id === receipt.attachmentId) : receipt.after === text) && (
          <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', columnGap: 0.5 }}>
            <Typography role="status" variant="caption" sx={{ mr: 'auto' }}>
              已加入草稿
            </Typography>
            <Button size="small" disabled={disabled || isSending} onClick={() => {
              if (receipt.attachmentId) setAttachments(files => files.filter(file => file.id !== receipt.attachmentId));
              else {
                setText(receipt.before);
                pendingInsertionCaretRef.current = receipt.before.length;
                publishDraftActivity(receipt.before, true);
              }
              setReceipt(undefined);
            }}>撤销</Button>
          </Box>
        )}
        {topContent ? (
        <Box>
          {topContent}
        </Box>
        ) : null}
        {storageError && <Typography role="alert" variant="caption" color="error">{storageError}</Typography>}
        {draftVideo && <Box sx={{ width: 220, maxWidth: '65vw', mb: 0.75 }}>
          <VideoQueueItem item={draftVideo} queue={queue} draft />
        </Box>}
        {attachments.length ? (
        <Box
          sx={{
            display: 'flex',
            gap: 0.75,
            flexWrap: 'nowrap',
            overflowX: 'auto',
            overflowY: 'hidden',
            mb: 0.75,
            pb: 0.25,
            scrollbarWidth: 'thin',
            overscrollBehaviorX: 'contain',
            '&::-webkit-scrollbar': { height: 6 },
            '&::-webkit-scrollbar-thumb': {
              borderRadius: 999,
              bgcolor: (theme) => theme.palette.mode === 'light' ? 'rgba(15,23,42,0.18)' : 'rgba(226,232,240,0.20)',
            },
          }}
        >
          {attachments.map((attachment) => {
            if (attachment.kind === 'video') return (
              <Box key={attachment.id} sx={{ display: 'flex', alignItems: 'center', gap: 1, maxWidth: '100%' }}>
                {attachment.resourceKey ? <LibraryMedia attachment={attachment} /> : <Box component="video" controls playsInline preload="metadata" src={attachment.url}
                  aria-label="视频预览" sx={{ width: 220, maxWidth: '65vw', height: 124, bgcolor: 'black', borderRadius: 1.5 }}
                  onLoadedMetadata={event => {
                    const duration = event.currentTarget.duration;
                    if (Number.isFinite(duration)) setAttachments(items => items.map(item =>
                      item.id === attachment.id ? { ...item, durationMs: Math.round(duration * 1000) } : item));
                  }}
                  onError={() => onSendError?.('当前设备无法预览此视频，请检查视频格式')} />}
                <Typography variant="caption">{attachment.durationMs ? Math.ceil(attachment.durationMs / 1000) + 's' : '视频'}</Typography>
                <IconButton size="small" aria-label="移除视频" disabled={isSending}
                  onClick={() => setAttachments(items => items.filter(item => item.id !== attachment.id))}><CloseIcon /></IconButton>
              </Box>
            );
            const hoverInfo = buildImageAttachmentHoverInfo(attachment);
            return (
              <Tooltip
                key={attachment.id}
                title={hoverInfo ? <Box sx={{ whiteSpace: 'pre-wrap', maxWidth: 360 }}>{hoverInfo}</Box> : ''}
                arrow
                enterDelay={450}
                disableHoverListener={!hoverInfo}
              >
                <Chip
                  size="small"
                  label={attachment.altText || 'Image'}
                  onDelete={() => setAttachments((current) => current.filter((item) => item.id !== attachment.id))}
                  avatar={attachment.resourceKey && attachment.kind === 'image' ? <Box><LibraryMedia attachment={attachment} compact /></Box> : attachment.url ? <Box component="img" src={attachment.url} alt="" sx={{ width: 24, height: 24, objectFit: 'cover' }} /> : undefined}
                  variant="outlined"
                  sx={{
                    flexShrink: 0,
                    maxWidth: { xs: 150, sm: 190 },
                    '& .MuiChip-label': {
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    },
                  }}
                />
              </Tooltip>
            );
          })}
        </Box>
        ) : null}
        {attachments.length > 0 && inputCapabilityWarning ? (
        <Alert severity="warning" sx={{ mb: 1, py: 0 }}>
          {inputCapabilityWarning}
        </Alert>
        ) : null}
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          gap: 0.75,
          width: '100%',
          touchAction: 'pan-y',
          position: 'relative',
          borderRadius: 2.5,
          bgcolor: isFileDragActive ? 'action.hover' : 'transparent',
        }}
      >
        {mode === 'speakAs' && characterName && !hideSpeakAsChip ? (
          <Chip
            label={characterName}
            onDelete={onClose || undefined}
            deleteIcon={onClose ? <CloseIcon fontSize="small" /> : undefined}
            size="small"
            color="primary"
            variant="outlined"
            sx={{ flexShrink: 0 }}
          />
        ) : null}
        {canAttachImages || canAttachVideo ? (
          <>
            <input
              ref={fileInputRef}
              type="file"
              accept={[...(canAttachImages ? ['image/*', ...imageAccept] : []), ...(canAttachVideo ? videoAccept : [])].join(',')}
              multiple={capabilities.multiImageInput}
              hidden
              onChange={handlePickImages}
            />
            {libraryOpen && <Suspense fallback={<CircularProgress size={22} />}>
              <ResourcePicker key={draftKey || chatId} close={() => setLibraryOpen(false)}
                limits={{ images: canAttachImages, video: canAttachVideo, files: canAttachFiles,
                  remaining: maxAttachments - attachments.length, empty: !attachments.length }}
                attach={items => {
                  if (imageDisabled || items.length + attachments.length > maxAttachments) return;
                  setAttachments(current => [...current, ...items.map(item => libraryAttachment(item, buildAttachmentId()))]);
                  setLibraryOpen(false);
                }} />
            </Suspense>}
            <Menu {...toolMenuProps} anchorEl={imageMenu} open={!!imageMenu} onClose={() => setImageMenu(null)}>
              <MenuItem onClick={() => { setImageMenu(null); fileInputRef.current?.click(); }}>{mediaLabel}</MenuItem>
              <MenuItem onClick={() => { setImageMenu(null); setLibraryOpen(true); }}>资源库</MenuItem>
              {boardEnabled && <MenuItem onClick={() => { setImageMenu(null); setBoardOpen(true); }}>白板与标注</MenuItem>}
            </Menu>
            {boardEnabled && boardOpen && <BoardDialog key={draftKey || chatId} scope={draftKey || chatId || mode} close={() => setBoardOpen(false)} />}
            <Tooltip disableTouchListener title={mediaLabel + '（长按打开菜单）'}>
              <span>
                <IconButton
                  aria-label={mediaLabel}
                  aria-haspopup="menu"
                  aria-expanded={!!imageMenu}
                  onPointerDown={event => {
                    if (!event.isPrimary || event.button !== 0) return;
                    cancelImagePress();
                    suppressImageClick.current = false;
                    const button = event.currentTarget;
                    const timer = window.setTimeout(() => {
                      imagePress.current = null;
                      suppressImageClick.current = true;
                      setImageMenu(button);
                    }, 520);
                    imagePress.current = { timer, x: event.clientX, y: event.clientY };
                  }}
                  onPointerMove={event => {
                    const press = imagePress.current;
                    if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) {
                      suppressImageClick.current = true;
                      cancelImagePress();
                    }
                  }}
                  onTouchEnd={event => {
                    // A synthetic click after a long press would hit the new menu backdrop.
                    if (suppressImageClick.current) event.preventDefault();
                  }}
                  onPointerUp={cancelImagePress}
                  onPointerLeave={cancelImagePress}
                  onPointerCancel={cancelImagePress}
                  onContextMenu={event => {
                    event.preventDefault();
                    cancelImagePress();
                    suppressImageClick.current = true;
                    setImageMenu(event.currentTarget);
                  }}
                  onKeyDown={event => {
                    if (event.key === 'ArrowDown') {
                      event.preventDefault();
                      setImageMenu(event.currentTarget);
                    }
                  }}
                  onClick={event => {
                    if (!suppressImageClick.current || event.detail === 0) fileInputRef.current?.click();
                  }}
                  disabled={imageDisabled}
                  sx={{ flexShrink: 0, width: 42, height: 42, WebkitTouchCallout: 'none' }}
                >
                  <ImageIcon sx={{ fontSize: 20 }} />
                </IconButton>
              </span>
            </Tooltip>
          </>
        ) : null}
        {flow && replies && <FlowEditor source={flow} close={() => setFlow(undefined)}
          apply={code => addFeedback(flowFeedback(code))} />}
        {(canAttachFiles || officeEnabled) && <>
          {canAttachFiles && <input ref={uploadRef} id="pneumata-chat-file-upload" type="file" multiple hidden onChange={(event) => {
            const files = Array.from(event.target.files || []);
            event.target.value = '';
            void addAttachments(files, 'files');
          }} />}
          {officeEnabled && canAttachFiles && <Menu {...toolMenuProps} anchorEl={fileMenu} open={!!fileMenu} onClose={() => setFileMenu(null)}>
            <MenuItem disabled={attachments.length >= maxAttachments} onClick={() => { setFileMenu(null); uploadRef.current?.click(); }}>添加附件</MenuItem>
            <MenuItem onClick={() => { setFileMenu(null); setOfficeOpen(true); }}>办公文件</MenuItem>
          </Menu>}
          {officeEnabled && officeOpen && <OfficeDialog key={draftKey} draft={text} close={() => setOfficeOpen(false)} />}
          <Tooltip title={fileActionLabel}>
            <span><IconButton aria-label={fileActionLabel} aria-expanded={officeEnabled && canAttachFiles ? !!fileMenu : undefined} onClick={event => {
              if (!officeEnabled) uploadRef.current?.click();
              else if (canAttachFiles) setFileMenu(event.currentTarget);
              else setOfficeOpen(true);
            }} disabled={disabled || isSending || (!officeEnabled && attachments.length >= maxAttachments)}
              sx={{ flexShrink: 0, width: 42, height: 42 }}><AttachFileIcon sx={{ fontSize: 20 }} /></IconButton></span>
          </Tooltip>
        </>}
        <Box ref={micRef} sx={{ display: 'flex', flexShrink: 0, ml: canAttachImages ? -0.75 : 0,
          '@media (prefers-reduced-motion: no-preference)': {
            '& .MuiIconButton-root > svg': {
              transform: micActive ? 'scale(var(--voice-scale, 1))' : 'scale(1)',
              transition: 'transform 100ms ease-out',
            },
          },
        }}>
          <VoiceInputButton
            gesture={holdGesture('button')}
            preparing={speechInput.isStarting || !!voicePreview}
            isRecording={speechInput.isRecording}
            isTranscribing={speechInput.isTranscribing || !!voicePreview?.finishing}
            disabled={disabled || isSending || !!voicePreview}
            onStart={speechInput.startRecording}
            onStop={speechInput.stopRecording}
          />
        </Box>
        <MentionTextInput
          emptyGesture={!text && holdGesture('editor')}
          characters={mentionCharacters}
          mentions={mentions}
          placeholder={voicePreview?.placeholder ?? placeholder}
          previewing={!!voicePreview}
          cancelling={voicePreview?.action === 'cancel'}
          voiceStart={voicePreview ? text.length : voiceStart}
          liveSpeech={!!voicePreview || speechInput.isRecording || speechInput.isTranscribing}
          finishing={voicePreview?.finishing}
          value={voicePreview ? appendVoice(voicePreview.text) : text}
          onChange={(value, nextMentions) => {
            setDismissedSlash('');
            setSlashIndex(0);
            setVoiceStart(0);
            setText(value);
            setMentions(nextMentions);
            publishDraftActivity(value, inputFocused);
          }}
          onKeyDown={handleKeyDown}
          onFocus={() => {
            setInputFocused(true);
            publishDraftActivity(text, true);
          }}
          onBlur={() => {
            setInputFocused(false);
            publishDraftActivity(text, false);
          }}
          inputRef={textInputRef}
          disabled={disabled || (effectiveDisabled && composerState?.canDraft !== true)}
        />
        <Tooltip title={showStopReply ? '停止当前处理' : effectivePending ? (composerState?.label || '处理中') : isSending ? (sendingLabel || '发送中') : ''} disableHoverListener={!showStopReply && !effectivePending && !isSending} arrow>
          <span>
            <IconButton
              ref={sendButtonRef}
              color="primary"
              aria-label={showStopReply ? '停止回答' : '发送'}
              onClick={() => {
                if (showStopReply) {
                  onStopReply?.();
                  return;
                }
                void handleSend();
              }}
              onMouseDown={(event) => event.preventDefault()}
              disabled={!!voicePreview || buttonDisabled}
              sx={{
                flexShrink: 0,
                width: 42,
                height: 42,
                position: 'relative',
                bgcolor: (hasDraftContent && !isSending) || showStopReply ? 'primary.main' : 'action.hover',
                color: (hasDraftContent && !isSending) || showStopReply ? 'primary.contrastText' : 'text.disabled',
                boxShadow: (hasDraftContent && !isSending) || showStopReply ? '0 10px 24px rgba(15,23,42,0.18)' : 'none',
                '&:hover': {
                  bgcolor: (hasDraftContent && !isSending) || showStopReply ? 'primary.dark' : 'action.hover',
                },
              }}
            >
              {showStopReply ? (
                <>
                  <CircularProgress
                    size={34}
                    thickness={3.4}
                    sx={{ position: 'absolute', color: 'currentColor', opacity: 0.82 }}
                  />
                  <StopRoundedIcon fontSize="small" />
                </>
              ) : isSending || effectivePending ? <CircularProgress size={22} /> : <SendIcon data-send-icon />}
            </IconButton>
          </span>
        </Tooltip>
        </Box>
        {onOpenPanel ? (
        <Box
          role="button"
          aria-label="打开会话面板"
          title="点击或向上拖拽打开会话面板"
          draggable={false}
          onClick={() => {
            if (panelHandleClickSuppressedRef.current) {
              panelHandleClickSuppressedRef.current = false;
              return;
            }
            onOpenPanel();
          }}
          onTouchStart={(event) => {
            const touch = event.touches[0];
            event.preventDefault();
            event.stopPropagation();
            if (touch) startPanelHandleDrag(touch.clientY, 'touch');
          }}
          onPointerDown={(event) => {
            if (event.pointerType === 'touch') return;
            event.preventDefault();
            event.stopPropagation();
            startPanelHandleDrag(event.clientY, 'pointer');
          }}
          sx={{
            width: '100%',
            height: 18,
            display: 'grid',
            placeItems: 'center',
            mt: 0.2,
            cursor: 'grab',
            touchAction: 'none',
            userSelect: 'none',
            WebkitUserSelect: 'none',
            '&:active': {
              cursor: 'grabbing',
            },
          }}
        >
          <Box
            sx={{
              width: 42,
              height: 4,
              borderRadius: 2,
              bgcolor: (theme) => theme.palette.mode === 'light' ? 'rgba(15,23,42,0.22)' : 'rgba(226,232,240,0.28)',
              boxShadow: (theme) => theme.palette.mode === 'light' ? '0 1px 0 rgba(255,255,255,0.70)' : '0 1px 0 rgba(255,255,255,0.08)',
            }}
          />
        </Box>
        ) : null}
      </Box>
    </Box>
  );
}
