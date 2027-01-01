import { forgetReferenceImage } from '../../services/referenceImageCache';
import { buildApiErrorUserMessage } from '../../services/apiErrorMessage';
import AppSnackbar from '../common/AppSnackbar';
import { copyTextToClipboard } from '../../utils/clipboard';
import { portraitVisionProfile } from '../../services/characterImageVision';
import { voicePreviewSource, useVoicePreview } from './useVoicePreview';
import {
  PhoneIcon as CallOutlinedIcon,
  PlayIcon as VoicePlayIcon,
  PauseIcon as VoicePauseIcon,
  SaveIcon,
  PencilIcon as EditIcon,
  PlusIcon as AddIcon,
  SparklesIcon as AutoAwesomeIcon,
  ChevronDownIcon as ExpandMoreIcon,
  ChevronUpIcon as ExpandLessIcon,
} from '../../icons';
import SvgIcon from '@mui/material/SvgIcon';
import { ensureCharacterDirectChat } from '../../services/directChatCreation';
import { requestVoiceCall } from '../../services/avatarCallDial';
import { avatarCallProfile } from '../../services/avatarCall';
import { useAuthStore } from '../../stores/useAuthStore';
import { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  ClickAwayListener,
  TextField,
  Button,
  Chip,
  Typography,
  FormControl,
  InputLabel,
  Select,
  Menu,
  MenuItem,
  IconButton,
  Dialog,
  DialogTitle,
  DialogContent,
  Card,
  CardContent,
  Stack,
  FormControlLabel,
  Checkbox,
  Switch,
  Autocomplete,
  Collapse,
  Tooltip,
  Alert,
  CircularProgress,
} from '@mui/material';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import { useTheme, type Theme } from '@mui/material/styles';
import type { AICharacter, PersonalityParams, CharacterBehaviorParams, CharacterMemoryConfig, CharacterInterventionConfig, CharacterSpeechProfile, CharacterVoiceConfig, CharacterCoreProfile, CharacterGenerationPreferences, CharacterGenerationOverride } from '../../types/character';
import { getVisualRequirements, getCharacterAvatar, getPrimaryVisualReferenceImage, getCharacterGroupList, normalizeCharacterGroup, normalizeCharacterModelProfileIds, getDuplicateCharacterNameKeys, getDuplicateCharacterWarningText, hasDuplicateCharacterName, normalizeLive2DModelUrl } from '../../types/character';
import type { BubbleStyleDefinition } from '../../types/bubbleStyle';
import { DEFAULT_PERSONALITY, DEFAULT_CHARACTER_BEHAVIOR, DEFAULT_CHARACTER_MEMORY, DEFAULT_CHARACTER_INTERVENTION, DEFAULT_CORE_PROFILE } from '../../types/character';
import VisualAssetGallery from './VisualAssetGallery';
import { shouldSkipCloudSync } from '../../stores/storeSyncHelpers';
import CharacterSheets, { type SheetGeneration } from './CharacterSheets';
import DraftReferenceImages from './DraftReferenceImages';
import { draftReferenceLimit, type CharacterDraftReference } from '../../services/characterDraftReferences';
import { snapshotCharacterReference, prepareCharacterShot, sheetFailureMessage } from '../../services/characterSheet';
import { activeCharacterSheet, type CharacterSheet } from '../../types/character';
import VisualAssetActions, { type VisualDialogMode } from './VisualAssetActions';
import { type InitialImagePlan, buildFallbackCharacterVisualGenerationPlan, generateCharacterFromDescription, generateCharacterProfileDraft, generateCharacterVisualGenerationPlan, generateCharacterVisualIdentityDraft, generateCharacterVoiceProfileDraft } from '../../services/characterGenerator';
import { buildGeneratedCharacterDraft } from '../../services/generatedCharacterDraft';
import { useSettingsStore } from '../../stores/useSettingsStore';
import { useCharacterStore } from '../../stores/useCharacterStore';
import { useCharacterArtifactStore, type CharacterArtifactEntry } from '../../stores/useCharacterArtifactStore';
import type { AIModelType } from '../../types/settings';
import { getPreferredAIProfile, isAIProfileUsable } from '../../types/settings';
import type { GroupChat } from '../../types/chat';
import { avatarGenerationQueue, type AvatarGenerationStatus } from '../../services/avatarGenerationQueue';
import { canAutoGenerateAvatarDraft, enqueueAvatarGenerationForCharacter } from '../../services/avatarGeneration';
import CharacterAvatar from './CharacterAvatar';
import { prepareAvatarUploadDataUrl } from '../../utils/avatarUpload';
import { api } from '../../services/api';
import { characterVoiceTraits } from '../../services/characterVoiceStyle';
import { selectVoiceModel, usedCharacterVoiceIds, voiceKey } from '../../services/modelVoice';
import { assignGeneratedVoiceProfile } from '../../services/speechVoiceAssignment';
import PersonalitySliders from './PersonalitySliders';
import NumericSliders from './NumericSliders';
import CollapsibleParamGroup, { CollapsibleCardHeader } from './CollapsibleParamGroup';
import { buildSettingsPath } from '../../routes/settingsRoute';
import { pickCharacterExamples } from '../../constants/characterCreationExamples';
import { scopedStorageKey } from '../../constants/brand';
import { getLocalDataUserId } from '../../services/authStorageScope';
import { AVATAR_OPTIONS } from '../../constants/presets';
import { DEFAULT_AI_BUBBLE_STYLE_ID } from '../../constants/bubbleStyles';
import { buildCharacterBubblePreview, cloneBubbleStyle, createCharacterBubbleStyleId, resolveCharacterBubbleStyle } from '../../utils/bubbleStyle';
import ArtifactCalendarReader from '../artifacts/ArtifactCalendarReader';
import BubbleStylePickerDialog from '../bubble/BubbleStylePickerDialog';
import ConfirmDialog from '../common/ConfirmDialog';
import { ViewportFab } from '../common/ExpandableFab';
import WorldCalendarPanel from '../calendar/WorldCalendarPanel';
import { modelLabels } from '../../services/modelLabels';
import { AUTO_TAB, buildCharacterFormTabs, hasManualMemory } from './characterFormTabs';

function useVoiceGenerationPreference() {
  const key = scopedStorageKey(`character-generation-voice-${getLocalDataUserId()}`);
  const [checked, setChecked] = useState(() => {
    const saved = localStorage.getItem(key);
    return saved === '1';
  });
  return [checked, (next: boolean) => {
    setChecked(next);
    localStorage.setItem(key, next ? '1' : '0');
  }] as const;
}

function buildEditorCardSx() {
  return {
    borderRadius: 1,
    borderColor: (theme: Theme) => theme.palette.mode === 'light' ? 'rgba(15,23,42,0.08)' : 'rgba(226,232,240,0.10)',
    bgcolor: (theme: Theme) => theme.palette.mode === 'light' ? 'rgba(255,255,255,0.72)' : 'rgba(18,20,28,0.72)',
    backdropFilter: 'blur(18px) saturate(1.12)',
    WebkitBackdropFilter: 'blur(18px) saturate(1.12)',
    boxShadow: (theme: Theme) => theme.palette.mode === 'light'
      ? '0 1px 2px rgba(15,23,42,0.03), 0 14px 38px rgba(15,23,42,0.045)'
      : '0 1px 0 rgba(255,255,255,0.035) inset, 0 18px 44px rgba(0,0,0,0.26)',
  };
}

function buildAvatarOptionSx(selected: boolean) {
  return {
    width: '100%',
    aspectRatio: '1 / 1',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontSize: '1.35rem',
    borderRadius: 1,
    cursor: 'pointer',
    border: '1px solid',
    borderColor: selected ? 'primary.main' : (theme: Theme) => theme.palette.mode === 'light' ? 'rgba(15,23,42,0.08)' : 'rgba(226,232,240,0.10)',
    bgcolor: selected
      ? (theme: Theme) => theme.palette.mode === 'light' ? 'rgba(49,90,156,0.12)' : 'rgba(120,156,220,0.18)'
      : (theme: Theme) => theme.palette.mode === 'light' ? 'rgba(255,255,255,0.76)' : 'rgba(255,255,255,0.075)',
    boxShadow: selected ? '0 0 0 1px rgba(49,90,156,0.12) inset' : 'none',
    transition: 'background-color 160ms ease, border-color 160ms ease, box-shadow 160ms ease, transform 160ms ease',
    '&:hover': {
      borderColor: 'primary.main',
      bgcolor: (theme: Theme) => theme.palette.mode === 'light' ? 'rgba(255,255,255,0.96)' : 'rgba(255,255,255,0.12)',
    },
    '&:active': {
      transform: 'scale(0.986)',
    },
  };
}

function buildGeneratedVoicePitch(profile: NonNullable<CharacterVoiceConfig['voiceProfile']>) {
  if (profile.gender === 'male' || profile.age === 'senior') return '-1';
  if (profile.gender === 'female' && (profile.age === 'child' || profile.age === 'young')) return '+1';
  return '0';
}

import type { CharacterVisualIdentity, CharacterVisualReferenceImage } from '../../types/character';
import FloatingSegmentedTabs from '../common/FloatingSegmentedTabs';
import { buildFloatingTabContainerSx } from '../common/FloatingSegmentedTabs.styles';
import AnimatedTabContent from '../common/AnimatedTabContent';
import { resolveTabTransitionDirection } from '../common/tabTransition';

function getDiaryEntriesSorted<T extends { dateKey?: string | null; createdAt: number }>(entries: T[]) {
  return entries
    .filter((entry): entry is T & { dateKey: string } => Boolean(entry.dateKey))
    .slice()
    .sort((a, b) => a.dateKey.localeCompare(b.dateKey) || a.createdAt - b.createdAt);
}

function getGenerateButtonLabel(language: string, generating: boolean) {
  if (generating) return language.startsWith('zh') ? '生成中' : 'Generating';
  return language.startsWith('zh') ? '生成角色' : 'Generate character';
}
function getGenerateError(language: string) {
  return language.startsWith('zh') ? '角色生成失败，请检查 AI 设置后重试' : 'Failed to generate character profile. Check AI settings and try again.';
}
function getGenerateNoKeyError(language: string) {
  return language.startsWith('zh') ? '请先在设置中填写 AI 配置' : 'Configure AI settings first.';
}
function getGenerateAriaLabel(language: string) {
  return language.startsWith('zh') ? '生成角色资料' : 'Generate character profile';
}
function getHelperText(_language: string, error: string | null) {
  return error || '';
}
function getVisualAssetIdentity(asset: CharacterVisualReferenceImage) {
  // 资产 ID 可能因重复上传而不同，优先用内容指纹/URL 去重。
  return asset.checksum || asset.url || asset.assetId || asset.id;
}

function dedupeVisualAssets(assets: CharacterVisualReferenceImage[]) {
  const seen = new Set<string>();
  return assets.filter((asset) => {
    const key = getVisualAssetIdentity(asset);
    if (!key) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const loadRuntimeInsights = () => import('./RuntimeInsightsPanel');
const RuntimeInsightsPanel = lazy(loadRuntimeInsights);
const CharacterMemoryInspector = lazy(() => loadRuntimeInsights().then(m => ({ default: m.CharacterMemoryInspector })));
const CharacterRelationshipInspector = lazy(() => loadRuntimeInsights().then(m => ({ default: m.CharacterRelationshipInspector })));

const SHOW_LIVE2D_MODEL_FIELD = false;
const MODEL_TYPE_ORDER: Array<Exclude<AIModelType, 'audio' | 'embedding' | 'videoUnderstanding'>> = ['text', 'image', 'video', 'call', 'tts', 'stt', 'document'];

interface CharacterFormProps {
  initial?: Partial<AICharacter>;
  existingNames?: string[];
  saveError?: string | null;
  onDraftNameChange?: (name: string) => void;
  editMenu?: { anchor: HTMLElement; close: () => void; onMarket?: () => void };
  batchMenu?: { anchor: HTMLElement; close: () => void };
  onDelete?: () => void;
  deleteLabel?: string;
  calendarContext?: {
    chats: GroupChat[];
    characters: AICharacter[];
    updateChat: (id: string, patch: Partial<GroupChat>) => Promise<void>;
    actorId: string;
  };
  onDiaryTabOpen?: () => void;
  onVisualAssetsChange?: (assets: CharacterVisualReferenceImage[], primaryReferenceImageId: string | null) => void;
  onSave: (data: {
    name: string;
    avatar: string;
    personality: PersonalityParams;
    behavior: CharacterBehaviorParams;
    expertise: string[];
    speakingStyle: string;
    background: string;
    speechProfile?: CharacterSpeechProfile;
    voiceConfig?: CharacterVoiceConfig;
    relationships: AICharacter['relationships'];
    group?: string | null;
    memory: CharacterMemoryConfig;
    coreProfile: CharacterCoreProfile;
    intervention: CharacterInterventionConfig;
    modelProfileId?: string | null;
    modelProfileIds?: Partial<Record<AIModelType, string | null>>;
    generationPreferences?: CharacterGenerationPreferences;
    bubbleStyle?: BubbleStyleDefinition | null;
    bubbleStyleId?: string | null;
    visualIdentity?: CharacterVisualIdentity | null;
  }) => Promise<string | undefined>;
  onCancel: () => void;
}

interface InlineTagEditorProps {
  value: string[];
  onChange: (next: string[]) => void;
  placeholder: string;
  addLabel: string;
}

function InlineTagEditor({ value, onChange, placeholder, addLabel }: InlineTagEditorProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (editing) {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [editing]);

  const commitDraft = () => {
    const nextValue = draft.trim();
    if (nextValue && !value.includes(nextValue)) {
      onChange([...value, nextValue]);
    }
    setDraft('');
    setEditing(false);
  };

  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, alignItems: 'center' }}>
      {value.map((item) => <Chip key={item} label={item} onDelete={() => onChange(value.filter((entry) => entry !== item))} size="small" />)}
      {editing ? (
        <Chip
          label={
            <TextField
              inputRef={inputRef}
              variant="standard"
              placeholder={value.length === 0 ? placeholder : ''}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  commitDraft();
                }
                if (event.key === 'Escape') {
                  event.preventDefault();
                  setDraft('');
                  setEditing(false);
                }
              }}
              onBlur={commitDraft}
              slotProps={{ input: { disableUnderline: true } }}
              sx={{ width: draft ? `${Math.max(4, draft.length + 1)}ch` : '8em', minWidth: '4em', maxWidth: 180, '& .MuiInputBase-root': { fontSize: 13 }, '& .MuiInputBase-input': { py: 0, px: 0, width: '100%' } }}
            />
          }
          size="small"
          variant="outlined"
          sx={{ width: 'fit-content', maxWidth: 210, '& .MuiChip-label': { px: 0.75, py: 0.25 } }}
        />
      ) : (
        <IconButton
          size="small"
          aria-label={addLabel}
          onClick={() => setEditing(true)}
          sx={{
            width: 28,
            height: 28,
            border: '1px dashed',
            borderColor: 'divider',
            color: 'text.secondary',
            '&:hover': {
              borderColor: 'primary.main',
              color: 'primary.main',
              bgcolor: 'action.hover',
            },
          }}
        >
          <AddIcon fontSize="inherit" />
        </IconButton>
      )}
    </Box>
  );
}

