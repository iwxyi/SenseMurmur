import type { VideoOutbox } from '../../services/chatVideoOutbox';
import { Box, Button, Checkbox, Collapse, FormControlLabel, FormLabel, IconButton, MenuItem, Radio, RadioGroup, Stack, TextField, Typography } from '@mui/material';
import { XIcon as CloseIcon } from '../../icons';
import { useTranslation } from 'react-i18next';
import { composerGlass } from '../chat/composerGlass';
import { useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { motion, prefersReducedMotion, transition } from '../../styles/motion';
import ChatInput, { type ChatInputHandle, type ChatSlashCommand } from '../chat/ChatInput';
import type { ComposerSendOrigin } from '../chat/outgoingMessageMotion';
import type { SessionInputSurfaceDefinition } from '../../types/chat';
import type { SessionBoardComposerSubmission, SessionFormComposerSubmission, SessionTextComposerSubmission } from '../../types/sessionEngine';
import type { UserDraftActivity } from '../../services/userInputBuffer';
import type { MessageAttachment } from '../../types/message';
import type { AICharacter } from '../../types/character';
import { composerDraftKey } from '../../services/composerDrafts';
import type { AIModelInputCapabilities } from '../../types/settings';
import type { ComposerState } from '../../types/composerState';

interface SessionComposerHostProps {
  immediateFormKey?: string;
  onDismissSurface?: (surface: SessionInputSurfaceDefinition) => boolean;
  slashCommands?: ChatSlashCommand[];
  inputHandleRef?: Ref<ChatInputHandle>;
  mentionCharacters?: AICharacter[];
  chatId?: string;
  videoOutbox?: VideoOutbox;
  isStoryRoom?: boolean;
  draftActorId?: string;
  surfaces: SessionInputSurfaceDefinition[];
  onSubmitText: (submission: SessionTextComposerSubmission, surface: SessionInputSurfaceDefinition, origin?: ComposerSendOrigin, committed?: () => void) => void | Promise<void>;
  onSubmitForm?: (submission: SessionFormComposerSubmission, surface: SessionInputSurfaceDefinition) => void;
  onSubmitBoard?: (submission: SessionBoardComposerSubmission, surface: SessionInputSurfaceDefinition) => void;
  speakAsCharacterName?: string;
  onCloseSpeakAs?: () => void;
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

export default function SessionComposerHost({ videoOutbox, immediateFormKey, onDismissSurface, slashCommands, inputHandleRef, mentionCharacters, chatId, isStoryRoom, draftActorId, surfaces, onSubmitText, onSubmitForm, onSubmitBoard, speakAsCharacterName, onCloseSpeakAs, sendingLabel, hideSpeakAsChip, onSendError, onOpenPanel, onDraftActivity, inputCapabilities, inputCapabilityWarning, autoFocus, topContent, injectedAttachments, onInjectedAttachmentsConsumed, isReplyPending, onStopReply, disabled = false, disabledReason, composerState }: SessionComposerHostProps) {
  const { t } = useTranslation();
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set());
  const primarySurface = surfaces.find((surface) => surface.type === 'text') || surfaces[0];
  const secondarySurfaces = surfaces.filter((surface) => surface.type !== 'text' && !dismissed.has(surface.key));
  const [fieldState, setFieldState] = useState<Record<string, Record<string, string>>>({});
  const [multiState, setMultiState] = useState<Record<string, Record<string, string[]>>>({});
  const boardSurface = secondarySurfaces.find((surface) => surface.type === 'board');
  const expanded = secondarySurfaces.length > 0;
  const lastOpenForm = useRef({ surfaces: secondarySurfaces, immediateFormKey });
  useLayoutEffect(() => {
    if (expanded) lastOpenForm.current = { surfaces: secondarySurfaces, immediateFormKey };
  }, [expanded, secondarySurfaces, immediateFormKey]);
  const visibleSurfaces = expanded ? secondarySurfaces : lastOpenForm.current.surfaces;
  const visibleImmediateKey = expanded ? immediateFormKey : lastOpenForm.current.immediateFormKey;
  const setFieldValue = (surfaceKey: string, fieldKey: string, value: string) => {
    setFieldState((current) => ({
      ...current,
      [surfaceKey]: { ...current[surfaceKey], [fieldKey]: value },
    }));
  };
  const closePanel = (surface: SessionInputSurfaceDefinition) => (
      <IconButton size="small" aria-label={t('common.close')} sx={{ position: 'absolute', top: 4, insetInlineEnd: 6, zIndex: 1 }} onClick={() => {
        if (!onDismissSurface?.(surface)) setDismissed((current) => new Set(current).add(surface.key));
        setFieldState((current) => {
          const next = { ...current };
          delete next[surface.key];
          return next;
        });
        setMultiState((current) => {
          const next = { ...current };
          delete next[surface.key];
          return next;
        });
      }}>
        <CloseIcon fontSize="small" />
      </IconButton>
  );
  const panelHeader = (surface: SessionInputSurfaceDefinition) => (
    <Stack direction="row" sx={{ alignItems: 'center', minHeight: 28, pe: 4 }}>
      <Typography variant="subtitle2" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>{surface.label}</Typography>
    </Stack>
  );
  const panelSx = {
    ...composerGlass,
    width: 'min(100%, 688px)', mx: 'auto', boxSizing: 'border-box', flexShrink: 0,
    borderBottomLeftRadius: 0, borderBottomRightRadius: 0,
    position: 'relative', display: 'flex', flexDirection: 'column',
    maxHeight: 'clamp(112px, calc(var(--composer-viewport-height, 100dvh) * 0.45), 420px)',
    px: 1.25, pt: 0.75, pb: 2,
    boxShadow: (theme: import('@mui/material/styles').Theme) => theme.palette.mode === 'light'
      ? '0 5px 16px rgba(15,23,42,0.09), inset 0 1px rgba(255,255,255,0.64)'
      : '0 5px 18px rgba(0,0,0,0.22), inset 0 1px rgba(255,255,255,0.08)',
  } as const;

  return (
    <Box sx={{ pt: 2.5 }}>
      <Collapse in={expanded} timeout={prefersReducedMotion() ? 0 : motion.durations.slow}
        easing={{ enter: motion.emphasized, exit: motion.softInOut }} unmountOnExit>
        <Stack inert={!expanded} spacing={1} sx={{
          maxHeight: '45dvh', overflowY: 'auto', px: { xs: 2.5, sm: 4, md: 5 }, pt: 1, pb: 0.5,
          transform: expanded ? 'translateY(0)' : 'translateY(14px)',
          opacity: expanded ? 1 : 0,
          transition: transition(['transform', 'opacity'], motion.durations.slow, motion.emphasized),
          '@starting-style': { transform: 'translateY(14px)', opacity: 0 },
          '@media (prefers-reduced-motion: reduce)': { transition: 'none' },
        }}>
          {visibleSurfaces.map((surface) => surface.type === 'board' ? (
            <Box key={surface.key} sx={panelSx}>
              {closePanel(surface)}
              {surface.label ? panelHeader(surface) : null}
              <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, minHeight: 0, overflowY: 'auto', p: 0.5,
                pe: surface.label ? 0.5 : 4,
                '& > .MuiTextField-root': { flex: '1 1 105px' } }}>
                <TextField
                  size="small"
                  label="位置"
                  placeholder="如 A1"
                  value={fieldState[surface.key]?.position || ''}
                  disabled={disabled}
                  onChange={(e) => setFieldState((current) => ({
                    ...current,
                    [surface.key]: { ...(current[surface.key] || {}), position: e.target.value },
                  }))}
                />
                <TextField
                  size="small"
                  label="棋子"
                  placeholder="如 black-1"
                  value={fieldState[surface.key]?.pieceId || ''}
                  disabled={disabled}
                  onChange={(e) => setFieldState((current) => ({
                    ...current,
                    [surface.key]: { ...(current[surface.key] || {}), pieceId: e.target.value },
                  }))}
                />
                <TextField
                  size="small"
                  label="走法"
                  placeholder="如 place / move"
                  value={fieldState[surface.key]?.move || ''}
                  disabled={disabled}
                  onChange={(e) => setFieldState((current) => ({
                    ...current,
                    [surface.key]: { ...(current[surface.key] || {}), move: e.target.value },
                  }))}
                />
                <Button
                  variant="outlined"
                  sx={{ flexShrink: 0 }}
                  onClick={() => onSubmitBoard?.({
                    actorId: surface.actorId,
                    position: fieldState[surface.key]?.position,
                    pieceId: fieldState[surface.key]?.pieceId,
                    move: fieldState[surface.key]?.move,
                  }, surface)}
                  disabled={disabled || !onSubmitBoard}
                >
                  提交棋盘动作
                </Button>
              </Box>
            </Box>
          ) : (
            <Box key={surface.key} sx={panelSx}>
              {closePanel(surface)}
              {surface.label && (surface.key !== visibleImmediateKey || surface.description) ? panelHeader(surface) : null}
              <Box sx={{
                display: 'flex', flexWrap: 'wrap', alignItems: 'center',
                columnGap: surface.key === visibleImmediateKey ? 2 : 1.25, rowGap: 1,
                minHeight: 0, overflowY: 'auto', p: 0.5,
                pe: surface.label && (surface.key !== visibleImmediateKey || surface.description) ? 0.5 : 4,
              }}>
                {surface.description ? <Typography variant="body2" color="text.secondary" sx={{ flexBasis: '100%', mb: 0.5, overflowWrap: 'anywhere' }}>{surface.description}</Typography> : null}
                {surface.key === visibleImmediateKey && surface.label && !surface.description ? <Typography variant="subtitle2" sx={{ overflowWrap: 'anywhere' }}>{surface.label}</Typography> : null}
                {(surface.fields || []).map((field) => surface.key === visibleImmediateKey && field.type === 'single_select' ? (
                  <Box component="ul" key={field.key} aria-label={field.label} sx={{ listStyle: 'none', p: 0, m: 0, maxWidth: '100%', display: 'flex', flexWrap: 'wrap', gap: 1.25 }}>
                    {field.options?.map((option) => (
                      <Box component="li" key={option.value} sx={{ minWidth: 0, maxWidth: '100%' }}>
                        <Button size="small" variant="text" type="button" color="inherit" disabled={disabled || !onSubmitForm}
                          onClick={() => onSubmitForm?.({ actorId: surface.actorId, fields: { [field.key]: option.value } }, surface)}
                          sx={{
                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                            minWidth: 0, maxWidth: '100%', minHeight: { xs: 44, sm: 32 },
                            px: 1.5, py: 0.5, borderRadius: 2, bgcolor: 'action.hover',
                            textAlign: 'center', lineHeight: 1.35, letterSpacing: 0,
                            textTransform: 'none', overflowWrap: 'anywhere',
                            '&:hover': { bgcolor: 'action.selected' },
                            '&.Mui-focusVisible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: -2 },
                          }}>
                          {option.label}
                        </Button>
                      </Box>
                    ))}
                  </Box>
                ) : field.type === 'multi_select' ? (
                  <Box role="group" aria-label={field.label} key={field.key}
                    sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1.25, rowGap: 0.25, minWidth: 0, flexBasis: (surface.fields?.length ?? 0) > 1 ? '100%' : 'auto' }}>
                    <FormLabel required={field.required}>{field.label}</FormLabel>
                    <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', columnGap: 1, rowGap: 0.25 }}>
                      {field.options?.map((option) => (
                        <FormControlLabel key={option.value} disabled={disabled} label={option.label}
                          sx={{ ml: 0, mr: 0, maxWidth: '100%', overflowWrap: 'anywhere' }}
                          control={<Checkbox size="small" checked={multiState[surface.key]?.[field.key]?.includes(option.value) ?? false}
                            onChange={(_, checked) => setMultiState((current) => {
                              const values = current[surface.key]?.[field.key] ?? [];
                              return { ...current, [surface.key]: { ...current[surface.key],
                                [field.key]: checked ? [...values, option.value] : values.filter((value) => value !== option.value) } };
                            })} />}
                        />
                      ))}
                    </Stack>
                  </Box>
                ) : field.type === 'single_select' && field.options?.length && field.options.length <= 4 ? (
                  <Box key={field.key} sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1.25, rowGap: 0.25, minWidth: 0, flexBasis: (surface.fields?.length ?? 0) > 1 ? '100%' : 'auto' }}>
                    <FormLabel required={field.required}>{field.label}</FormLabel>
                    <RadioGroup row aria-label={field.label} sx={{ columnGap: 1, rowGap: 0.25 }} value={fieldState[surface.key]?.[field.key] || ''} onChange={(_, value) => setFieldValue(surface.key, field.key, value)}>
                      {field.options.map((option) => (
                        <FormControlLabel key={option.value} value={option.value} disabled={disabled}
                          control={<Radio size="small" />} label={option.label} sx={{ overflowWrap: 'anywhere', ml: 0, mr: 0, maxWidth: '100%' }} />
                      ))}
                    </RadioGroup>
                  </Box>
                ) : (
                  <TextField
                    key={`${surface.key}-${field.key}`}
                    sx={{ minWidth: 0, flex: field.type === 'textarea' ? '1 1 100%' : field.type === 'number' ? '0 1 92px' : '1 1 150px' }}
                    size="small"
                    select={field.type === 'single_select'}
                    type={field.type === 'number' ? 'number' : 'text'}
                    multiline={field.type === 'textarea'}
                    minRows={field.type === 'textarea' ? 3 : undefined}
                    label={field.label}
                    required={field.required}
                    placeholder={field.placeholder}
                    value={fieldState[surface.key]?.[field.key] || ''}
                    disabled={disabled}
                    onChange={(event) => setFieldValue(surface.key, field.key, event.target.value)}
                  >
                    {field.type === 'single_select'
                      ? (field.options || []).map((option) => (
                        <MenuItem key={option.value} value={option.value}>{option.label}</MenuItem>
                      ))
                      : null}
                  </TextField>
                ))}
                {surface.fields && surface.fields.length > 1 ? null : surface.key !== visibleImmediateKey ? <Button
                  size="small"
                  variant="outlined"
                  sx={{ flexShrink: 0 }}
                  onClick={() => onSubmitForm?.({ actorId: surface.actorId, fields: { ...fieldState[surface.key], ...multiState[surface.key] } }, surface)}
                  disabled={disabled || !onSubmitForm || surface.fields?.some((field) => field.required && (field.type === 'multi_select'
                    ? !multiState[surface.key]?.[field.key]?.length : !fieldState[surface.key]?.[field.key]?.trim()))}
                >
                  {t('common.submit', { defaultValue: '提交' })}
                </Button> : null}
              </Box>
                {surface.key !== visibleImmediateKey && (surface.fields?.length ?? 0) > 1 ? <Button
                  size="small"
                  variant="outlined"
                  sx={{ alignSelf: 'flex-end', flexShrink: 0, mt: 0.75 }}
                  onClick={() => onSubmitForm?.({ actorId: surface.actorId, fields: { ...fieldState[surface.key], ...multiState[surface.key] } }, surface)}
                  disabled={disabled || !onSubmitForm || surface.fields?.some((field) => field.required && (field.type === 'multi_select'
                    ? !multiState[surface.key]?.[field.key]?.length : !fieldState[surface.key]?.[field.key]?.trim()))}
                >
                  {t('common.submit', { defaultValue: '提交' })}
                </Button> : null}
            </Box>
          ))}
        </Stack>
      </Collapse>

      <Box sx={{ position: 'relative', zIndex: 1, mt: -2.5, pointerEvents: 'none' }}>
      {!primarySurface || primarySurface.type !== 'text' ? (
        <ChatInput
          chatId={chatId}
          slashCommands={slashCommands}
          inputHandleRef={inputHandleRef}
          key={composerDraftKey(chatId || '', `fallback:${draftActorId || ''}`)}
          mentionCharacters={mentionCharacters}
          draftKey={chatId ? composerDraftKey(chatId, `fallback:${draftActorId || ''}`) : undefined}
          mode={speakAsCharacterName ? 'speakAs' : 'memberSpeak'}
          isStoryRoom={isStoryRoom}
          characterName={speakAsCharacterName || undefined}
          videoOutbox={videoOutbox}
          onSend={(content, attachments, mentions, origin, committed) => onSubmitText({ content, attachments, mentions }, { key: 'fallback-text', type: 'text', mode: speakAsCharacterName ? 'speakAs' : 'memberSpeak' }, origin, committed)}
          onClose={speakAsCharacterName ? onCloseSpeakAs : undefined}
          sendingLabel={sendingLabel}
          hideSpeakAsChip={hideSpeakAsChip}
          onSendError={onSendError}
          onOpenPanel={onOpenPanel}
          onDraftActivity={onDraftActivity}
          inputCapabilities={inputCapabilities}
          inputCapabilityWarning={inputCapabilityWarning}
          autoFocus={autoFocus}
          topContent={topContent}
          injectedAttachments={injectedAttachments}
          onInjectedAttachmentsConsumed={onInjectedAttachmentsConsumed}
          isReplyPending={isReplyPending}
          onStopReply={onStopReply}
          disabled={disabled}
          disabledReason={disabledReason}
          composerState={composerState}
        />
      ) : (() => {
        const mode = speakAsCharacterName
          ? 'speakAs'
          : (primarySurface.mode || (primarySurface.capability === 'speak' ? 'memberSpeak' : 'guide'));
        const placeholderOverride = mode === 'speakAs'
          ? undefined
          : (
            primarySurface.placeholder
            || (mode === 'memberSpeak' ? '输入消息' : undefined)
            || (boardSurface ? '输入聊天内容或解释本次操作' : undefined)
          );
        return (
          <ChatInput
            chatId={chatId}
            slashCommands={slashCommands}
            inputHandleRef={inputHandleRef}
            key={composerDraftKey(chatId || '', `${primarySurface.key}:${draftActorId || ''}`)}
            mentionCharacters={mentionCharacters}
            draftKey={chatId ? composerDraftKey(chatId, `${primarySurface.key}:${draftActorId || ''}`) : undefined}
            mode={mode}
            isStoryRoom={isStoryRoom}
            characterName={mode === 'speakAs' ? speakAsCharacterName : undefined}
            placeholderOverride={placeholderOverride}
            videoOutbox={videoOutbox}
            onSend={(content, attachments, mentions, origin, committed) => onSubmitText({ content, actorId: primarySurface.actorId, attachments, mentions }, primarySurface, origin, committed)}
            onClose={mode === 'speakAs' ? onCloseSpeakAs : undefined}
            sendingLabel={sendingLabel}
            hideSpeakAsChip={hideSpeakAsChip}
            onSendError={onSendError}
            onOpenPanel={onOpenPanel}
            onDraftActivity={onDraftActivity}
            inputCapabilities={inputCapabilities}
            inputCapabilityWarning={inputCapabilityWarning}
            autoFocus={autoFocus}
            topContent={topContent}
            injectedAttachments={injectedAttachments}
            onInjectedAttachmentsConsumed={onInjectedAttachmentsConsumed}
            isReplyPending={isReplyPending}
            onStopReply={onStopReply}
            disabled={disabled}
            disabledReason={disabledReason}
            composerState={composerState}
          />
        );
      })()}
      </Box>
    </Box>
  );
}