function CharacterExampleRow({ examples, isZh, disabled, onChoose }: {
  examples: ReturnType<typeof pickCharacterExamples>;
  isZh: boolean;
  disabled: boolean;
  onChoose: (idea: string) => void;
}) {
  const exampleRowRef = useRef<HTMLDivElement>(null);
  const [visibleExampleCount, setVisibleExampleCount] = useState(examples.length);

  useLayoutEffect(() => {
    const row = exampleRowRef.current;
    if (!row) return;
    // Hidden chips keep their natural widths so they can reappear as the pane grows.
    const chips = Array.from(row.children);
    const measure = () => {
      const right = row.getBoundingClientRect().right;
      const overflow = chips.findIndex((chip) => chip.getBoundingClientRect().right > right + 0.5);
      setVisibleExampleCount(overflow < 0 ? chips.length : overflow);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    chips.forEach((chip) => observer.observe(chip));
    return () => observer.disconnect();
  }, [examples, isZh]);

  return (
    <Stack ref={exampleRowRef} direction="row" sx={{ minWidth: 0, gap: 1, overflow: 'clip' }}>
      {examples.map((example, index) => {
        const [label, idea] = isZh ? example.zh : example.en;
        return (
          <Chip key={label} variant="outlined" size="small" label={label} disabled={disabled}
            sx={{ flexShrink: 0, maxWidth: 'none', visibility: index < visibleExampleCount ? 'visible' : 'hidden' }}
            onClick={() => onChoose(idea)}
          />
        );
      })}
    </Stack>
  );
}

export default function CharacterForm({ initial, existingNames = [], saveError = null, onDraftNameChange, editMenu, batchMenu, onDelete, deleteLabel, calendarContext, onDiaryTabOpen, onVisualAssetsChange, onSave }: CharacterFormProps) {
  const navigate = useNavigate();
  const modelLabelPrefix = useId();
  const { t, i18n } = useTranslation();
  const settings = useSettingsStore(useShallow((state) => ({
    aiProfiles: state.aiProfiles,
    avatarGeneration: state.avatarGeneration,
    customBubbleStyles: state.customBubbleStyles,
    artifactAppearance: state.artifactAppearance,
    developerMode: state.developerMode,
    developerUI: state.developerUI,
    setCustomBubbleStyles: state.setCustomBubbleStyles,
  })));
  const showSpeechStyle = settings.developerMode && settings.developerUI.showSpeechStyle;
  const isEditingExistingCharacter = Boolean(initial?.id);
  const [name, setName] = useState(initial?.name || '');
  const [customAvatar, setCustomAvatar] = useState(initial?.avatar || '🤖');
  const [personality, setPersonality] = useState<PersonalityParams>(initial?.personality || DEFAULT_PERSONALITY);
  const [behavior, setBehavior] = useState<CharacterBehaviorParams>(initial?.behavior || DEFAULT_CHARACTER_BEHAVIOR);
  const [expertise, setExpertise] = useState<string[]>(initial?.expertise || []);
  const [speakingStyle, setSpeakingStyle] = useState(initial?.speakingStyle || '');
  const [background, setBackground] = useState(initial?.background || '');
  const [visualDraft, setVisualDraft] = useState<CharacterVisualIdentity>(() => ({
    ...initial?.visualIdentity,
    description: initial?.visualIdentity?.description || '',
    styleHint: initial?.visualIdentity?.styleHint || '',
    negativePrompt: initial?.visualIdentity?.negativePrompt || '',
    seed: initial?.visualIdentity?.seed ?? null,
    referenceImages: initial?.visualIdentity?.referenceImages || initial?.visualReferenceImages || [],
    primaryReferenceImageId: initial?.visualIdentity?.primaryReferenceImageId ?? null,
    defaults: { useReferenceImages: !initial, usePrimaryAsAvatar: !initial, ...initial?.visualIdentity?.defaults },
    live2dModelUrl: initial?.visualIdentity?.live2dModelUrl,
  }));
  const [speechProfile, setSpeechProfile] = useState<CharacterSpeechProfile | undefined>(initial?.speechProfile);
  const [voiceConfig, setVoiceConfig] = useState<CharacterVoiceConfig>(initial?.voiceConfig || { enabled: false });
  const [speechCatalog, setSpeechCatalog] = useState<Awaited<ReturnType<typeof api.listSpeechVoices>>>();
  const speechVoices = speechCatalog?.voices ?? [];
  const matchRequest = useRef(0);
  const [catalogFailed, setCatalogFailed] = useState(false);
  const [speechVoicesLoading, setSpeechVoicesLoading] = useState(false);
  const [assigningVoice, setAssigningVoice] = useState(false);
  const [generatingVoiceProfile, setGeneratingVoiceProfile] = useState(false);
  const [voiceAssignmentError, setVoiceAssignmentError] = useState<string | null>(null);
  const [group, setGroup] = useState(initial?.group || '');
  const [memory, setMemory] = useState<CharacterMemoryConfig>(initial?.memory || DEFAULT_CHARACTER_MEMORY);
  const [coreProfile, setCoreProfile] = useState<CharacterCoreProfile>(() => ({
    ...DEFAULT_CORE_PROFILE,
    ...(initial?.coreProfile || {}),
      valuePriority: initial?.coreProfile?.valuePriority || [],
      biases: initial?.coreProfile?.biases || [],
      values: initial?.coreProfile?.values || initial?.coreProfile?.valuePriority || [],
      sensitivities: initial?.coreProfile?.sensitivities || [],
      perceptionBiases: initial?.coreProfile?.perceptionBiases || initial?.coreProfile?.biases || [],
      interactionHabits: initial?.coreProfile?.interactionHabits || [],
      unmetNeeds: initial?.coreProfile?.unmetNeeds || [],
      hiddenSoftSpots: initial?.coreProfile?.hiddenSoftSpots || [],
  }));
  const [intervention, setIntervention] = useState<CharacterInterventionConfig>(initial?.intervention || DEFAULT_CHARACTER_INTERVENTION);
  const [modelProfileIds, setModelProfileIds] = useState(() => normalizeCharacterModelProfileIds(initial?.modelProfileIds, initial?.modelProfileId || null));
  const [generationPreferences, setGenerationPreferences] = useState<CharacterGenerationPreferences>({
    moments: initial?.generationPreferences?.moments || 'follow_global',
    diaries: initial?.generationPreferences?.diaries || 'follow_global',
    companionship: initial?.generationPreferences?.companionship || 'follow_global',
  });
  const [bubbleStyleId, setBubbleStyleId] = useState<string>(initial?.bubbleStyleId || DEFAULT_AI_BUBBLE_STYLE_ID);
  const [bubbleStyle, setBubbleStyle] = useState<BubbleStyleDefinition>(() => cloneBubbleStyle(initial?.bubbleStyle) || { ...resolveCharacterBubbleStyle({ bubbleStyleId: initial?.bubbleStyleId, customStyles: settings.customBubbleStyles || [] }) });
  const [avatarPickerOpen, setAvatarPickerOpen] = useState(false);
  const [bubblePickerOpen, setBubblePickerOpen] = useState(false);
  const isZh = i18n.language.startsWith('zh');
  const [configTab, setConfigTab] = useState(initial ? 0 : AUTO_TAB);
  const [description, setDescription] = useState('');
  const [draftImages, setDraftImages] = useState<CharacterDraftReference[]>([]);
  const [readingImages, setReadingImages] = useState(false);
  const [visionProfileId, setVisionProfileId] = useState('');
  const [examples, setExamples] = useState(() => pickCharacterExamples());
  const lastExample = useRef('');
  const [configureVoice, setConfigureVoice] = useVoiceGenerationPreference();
  const [generateImageOverride, setGenerateImage] = useState<boolean>();
  const generateImage = generateImageOverride ?? settings.avatarGeneration.autoGenerateCharacterAvatar;
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [autoError, setAutoError] = useState<string | null>(null);
  const [tabTransitionDirection, setTabTransitionDirection] = useState<-1 | 1>(1);
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const savedId = useRef(initial?.id);
  const generatedAvatar = useRef<string | null>(null);
  const characters = useCharacterStore((state) => state.characters);
  const artifactItems = useCharacterArtifactStore((state) => state.items);
  const markArtifactRead = useCharacterArtifactStore((state) => state.markArtifactRead);
  const ensureArtifactDetail = useCharacterArtifactStore((state) => state.ensureArtifactDetail);
  const regenerateArtifact = useCharacterArtifactStore((state) => state.regenerateArtifact);
  const [personalityExpanded, setPersonalityExpanded] = useState(false);
  const [socialExpanded, setSocialExpanded] = useState(false);
  const [discussionExpanded, setDiscussionExpanded] = useState(false);
  const [permissionsExpanded, setPermissionsExpanded] = useState(false);
  const [manualMemoryExpanded, setManualMemoryExpanded] = useState(() => hasManualMemory(memory));
  const [modelConfigExpanded, setModelConfigExpanded] = useState(false);
  const [coreProfileExpanded, setCoreProfileExpanded] = useState(false);
  const [editingTraits, setEditingTraits] = useState<string | null>(null);
  const [voiceAdvanced, setVoiceAdvanced] = useState(false);
  const [visualIdentityExpanded, setVisualIdentityExpanded] = useState(false);
  const [visualDialog, setVisualDialog] = useState<VisualDialogMode>(null);
  const [voiceIdentityExpanded, setVoiceIdentityExpanded] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [generatingVisualDescription, setGeneratingVisualDescription] = useState(false);
  const [generateError, setGenerateError] = useState<string | null>(null);
  const duplicateNameErrorText = i18n.language.startsWith('zh') ? '已存在同名角色' : 'A character with the same name already exists';
  const [generatedByAI, setGeneratedByAI] = useState(false);
  const [avatarTaskId, setAvatarTaskId] = useState<string | null>(null);
  const [avatarTaskStatus, setAvatarTaskStatus] = useState<AvatarGenerationStatus | null>(null);
  const [avatarTaskError, setAvatarTaskError] = useState<string | null>(null);
  const [visualImageTaskId, setVisualImageTaskId] = useState<string | null>(null);
  const [visualImageTaskStatus, setVisualImageTaskStatus] = useState<AvatarGenerationStatus | null>(null);
  const [visualImageTaskError, setVisualImageTaskError] = useState<string | null>(null);
  const [visualImagePlanWarning, setVisualImagePlanWarning] = useState<string | null>(null);
  // The queue updates an existing gallery independently of the unsaved form fields.
  const visualIdentity = initial?.id ? {
    ...visualDraft,
    sheets: initial.visualIdentity?.sheets,
    referenceImages: initial.visualIdentity?.referenceImages || initial.visualReferenceImages,
    primaryReferenceImageId: initial.visualIdentity?.primaryReferenceImageId,
  } : visualDraft;
  const visualAssets = useMemo(() => dedupeVisualAssets(visualIdentity.referenceImages || []), [visualIdentity.referenceImages]);
  const visualAssetInputRef = useRef<HTMLInputElement | null>(null);
  const visualAssetsRef = useRef(visualAssets);
  const loadedInitialSignatureRef = useRef<string | null>(initial ? `${initial.id || 'draft'}:${initial.updatedAt || 0}:${initial.characterDetailLoaded ? 'detail' : 'summary'}` : null);
  const readingReference = useRef<{ url: string; done: Promise<void> } | null>(null);
  const processedVisualImageTaskIdsRef = useRef(new Set<string>());
  const avatarTaskTargetKey = initial?.id ? `character:${initial.id}` : `character-form:draft:${modelLabelPrefix}`;
  const visualImageTargetKey = initial?.id ? `character-visual:${initial.id}` : `character-form:visual-draft:${modelLabelPrefix}`;
  const draftController = useRef<AbortController | undefined>(undefined);
  const savingDraft = useRef(false);
  useLayoutEffect(() => {
    if (initial?.id) return;
    const controller = new AbortController();
    draftController.current = controller;
    return () => {
      draftController.current = undefined;
      // Navigation may run inside onSave, before it returns the created id.
      if (savedId.current || savingDraft.current) return;
      controller.abort();
      avatarGenerationQueue.discardDraft(avatarTaskTargetKey, visualImageTargetKey);
    };
  }, [initial?.id, avatarTaskTargetKey, visualImageTargetKey]);


  const modelTypeLabels = modelLabels(isZh);
  const customBubbleStyles = settings.customBubbleStyles || [];
  const selectedBubbleStyle = resolveCharacterBubbleStyle({ bubbleStyle, bubbleStyleId, customStyles: customBubbleStyles });
  const selectedBubblePreview = buildCharacterBubblePreview(selectedBubbleStyle, useTheme().palette.mode);
  const bubblePreviewText = useMemo(() => (i18n.language.startsWith('zh') ? '这是角色气泡预览' : 'Bubble style preview'), [i18n.language]);
  const visualRequirements = getVisualRequirements(visualIdentity, isZh ? 'zh' : 'en');
  const visualDescriptionExample = i18n.language.startsWith('zh')
    ? '写下容易认出这个人的细节，例如窄长脸、眉尾微垂，笑时左脸颊有浅窝。深棕短卷发在耳后向外翘，常穿肘部磨亮的深蓝灯芯绒外套。'
    : 'Describe recognizable features, such as a long narrow face, downturned brows, a left cheek dimple, short brown curls flicking out behind the ears and a navy corduroy jacket with worn elbows.';
  const existingGroups = useMemo(() => getCharacterGroupList(characters.filter((character) => !character.isPreset)), [characters]);
  const duplicateNameKeys = useMemo(() => getDuplicateCharacterNameKeys(characters.filter((character) => !character.isPreset)), [characters]);
  const hasLegacyDuplicateName = Boolean(initial?.id && initial?.name && hasDuplicateCharacterName({ name: initial.name }, duplicateNameKeys));
  const duplicateNameWarning = hasLegacyDuplicateName ? getDuplicateCharacterWarningText({ name: initial?.name || '', group: initial?.group || null }, i18n.language) : '';
  const profilesByType = useMemo(() => ({
    text: settings.aiProfiles.filter((profile) => (profile.type || 'text') === 'text'),
    image: settings.aiProfiles.filter((profile) => profile.type === 'image'),
    video: settings.aiProfiles.filter((profile) => profile.type === 'video'),
    call: settings.aiProfiles.filter((profile) => profile.type === 'call'),
    tts: settings.aiProfiles.filter((profile) => profile.type === 'tts'),
    stt: settings.aiProfiles.filter((profile) => profile.type === 'stt'),
    document: settings.aiProfiles.filter((profile) => profile.type === 'document'),
  }), [settings.aiProfiles]);
  const selectedProfileFor = (type: 'text' | 'image' | 'tts') => {
    const profiles = profilesByType[type];
    return profiles.find((profile) => profile.id === modelProfileIds[type])
      || profiles.find((profile) => profile.isDefault) || profiles[0];
  };
  const selectedTextProfile = selectedProfileFor('text');
  const selectedImageProfile = selectedProfileFor('image');
  const selectedTtsProfile = selectedProfileFor('tts');
  const preview = useVoicePreview(selectedTtsProfile?.provider || '', selectedTtsProfile?.model || '', voiceIdentityExpanded);
  const voiceInput = useRef<HTMLInputElement>(null);
  const dismissingKeyboard = useRef(false);
  const [voiceListOpen, setVoiceListOpen] = useState(false);
  const closeVoiceList = () => {
    if (!voiceListOpen || dismissingKeyboard.current) return;
    setVoiceListOpen(false);
    preview.stop();
  };
  const canConfigureVoice = isAIProfileUsable(selectedTtsProfile) && Boolean(selectedTtsProfile.provider);
  const canGenerateImage = isAIProfileUsable(selectedImageProfile) && selectedImageProfile.imageCapabilities?.textToImage !== false;
  const avatarBusy = avatarTaskStatus === 'queued' || avatarTaskStatus === 'running';
  const avatarControlsBusy = avatarBusy || generatingVisualDescription;
  const sheet = activeCharacterSheet(visualIdentity);
  const allowDraftImages = !isEditingExistingCharacter && !sheet;
  const references = allowDraftImages ? draftImages : [];
  const createInitialSheet = !sheet && (references.length > 0 || (!initial && !visualAssets.length));
  const needsVisionModel = references.length > draftReferenceLimit(selectedTextProfile);
  const visionProfiles = needsVisionModel ? profilesByType.text.filter(item => draftReferenceLimit(item) >= references.length) : [];
  const draftTextProfile = needsVisionModel ? visionProfiles.find(item => item.id === visionProfileId) : selectedTextProfile;
  const visionProfile = portraitVisionProfile(settings.aiProfiles, draftTextProfile);
  const sheetLimit = draftReferenceLimit(selectedImageProfile);
  const tooManyReferences = generateImage && canGenerateImage && references.length > sheetLimit;
  const draftBlocked = readingImages || tooManyReferences || (!description.trim() && !references.length) || !isAIProfileUsable(draftTextProfile);
  const [generatingSheet, setGeneratingSheet] = useState(false);
  const addSheet = useCallback((item: CharacterSheet) => {
    setDraftImages([]);
    setVisualDraft(prev => prev.sheets?.some(s => s.id === item.id) ? prev : { ...prev, sheets: [...(prev.sheets || []), item] });
  }, []);
  const primaryVisual = getPrimaryVisualReferenceImage({ visualIdentity });
  const usePrimaryAsAvatar = Boolean(visualIdentity.defaults?.usePrimaryAsAvatar);
  const avatarCharacter = { name, avatar: customAvatar, visualIdentity };
  const avatar = getCharacterAvatar(avatarCharacter);
  const setUsePrimaryAsAvatar = useCallback((enabled: boolean) => {
    setVisualDraft(prev => ({ ...prev, defaults: { ...prev.defaults, usePrimaryAsAvatar: enabled } }));
  }, []);
  const chooseCustomAvatar = useCallback((value: string) => {
    setCustomAvatar(value);
    setUsePrimaryAsAvatar(false);
    setAvatarTaskError(null);
  }, [setUsePrimaryAsAvatar]);
  const [uploadingPortrait, setUploadingPortrait] = useState(false);
  const uploadController = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => uploadController.current?.abort(), [initial?.id]);
  const generatingImage = visualImageTaskStatus === 'queued' || visualImageTaskStatus === 'running';
  const imageBusy = uploadingPortrait || generatingImage;
  const galleryBusy = uploadingPortrait || isSaving || generating;
  const handlePrimaryAvatarChange = (checked: boolean) => {
    if (checked && !primaryVisual?.url && !imageBusy) {
      setVisualDialog('avatar');
      return;
    }
    setUsePrimaryAsAvatar(checked);
  };
  const variationDisabledReason = !sheet && !primaryVisual?.url
    ? (isZh ? '请先上传或生成主图' : 'Upload or generate a primary image first')
    : !isAIProfileUsable(selectedImageProfile) || !selectedImageProfile.imageCapabilities?.referenceImage
      ? (isZh ? '请配置支持参考图的图片模型并启用参考图' : 'Enable reference images on a compatible model')
      : imageBusy || generating || isSaving ? (isZh ? '请等待当前任务完成' : 'Wait for the current task') : '';
  const avatarFailure = isZh ? '头像生成失败，请检查图片模型后重试。' : 'Avatar generation failed. Check the image model and retry.';

  useEffect(() => {
    let cancelled = false;
    setSpeechCatalog(undefined);
    if (!voiceIdentityExpanded || !canConfigureVoice || !selectedTtsProfile?.provider) return;
    setCatalogFailed(false);
    setSpeechVoicesLoading(true);
    void api.listSpeechVoices(selectedTtsProfile.provider, selectedTtsProfile.model).then((result) => {
      if (!cancelled) setSpeechCatalog(result);
    }).catch(() => {
      if (!cancelled) setCatalogFailed(true);
    }).finally(() => {
      if (!cancelled) setSpeechVoicesLoading(false);
    });
    return () => { cancelled = true; };
  }, [voiceIdentityExpanded, canConfigureVoice, selectedTtsProfile?.provider, selectedTtsProfile?.model]);

  useEffect(() => {
    onDraftNameChange?.(name);
  }, [name, onDraftNameChange]);

  useEffect(() => {
    if (!isEditingExistingCharacter && configTab === 0 && !nameInputRef.current?.value) {
      requestAnimationFrame(() => nameInputRef.current?.focus());
    }
  }, [configTab, isEditingExistingCharacter]);

  useEffect(() => {
    if (!initial) return;
    const initialSignature = `${initial.id || 'draft'}:${initial.updatedAt || 0}:${initial.characterDetailLoaded ? 'detail' : 'summary'}`;
    if (loadedInitialSignatureRef.current === initialSignature) return;
    loadedInitialSignatureRef.current = initialSignature;
    setModelProfileIds(normalizeCharacterModelProfileIds(initial.modelProfileIds, initial.modelProfileId || null));
    setCustomAvatar(initial.avatar || '🤖');
    setGenerationPreferences({
      moments: initial.generationPreferences?.moments || 'follow_global',
      diaries: initial.generationPreferences?.diaries || 'follow_global',
      companionship: initial.generationPreferences?.companionship || 'follow_global',
    });
    setVoiceConfig(initial.voiceConfig || { enabled: false });
    setVisualDraft({
      ...initial.visualIdentity,
      description: initial.visualIdentity?.description || '',
      styleHint: initial.visualIdentity?.styleHint || '',
      negativePrompt: initial.visualIdentity?.negativePrompt || '',
      seed: initial.visualIdentity?.seed ?? null,
      referenceImages: initial.visualIdentity?.referenceImages || initial.visualReferenceImages || [],
      primaryReferenceImageId: initial.visualIdentity?.primaryReferenceImageId ?? null,
      defaults: initial.visualIdentity?.defaults || { useReferenceImages: false },
      live2dModelUrl: initial.visualIdentity?.live2dModelUrl,
    });
    setCoreProfile({
      ...DEFAULT_CORE_PROFILE,
      ...(initial.coreProfile || {}),
      valuePriority: initial.coreProfile?.valuePriority || [],
      biases: initial.coreProfile?.biases || [],
      values: initial.coreProfile?.values || initial.coreProfile?.valuePriority || [],
      sensitivities: initial.coreProfile?.sensitivities || [],
      perceptionBiases: initial.coreProfile?.perceptionBiases || initial.coreProfile?.biases || [],
      interactionHabits: initial.coreProfile?.interactionHabits || [],
      unmetNeeds: initial.coreProfile?.unmetNeeds || [],
      hiddenSoftSpots: initial.coreProfile?.hiddenSoftSpots || [],
    });
  }, [initial]);

  useEffect(() => {
    visualAssetsRef.current = visualAssets;
  }, [visualAssets]);

  useEffect(() => {
    const current = avatarGenerationQueue.getLatestTaskForTarget(avatarTaskTargetKey);
    if (current) {
      setAvatarTaskId(current.status === 'queued' || current.status === 'running' ? current.id : null);
      setAvatarTaskStatus(current.status);
      setAvatarTaskError(current.error ? avatarFailure : null);
      if (!initial?.id && current.status === 'succeeded' && current.imageDataUrl) {
        chooseCustomAvatar(current.imageDataUrl);
      }
    }

    return avatarGenerationQueue.subscribeTarget(avatarTaskTargetKey, (state) => {
      setAvatarTaskStatus(state.status);
      setAvatarTaskError(state.error ? avatarFailure : null);
      setAvatarTaskId(state.status === 'queued' || state.status === 'running' ? state.id : null);
      if (state.status === 'succeeded' && state.imageDataUrl && !initial?.id) {
        generatedAvatar.current = state.imageDataUrl;
        chooseCustomAvatar(state.imageDataUrl);
      }
    });
  }, [avatarTaskTargetKey, avatarFailure, initial?.id, chooseCustomAvatar]);

  const commitVisualAssets = useCallback((assets: CharacterVisualReferenceImage[], requestedPrimaryId?: string) => {
    const dedupedAssets = dedupeVisualAssets(assets);
    const primaryReferenceImageId = dedupedAssets.some((asset) => asset.id === requestedPrimaryId)
      ? requestedPrimaryId!
      : dedupedAssets.find((asset) => asset.isPrimary)?.id || dedupedAssets[0]?.id || null;
    const normalizedAssets = dedupedAssets.map((asset) => ({ ...asset, isPrimary: asset.id === primaryReferenceImageId }));
    visualAssetsRef.current = normalizedAssets;
    if (initial?.id) onVisualAssetsChange?.(normalizedAssets, primaryReferenceImageId);
    else setVisualDraft((prev) => ({ ...prev, referenceImages: normalizedAssets, primaryReferenceImageId }));
    return normalizedAssets;
  }, [initial?.id, onVisualAssetsChange]);

  useEffect(() => {
    const current = avatarGenerationQueue.getLatestTaskForTarget(visualImageTargetKey);
    if (!current && !initial?.id) {
      setVisualImageTaskId(null);
      setVisualImageTaskStatus(null);
    }
    if (current) {
      setVisualImageTaskId(current.status === 'queued' || current.status === 'running' ? current.id : null);
      setVisualImageTaskStatus(current.status);
    }

    return avatarGenerationQueue.subscribeTarget(visualImageTargetKey, (state) => {
      setVisualImageTaskStatus(state.status);
      setGeneratingSheet(!!state.generatingSheet);
      // Portrait progress repeats the sheet result, even if the user has since deleted it.
      if (!initial?.id && state.generatedSheet && !processedVisualImageTaskIdsRef.current.has(state.generatedSheet.id)) {
        processedVisualImageTaskIdsRef.current.add(state.generatedSheet.id);
        addSheet(state.generatedSheet);
      }
      setVisualImageTaskError(state.sheetFailure
        ? sheetFailureMessage(state.sheetFailure, i18n.language.startsWith('zh'))
        : state.error ? (i18n.language.startsWith('zh') ? '形象图生成失败，请检查图片模型后重试。' : 'Portrait generation failed. Check the image model and retry.') : null);
      setVisualImageTaskId(state.status === 'queued' || state.status === 'running' ? state.id : null);
      if (state.status === 'succeeded' && state.imageDataUrl) {
        if (initial?.id || processedVisualImageTaskIdsRef.current.has(state.id)) return;
        processedVisualImageTaskIdsRef.current.add(state.id);
        const shouldBePrimary = !state.isVariation && visualAssetsRef.current.length === 0;
        const localAsset: CharacterVisualReferenceImage = {
          label: state.description,
          generationPrompt: state.generationPrompt,
          id: `local-visual-${Date.now()}`,
          assetId: `local-visual-${Date.now()}`,
          url: state.imageDataUrl,
          mimeType: 'image/png',
          source: 'generated',
          isPrimary: shouldBePrimary,
          createdAt: Date.now(),
        };
        commitVisualAssets([...visualAssetsRef.current, localAsset], localAsset.isPrimary ? localAsset.id : undefined);
      }
    });
  }, [initial?.id, i18n.language, visualImageTargetKey, commitVisualAssets, addSheet]);


  const handleGenerate = async (confirmed = false) => {
    if (draftBlocked || generating || avatarBusy || imageBusy || generatingVisualDescription || isSaving) return;
    if (!isAIProfileUsable(draftTextProfile)) {
      setAutoError(getGenerateNoKeyError(i18n.language));
      return;
    }
    const hasDraft = generatedByAI || name.trim() || background.trim() || speakingStyle.trim() || expertise.length
      || avatar !== '🤖' || personality !== DEFAULT_PERSONALITY || behavior !== DEFAULT_CHARACTER_BEHAVIOR
      || visualIdentity.description || Object.values(coreProfile).some(value => Array.isArray(value) ? value.length : value);
    if (hasDraft && !confirmed) {
      setConfirmReplace(true);
      return;
    }
    setGenerating(true);
    setAutoError(null);
    setGenerateError(null);
    const language = isZh ? 'zh' : 'en';
    const signal = draftController.current?.signal;
    try {
      const { name: generatedName, profile, imagePlan } = await generateCharacterFromDescription(draftTextProfile, description, language, group, {
        signal, references, planImages: generateImage && canGenerateImage, requirements: visualRequirements,
      });
      if (signal?.aborted) return;
      const generated = buildGeneratedCharacterDraft(generatedName, profile);
      setName(generatedName);
      if (customAvatar === '🤖') setCustomAvatar(generated.avatar);
      setAvatarTaskError(null);
      setPersonality(generated.personality);
      setBehavior(generated.behavior);
      setExpertise(generated.expertise);
      setSpeakingStyle(generated.speakingStyle);
      setBackground(generated.background);
      setSpeechProfile(generated.speechProfile);
      setVoiceAssignmentError(null);
      const voiceDraft = {
        enabled: false,
        voiceProfile: generated.voiceConfig.voiceProfile,
        pitch: buildGeneratedVoicePitch(profile.voiceProfile),
      };
      if (configureVoice && canConfigureVoice) {
        const used = usedCharacterVoiceIds(characters.filter(item => item.id !== initial?.id), selectedTtsProfile);
        const { voiceConfig: matched } = await assignGeneratedVoiceProfile(profile.voiceProfile, generatedName, used, selectedTtsProfile.provider, selectedTtsProfile.model);
        if (signal?.aborted) return;
        setVoiceConfig(prev => ({ ...prev, ...voiceDraft, ...matched, voiceModelKey: voiceKey(selectedTtsProfile) }));
        setVoiceIdentityExpanded(true);
        if (!matched.enabled) setVoiceAssignmentError(isZh ? '未匹配到可用音色，请手动选择或重试。' : 'No matching voice. Select one manually or retry.');
      } else {
        setVoiceConfig(voiceDraft);
      }
      setCoreProfile(generated.coreProfile);
      const generatedVisual = {
        ...profile.visualIdentity,
        styleHint: visualRequirements.trim() || profile.visualIdentity.styleHint,
        negativePrompt: '',
      };
      setVisualDraft((prev) => ({ ...prev, ...generatedVisual }));
      setBubbleStyleId(generated.bubbleStyle.id);
      setBubbleStyle(generated.bubbleStyle);
      setGeneratedByAI(true);
      setTabTransitionDirection(1);
      setConfigTab(0);
      if (generateImage && canGenerateImage) {
        setVisualIdentityExpanded(true);
        void handleGenerateVisualImage({ name: generatedName, ...profile, visualIdentity: generatedVisual, imagePlan });
      }
    } catch (error) {
      if (signal?.aborted) return;
      console.warn('[character-generation]', error instanceof Error ? error.name : 'Generation failed');
      setAutoError(getGenerateError(i18n.language));
    } finally {
      setGenerating(false);
    }
  };

  const matchVoiceForProfile = useCallback(async (profile: NonNullable<CharacterVoiceConfig['voiceProfile']>) => {
    if (!selectedTtsProfile?.provider) return false;
    const request = ++matchRequest.current;
    setAssigningVoice(true);
    setVoiceAssignmentError(null);
    try {
      const usedVoiceIds = usedCharacterVoiceIds(characters.filter(item => item.id !== initial?.id), selectedTtsProfile);
      const result = await assignGeneratedVoiceProfile(profile, initial?.id || name || 'character', usedVoiceIds, selectedTtsProfile.provider, selectedTtsProfile.model);
      if (request !== matchRequest.current) return false;
      if (result.voiceConfig.assignmentStatus === 'pending') {
        setVoiceAssignmentError(isZh ? '发音人匹配请求失败，请检查登录状态和语音模型设置后重试。' : 'Voice matching failed. Check your sign-in and speech synthesis settings, then retry.');
        return false;
      }
      if (!result.voiceConfig.voiceName) {
        setVoiceAssignmentError(isZh ? '当前语音画像没有匹配到可用音色' : 'No available voice matches this profile');
        return false;
      }
      setVoiceConfig((prev) => ({ ...prev, ...result.voiceConfig, enabled: true, voiceProfile: profile }));
      return true;
    } finally {
      if (request === matchRequest.current) setAssigningVoice(false);
    }
  }, [characters, initial?.id, isZh, name, selectedTtsProfile]);

  const voiceTraits = characterVoiceTraits(voiceConfig);
  const matchProfile = voiceConfig.voiceProfile;
  const hasVoiceCriteria = Boolean(
    voiceTraits.length
    || (matchProfile?.gender && matchProfile.gender !== 'unknown')
    || (matchProfile?.age && matchProfile.age !== 'unknown')
    || matchProfile?.energy || matchProfile?.language?.trim(),
  );
  const canInferVoice = isAIProfileUsable(selectedTextProfile) && Boolean(
    voiceTraits.length || name.trim() || visualIdentity.description?.trim() || background.trim() || speakingStyle.trim(),
  );
  const canMatchVoice = canConfigureVoice && (canInferVoice || hasVoiceCriteria) && !assigningVoice && !generatingVoiceProfile;

  const modelKey = voiceKey(selectedTtsProfile);
  const matchOnSwitch = useRef(false);
  useLayoutEffect(() => {
    matchRequest.current += 1;
    setAssigningVoice(false);
    setVoiceAssignmentError(null);
    return () => { matchRequest.current += 1; };
  }, [modelKey, initial?.id]);
  useEffect(() => {
    if (!modelKey || !canConfigureVoice) return;
    if (voiceConfig.voiceModelKey !== modelKey) {
      const next = selectVoiceModel(voiceConfig, modelKey);
      matchOnSwitch.current = !next.voiceName && Boolean(voiceConfig.voiceModelKey || voiceConfig.voiceName || voiceConfig.enabled);
      setVoiceConfig(next);
    } else if (matchOnSwitch.current) {
      matchOnSwitch.current = false;
      if (!voiceConfig.voiceName && hasVoiceCriteria && matchProfile && !generatingVoiceProfile) void matchVoiceForProfile(matchProfile);
    }
  }, [modelKey, canConfigureVoice, voiceConfig, hasVoiceCriteria, matchProfile, generatingVoiceProfile, matchVoiceForProfile]);

  const chooseVoice = (voiceName: string, role?: string) => {
    matchRequest.current += 1;
    matchOnSwitch.current = false;
    setAssigningVoice(false);
    setVoiceAssignmentError(null);
    setVoiceConfig(prev => ({ ...prev, voiceModelKey: modelKey, voiceName, role, providerCode: selectedTtsProfile?.provider,
      voiceSource: 'manual', enabled: Boolean(voiceName), assignmentStatus: voiceName ? 'assigned' : undefined }));
  };
  const handleGenerateVoiceProfile = async (matching = false) => {
    if (matching && !canMatchVoice) return;
    if (matching && !canInferVoice) {
      await matchVoiceForProfile({ ...matchProfile, traits: voiceTraits });
      return;
    }
    if (generatingVoiceProfile || assigningVoice) return;
    const selectedProfile = selectedTextProfile;
    if (!isAIProfileUsable(selectedProfile)) {
      setVoiceAssignmentError(getGenerateNoKeyError(i18n.language));
      return;
    }
    const request = ++matchRequest.current;
    setGeneratingVoiceProfile(true);
    setVoiceAssignmentError(null);
    try {
      const draft = await generateCharacterVoiceProfileDraft(selectedProfile, {
        traits: matching ? voiceTraits : undefined,
        name,
        appearance: visualIdentity.description,
        background,
        speakingStyle,
        expertise,
        group,
        coreProfile,
        speechProfile,
      }, i18n.language.startsWith('zh') ? 'zh' : 'en');
      if (request !== matchRequest.current) return;
      const generatedPitch = buildGeneratedVoicePitch(draft);
      setVoiceConfig((prev) => ({
        ...prev,
        voiceProfile: draft,
        pitch: prev.pitch || generatedPitch,
        style: matching ? prev.style : undefined,
      }));
      if (canConfigureVoice) {
        await matchVoiceForProfile(draft);
      }
    } catch (error) {
      if (request === matchRequest.current) setVoiceAssignmentError(error instanceof Error ? error.message : String(error));
    } finally {
      setGeneratingVoiceProfile(false);
    }
  };

  const handleGenerateVisualDescription = async () => {
    if (generatingVisualDescription) return;
    const selectedProfile = selectedTextProfile;
    if (!isAIProfileUsable(selectedProfile)) {
      setVisualImageTaskError(isZh ? '请先配置文本模型，或手动填写形象描述。' : 'Set up a text model or enter a visual description.');
      return;
    }
    const signal = draftController.current?.signal;
    setGeneratingVisualDescription(true);
    setVisualImageTaskError(null);
    try {
      const draft = await generateCharacterVisualIdentityDraft(selectedProfile, {
        name,
        background,
        speakingStyle,
        expertise,
        group,
        visualIdentity,
      }, i18n.language.startsWith('zh') ? 'zh' : 'en', signal);
      if (signal?.aborted) return;
      const fields = {
        description: draft.description,
        ...(visualRequirements.trim() ? {} : { styleHint: draft.styleHint, negativePrompt: '' }),
      };
      setVisualDraft(prev => ({ ...prev, ...fields }));
      return fields;
    } catch (error) {
      if (signal?.aborted) return;
      console.warn('[visual-description]', error instanceof Error ? error.name : 'Generation failed');
      setVisualImageTaskError(isZh ? '形象描述生成失败，请重试或手动填写。' : 'Could not generate a visual description. Try again or enter it manually.');
    } finally {
      setGeneratingVisualDescription(false);
    }
  };

  const handleAvatarUpload = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    const failed = () => setAvatarTaskError(isZh ? '无法读取头像，请选择有效图片。' : 'Choose a valid image for the avatar.');
    reader.onerror = failed;
    reader.onload = async () => {
      try {
        const dataUrl = String(reader.result);
        if (!dataUrl.startsWith('data:image/')) return failed();
        const image = new Image();
        image.src = dataUrl;
        await image.decode();
        chooseCustomAvatar(dataUrl);
        setAvatarPickerOpen(false);
      } catch (error) {
        console.warn('[avatar-upload]', error instanceof Error ? error.name : 'Invalid image');
        failed();
      }
    };
    reader.readAsDataURL(file);
  };

  const handleAvatarAutoGenerate = async () => {
    if (avatarTaskId) {
      avatarGenerationQueue.cancel(avatarTaskId);
      return;
    }
    if (!canGenerateImage || !selectedImageProfile) {
      setAvatarTaskStatus('failed');
      setAvatarTaskError(isZh ? '请先配置文生图模型' : 'Configure a text-to-image model first.');
      return;
    }
    setAvatarTaskError(null);
    setAvatarTaskStatus('queued');
    const signal = draftController.current?.signal;
    try {
      await enqueueAvatarGenerationForCharacter({
        name, background, speakingStyle, expertise, personality, speechProfile, coreProfile, visualIdentity, id: initial?.id || 'draft-character', group,
      }, selectedTextProfile ? [selectedImageProfile, selectedTextProfile] : [selectedImageProfile],
      isZh ? 'zh' : 'en', settings.avatarGeneration, {
        signal, targetKey: avatarTaskTargetKey,
        characterId: initial?.id || null,
        getSavedId: () => savedId.current,
      });
    } catch (error) {
      if (signal?.aborted) return;
      console.warn('[avatar-queue]', error instanceof Error ? error.name : 'Enqueue failed');
      setAvatarTaskStatus('failed');
      setAvatarTaskError(avatarFailure);
    }
  };

  const handleVisualAssetUpload = async (file?: File | null) => {
    if (!file || uploadingPortrait) return;
    const controller = new AbortController();
    uploadController.current = controller;
    const { signal } = controller;
    setUploadingPortrait(true);
    setVisualImageTaskError(null);
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const dataUrl = String(reader.result || '');
        const prepared = await prepareAvatarUploadDataUrl(dataUrl, { maxSize: 1024, quality: 0.9 });
        signal.throwIfAborted();
        const shouldBePrimary = visualAssetsRef.current.length === 0;
        if (initial?.id && !shouldSkipCloudSync()) {
          const saved = await api.createCharacterVisualAsset(initial.id, {
            dataUrl: prepared,
            source: 'uploaded',
            isPrimary: shouldBePrimary,
          });
          signal.throwIfAborted();
          const asset: CharacterVisualReferenceImage = {
            id: saved.id,
            assetId: saved.assetId || saved.id,
            url: saved.url,
            mimeType: saved.mimeType,
            sizeBytes: saved.sizeBytes,
            checksum: saved.checksum,
            label: saved.label || undefined,
            visionDescription: saved.visionDescription,
            source: saved.source,
            isPrimary: saved.isPrimary,
            createdAt: saved.createdAt,
          };
          const next = asset.isPrimary ? visualAssetsRef.current.map((item) => ({ ...item, isPrimary: false })) : visualAssetsRef.current;
          const merged = dedupeVisualAssets([...next, asset]);
          commitVisualAssets(merged, asset.isPrimary ? asset.id : undefined);
          return;
        }
        const asset: CharacterVisualReferenceImage = {
          id: `local-visual-${Date.now()}`,
          assetId: `local-visual-${Date.now()}`,
          url: prepared,
          mimeType: file.type || 'image/webp',
          source: 'uploaded',
          isPrimary: shouldBePrimary,
          createdAt: Date.now(),
        };
        const merged = dedupeVisualAssets([...visualAssetsRef.current, asset]);
        commitVisualAssets(merged, asset.isPrimary ? asset.id : undefined);
      } catch (error) {
        if (signal.aborted) return;
        setVisualImageTaskError(error instanceof Error ? error.message : String(error));
      } finally {
        if (uploadController.current === controller) setUploadingPortrait(false);
        if (visualAssetInputRef.current) visualAssetInputRef.current.value = '';
      }
    };
    reader.onerror = () => {
      if (signal.aborted) return;
      setUploadingPortrait(false);
      setVisualImageTaskError(i18n.language.startsWith('zh') ? '读取图片失败' : 'Failed to read image');
    };
    reader.readAsDataURL(file);
  };

  // Read after each API request: generation can append assets while the menu action is pending.
  const latestCharacter = () => initial?.id
    ? useCharacterStore.getState().characters.find(item => item.id === initial.id) : undefined;
  const latestPortraits = () => {
    const character = latestCharacter();
    return character?.visualIdentity?.referenceImages ?? character?.visualReferenceImages ?? visualAssetsRef.current;
  };
  const commitSheets = (update: (items: CharacterSheet[]) => CharacterSheet[]) => {
    const saved = initial?.id ? update(latestCharacter()?.visualIdentity?.sheets || []) : undefined;
    if (initial?.id && saved) useCharacterStore.getState().applyCharacterSheets(initial.id, saved);
    setVisualDraft(prev => {
      const sheets = saved ?? update(prev.sheets || []);
      const current = saved ? sheet : activeCharacterSheet(prev);
      return {
        ...prev, sheets,
        ...(current && !sheets.some(item => item.id === current.id) ? { activeSheetId: sheets[0]?.id, appearanceState: '' } : {}),
      };
    });
  };

  const handleDescribeVisualAsset = async (assetId: string, label: string, visionDescription?: string) => {
    if (initial?.id && !shouldSkipCloudSync() && !assetId.startsWith('local-')) {
      await api.updateCharacterVisualAsset(initial.id, assetId, { label, visionDescription });
    }
    commitVisualAssets(latestPortraits().map(asset => asset.id === assetId ? { ...asset, label: label || undefined, visionDescription: visionDescription || undefined } : asset));
  };

  const handleSetPrimaryVisualAsset = async (assetId: string) => {
    if (initial?.id && !shouldSkipCloudSync() && !assetId.startsWith('local-')) {
      await api.updateCharacterVisualAsset(initial.id, assetId, { isPrimary: true });
    }
    commitVisualAssets(latestPortraits(), assetId);
  };

  const deleteRemoteAsset = async (id: string, url?: string) => {
    if (!initial?.id || shouldSkipCloudSync() || id.startsWith('local-')) return;
    const reading = readingReference.current;
    if (reading && reading.url === url) await reading.done;
    await api.deleteCharacterVisualAsset(initial.id, id);
    if (url) await forgetReferenceImage(url);
  };

  const handleDeleteVisualAsset = async (assetId: string) => {
    await deleteRemoteAsset(assetId, latestPortraits().find(item => item.id === assetId)?.url);
    commitVisualAssets(latestPortraits().filter(asset => asset.id !== assetId));
  };

  const handleGenerateVisualImage = async (
    draft?: { name: string; imagePlan?: InitialImagePlan } & Awaited<ReturnType<typeof generateCharacterFromDescription>>['profile'],
    direction = '',
    variation = false,
    callPortrait?: boolean,
    sheetRequest?: SheetGeneration,
  ) => {
    if (imageBusy || generatingVisualDescription || (variation && variationDisabledReason)) return;
    const imageProfile = selectedImageProfile;
    if (!imageProfile || (!variation && !canGenerateImage)) {
      setVisualImageTaskStatus('failed');
      setVisualImageTaskError(isZh ? '请先配置文生图模型' : 'Configure a text-to-image model first.');
      return;
    }
    const language = isZh ? 'zh' : 'en';
    const textProfile = selectedTextProfile;
    const signal = draftController.current?.signal;
    const source = draft || { name, background, speakingStyle, expertise, personality, coreProfile, visualIdentity };
    setVisualImageTaskError(null);
    setVisualImagePlanWarning(null);
    const nextVisualIdentity = { ...visualIdentity, ...source.visualIdentity };
    const stage = sheetRequest?.stage;
    if (sheetRequest?.baseId) nextVisualIdentity.activeSheetId = sheetRequest.baseId;
    if (!draft && !stage && visualDialog === 'avatar') {
      setVisualIdentityExpanded(true);
      if (!sheet && !nextVisualIdentity.description?.trim()) {
        const fields = await handleGenerateVisualDescription();
        if (!fields) return;
        // React applies the draft on the next render. Use the new description for this request too.
        Object.assign(nextVisualIdentity, fields);
      }
      setUsePrimaryAsAvatar(true);
    }
    setVisualImageTaskStatus('queued');
    const { directorInput, queue } = prepareCharacterShot({
      name: source.name, background: source.background, speakingStyle: source.speakingStyle, expertise: source.expertise,
      group, personality: source.personality, coreProfile: source.coreProfile, visualIdentity: nextVisualIdentity,
      direction: draft?.imagePlan?.scene || direction, variation, callPortrait: draft ? true : callPortrait,
    }, nextVisualIdentity, imageProfile, language, {
      create: draft ? createInitialSheet : !initial && !variation && !visualAssets.length,
      stage, generatePortrait: sheetRequest?.generatePortrait, variation, sheetLayout: draft?.imagePlan?.sheetLayout,
      references: draft ? references : undefined, referenceUse: draft?.imagePlan?.referenceUse,
    });
    if (signal?.aborted) return;
    if (!imageProfile.imageCapabilities?.referenceImage && (sheet || queue.sheet)) {
      setVisualImagePlanWarning(isZh ? '当前模型未启用参考图，将使用文字描述生成。' : 'References disabled. Using text only.');
    }
    const referenceImage = queue.referenceImage ?? (variation && primaryVisual ? { url: primaryVisual.url, mimeType: primaryVisual.mimeType } : undefined);
    const sourceImage = queue.sheet ? queue.sheet.previous : referenceImage;
    if (sourceImage && !sourceImage.url.startsWith('data:')) {
      const done = snapshotCharacterReference(sourceImage);
      readingReference.current = { url: sourceImage.url, done };
      try {
        await done;
      } catch (error) {
        console.warn('[visual-reference]', error instanceof Error ? error.name : 'Read failed');
        setVisualImageTaskStatus('failed');
        setVisualImageTaskError(isZh ? '读取参考图失败，请检查图片是否可用。' : 'Unable to read the reference image.');
        return;
      } finally {
        readingReference.current = null;
      }
      if (signal?.aborted) return;
    }
    let visualPlan = buildFallbackCharacterVisualGenerationPlan(directorInput, language);
    if (!draft && !queue.sheet?.only && isAIProfileUsable(textProfile)) {
      try {
        visualPlan = await generateCharacterVisualGenerationPlan(textProfile, directorInput, language, signal);
      } catch (error) {
        if (signal?.aborted) return;
        console.warn('[visual-plan]', error instanceof Error ? error.name : 'Generation failed');
      }
    }
    if (signal?.aborted) return;
    if (!draft && !queue.sheet?.only && visualPlan.fallbackUsed) {
      setVisualImagePlanWarning(previous => previous || (isZh ? '未能生成视觉方案，已使用基础模板继续生成。' : 'Using a basic template because the visual plan was unavailable.'));
    }
    try {
      avatarGenerationQueue.enqueue(imageProfile, queue.sheet?.only ? queue.sheet.prompt : visualPlan.prompt, {
        targetKey: savedId.current ? `character-visual:${savedId.current}` : visualImageTargetKey,
        galleryCharacterId: savedId.current,
        negativePrompt: visualPlan.negativePrompt,
        description: stage || draft?.imagePlan?.caption || visualPlan.caption,
        portrait: visualPlan.portrait,
        ...queue,
        referenceImage,
        seed: variation ? undefined : nextVisualIdentity.seed,
      });
    } catch (error) {
      console.warn('[visual-queue]', error instanceof Error ? error.name : 'Enqueue failed');
      setVisualImageTaskStatus('failed');
      setVisualImageTaskError(isZh ? '形象图任务未能启动，请重试。' : 'Could not start the portrait task. Please retry.');
    }
  };

  const inlineError = saveError || generateError;
  const normalizedLive2DModelUrl = normalizeLive2DModelUrl(visualIdentity.live2dModelUrl);
  const invalidLive2DModelUrl = SHOW_LIVE2D_MODEL_FIELD && Boolean(visualIdentity.live2dModelUrl?.trim() && !normalizedLive2DModelUrl);

  const contactIconProps = {
    sx: { fill: 'none' },
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
  } as const;
  const [contactAction, setContactAction] = useState<'message' | 'call' | null>(null);
  const [contactNotice, setContactNotice] = useState<string | null>(null);

  const callLabel = isZh ? '打电话' : 'Call';
  const canCall = Boolean(initial?.id && avatarCallProfile(
    characters.find((item) => item.id === initial.id), settings.aiProfiles, 'tts',
  ));

  const openContact = async (action: 'message' | 'call') => {
    if (!initial?.id || contactAction) return;
    if (action === 'call') {
      const auth = useAuthStore.getState();
      if (!canCall) return;
      if (auth.authMode !== 'cloud' || !auth.isLoggedIn) {
        setContactNotice(isZh ? '请先登录生息' : 'Sign in to Sense Murmur first.');
        return;
      }
    }
    setContactNotice(null);
    setContactAction(action);
    try {
      const chatId = await ensureCharacterDirectChat(initial.id);
      navigate(`/chats/${chatId}?fromTab=1${action === 'call' ? '&call=1' : ''}`,
        action === 'call' ? { state: requestVoiceCall(chatId) } : undefined);
    } catch (error) {
      console.warn('[character-contact]', error instanceof Error ? error.name : 'Open failed');
      setContactNotice(isZh ? '无法打开单聊，请重试。' : 'Could not open the chat. Please retry.');
    } finally {
      setContactAction(null);
    }
  };

  const handleSubmit = async () => {
    const normalizedName = name.trim();
    if (!normalizedName || generating || generatingVisualDescription || uploadingPortrait || isSaving || invalidLive2DModelUrl) return;
    const isSameAsInitial = initial?.name?.trim().toLowerCase() === normalizedName.toLowerCase();
    const duplicated = !isSameAsInitial && existingNames.some((item) => item.trim().toLowerCase() === normalizedName.toLowerCase());
    if (duplicated) {
      setGenerateError(duplicateNameErrorText);
      return;
    }
    const relationshipNotes = initial?.relationships || [];
    const normalizedVisualAssets = visualAssets.map((asset) => ({
      ...asset,
      isPrimary: asset.id === (visualIdentity.primaryReferenceImageId || visualAssets.find((item) => item.isPrimary)?.id || visualAssets[0]?.id),
    }));
    const normalizedVisualIdentity = {
      ...visualIdentity,
      live2dModelUrl: normalizedLive2DModelUrl,
      referenceImages: normalizedVisualAssets,
      primaryReferenceImageId: visualIdentity.primaryReferenceImageId || normalizedVisualAssets.find((asset) => asset.isPrimary)?.id || null,
    };
    const controller = draftController.current;
    const resume = controller ? avatarGenerationQueue.beginDraftSave(avatarTaskTargetKey, visualImageTargetKey) : undefined;
    savingDraft.current = !!controller;
    setIsSaving(true);
    try {
      generatedAvatar.current = null;
      let preparedAvatar: string;
      try {
        preparedAvatar = customAvatar === initial?.avatar ? customAvatar : await prepareAvatarUploadDataUrl(customAvatar);
      } catch (error) {
        console.warn('[avatar-prepare]', error instanceof Error ? error.name : 'Invalid image');
        setAvatarTaskError(isZh ? '头像处理失败，请重新选择头像。' : 'Could not process the avatar. Choose another image.');
        return;
      }
      const id = await onSave({
        name: normalizedName,
        avatar: generatedAvatar.current && generatedAvatar.current !== customAvatar ? generatedAvatar.current : preparedAvatar,
        personality,
        behavior,
        expertise,
        speakingStyle,
        background,
        visualIdentity: visualAssetsRef.current === visualAssets ? normalizedVisualIdentity : {
          ...normalizedVisualIdentity, referenceImages: visualAssetsRef.current,
          primaryReferenceImageId: visualAssetsRef.current.find((item) => item.isPrimary)?.id || null,
        },
        speechProfile,
        voiceConfig,
        relationships: relationshipNotes,
        group: normalizeCharacterGroup(group),
        memory,
        coreProfile: {
          ...DEFAULT_CORE_PROFILE,
          ...coreProfile,
          valuePriority: coreProfile.valuePriority || [],
          biases: coreProfile.biases || [],
          values: coreProfile.values || coreProfile.valuePriority || [],
          sensitivities: coreProfile.sensitivities || [],
          perceptionBiases: coreProfile.perceptionBiases || coreProfile.biases || [],
          interactionHabits: coreProfile.interactionHabits || [],
          unmetNeeds: coreProfile.unmetNeeds || [],
          hiddenSoftSpots: coreProfile.hiddenSoftSpots || [],
        },
        intervention,
        modelProfileId: modelProfileIds.text || null,
        modelProfileIds,
        generationPreferences,
        bubbleStyle: { ...bubbleStyle, id: bubbleStyleId || bubbleStyle.id || DEFAULT_AI_BUBBLE_STYLE_ID },
        bubbleStyleId,
      });
      if (id && !initial?.id) {
        savedId.current = id;
        avatarGenerationQueue.bindDraft(avatarTaskTargetKey, visualImageTargetKey, id);
      }
    } finally {
      savingDraft.current = false;
      if (controller && !savedId.current && !draftController.current) {
        controller.abort();
        avatarGenerationQueue.discardDraft(avatarTaskTargetKey, visualImageTargetKey);
      }
      resume?.();
      setIsSaving(false);
    }
  };

  const renderTagEditor = (value: string[], onChange: (next: string[]) => void, placeholder: string) => (
    <InlineTagEditor
      value={value}
      onChange={onChange}
      placeholder={placeholder}
      addLabel={i18n.language.startsWith('zh') ? '添加' : 'Add'}
    />
  );

  const behaviorGroups: Array<{ title: string; items: Array<{ key: keyof CharacterBehaviorParams; label: string; description: string }> }> = [
    {
      title: i18n.language.startsWith('zh') ? '社交表达' : 'Social style',
      items: [
        { key: 'proactivity', label: i18n.language.startsWith('zh') ? '主动性' : 'Proactivity', description: i18n.language.startsWith('zh') ? '越高越容易主动开口' : 'Higher means starts talking more often' },
        { key: 'humorIntensity', label: i18n.language.startsWith('zh') ? '幽默感' : 'Humor', description: i18n.language.startsWith('zh') ? '越高越容易插科打诨' : 'Higher means more joking' },
        { key: 'empathyLevel', label: i18n.language.startsWith('zh') ? '共情度' : 'Empathy', description: i18n.language.startsWith('zh') ? '越高越会照顾他人情绪' : 'Higher means more emotionally responsive' },
      ],
    },
    {
      title: i18n.language.startsWith('zh') ? '讨论风格' : 'Discussion style',
      items: [
        { key: 'aggressiveness', label: i18n.language.startsWith('zh') ? '攻击性' : 'Aggressiveness', description: i18n.language.startsWith('zh') ? '越高越容易反驳或施压' : 'Higher means more confrontational' },
        { key: 'summarizing', label: i18n.language.startsWith('zh') ? '总结倾向' : 'Summarizing', description: i18n.language.startsWith('zh') ? '越高越喜欢收束观点' : 'Higher means more likely to summarize' },
        { key: 'offTopic', label: i18n.language.startsWith('zh') ? '跑题倾向' : 'Off-topic', description: i18n.language.startsWith('zh') ? '越高越容易把话题带偏' : 'Higher means more likely to derail topics' },
      ],
    },
  ];

  const runtimeCharacter = {
    ...initial,
    name,
    avatar,
    personality,
    behavior,
    expertise,
    speakingStyle,
    background,
    group,
    speechProfile,
    voiceConfig,
    relationships: initial?.relationships || [],
    memory,
    coreProfile,
    intervention,
    modelProfileIds,
    bubbleStyle,
    bubbleStyleId,
    visualIdentity,
  };
  const [cardNotice, setCardNotice] = useState<{ severity: 'info' | 'success' | 'error'; message: string } | null>(null);
  const exportingCard = cardNotice?.severity === 'info';
  const shareCard = async (copy: boolean) => {
    editMenu?.close();
    setCardNotice({ severity: 'info', message: '正在打包角色设定和图片…' });
    try {
      const { buildCharacterCard, characterCardPng, downloadCards } = await import('../../services/characterCard');
      const profile = { ...runtimeCharacter, avatar: customAvatar, generationPreferences, visualReferenceImages: undefined };
      if (copy) {
        const { v3 } = await buildCharacterCard(profile, customBubbleStyles);
        if (!await copyTextToClipboard(JSON.stringify(v3))) throw new Error('无法写入剪贴板，请改用导出 PNG');
      } else {
        await downloadCards([{ name, png: await characterCardPng(profile, customBubbleStyles) }]);
      }
      setCardNotice({ severity: 'success', message: copy ? '已复制角色卡，可在角色库粘贴导入' : '已生成 PNG 角色卡，请以原文件分享' });
    } catch (error) {
      setCardNotice({ severity: 'error', message: buildApiErrorUserMessage(error, '导出角色卡') });
    }
  };
  const shareDisabled = exportingCard || !name.trim() || generating || imageBusy || avatarBusy || readingImages || isSaving;
  const diaryRelatedCharacters = useMemo(() => (runtimeCharacter.relationships || [])
    .map((relation) => characters.find((character) => character.id === relation.characterId))
    .filter((character): character is AICharacter => Boolean(character))
    .map((character) => ({ id: character.id, name: character.name })), [characters, runtimeCharacter.relationships]);
  const handleRegenerateDiaryDebug = async (item: CharacterArtifactEntry) => {
    try {
      await regenerateArtifact({ itemId: item.id, character: runtimeCharacter, relatedCharacters: diaryRelatedCharacters });
    } catch (error) {
      console.error('Failed to regenerate character diary:', { item, error });
    }
  };
  const diaryEntries = useMemo(() => {
    if (!initial?.id) return [];
    return getDiaryEntriesSorted(artifactItems
      .filter((item) => item.deletedAt == null && item.kind === 'diary' && item.characterId === initial.id)
    );
  }, [artifactItems, initial?.id]);
  const deletedDiaryEntries = useMemo(() => {
    if (!initial?.id) return [];
    return getDiaryEntriesSorted(artifactItems
      .filter((item) => item.deletedAt != null && item.kind === 'diary' && item.characterId === initial.id)
    );
  }, [artifactItems, initial?.id]);
  const artifactReaderHeight = 'clamp(420px, calc(100dvh - 180px), 1040px)';
  const generateLabel = getGenerateButtonLabel(i18n.language, generating);
  const helperText = getHelperText(i18n.language, inlineError);
  const generateAriaLabel = getGenerateAriaLabel(i18n.language);

  const coreProfileCard = (
    <Card variant="outlined" sx={buildEditorCardSx()}>
      <CardContent sx={{ display: 'grid', gap: 1.25 }}>
        <CollapsibleCardHeader title={isZh ? '核心画像' : 'Core profile'} open={coreProfileExpanded}
          onToggle={() => setCoreProfileExpanded((prev) => !prev)} />
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'repeat(2, minmax(0, 1fr))' }, gap: 1 }}>
          <TextField
            size="small"
            label={i18n.language.startsWith('zh') ? '核心欲望' : 'Core desire'}
            value={coreProfile.coreDesire || ''}
            onChange={(e) => setCoreProfile((prev) => ({ ...prev, coreDesire: e.target.value }))}
            multiline
            rows={2}
          />
          <TextField
            size="small"
            label={i18n.language.startsWith('zh') ? '核心恐惧' : 'Core fear'}
            value={coreProfile.coreFear || ''}
            onChange={(e) => setCoreProfile((prev) => ({ ...prev, coreFear: e.target.value }))}
            multiline
            rows={2}
          />
          <TextField
            size="small"
            label={i18n.language.startsWith('zh') ? '社交面具' : 'Social mask'}
            value={coreProfile.socialMask || ''}
            onChange={(e) => setCoreProfile((prev) => ({ ...prev, socialMask: e.target.value }))}
            multiline
            rows={2}
            sx={{ gridColumn: { md: '1 / -1' } }}
          />
        </Box>
        <Collapse in={coreProfileExpanded}>
          <Box sx={{ display: 'grid', gap: 1.25, pt: 0.5 }}>
            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'repeat(2, minmax(0, 1fr))' }, gap: 1 }}>
              <TextField
                size="small"
                label={i18n.language.startsWith('zh') ? '依恋/关系倾向' : 'Attachment style'}
                value={coreProfile.attachmentStyle || ''}
                onChange={(e) => setCoreProfile((prev) => ({ ...prev, attachmentStyle: e.target.value }))}
                multiline
                rows={2}
              />
              <TextField
                size="small"
                label={i18n.language.startsWith('zh') ? '冲突方式' : 'Conflict style'}
                value={coreProfile.conflictStyle || ''}
                onChange={(e) => setCoreProfile((prev) => ({ ...prev, conflictStyle: e.target.value }))}
                multiline
                rows={2}
              />
              <TextField
                size="small"
                label={i18n.language.startsWith('zh') ? '自我形象' : 'Self image'}
                value={coreProfile.selfImage || ''}
                onChange={(e) => setCoreProfile((prev) => ({ ...prev, selfImage: e.target.value }))}
                multiline
                rows={2}
                sx={{ gridColumn: { md: '1 / -1' } }}
              />
            </Box>
            <Box>
              <Typography variant="caption" color="text.secondary">{i18n.language.startsWith('zh') ? '价值优先级' : 'Value priorities'}</Typography>
              {renderTagEditor(coreProfile.values || coreProfile.valuePriority || [], (next) => setCoreProfile((prev) => ({ ...prev, values: next, valuePriority: next })), i18n.language.startsWith('zh') ? '输入后回车' : 'Type and press Enter')}
            </Box>
            <Box>
              <Typography variant="caption" color="text.secondary">{i18n.language.startsWith('zh') ? '敏感点' : 'Sensitivities'}</Typography>
              {renderTagEditor(coreProfile.sensitivities || [], (next) => setCoreProfile((prev) => ({ ...prev, sensitivities: next })), i18n.language.startsWith('zh') ? '输入后回车' : 'Type and press Enter')}
            </Box>
            <Box>
              <Typography variant="caption" color="text.secondary">{i18n.language.startsWith('zh') ? '认知滤镜 / 误读倾向' : 'Perception biases'}</Typography>
              {renderTagEditor(coreProfile.perceptionBiases || coreProfile.biases || [], (next) => setCoreProfile((prev) => ({ ...prev, perceptionBiases: next, biases: next })), i18n.language.startsWith('zh') ? '输入后回车' : 'Type and press Enter')}
            </Box>
            <Box>
              <Typography variant="caption" color="text.secondary">{i18n.language.startsWith('zh') ? '未满足需求' : 'Unmet needs'}</Typography>
              {renderTagEditor(coreProfile.unmetNeeds || [], (next) => setCoreProfile((prev) => ({ ...prev, unmetNeeds: next })), i18n.language.startsWith('zh') ? '输入后回车' : 'Type and press Enter')}
            </Box>
            <Box>
              <Typography variant="caption" color="text.secondary">{i18n.language.startsWith('zh') ? '隐秘柔软点' : 'Hidden soft spots'}</Typography>
              {renderTagEditor(coreProfile.hiddenSoftSpots || [], (next) => setCoreProfile((prev) => ({ ...prev, hiddenSoftSpots: next })), i18n.language.startsWith('zh') ? '输入后回车' : 'Type and press Enter')}
            </Box>
            <Box>
              <Typography variant="caption" color="text.secondary">{i18n.language.startsWith('zh') ? '互动习惯' : 'Interaction habits'}</Typography>
              {renderTagEditor(coreProfile.interactionHabits || [], (next) => setCoreProfile((prev) => ({ ...prev, interactionHabits: next })), i18n.language.startsWith('zh') ? '输入后回车' : 'Type and press Enter')}
            </Box>
          </Box>
        </Collapse>
      </CardContent>
    </Card>
  );

  const openBubblePicker = () => {
    setBubblePickerOpen(true);
  };

  const identityHeader = (kind: 'visual' | 'voice') => {
    const visual = kind === 'visual';
    const expanded = visual ? visualIdentityExpanded : voiceIdentityExpanded;
    const toggle = visual ? setVisualIdentityExpanded : setVoiceIdentityExpanded;
    const pending = visual ? generatingVisualDescription : generatingVoiceProfile;
    const generate = visual ? handleGenerateVisualDescription : handleGenerateVoiceProfile;
    return (
      <CollapsibleCardHeader
        title={visual ? (isZh ? '视觉形象' : 'Visual identity') : (isZh ? '语音形象' : 'Voice identity')}
        summary={!visual && voiceConfig.voiceName?.trim() ? voiceConfig.role?.trim() || voiceConfig.voiceName.trim() : undefined}
        open={expanded}
        onToggle={() => toggle((prev) => !prev)}
        action={
          <Button size="small" variant="outlined" onClick={() => void generate()} disabled={pending || generating || (!visual && assigningVoice)}
            sx={{ minWidth: 0, '& .MuiButton-startIcon': { display: { xs: pending ? 'inline-flex' : 'none', sm: 'inline-flex' } } }}
            startIcon={pending ? <CircularProgress size={14} /> : <AutoAwesomeIcon fontSize="small" />}>
            {pending ? (isZh ? '生成中' : 'Generating') : (isZh ? '生成描述' : 'Generate description')}
          </Button>
        }
      />
    );
  };

  const settingTab = (
    <Box sx={{ display: 'grid', gap: 1.5 }}>
      <Box sx={{ display: 'grid', gap: 1.5 }}>
        {avatarBusy && <Alert severity="info" action={avatarTaskId ? (
          <Button size="small" color="inherit" onClick={() => avatarGenerationQueue.cancel(avatarTaskId)}>{isZh ? '取消' : 'Cancel'}</Button>
        ) : undefined}>{isZh ? '正在生成头像…' : 'Generating avatar…'}</Alert>}
        {avatarTaskError && <Alert severity="error">{avatarTaskError}</Alert>}
        {duplicateNameWarning ? <Alert severity="warning">{duplicateNameWarning}</Alert> : null}
        <Box sx={{ display: 'grid', gridTemplateColumns: isEditingExistingCharacter ? '84px minmax(0, 1fr) auto' : '84px minmax(0, 1fr)', gap: { xs: 1.25, sm: 1.5 }, alignItems: 'center' }}>
          <Box component="button" type="button" aria-label={isZh ? '设置头像' : 'Choose avatar'} onClick={() => setAvatarPickerOpen(true)} sx={{ p: 0, border: 0, color: 'inherit', width: 84, height: 84, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '2.15rem', borderRadius: 1.25, cursor: 'pointer', position: 'relative', overflow: 'hidden', bgcolor: (theme) => theme.palette.mode === 'light' ? 'rgba(255,255,255,0.38)' : 'rgba(255,255,255,0.045)', transition: 'transform 160ms ease, background-color 160ms ease', '&::after': { content: '""', position: 'absolute', inset: 3, borderRadius: 1, border: '1px dashed', borderColor: 'primary.main', opacity: 0, pointerEvents: 'none', transition: 'opacity 160ms ease' }, '&::before': { content: '""', position: 'absolute', inset: 0, bgcolor: (theme) => theme.palette.mode === 'light' ? 'rgba(255,255,255,0.28)' : 'rgba(0,0,0,0.18)', opacity: 0, pointerEvents: 'none', transition: 'opacity 160ms ease' }, '&:hover': { transform: 'translateY(-1px)', bgcolor: (theme) => theme.palette.mode === 'light' ? 'rgba(255,255,255,0.58)' : 'rgba(255,255,255,0.07)' }, '&:hover::after, &:hover::before': { opacity: 1 } }}>
            <CharacterAvatar data-route-hero="avatar" character={avatarCharacter} sx={{ width: '100%', height: '100%', bgcolor: 'transparent', color: 'inherit', fontSize: 'inherit', borderRadius: 0 }} />
          </Box>
          <Box sx={{ display: 'grid', gap: 0.35, minWidth: 0 }}>
            <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, minWidth: 0 }}>
              <TextField
                inputRef={nameInputRef}
                placeholder={t('character.namePlaceholder')}
                value={name}
                onChange={(e) => setName(e.target.value)}
                helperText={helperText}
                error={Boolean(inlineError)}
                required
                fullWidth
                variant="standard"
                slotProps={{ input: { disableUnderline: true } }}
                sx={{
                  width: 'fit-content',
                  maxWidth: '100%',
                  minWidth: { xs: 0, sm: '14em' },
                  flex: '1 1 auto',
                  border: '1px solid transparent',
                  borderStyle: 'solid',
                  borderRadius: 1,
                  px: 0.75,
                  py: 0.2,
                  transition: 'border-color 160ms ease, background-color 160ms ease, border-style 160ms ease',
                  '&:hover': {
                    borderStyle: 'dashed',
                    borderColor: 'primary.main',
                    bgcolor: (theme) => theme.palette.mode === 'light' ? 'rgba(255,255,255,0.30)' : 'rgba(255,255,255,0.035)',
                  },
                  '&:focus-within': {
                    borderStyle: 'solid',
                    borderColor: 'primary.main',
                    bgcolor: (theme) => theme.palette.mode === 'light' ? 'rgba(255,255,255,0.34)' : 'rgba(255,255,255,0.045)',
                  },
                  '& .MuiInputBase-root': { width: '100%' },
                  '& .MuiInputBase-input': {
                    px: 0,
                    py: 0.25,
                    fontSize: { xs: '1.35rem', sm: '1.55rem' },
                    fontWeight: 780,
                    lineHeight: 1.18,
                  },
                  '& .MuiFormHelperText-root': { mx: 0, mt: 0.4 },
                }}
              />
            </Box>
            <Autocomplete
              freeSolo
              options={existingGroups}
              value={normalizeCharacterGroup(group) || group || ''}
              onChange={(_, value) => setGroup(typeof value === 'string' ? value : '')}
              onInputChange={(_, value) => setGroup(value)}
              selectOnFocus
              clearOnBlur={false}
              handleHomeEndKeys
              openOnFocus
              slotProps={{
                paper: {
                  sx: {
                    bgcolor: (theme: Theme) => theme.palette.mode === 'light' ? 'rgba(255,255,255,0.86)' : 'rgba(20,22,30,0.88)',
                    backgroundImage: 'none',
                    backdropFilter: 'blur(24px) saturate(1.18)',
                    WebkitBackdropFilter: 'blur(24px) saturate(1.18)',
                    border: '1px solid',
                    borderColor: (theme: Theme) => theme.palette.mode === 'light' ? 'rgba(15,23,42,0.10)' : 'rgba(226,232,240,0.12)',
                    boxShadow: (theme: Theme) => theme.palette.mode === 'light' ? '0 18px 44px rgba(15,23,42,0.14)' : '0 20px 52px rgba(0,0,0,0.42)',
                  },
                },
              }}
              sx={{
                width: { xs: 'min(100%, 16em)', sm: 'min(100%, 24em)' },
                minWidth: { xs: 'min(100%, 12em)', sm: '16em' },
                maxWidth: '100%',
                border: '1px solid transparent',
                borderStyle: 'solid',
                borderRadius: 1,
                px: 0.75,
                py: 0.1,
                transition: 'border-color 160ms ease, background-color 160ms ease, border-style 160ms ease',
                '&:hover': {
                  borderStyle: 'dashed',
                  borderColor: 'primary.main',
                  bgcolor: (theme) => theme.palette.mode === 'light' ? 'rgba(255,255,255,0.26)' : 'rgba(255,255,255,0.035)',
                },
                '&:focus-within': {
                  borderStyle: 'solid',
                  borderColor: 'primary.main',
                  bgcolor: (theme) => theme.palette.mode === 'light' ? 'rgba(255,255,255,0.30)' : 'rgba(255,255,255,0.04)',
                },
              }}
              renderInput={(params) => (
                <TextField
                  {...params}
                  placeholder={i18n.language.startsWith('zh') ? '无分组' : 'No group'}
                  fullWidth
                  size="small"
                  variant="standard"
                  slotProps={{
                    input: {
                      ...params.slotProps.input,
                      disableUnderline: true,
                      endAdornment: null,
                    },
                    htmlInput: params.slotProps.htmlInput,
                  }}
                  sx={{
                    '& .MuiInputBase-root': { px: 0, color: 'text.secondary', minWidth: 0 },
                    '& .MuiInputBase-input': {
                      px: '0 !important',
                      py: 0.15,
                      fontSize: '0.92rem',
                      fontWeight: 520,
                      '&::placeholder': {
                        color: 'text.disabled',
                        opacity: 1,
                      },
                    },
                  }}
                />
              )}
            />
          </Box>
          {isEditingExistingCharacter && (
            <Stack direction="row" spacing={0.5} sx={{ alignSelf: 'center', alignItems: 'center' }}>
              <Tooltip title={isZh ? '发消息' : 'Message'}>
                <IconButton size="large" sx={{ width: 48, height: 48 }} aria-label={isZh ? '发消息' : 'Message'}
                  loading={contactAction === 'message'} disabled={Boolean(contactAction) || isSaving}
                  onClick={() => void openContact('message')}>
                  <SvgIcon fontSize="small" {...contactIconProps}>
                    <path d="M5 3.5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H8L3 21V5.5a2 2 0 0 1 2-2Z" />
                  </SvgIcon>
                </IconButton>
              </Tooltip>
              <Tooltip title={canCall
                ? callLabel
                : (isZh ? '请先设置语音合成模型' : 'Set up a text-to-speech model first.')}>
                <span style={{ display: 'inline-flex' }}>
                  <IconButton size="large" sx={{ width: 48, height: 48 }} aria-label={callLabel}
                    loading={contactAction === 'call'} disabled={!canCall || Boolean(contactAction) || isSaving}
                    onClick={() => void openContact('call')}>
                    <CallOutlinedIcon fontSize="small" />
                  </IconButton>
                </span>
              </Tooltip>
            </Stack>
          )}
        </Box>
        {contactNotice && (
          <Alert sx={{ gridColumn: '1 / -1' }} severity="info" onClose={() => setContactNotice(null)}>
            {contactNotice}
          </Alert>
        )}
      </Box>

      <Card variant="outlined" sx={{ ...buildEditorCardSx(), width: '100%' }}>
        <CardContent sx={{ display: 'grid', gap: 1.5, '&:last-child': { pb: 2 } }}>
          <Typography variant="body2" sx={{ fontWeight: 700 }}>{i18n.language.startsWith('zh') ? '基本信息' : 'Basic info'}</Typography>
          <TextField label={t('character.background')} placeholder={t('character.backgroundPlaceholder')} value={background} onChange={(e) => setBackground(e.target.value)} multiline minRows={5} maxRows={10} fullWidth />
          <TextField label={t('character.speakingStyle')} placeholder={t('character.speakingStylePlaceholder')} value={speakingStyle} onChange={(e) => setSpeakingStyle(e.target.value)} multiline rows={2} fullWidth />
          <Box
            sx={{
              position: 'relative',
              border: '1px solid',
              borderColor: (theme: Theme) => theme.palette.mode === 'light' ? 'rgba(15,23,42,0.20)' : 'rgba(226,232,240,0.22)',
              borderRadius: 1,
              px: 1.75,
              pt: 2,
              pb: 1.35,
              mt: 0.5,
              transition: 'border-color 160ms ease, box-shadow 160ms ease',
              '&:hover': {
                borderColor: (theme: Theme) => theme.palette.text.primary,
              },
              '&:focus-within': {
                borderColor: 'primary.main',
                boxShadow: (theme: Theme) => theme.palette.mode === 'light'
                  ? '0 0 0 3px rgba(49,90,156,0.08)'
                  : '0 0 0 3px rgba(120,156,220,0.10)',
              },
            }}
          >
            <Typography
              variant="caption"
              sx={{
                position: 'absolute',
                top: -9,
                left: 10,
                px: 0.75,
                lineHeight: 1.2,
                color: 'text.secondary',
                bgcolor: (theme: Theme) => theme.palette.mode === 'light' ? 'rgba(255,255,255,0.92)' : 'rgba(18,20,28,0.96)',
                borderRadius: 0.5,
              }}
            >
              {t('character.expertise')}{isZh ? '（选填）' : ' (optional)'}
            </Typography>
            <InlineTagEditor
              value={expertise}
              onChange={setExpertise}
              placeholder={t('character.expertisePlaceholder')}
              addLabel={i18n.language.startsWith('zh') ? '添加专业领域' : 'Add expertise'}
            />
          </Box>
        </CardContent>
      </Card>

      <Card variant="outlined" sx={buildEditorCardSx()}>
        <CardContent sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)' }}>
          {identityHeader('visual')}
          <Collapse in={visualIdentityExpanded}>
            <Box sx={{ display: 'grid', gap: 1.25, pt: 1.75 }}>
              {SHOW_LIVE2D_MODEL_FIELD && (
                <TextField
                  size="small"
                  label={i18n.language.startsWith('zh') ? '普通聊天 Live2D 模型' : 'Live2D model for chat'}
                  value={visualIdentity.live2dModelUrl || ''}
                  onChange={(event) => setVisualDraft((prev) => ({ ...prev, live2dModelUrl: event.target.value }))}
                  error={invalidLive2DModelUrl}
                  helperText={i18n.language.startsWith('zh')
                    ? '填写已部署的 .model3.json 入口。支持站内路径和 HTTPS 地址，留空使用头像。'
                    : 'Use a deployed .model3.json entry with a site path or HTTPS URL. Leave empty to use the avatar.'}
                  fullWidth
                />
              )}
              <TextField
                size="small"
                label={i18n.language.startsWith('zh') ? '形象描述' : 'Visual description'}
                placeholder={visualDescriptionExample}
                value={visualIdentity.description || ''}
                onChange={(e) => setVisualDraft((prev) => ({ ...prev, description: e.target.value }))}
                multiline
                minRows={3}
                maxRows={8}
                fullWidth
              />
              <TextField
                size="small"
                label={isZh ? '画面要求' : 'Image requirements'}
                placeholder={isZh ? '例如水彩画风，穿白衬衫站在窗边，柔和自然光，不要文字和水印。' : 'Watercolor, white shirt by a window, soft daylight, no lettering or watermark.'}
                value={visualRequirements}
                onChange={(event) => setVisualDraft(prev => ({ ...prev, styleHint: event.target.value, negativePrompt: '' }))}
                multiline
                minRows={2}
                maxRows={6}
                fullWidth
              />
            </Box>
          </Collapse>
          <CharacterSheets compact={!visualIdentityExpanded} identity={visualIdentity} busy={galleryBusy} generatingImage={generatingImage}
            onChange={patch => setVisualDraft(prev => ({ ...prev, ...patch }))}
            onGenerate={request => {
              setVisualIdentityExpanded(true);
              void handleGenerateVisualImage(undefined, '', false, false, request);
            }}
            onRename={async (id, label) => {
              if (initial?.id && !shouldSkipCloudSync() && !id.startsWith('local-')) {
                await api.updateCharacterVisualAsset(initial.id, id, { label });
              }
              commitSheets(items => items.map(item => item.id === id ? { ...item, label } : item));
            }}
            onDelete={async id => {
              await deleteRemoteAsset(id, visualIdentity.sheets?.find(item => item.id === id)?.url);
              commitSheets(items => items.filter(item => item.id !== id));
            }}
            onUpload={async (file, label) => {
              const dataUrl = await new Promise<string>((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(String(reader.result));
                reader.onerror = () => reject(reader.error);
                reader.readAsDataURL(file);
              });
              const item = initial?.id && !shouldSkipCloudSync()
                ? await api.createCharacterVisualAsset(initial.id, { dataUrl, label, source: 'sheet' })
                : { id: 'local-sheet-' + Date.now(), url: dataUrl, createdAt: Date.now(), mimeType: file.type };
              const uploaded = { ...item, label };
              if (!initial?.id) addSheet(uploaded);
              else useCharacterStore.getState().applyCharacterSheets(initial.id,
                [...(visualIdentity.sheets || []).filter(s => s.id !== uploaded.id), uploaded]);
            }} />
          <Collapse in={visualIdentityExpanded}>
            <Box sx={{ display: 'grid', gap: 1.25, pt: 1.25 }}>
              {visualImageTaskStatus === 'queued' || visualImageTaskStatus === 'running' ? (
                <Alert severity="info">{generatingSheet ? (isZh ? '正在生成角色设定卡…' : 'Generating character sheet…') : (isZh ? '正在生成形象图…' : 'Generating portrait…')}</Alert>
              ) : null}
              {(uploadingPortrait || !visionProfile) && (
                <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                  {uploadingPortrait ? (isZh ? '正在处理形象图…' : 'Processing portrait…')
                    : (isZh ? '未配置可读图模型，可在形象图菜单中手动填写画面描述。' : 'No vision model available. Add a description from the image menu.')}
                </Typography>
              )}
              {visualImagePlanWarning ? <Alert severity="warning">{visualImagePlanWarning}</Alert> : null}
              {visualImageTaskError ? <Alert severity="error">{visualImageTaskError}</Alert> : null}

              <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap' }}>
                <input
                  ref={visualAssetInputRef}
                  type="file"
                  accept="image/*"
                  hidden
                  onChange={(event) => void handleVisualAssetUpload(event.target.files?.[0] || null)}
                />
                <VisualAssetActions
                  mode={visualDialog}
                  onModeChange={setVisualDialog}
                  seed={selectedImageProfile?.imageCapabilities?.seed ? visualIdentity.seed ?? null : undefined}
                  onSeedChange={(seed) => setVisualDraft(prev => ({ ...prev, seed }))}
                  busy={generating || imageBusy || generatingVisualDescription || isSaving}
                  canCancel={Boolean(visualImageTaskId)}
                  onCancel={() => visualImageTaskId && avatarGenerationQueue.cancel(visualImageTaskId)}
                  onUpload={() => visualAssetInputRef.current?.click()}
                  primaryUrl={sheet?.url || primaryVisual?.url}
                  hasSheet={!!sheet}
                  twoImages={!initial && !sheet && !visualAssets.length}
                  useReferences={Boolean(visualIdentity.defaults?.useReferenceImages)}
                  onToggle={() => setVisualDraft((prev) => ({
                    ...prev,
                    defaults: { ...prev.defaults, useReferenceImages: !prev.defaults?.useReferenceImages },
                  }))}
                  disabledReason={variationDisabledReason}
                  onGeneratePortrait={() => void handleGenerateVisualImage()}
                  onGenerate={(direction, variation, portrait) => void handleGenerateVisualImage(undefined, direction, variation, portrait)}
                />
              </Box>
            </Box>
          </Collapse>
          {visualAssets.length ? (
            <Box sx={{ mt: 1.25 }}>
              <VisualAssetGallery compact={!visualIdentityExpanded} characterName={name} assets={visualAssets} busy={galleryBusy}
                onPrimary={handleSetPrimaryVisualAsset} onDescribe={handleDescribeVisualAsset} onDelete={handleDeleteVisualAsset} />
            </Box>
          ) : null}
        </CardContent>
      </Card>

      <Card variant="outlined" sx={buildEditorCardSx()}>
        <CardContent sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)' }}>
          {identityHeader('voice')}
          <Collapse in={voiceIdentityExpanded}>
            <Box sx={{ display: 'grid', gap: 1.25, pt: 1.75 }}>
              <TextField size="small" label={isZh ? '音色特征' : 'Voice traits'}
                placeholder={isZh ? '如：清亮、微哑、带气声' : 'e.g. clear, husky, breathy'}
                value={editingTraits ?? voiceTraits.join(isZh ? '、' : ', ')}
                onBlur={() => setEditingTraits(null)}
                onChange={(event) => {
                  const value = event.target.value;
                  matchRequest.current += 1;
                  setAssigningVoice(false);
                  setVoiceAssignmentError(null);
                  setEditingTraits(value);
                  const traits = value.split(/[,，、]/).map((item) => item.trim()).filter(Boolean);
                  setVoiceConfig((prev) => ({ ...prev, style: undefined, voiceProfile: { ...prev.voiceProfile, traits } }));
                }}
              />
              <ClickAwayListener onClickAway={closeVoiceList} mouseEvent="onPointerDown" touchEvent={false}>
              <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: 0.75, alignItems: 'start' }}>
                <Autocomplete
                  freeSolo
                  open={voiceListOpen}
                  onOpen={() => setVoiceListOpen(true)}
                  onClose={closeVoiceList}
                  getOptionKey={option => typeof option === 'string' ? option : option.id}
                  slotProps={{
                    paper: { sx: theme => ({
                      mt: 0.75, borderRadius: 2.5, backgroundImage: 'none',
                      bgcolor: theme.palette.mode === 'dark' ? 'rgba(23,25,35,.90)' : 'rgba(255,255,255,.88)',
                      backdropFilter: 'blur(22px) saturate(150%)', WebkitBackdropFilter: 'blur(22px) saturate(150%)',
                      border: '1px solid', borderColor: 'divider',
                      boxShadow: theme.palette.mode === 'dark' ? '0 20px 48px rgba(0,0,0,.48)' : '0 18px 42px rgba(15,23,42,.16)',
                    }) },
                    listbox: { sx: { p: 0.5, '& .MuiAutocomplete-option': { borderRadius: 1.5, px: 1.25, gap: 1 } } },
                  }}
                  renderOption={({ key, ...props }, option) => {
                    const source = voicePreviewSource(speechCatalog?.provider, option.trialUrl);
                    const phase = preview.state?.voice === option.id ? preview.state.phase : undefined;
                    const playing = phase === 'playing';
                    const action = playing ? (isZh ? '暂停' : 'Pause') : (isZh ? '试听' : 'Preview');
                    const tags = [option.gender === 'female' ? (isZh ? '女声' : 'Female') : option.gender === 'male' ? (isZh ? '男声' : 'Male') : '',
                      ...(option.traits || [])].filter(Boolean).join(' · ');
                    return <li key={key} {...props}>
                      <Box sx={{ flex: 1, minWidth: 0 }}>
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                          <Typography variant="body2" noWrap sx={{ flex: 1, minWidth: 0 }}>{option.name}</Typography>
                          <Typography variant="caption" color="text.secondary" sx={{ flexShrink: 0, fontSize: 11 }}>
                            {isZh ? '热度' : 'Popularity'} {option.heat ?? 0}
                          </Typography>
                          <IconButton size="small" color="primary" aria-label={action + ' ' + option.name}
                            disabled={source === null}
                            title={source === null ? (isZh ? '暂无官方样音' : 'No official sample available') : action}
                            onMouseDown={event => event.preventDefault()}
                            onClick={event => {
                              event.stopPropagation();
                              // Keep the list open while dismissing the touch keyboard.
                              if (window.matchMedia('(any-pointer: coarse)').matches) {
                                dismissingKeyboard.current = true;
                                voiceInput.current?.blur();
                                dismissingKeyboard.current = false;
                              }
                              if (phase !== 'loading' && source !== null) void preview.toggle(option.id, source);
                            }}
                            sx={{ width: 28, height: 28, flexShrink: 0, '& svg': { width: 16, height: 16 } }}>
                            {phase === 'loading' ? <CircularProgress size={16} /> : playing ? <VoicePauseIcon /> : <VoicePlayIcon />}
                          </IconButton>
                        </Box>
                        {tags && <Typography variant="caption" color="text.secondary" title={tags}
                          sx={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden',
                            overflowWrap: 'anywhere', whiteSpace: 'normal', lineHeight: 1.5, opacity: 0.85 }}>{tags}</Typography>}
                        {phase === 'error' && <Typography role="alert" variant="caption" color="error">{isZh ? '试听失败，请重试' : 'Preview failed. Retry.'}</Typography>}
                      </Box>
                    </li>;
                  }}
                  options={speechVoices}
                  value={speechVoices.find((voice) => voice.id === voiceConfig.voiceName) || (voiceConfig.voiceName ? { id: voiceConfig.voiceName, name: voiceConfig.role || voiceConfig.voiceName } as (typeof speechVoices)[number] : null)}
                  getOptionLabel={(option) => typeof option === 'string' ? option : option.name}
                  isOptionEqualToValue={(option, value) => option.id === (typeof value === 'string' ? value : value.id)}
                  onChange={(_event, value) => typeof value === 'string' ? chooseVoice(value) : chooseVoice(value?.id || '', value?.name)}
                  onInputChange={(_event, value, reason) => { if (reason === 'input') chooseVoice(value); }}
                  noOptionsText={isZh ? '没有符合条件的发音人' : 'No matching voices'}
                  filterOptions={(options, state) => {
                    const query = state.inputValue.trim().toLowerCase();
                    return options.filter(option => [option.name, option.id, option.gender, option.age, option.gender === 'female' ? '女声' : option.gender === 'male' ? '男声' : '',
                      ({ child: '儿童', young: '青年', adult: '成年', senior: '老年' } as Record<string, string>)[option.age || ''], ...(option.traits || [])]
                      .join(' ').toLowerCase().includes(query));
                  }}
                  loading={speechVoicesLoading}
                  disabled={!selectedTtsProfile}
                  renderInput={(params) => <TextField {...params} inputRef={voiceInput} size="small" label={isZh ? '发音人' : 'Voice'} placeholder={isZh ? '搜索或手动输入' : 'Search or enter ID'} helperText={!selectedTtsProfile ? (i18n.language.startsWith('zh') ? '请先在 AI模型 中选择语音合成模型' : 'Select a speech synthesis model in AI Models first') : undefined} />}
                />
                <Button size="small" variant="outlined" sx={{ minHeight: 40 }}
                  startIcon={assigningVoice || generatingVoiceProfile ? <CircularProgress size={14} /> : <AutoAwesomeIcon fontSize="small" />}
                  onClick={() => void handleGenerateVoiceProfile(true)} disabled={!canMatchVoice || generating}>
                  {isZh ? '自动匹配' : 'Match voice'}
                </Button>
              </Box>
              </ClickAwayListener>
              {catalogFailed && <Typography variant="caption" color="warning.main">{isZh ? '音色目录加载失败，可手动输入发音人或重新展开重试。' : 'Voice list unavailable. Enter a voice or reopen to retry.'}</Typography>}
              {selectedTtsProfile && !modelKey.endsWith(':seed3') && (
                <Box>
                  <Button size="small" color="inherit" aria-expanded={voiceAdvanced} onClick={() => setVoiceAdvanced(prev => !prev)}
                    endIcon={voiceAdvanced ? <ExpandLessIcon /> : <ExpandMoreIcon />} sx={{ color: 'text.secondary' }}>
                    {isZh ? '语速和音调' : 'Rate and pitch'}
                  </Button>
                  <Collapse in={voiceAdvanced}>
                    <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 0.75, pt: 1 }}>
                      <TextField size="small" label={i18n.language.startsWith('zh') ? '语速' : 'Rate'} placeholder="+0%" value={voiceConfig.rate || ''} onChange={(e) => setVoiceConfig((prev) => ({ ...prev, rate: e.target.value }))} />
                      <TextField size="small" label={i18n.language.startsWith('zh') ? '音调' : 'Pitch'} placeholder="0" helperText={i18n.language.startsWith('zh') ? '默认 0，常用 -2～+2' : 'Default 0, usually -2 to +2'} value={voiceConfig.pitch || ''} onChange={(e) => setVoiceConfig((prev) => ({ ...prev, pitch: e.target.value }))} />
                    </Box>
                  </Collapse>
                </Box>
              )}
              {voiceAssignmentError ? <Typography variant="caption" color="warning.main">{voiceAssignmentError}</Typography> : null}
            </Box>
          </Collapse>
        </CardContent>
      </Card>

      <Box sx={{ width: '100%' }}>
        <Card variant="outlined" sx={{ ...buildEditorCardSx(), cursor: 'pointer' }} onClick={openBubblePicker}>
          <CardContent sx={{ p: 1.5, display: 'grid', gap: 1.2, '&:last-child': { pb: 1.5 } }}>
            <Typography variant="body2" sx={{ fontWeight: 700 }}>{i18n.language.startsWith('zh') ? '气泡样式' : 'Bubble style'}</Typography>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25 }}>
              <CharacterAvatar character={avatarCharacter} sx={{ width: 28, height: 28, fontSize: 28 * 0.48, bgcolor: 'action.hover', color: 'inherit' }} />
              <Box sx={{ px: 1.5, py: 0.875, border: selectedBubblePreview.border, borderRadius: selectedBubblePreview.borderRadius, boxShadow: selectedBubblePreview.boxShadow, color: selectedBubblePreview.color, background: selectedBubblePreview.background, flex: 1, minWidth: 0 }}>
                <Typography variant="caption" sx={{ display: 'block', fontWeight: 600, opacity: 0.9 }}>{selectedBubbleStyle.name}</Typography>
                <Typography variant="body2" noWrap>{bubblePreviewText}</Typography>
              </Box>
              <IconButton size="small"><EditIcon fontSize="small" /></IconButton>
            </Box>
          </CardContent>
        </Card>
      </Box>

      {showSpeechStyle ? (
        <Card variant="outlined" sx={buildEditorCardSx()}>
          <CardContent sx={{ display: 'grid', gap: 1.25 }}>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>{i18n.language.startsWith('zh') ? '发言风格' : 'Speech style'}</Typography>
            <Box>
              <Typography variant="caption" color="text.secondary">{i18n.language.startsWith('zh') ? '口头禅' : 'Catchphrases'}</Typography>
              {renderTagEditor(speechProfile?.catchphrases || [], (next) => setSpeechProfile((prev) => ({ ...(prev || { catchphrases: [], fillers: [], tabooPhrases: [], preferredOpeners: [], preferredClosers: [], sentenceLengthBias: 'mixed', questionBias: 50, sarcasmBias: 50 }), catchphrases: next })), i18n.language.startsWith('zh') ? '输入后回车' : 'Type and press Enter')}
            </Box>
            <Box>
              <Typography variant="caption" color="text.secondary">{i18n.language.startsWith('zh') ? '语气词' : 'Fillers'}</Typography>
              {renderTagEditor(speechProfile?.fillers || [], (next) => setSpeechProfile((prev) => ({ ...(prev || { catchphrases: [], fillers: [], tabooPhrases: [], preferredOpeners: [], preferredClosers: [], sentenceLengthBias: 'mixed', questionBias: 50, sarcasmBias: 50 }), fillers: next })), i18n.language.startsWith('zh') ? '输入后回车' : 'Type and press Enter')}
            </Box>
            <Box>
              <Typography variant="caption" color="text.secondary">{i18n.language.startsWith('zh') ? '避免表达' : 'Taboo phrases'}</Typography>
              {renderTagEditor(speechProfile?.tabooPhrases || [], (next) => setSpeechProfile((prev) => ({ ...(prev || { catchphrases: [], fillers: [], tabooPhrases: [], preferredOpeners: [], preferredClosers: [], sentenceLengthBias: 'mixed', questionBias: 50, sarcasmBias: 50 }), tabooPhrases: next })), i18n.language.startsWith('zh') ? '输入后回车' : 'Type and press Enter')}
            </Box>
            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'repeat(3, minmax(0, 1fr))' }, gap: 1 }}>
              <TextField size="small" select label={i18n.language.startsWith('zh') ? '句长偏好' : 'Sentence length'} value={speechProfile?.sentenceLengthBias || 'mixed'} onChange={(e) => setSpeechProfile((prev) => ({ ...(prev || { catchphrases: [], fillers: [], tabooPhrases: [], preferredOpeners: [], preferredClosers: [], sentenceLengthBias: 'mixed', questionBias: 50, sarcasmBias: 50 }), sentenceLengthBias: e.target.value as 'short' | 'mixed' | 'long' }))}>
                <MenuItem value="short">{i18n.language.startsWith('zh') ? '短句' : 'Short'}</MenuItem>
                <MenuItem value="mixed">{i18n.language.startsWith('zh') ? '混合' : 'Mixed'}</MenuItem>
                <MenuItem value="long">{i18n.language.startsWith('zh') ? '长句' : 'Long'}</MenuItem>
              </TextField>
              <TextField size="small" type="number" label={i18n.language.startsWith('zh') ? '提问倾向' : 'Question bias'} value={speechProfile?.questionBias ?? 50} onChange={(e) => setSpeechProfile((prev) => ({ ...(prev || { catchphrases: [], fillers: [], tabooPhrases: [], preferredOpeners: [], preferredClosers: [], sentenceLengthBias: 'mixed', questionBias: 50, sarcasmBias: 50 }), questionBias: Number(e.target.value) }))} />
              <TextField size="small" type="number" label={i18n.language.startsWith('zh') ? '阴阳倾向' : 'Sarcasm bias'} value={speechProfile?.sarcasmBias ?? 50} onChange={(e) => setSpeechProfile((prev) => ({ ...(prev || { catchphrases: [], fillers: [], tabooPhrases: [], preferredOpeners: [], preferredClosers: [], sentenceLengthBias: 'mixed', questionBias: 50, sarcasmBias: 50 }), sarcasmBias: Number(e.target.value) }))} />
            </Box>
          </CardContent>
        </Card>
      ) : null}

      <Stack spacing={1.5}>
        <Card variant="outlined" sx={buildEditorCardSx()}>
          <CardContent sx={{ display: 'grid', gap: 1.25 }}>
            <CollapsibleCardHeader title={isZh ? 'AI模型' : 'AI Models'} open={modelConfigExpanded}
              onToggle={() => setModelConfigExpanded((prev) => !prev)} />
            <Collapse in={modelConfigExpanded}>
              <Box sx={{ display: 'grid', gap: 1, pt: 0.5 }}>
                {MODEL_TYPE_ORDER.map((type) => (
                  <FormControl key={type} size="small" fullWidth>
                    <InputLabel id={`${modelLabelPrefix}-${type}`} shrink>{modelTypeLabels[type]}</InputLabel>
                    <Select
                      labelId={`${modelLabelPrefix}-${type}`}
                      displayEmpty
                      value={modelProfileIds[type] || ''}
                      label={modelTypeLabels[type]}
                      onChange={(e) => {
                        const nextValue = typeof e.target.value === 'string' ? e.target.value : '';
                        setModelProfileIds((prev) => ({
                          ...prev,
                          [type]: nextValue || null,
                        }));
                      }}
                    >
                      <MenuItem value="">{isZh ? '继承全局' : 'Inherit global'}</MenuItem>
                      {profilesByType[type].map((profile) => (
                        <MenuItem key={profile.id} value={profile.id}>{profile.name}</MenuItem>
                      ))}
                    </Select>
                  </FormControl>
                ))}
                <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'repeat(3, minmax(0, 1fr))' }, gap: 1 }}>
                  <FormControl size="small" fullWidth>
                    <InputLabel>{i18n.language.startsWith('zh') ? '发朋友圈' : 'Post moments'}</InputLabel>
                    <Select
                      value={generationPreferences.moments || 'follow_global'}
                      label={i18n.language.startsWith('zh') ? '发朋友圈' : 'Post moments'}
                      onChange={(e) => {
                        const value = (typeof e.target.value === 'string' ? e.target.value : 'follow_global') as CharacterGenerationOverride;
                        setGenerationPreferences((prev) => ({ ...prev, moments: value }));
                      }}
                    >
                      <MenuItem value="follow_global">{i18n.language.startsWith('zh') ? '跟随全局' : 'Follow global'}</MenuItem>
                      <MenuItem value="on">{i18n.language.startsWith('zh') ? '开启' : 'On'}</MenuItem>
                      <MenuItem value="off">{i18n.language.startsWith('zh') ? '关闭' : 'Off'}</MenuItem>
                    </Select>
                  </FormControl>
                  <FormControl size="small" fullWidth>
                    <InputLabel>{i18n.language.startsWith('zh') ? '主动陪伴' : 'Proactive care'}</InputLabel>
                    <Select
                      value={generationPreferences.companionship || 'follow_global'}
                      label={i18n.language.startsWith('zh') ? '主动陪伴' : 'Proactive care'}
                      onChange={(e) => {
                        const value = (typeof e.target.value === 'string' ? e.target.value : 'follow_global') as CharacterGenerationOverride;
                        setGenerationPreferences((prev) => ({ ...prev, companionship: value }));
                      }}
                    >
                      <MenuItem value="follow_global">{i18n.language.startsWith('zh') ? '跟随全局' : 'Follow global'}</MenuItem>
                      <MenuItem value="on">{i18n.language.startsWith('zh') ? '开启' : 'On'}</MenuItem>
                      <MenuItem value="off">{i18n.language.startsWith('zh') ? '关闭' : 'Off'}</MenuItem>
                    </Select>
                  </FormControl>
                  <FormControl size="small" fullWidth>
                    <InputLabel>{i18n.language.startsWith('zh') ? '写日记' : 'Write diaries'}</InputLabel>
                    <Select
                      value={generationPreferences.diaries || 'follow_global'}
                      label={i18n.language.startsWith('zh') ? '写日记' : 'Write diaries'}
                      onChange={(e) => {
                        const value = (typeof e.target.value === 'string' ? e.target.value : 'follow_global') as CharacterGenerationOverride;
                        setGenerationPreferences((prev) => ({ ...prev, diaries: value }));
                      }}
                    >
                      <MenuItem value="follow_global">{i18n.language.startsWith('zh') ? '跟随全局' : 'Follow global'}</MenuItem>
                      <MenuItem value="on">{i18n.language.startsWith('zh') ? '开启' : 'On'}</MenuItem>
                      <MenuItem value="off">{i18n.language.startsWith('zh') ? '关闭' : 'Off'}</MenuItem>
                    </Select>
                  </FormControl>
                </Box>
              </Box>
            </Collapse>
          </CardContent>
        </Card>
        <Card variant="outlined" sx={buildEditorCardSx()}>
          <CardContent sx={{ display: 'grid', gap: 0.5, '&:last-child': { pb: 2 } }}>
            <CollapsibleParamGroup
              title={isZh ? '交互权限' : 'Interaction permissions'}
              open={permissionsExpanded}
              onToggle={() => setPermissionsExpanded((prev) => !prev)}
              contentSx={{ display: 'grid', gap: 0.5, pl: 0, ml: 0, borderLeft: 'none' }}
            >
              <FormControlLabel control={<Switch checked={intervention.allowSpeakAs} onChange={(e) => setIntervention((prev) => ({ ...prev, allowSpeakAs: e.target.checked }))} />} label={i18n.language.startsWith('zh') ? '允许用户以该角色身份发言' : 'Allow speak as'} />
              <FormControlLabel control={<Switch checked={intervention.allowDirectorPrompt} onChange={(e) => setIntervention((prev) => ({ ...prev, allowDirectorPrompt: e.target.checked }))} />} label={i18n.language.startsWith('zh') ? '允许导演强制干预' : 'Allow director prompts'} />
              <FormControlLabel control={<Switch checked={intervention.allowPrivateThread} onChange={(e) => setIntervention((prev) => ({ ...prev, allowPrivateThread: e.target.checked }))} />} label={i18n.language.startsWith('zh') ? '允许参与角色私聊' : 'Allow character private chat'} />
            </CollapsibleParamGroup>
          </CardContent>
        </Card>
      </Stack>
      {onDelete ? (
        <Box sx={{ display: 'flex', justifyContent: 'flex-start', mt: 2 }}>
          <Button color="error" variant="outlined" onClick={onDelete} fullWidth sx={{ maxWidth: { sm: 260 }, justifyContent: 'center' }}>
            {deleteLabel || (i18n.language.startsWith('zh') ? '删除角色' : 'Delete character')}
          </Button>
        </Box>
      ) : null}
    </Box>
  );

  const behaviorTab = (
    <Box sx={{ display: 'grid', gap: 1.25 }}>
      {coreProfileCard}
      <Card variant="outlined" sx={buildEditorCardSx()}>
        <CardContent>
          <CollapsibleParamGroup title={t('character.personality')} open={personalityExpanded} onToggle={() => setPersonalityExpanded((prev) => !prev)} contentSx={{ pl: 0, ml: 0, borderLeft: 'none' }}>
            <Box>
              <PersonalitySliders values={personality} onChange={setPersonality} drift={initial?.personalityDrift} />
            </Box>
          </CollapsibleParamGroup>
        </CardContent>
      </Card>
      <Card variant="outlined" sx={buildEditorCardSx()}>
        <CardContent>
          <CollapsibleParamGroup title={behaviorGroups[0].title} open={socialExpanded} onToggle={() => setSocialExpanded((prev) => !prev)} contentSx={{ pl: 0, ml: 0, borderLeft: 'none' }}>
            <Box>
              <NumericSliders values={behavior} items={behaviorGroups[0].items} onChange={setBehavior} />
            </Box>
          </CollapsibleParamGroup>
        </CardContent>
      </Card>
      <Card variant="outlined" sx={buildEditorCardSx()}>
        <CardContent>
          <CollapsibleParamGroup title={behaviorGroups[1].title} open={discussionExpanded} onToggle={() => setDiscussionExpanded((prev) => !prev)} contentSx={{ pl: 0, ml: 0, borderLeft: 'none' }}>
            <Box>
              <NumericSliders values={behavior} items={behaviorGroups[1].items} onChange={setBehavior} />
            </Box>
          </CollapsibleParamGroup>
        </CardContent>
      </Card>
    </Box>
  );

  const runtimeTab = <Suspense fallback={<progress />}><RuntimeInsightsPanel character={runtimeCharacter} /></Suspense>;
  const availableTabs = useMemo(() => {
    return buildCharacterFormTabs({
      isEditingExistingCharacter,
      isZh: i18n.language.startsWith('zh'),
    });
  }, [i18n.language, isEditingExistingCharacter]);

  useEffect(() => {
    if (!availableTabs.some((item) => item.value === configTab)) {
      setConfigTab(0);
    }
  }, [availableTabs, configTab]);

  useEffect(() => {
    if (configTab === 6) onDiaryTabOpen?.();
  }, [configTab, onDiaryTabOpen]);

  const handleRegenerateBubble = async () => {
    if (!name.trim() || generating) return null;
    const textModelProfileId = modelProfileIds.text || null;
    const selectedProfile = settings.aiProfiles.find((profile) => profile.id === textModelProfileId) || getPreferredAIProfile(settings.aiProfiles, 'text') || settings.aiProfiles[0];
    if (!isAIProfileUsable(selectedProfile)) {
      setGenerateError(getGenerateNoKeyError(i18n.language));
      return null;
    }
    setGenerating(true);
    setGenerateError(null);
    try {
      const generated = await generateCharacterProfileDraft(selectedProfile, name.trim(), i18n.language.startsWith('zh') ? 'zh' : 'en');
      const nextBubbleStyleId = createCharacterBubbleStyleId();
      const nextBubbleStyle = { ...generated.bubbleStyle, id: nextBubbleStyleId };
      return nextBubbleStyle;
    } catch {
      setGenerateError(getGenerateError(i18n.language));
      return null;
    } finally {
      setGenerating(false);
    }
  };

  const regenerateBubbleLabel = i18n.language.startsWith('zh') ? 'AI生成' : 'AI generate';

  const avatarPlanResolving = !avatarTaskId && avatarTaskStatus === 'queued';
  const avatarGenerateLabel = avatarTaskId ? (isZh ? '取消' : 'Cancel')
    : avatarPlanResolving ? (isZh ? '设计中' : 'Designing') : (isZh ? '生成' : 'Generate');
  const canGenerateAvatar = canAutoGenerateAvatarDraft({ name, background });
  const avatarGenerateDisabledReason = !canGenerateImage ? (isZh ? '请先配置文生图模型' : 'Configure a text-to-image model first.')
    : !canGenerateAvatar ? (isZh ? '要先设置角色' : 'Set the character first') : '';

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.75, position: 'relative', flex: '1 0 auto', pb: configTab === AUTO_TAB ? 0 : 10 }}>
      <Box
        sx={buildFloatingTabContainerSx()}
      >
        <FloatingSegmentedTabs
          value={configTab}
          scrollContentToTopOnChange
          onChange={(nextTab) => {
            if (generating || isSaving) return;
            setTabTransitionDirection(resolveTabTransitionDirection(availableTabs.map((item) => item.value), configTab, nextTab));
            setConfigTab(nextTab);
          }}
          items={availableTabs}
        />
      </Box>

      {!initial?.id && (avatarBusy || imageBusy) && (
        <Alert severity="info">{isZh
          ? '保存后图片会在后台继续生成，未保存就离开会取消生成。'
          : 'Save to keep generating images in the background. Leaving without saving cancels generation.'}</Alert>
      )}
      <AnimatedTabContent
        value={configTab}
        direction={tabTransitionDirection}
        sx={configTab === AUTO_TAB ? {
          flex: '1 0 auto', display: 'grid',
          '& > div, & > div > div': { display: 'grid' },
        } : undefined}
      >
        {configTab === AUTO_TAB && (
          <Card variant="outlined" sx={{ ...buildEditorCardSx(), display: 'flex', minWidth: 0 }}>
            <CardContent sx={{ display: 'flex', flexDirection: 'column', flex: 1, gap: 1.5, minWidth: 0 }}>
              <Typography component="label" htmlFor={modelLabelPrefix + '-request'} variant="h6" sx={{ fontWeight: 700 }}>
                {isZh ? '你想创建一个怎样的角色？' : 'Who would you like to create?'}
              </Typography>
              <TextField
                id={modelLabelPrefix + '-request'}
                placeholder={isZh ? '输入名字或角色设定，例如身份、性格、经历和你们的关系。' : 'Enter a name or define their identity, personality, history and relationship to you.'}
                multiline fullWidth disabled={generating} value={description}
                sx={{ flex: '1 0 auto', '& .MuiInputBase-root': { flex: '1 0 auto', alignItems: 'stretch' } }}
                slotProps={{ input: { inputComponent: 'textarea' }, htmlInput: { rows: 5 } }}
                onChange={(event) => { setDescription(event.target.value); setAutoError(null); }}
              />
              {allowDraftImages && <DraftReferenceImages images={references} busy={generating || imageBusy}
                loading={readingImages} zh={isZh} onChange={setDraftImages} onLoading={setReadingImages} />}
              {needsVisionModel && (visionProfiles.length ? (
                <TextField select size="small" fullWidth label={isZh ? '本次读图与生成角色的模型' : 'Vision model for this draft'}
                  value={draftTextProfile?.id || ''} onChange={event => setVisionProfileId(event.target.value)}
                  disabled={generating || imageBusy} helperText={!draftTextProfile && (isZh ? '当前文本模型无法识别这些参考图，请选择支持读图的模型。' : 'Select a model that can read these images.')}>
                  {visionProfiles.map(profile => <MenuItem key={profile.id} value={profile.id}>{profile.name}</MenuItem>)}
                </TextField>
              ) : <Alert severity="warning">{references.length === 1
                ? (isZh ? '请在 AI 模型设置中添加或启用支持看图的文本模型。' : 'Add or enable a vision model in AI model settings.')
                : (isZh ? `请使用支持同时查看 ${references.length} 张图片的文本模型。` : `Choose a vision model that accepts ${references.length} images together.`)}</Alert>)}
              {tooManyReferences && <Alert severity="warning">{sheetLimit
                ? (isZh ? '当前生图模型只支持一张参考图，请减少图片或更换模型。' : 'This image model supports one reference. Remove images or switch models.')
                : (isZh ? '生成设定卡需要支持参考图的生图模型。' : 'Choose an image model that supports references to generate a sheet.')}</Alert>}
              {!references.length && <Stack direction="row" sx={{ alignItems: 'center', minWidth: 0, gap: 1 }}>
                <CharacterExampleRow examples={examples} isZh={isZh} disabled={generating}
                  onChoose={(idea) => {
                    const prefix = lastExample.current && description.endsWith(lastExample.current)
                      ? description.slice(0, -lastExample.current.length) : description.trimEnd();
                    setDescription(prefix ? prefix.trimEnd() + '\n' + idea : idea);
                    lastExample.current = idea;
                    setAutoError(null);
                  }}
                />
                <Button size="small" sx={{ py: 0, minWidth: 0, flexShrink: 0, whiteSpace: 'nowrap' }} disabled={generating} onClick={() => setExamples(pickCharacterExamples(examples))}>
                  {isZh ? '换一批' : 'Shuffle'}
                </Button>
              </Stack>}
              <Box>
                <Stack direction="row" sx={{ flexWrap: 'wrap', columnGap: 2 }}>
                  <FormControlLabel disabled={!canGenerateImage || generating} label={createInitialSheet ? (isZh ? '生成设定卡和形象图（共 2 张）' : 'Generate sheet and portrait (2 images)') : (isZh ? '生成形象图' : 'Generate portrait')}
                    control={<Checkbox checked={canGenerateImage && generateImage} onChange={(_, checked) => setGenerateImage(checked)} />} />
                  <FormControlLabel disabled={!canConfigureVoice || generating} label={isZh ? '配置语音' : 'Configure voice'}
                    control={<Checkbox checked={canConfigureVoice && configureVoice} onChange={(_, checked) => setConfigureVoice(checked)} />} />
                </Stack>
                {(!canConfigureVoice || !canGenerateImage) && (
                  <Typography variant="caption" color="text.secondary">
                    {isZh ? '在 AI 模型设置中配置对应的语音合成或文生图模型，即可启用灰色选项。' : 'Configure the corresponding speech synthesis or text-to-image model in AI settings to enable unavailable options.'}
                  </Typography>
                )}
              </Box>
              {autoError && <Alert severity="error">{autoError}</Alert>}
              {imageBusy && <Alert severity="info">{isZh ? '形象图正在生成，可在设定中查看或取消。' : 'Portrait in progress. View or cancel in Config.'}</Alert>}
              {!isAIProfileUsable(draftTextProfile) && !visionProfiles.length && (
                <Button color="error" size="small" sx={{ alignSelf: 'center' }}
                  onClick={() => navigate(buildSettingsPath({ tab: 'models', card: 'models' }))}>
                  {isZh ? '文字 AI 模型未配置，点击去配置' : 'No text AI model configured. Open model settings'}
                </Button>
              )}
              <Button variant="contained" size="large" onClick={() => void handleGenerate()} aria-label={generateAriaLabel}
                startIcon={generating ? <CircularProgress size={16} color="inherit" /> : <AutoAwesomeIcon />}
                disabled={draftBlocked || generating || avatarBusy || imageBusy || generatingVisualDescription || isSaving}>{generateLabel}</Button>
            </CardContent>
          </Card>
        )}
        {configTab === 0 ? settingTab : null}

        {configTab === 1 ? behaviorTab : null}

        {configTab === 2 ? <Suspense fallback={<progress />}><CharacterRelationshipInspector character={runtimeCharacter} /></Suspense> : null}

        {configTab === 3 ? (
          <Box sx={{ display: 'grid', gap: 2 }}>
            <Suspense fallback={<progress />}><CharacterMemoryInspector character={runtimeCharacter} /></Suspense>
            <Card variant="outlined">
              <CardContent>
                <CollapsibleParamGroup title={isZh ? '手动记忆设定' : 'Manual memory seeds'}
                  open={manualMemoryExpanded} onToggle={() => setManualMemoryExpanded(prev => !prev)}
                  contentSx={{ display: 'grid', gap: 1.5, mt: 1.5 }}>
                  <TextField
                    label={i18n.language.startsWith('zh') ? '短期记忆摘要' : 'Short-term summary'}
                    value={memory.shortTermSummary}
                    onChange={(e) => setMemory((prev) => ({ ...prev, shortTermSummary: e.target.value }))}
                    multiline
                    rows={3}
                    fullWidth
                  />
                  <Box>
                    <Typography variant="body2" sx={{ fontWeight: 500, mb: 1 }}>{i18n.language.startsWith('zh') ? '长期记忆' : 'Long-term memory'}</Typography>
                    {renderTagEditor(memory.longTerm, (next) => setMemory((prev) => ({ ...prev, longTerm: next })), i18n.language.startsWith('zh') ? '输入后回车' : 'Type and press Enter')}
                  </Box>
                  <Box>
                    <Typography variant="body2" sx={{ fontWeight: 500, mb: 1 }}>{i18n.language.startsWith('zh') ? '秘密' : 'Secrets'}</Typography>
                    {renderTagEditor(memory.secrets, (next) => setMemory((prev) => ({ ...prev, secrets: next })), i18n.language.startsWith('zh') ? '输入后回车' : 'Type and press Enter')}
                  </Box>
                  <Box>
                    <Typography variant="body2" sx={{ fontWeight: 500, mb: 1 }}>{i18n.language.startsWith('zh') ? '执念 / 禁区 / 用户记忆' : 'Obsessions / taboo / user memory'}</Typography>
                    <Stack spacing={1.25}>
                      {renderTagEditor(memory.obsessions, (next) => setMemory((prev) => ({ ...prev, obsessions: next })), i18n.language.startsWith('zh') ? '执念，输入后回车' : 'Obsessions, press Enter')}
                      {renderTagEditor(memory.tabooTopics, (next) => setMemory((prev) => ({ ...prev, tabooTopics: next })), i18n.language.startsWith('zh') ? '禁区话题，输入后回车' : 'Taboo topics, press Enter')}
                      {renderTagEditor(memory.userMemories, (next) => setMemory((prev) => ({ ...prev, userMemories: next })), i18n.language.startsWith('zh') ? '用户相关记忆，输入后回车' : 'User memories, press Enter')}
                    </Stack>
                  </Box>
                </CollapsibleParamGroup>
              </CardContent>
            </Card>
          </Box>
        ) : null}

        {configTab === 4 ? runtimeTab : null}

        {configTab === 5 ? (
          calendarContext ? (
            <WorldCalendarPanel
              chats={calendarContext.chats}
              characters={calendarContext.characters}
              updateChat={calendarContext.updateChat}
              isZh={i18n.language.startsWith('zh')}
              actorId={calendarContext.actorId}
              title={i18n.language.startsWith('zh') ? '活动' : 'Activities'}
              showHeader
            />
          ) : null
        ) : null}

        {configTab === 6 ? (
          <Box sx={{ display: 'grid', gap: 1.5 }}>
            <ArtifactCalendarReader
              items={diaryEntries}
              deletedItems={deletedDiaryEntries}
              language={i18n.language}
              paperVariant={settings.artifactAppearance.paperVariant}
              readerHeight={artifactReaderHeight}
              countUnit={i18n.language.startsWith('zh') ? '篇' : ''}
              emptyTitle={i18n.language.startsWith('zh') ? '暂无日记' : 'No diary entries yet'}
              emptyDescription=""
              getMeta={(item) => item.dateKey || new Date(item.createdAt).toLocaleDateString(i18n.language.startsWith('zh') ? 'zh-CN' : 'en-US')}
              onRegenerateDebug={settings.developerMode ? handleRegenerateDiaryDebug : undefined}
              onRead={markArtifactRead}
              onEnsureDetail={ensureArtifactDetail}
            />
          </Box>
        ) : null}
      </AnimatedTabContent>
      {editMenu && (
        <Menu anchorEl={editMenu.anchor} open onClose={editMenu.close}>
          <MenuItem disabled={shareDisabled} onClick={() => void shareCard(false)}>{isZh ? '导出角色卡（PNG）' : 'Export character card (PNG)'}</MenuItem>
          <MenuItem disabled={shareDisabled} onClick={() => void shareCard(true)}>{isZh ? '复制角色卡' : 'Copy character card'}</MenuItem>
          {editMenu.onMarket && <MenuItem onClick={editMenu.onMarket}>提交角色到市场</MenuItem>}
        </Menu>
      )}
      <AppSnackbar open={!!cardNotice} message={cardNotice?.message} severity={cardNotice?.severity}
        autoHideDuration={exportingCard ? null : 3500} onClose={() => { if (!exportingCard) setCardNotice(null); }} />
      {batchMenu && (
        <Menu anchorEl={batchMenu.anchor} open onClose={batchMenu.close}>
          <MenuItem disabled={generating || avatarBusy || imageBusy || readingImages || isSaving} onClick={() => {
            batchMenu.close();
            navigate('/characters/batch-generate', { state: { description } });
          }}>
            {isZh ? '批量生成角色' : 'Generate multiple characters'}
          </MenuItem>
        </Menu>
      )}

      <ConfirmDialog
        open={confirmReplace}
        title={isZh ? '替换当前角色草稿？' : 'Replace this draft?'}
        message={isZh ? '生成后会替换角色名、基本资料、人格、气泡和形象描述。已添加的参考图会保留。' : 'Generation replaces the name, profile, persona, bubble style and appearance description. Reference images are kept.'}
        onCancel={() => setConfirmReplace(false)}
        onConfirm={() => { setConfirmReplace(false); return handleGenerate(true); }}
      />
      <Dialog open={avatarPickerOpen && visualDialog !== 'avatar'} onClose={() => setAvatarPickerOpen(false)} maxWidth="xs" fullWidth>
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          {t('character.avatar')}
          <Button size="small" onClick={() => setAvatarPickerOpen(false)}>{isZh ? '完成' : 'Done'}</Button>
        </DialogTitle>
        <DialogContent>
          <Stack direction="row" spacing={2} sx={{ alignItems: 'center', mb: 2 }}>
            <CharacterAvatar character={avatarCharacter} sx={{ width: 72, height: 72, fontSize: 72 * 0.48, bgcolor: 'action.hover', color: 'inherit' }} />
            <Stack spacing={0.75} sx={{ minWidth: 0 }}>
              <FormControlLabel
                label={isZh ? '使用主形象图' : 'Use primary portrait'}
                control={<Switch size="small" checked={usePrimaryAsAvatar && Boolean(primaryVisual?.url || imageBusy)}
                  disabled={avatarControlsBusy}
                  onChange={(_, checked) => handlePrimaryAvatarChange(checked)} />}
              />
              <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 1 }}>
                <Button component="label" size="small" variant="outlined" disabled={avatarControlsBusy}>
                  {isZh ? '上传' : 'Upload'}
                  <input type="file" accept="image/*" hidden disabled={avatarControlsBusy} onChange={(event) => {
                    handleAvatarUpload(event.target.files?.[0]);
                    event.target.value = '';
                  }} />
                </Button>
                <Tooltip title={!avatarTaskId ? avatarGenerateDisabledReason : ''}>
                  <Box component="span">
                    <Button size="small" variant="outlined" onClick={() => void handleAvatarAutoGenerate()}
                      disabled={avatarPlanResolving || (!avatarTaskId && (!!avatarGenerateDisabledReason || generating || generatingVisualDescription))}>
                      {avatarGenerateLabel}
                    </Button>
                  </Box>
                </Tooltip>
              </Stack>
            </Stack>
          </Stack>
          {!primaryVisual?.url && (generatingVisualDescription || imageBusy || visualImageTaskError) && (
            <Typography variant="caption" color={visualImageTaskError ? 'error' : 'text.secondary'} sx={{ display: 'block', mb: 1 }}>
              {visualImageTaskError || (generatingVisualDescription
                ? (isZh ? '正在生成形象描述…' : 'Generating visual description…')
                : (isZh ? '正在生成形象图…' : 'Generating portrait…'))}
            </Typography>
          )}
          {avatarTaskStatus === 'running' ? (
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>
              {i18n.language.startsWith('zh') ? '正在生成头像…' : 'Generating avatar...'}
            </Typography>
          ) : null}
          {avatarTaskStatus === 'queued' ? (
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>
              {i18n.language.startsWith('zh') ? '头像已加入队列，等待开始…' : 'Avatar queued and waiting to start...'}
            </Typography>
          ) : null}
          {avatarTaskError ? (
            <Typography variant="caption" color="error" sx={{ display: 'block', mb: 1 }}>
              {avatarTaskError}
            </Typography>
          ) : null}
          <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0, 1fr))', gap: 1 }}>
            {AVATAR_OPTIONS.map((emoji) => (
              <Box key={emoji} component="button" type="button" disabled={avatarControlsBusy}
                onClick={() => { chooseCustomAvatar(emoji); setAvatarPickerOpen(false); }}
                sx={buildAvatarOptionSx(!usePrimaryAsAvatar && customAvatar === emoji)}>{emoji}</Box>
            ))}
          </Box>
        </DialogContent>
      </Dialog>

      <BubbleStylePickerDialog
        open={bubblePickerOpen}
        title={i18n.language.startsWith('zh') ? '角色气泡' : 'Character bubble'}
        valueStyleId={bubbleStyleId}
        valueStyle={bubbleStyle}
        customStyles={customBubbleStyles}
        allCharacters={characters}
        character={avatarCharacter}
        previewText={bubblePreviewText}
        inlineError={inlineError}
        generateLabel={regenerateBubbleLabel}
        generateDisabled={!name.trim() || generating}
        onGenerateStyle={handleRegenerateBubble}
        onClose={() => setBubblePickerOpen(false)}
        onConfirm={(styleId, style) => {
          setBubbleStyleId(styleId);
          setBubbleStyle({ ...style, id: styleId });
          setBubblePickerOpen(false);
        }}
        onCustomStylesChange={settings.setCustomBubbleStyles}
      />

      {configTab !== AUTO_TAB && <ViewportFab
        icon={isSaving ? <CircularProgress size={20} color="inherit" /> : <SaveIcon fontSize="small" />}
        label={t('character.save')}
        ariaLabel={t('character.save')}
        onClick={handleSubmit}
        disabled={!name.trim() || generating || generatingVisualDescription || uploadingPortrait || isSaving || invalidLive2DModelUrl}
        sx={{ position: 'fixed', right: { xs: 24, sm: 32, md: 36 }, bottom: { xs: 24, sm: 32, md: 36 } }}
        expandedWidth={132}
      />}
    </Box>
  );
}
