import type { GroupChat, StoryBeatKind, StoryChoicePolicy, StoryCurrentSceneState } from '../types/chat';
import type { AICharacter } from '../types/character';
import type { Message, NarrativeBlock, NarrativeTurnMetadata, StoryAssetMetadata, StoryChoiceSuggestion, StoryEvent } from '../types/message';
import { logDeveloperDiagnostic } from './developerDiagnostics';
import { normalizeStoryChoiceSuggestions } from './storyChoices';

const MAX_CHOICES = 4;
const STORY_ASSET_LIMIT = 6;
const STORY_ASSET_TEXT_LIMIT = 56;
const CHAPTER_MEMORY_LIMIT = 260;

export interface StoryBeatPlan {
  beatKind: StoryBeatKind;
  choicePolicy: StoryChoicePolicy;
  reason: string;
}

export interface StoryContinuationState {
  lastVisibleBeat: string;
  lastSpokenLine: string;
  entryInstruction: string;
  rhythmNotes: string[];
}

export interface StoryContinuationQuality {
  ok: boolean;
  labels: string[];
  gaps: string[];
  message?: string;
}

export interface StoryAssetPatch {
  currentScene?: StoryCurrentSceneState | null;
  openQuestions: string[];
  clues: string[];
  stakes: string[];
  relationshipShifts: string[];
  chapterMemory: string;
  storyGoal?: string;
  storySituation?: string;
}

export interface NormalizeStoryEventsOptions {
  previousMessages?: Array<Pick<Message, 'content' | 'metadata' | 'senderId' | 'senderName' | 'type'>>;
}

function compactText(value: unknown, max = 1200) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, max).trim();
}

function normalizeStoryChoices(value: unknown): StoryChoiceSuggestion[] {
  return normalizeStoryChoiceSuggestions(value).slice(0, MAX_CHOICES);
}

function normalizeStringList(value: unknown, maxItems = 4, maxLength = 60) {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const items: string[] = [];
  for (const item of value) {
    const text = compactText(item, maxLength);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    items.push(text);
    if (items.length >= maxItems) break;
  }
  return items;
}

function normalizeRepeatText(text: string) {
  return text
    .replace(/\s+/g, '')
    .replace(/[，。！？、；：“”"'‘’（）()[\]{}《》<>…—\-.,!?;:]/g, '')
    .trim();
}

function buildNgrams(text: string, size = 3) {
  const grams = new Set<string>();
  if (text.length <= size) {
    if (text) grams.add(text);
    return grams;
  }
  for (let index = 0; index <= text.length - size; index += 1) {
    grams.add(text.slice(index, index + size));
  }
  return grams;
}

function textSimilarity(left: string, right: string) {
  const a = buildNgrams(normalizeRepeatText(left));
  const b = buildNgrams(normalizeRepeatText(right));
  if (!a.size || !b.size) return 0;
  let overlap = 0;
  a.forEach((gram) => {
    if (b.has(gram)) overlap += 1;
  });
  return overlap / Math.min(a.size, b.size);
}

function splitDistinctiveStoryFragments(text: string) {
  return (text.match(/[^。！？!?；;\n]+[。！？!?；;]?/g) || [text])
    .map((part) => normalizeRepeatText(part))
    .filter((part) => part.length >= 18);
}

function sharesDistinctiveStoryFragment(text: string, previous: string) {
  const fragments = splitDistinctiveStoryFragments(text);
  const previousFragments = splitDistinctiveStoryFragments(previous);
  if (!fragments.length || !previousFragments.length) return false;
  return fragments.some((fragment) => previousFragments.some((previousFragment) => (
    fragment.includes(previousFragment)
    || previousFragment.includes(fragment)
    || textSimilarity(fragment, previousFragment) >= 0.94
  )));
}

function isNearDuplicateStoryText(text: string, previousTexts: string[], minLength = 28) {
  const normalized = normalizeRepeatText(text);
  if (normalized.length < minLength) return false;
  return previousTexts.some((previous) => {
    const previousNormalized = normalizeRepeatText(previous);
    if (previousNormalized.length < minLength) return false;
    if (previousNormalized.includes(normalized) || normalized.includes(previousNormalized)) return true;
    if (previousNormalized.slice(0, 36) === normalized.slice(0, 36)) return true;
    if (sharesDistinctiveStoryFragment(normalized, previousNormalized)) return true;
    return textSimilarity(normalized, previousNormalized) >= 0.9;
  });
}

function isShortExactDuplicateStoryText(text: string, previousTexts: string[], minLength = 6) {
  const normalized = normalizeRepeatText(text);
  if (normalized.length < minLength) return false;
  return previousTexts.some((previous) => normalizeRepeatText(previous) === normalized);
}

function isAuthorNoteStoryText(text: string) {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return false;
  return [
    /^(接下来|下一步|后续|本轮|这一轮|这一段|本段)(?:的)?(?:剧情|故事|叙事|场景|内容|走向|分支|节拍)?(?:会|将|应该|需要|可以|要)/,
    /^(剧情|故事|叙事|场景|分支|节拍)(?:走向|安排|设计|说明|分析|总结|规划|目标|方向)/,
    /^(作者|编剧|导演|系统|旁白)(?:说明|提示|分析|安排|规划)/,
    /^(选择后|用户选择后)(?:剧情|故事|叙事|场景)?(?:会|将|应该|需要)/,
  ].some((pattern) => pattern.test(normalized));
}

function collectHistoricalStoryText(message: Pick<Message, 'content' | 'metadata'>) {
  const blocks = message.metadata?.narrativeTurn?.blocks || [];
  const blockTexts = blocks
    .filter((block) => block.displayMode !== 'hidden' && block.displayMode !== 'system_panel' && block.displayMode !== 'choice_card')
    .map((block) => compactText(block.text, 1200))
    .filter(Boolean);
  const content = compactText(message.content, 1200);
  return Array.from(new Set([...blockTexts, content])).filter(Boolean);
}

function collectHistoricalSpeechTextsByActor(messages: NormalizeStoryEventsOptions['previousMessages']) {
  const speechTextsByActor = new Map<string, string[]>();
  for (const message of messages || []) {
    const blocks = message.metadata?.narrativeTurn?.blocks || [];
    for (const block of blocks) {
      if (block.actorKind !== 'character' || block.displayMode !== 'bubble') continue;
      const speakerKey = block.characterId || block.actorId || block.actorName || 'unknown';
      const text = compactText(block.text, 600);
      if (!text) continue;
      speechTextsByActor.set(speakerKey, [...(speechTextsByActor.get(speakerKey) || []), text]);
    }
    if (message.type === 'ai' && !blocks.length) {
      const text = compactText(message.content, 600);
      if (!text) continue;
      const speakerKey = message.senderId || message.senderName || 'unknown';
      speechTextsByActor.set(speakerKey, [...(speechTextsByActor.get(speakerKey) || []), text]);
    }
  }
  return speechTextsByActor;
}

function collectHistoricalSpeechTexts(messages: NormalizeStoryEventsOptions['previousMessages']) {
  return Array.from(collectHistoricalSpeechTextsByActor(messages).values()).flat();
}

function extractChoiceExecutionText(text: string) {
  const normalized = compactText(text, 160);
  if (!normalized) return '';
  const afterColon = normalized.split(/[：:]/).slice(1).join('：').trim();
  return afterColon || normalized
    .replace(/^(让|叫|请)?[^，。！？!?：:]{1,12}(追问|询问|逼问|质问|检查|搜查|查看|护住|离开|进入|打开|避开|留下)/, '')
    .trim();
}

function collectLatestSelectedChoiceEchoTexts(messages: NormalizeStoryEventsOptions['previousMessages']) {
  const latestSelection = (messages || [])
    .filter((message) => !('isDeleted' in message) || !(message as Message).isDeleted)
    .slice()
    .reverse()
    .find((message) => message.metadata?.storyChoiceSelection);
  const selection = latestSelection?.metadata?.storyChoiceSelection;
  if (!selection) return [];
  return Array.from(new Set([
    extractChoiceExecutionText(String(selection.label || '')),
    extractChoiceExecutionText(String(selection.prompt || '')),
  ].filter((item) => normalizeRepeatText(item).length >= 6)));
}

function isSelectedChoiceEchoAfterConsequence(text: string, selectedChoiceTexts: string[], visibleEventCount: number) {
  if (visibleEventCount <= 0) return false;
  const normalizedText = normalizeRepeatText(text);
  if (normalizedText.length < 6) return false;
  return selectedChoiceTexts.some((choiceText) => {
    const normalizedChoice = normalizeRepeatText(choiceText);
    if (normalizedChoice.length < 6) return false;
    return normalizedText.includes(normalizedChoice)
      || normalizedChoice.includes(normalizedText)
      || textSimilarity(normalizedText, normalizedChoice) >= 0.88;
  });
}

export function normalizeStoryEvents(value: unknown, options: NormalizeStoryEventsOptions = {}): StoryEvent[] {
  if (!Array.isArray(value)) return [];
  const events: StoryEvent[] = [];
  const narrationTexts: string[] = (options.previousMessages || [])
    .flatMap((message) => collectHistoricalStoryText(message));
  const speechTextsByActor = collectHistoricalSpeechTextsByActor(options.previousMessages);
  const roomSpeechTexts = collectHistoricalSpeechTexts(options.previousMessages);
  const selectedChoiceEchoTexts = collectLatestSelectedChoiceEchoTexts(options.previousMessages);
  let visibleEventCount = 0;
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const type = item.type;
    if (type === 'narration') {
      const text = compactText(item.text, 1600);
      if (text && !isAuthorNoteStoryText(text) && !isNearDuplicateStoryText(text, narrationTexts)) {
        events.push({ type, text });
        narrationTexts.push(text);
        visibleEventCount += 1;
      }
      continue;
    }
    if (type === 'speech') {
      const text = compactText(item.text, 600);
      if (!text) continue;
      if (isSelectedChoiceEchoAfterConsequence(text, selectedChoiceEchoTexts, visibleEventCount)) continue;
      const characterId = compactText(item.characterId, 80) || compactText(item.actorId, 80);
      const speakerName = compactText(item.speakerName, 80) || compactText(item.actorName, 80);
      const speakerKey = characterId || speakerName || 'unknown';
      const previousSpeechTexts = speechTextsByActor.get(speakerKey) || [];
      if (
        isShortExactDuplicateStoryText(text, previousSpeechTexts)
        || isShortExactDuplicateStoryText(text, roomSpeechTexts)
        || isNearDuplicateStoryText(text, previousSpeechTexts, 12)
        || isNearDuplicateStoryText(text, roomSpeechTexts, 18)
      ) continue;
      speechTextsByActor.set(speakerKey, [...previousSpeechTexts, text]);
      roomSpeechTexts.push(text);
      events.push({
        type,
        text,
        characterId: characterId || undefined,
        speakerName: speakerName || undefined,
      });
      visibleEventCount += 1;
      continue;
    }
    if (type === 'choice_point') {
      const choices = normalizeStoryChoices(item.choices);
      if (choices.length >= 2) events.push({ type, choices });
      continue;
    }
    if (type === 'chapter_update') {
      const title = compactText(item.title, 32);
      const summary = compactText(item.summary, 240);
      const status = item.status === 'completed' ? 'completed' : item.status === 'active' ? 'active' : undefined;
      const keyChoices = normalizeStringList(item.keyChoices, 6, 80);
      const startNewChapter = item.startNewChapter === true;
      if (title || summary || status || keyChoices.length || startNewChapter) {
        events.push({
          type,
          ...(title ? { title } : {}),
          ...(summary ? { summary } : {}),
          ...(status ? { status } : {}),
          ...(keyChoices.length ? { keyChoices } : {}),
          ...(startNewChapter ? { startNewChapter } : {}),
        });
      }
    }
  }
  return events;
}

export function hasVisibleStoryEvents(value: unknown) {
  return normalizeStoryEvents(value).some((event) => event.type === 'narration' || event.type === 'speech');
}

export function getStoryChoicesFromEvents(events: StoryEvent[]): StoryChoiceSuggestion[] {
  const seen = new Set<string>();
  const choices: StoryChoiceSuggestion[] = [];
  for (const event of events) {
    if (event.type !== 'choice_point') continue;
    for (const choice of normalizeStoryChoices(event.choices)) {
      if (seen.has(choice.label)) continue;
      seen.add(choice.label);
      choices.push(choice);
      if (choices.length >= MAX_CHOICES) return choices;
    }
  }
  return choices;
}

export function getStoryChapterUpdateFromEvents(events: StoryEvent[]) {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event.type !== 'chapter_update') continue;
    return {
      title: event.title?.trim() || '',
      summary: event.summary?.trim() || '',
      status: event.status,
      startNewChapter: event.startNewChapter === true,
      keyChoices: event.keyChoices || [],
    };
  }
  return null;
}

function findCharacterLabel(event: StoryEvent, characters: AICharacter[]) {
  if (event.characterId) {
    const character = characters.find((item) => item.id === event.characterId);
    if (character?.name) return character.name;
  }
  return event.speakerName || event.characterId || '角色';
}

function normalizeStoryActorName(value?: string) {
  return (value || '')
    .replace(/[（(][^）)]{0,24}[）)]/g, '')
    .replace(/\s+/g, '')
    .trim()
    .toLowerCase();
}

function resolveStoryEventSpeaker(event: StoryEvent, characters: AICharacter[]) {
  const characterId = event.characterId?.trim() || '';
  const speakerName = event.speakerName?.trim() || '';
  const candidates = [characterId, speakerName].map(normalizeStoryActorName).filter(Boolean);
  const isNarrator = candidates.some((item) => item === normalizeStoryActorName('旁白') || item === 'narrator');
  if (isNarrator || !characterId && !speakerName) return null;
  const character = characters.find((item) => item.id === characterId)
    || characters.find((item) => candidates.includes(normalizeStoryActorName(item.name)));
  if (character) return character;
  logDeveloperDiagnostic('story-reader:unknown-speech-actor', {
    actorId: characterId || null,
    actorName: speakerName || null,
    textLength: event.text?.length || 0,
    knownCharacterCount: characters.length,
  }, 'warn');
  return null;
}

export function buildStoryEventsVisibleText(events: StoryEvent[], characters: AICharacter[]) {
  return events
    .flatMap((event) => {
      if (event.type === 'narration') return event.text?.trim() ? [event.text.trim()] : [];
      if (event.type === 'speech') {
        const text = event.text?.trim();
        if (!text) return [];
        return [`${findCharacterLabel(event, characters)}：“${text.replace(/^["“]|["”]$/g, '')}”`];
      }
      return [];
    })
    .join('\n\n')
    .trim();
}

export function evaluateStoryEventQuality(events: StoryEvent[], storyAssets?: StoryAssetMetadata | null) {
  const normalized = normalizeStoryEvents(events);
  const visibleText = normalized
    .filter((event) => event.type === 'narration' || event.type === 'speech')
    .map((event) => event.text || '')
    .join(' ');
  const narrationCount = normalized.filter((event) => event.type === 'narration').length;
  const speechCount = normalized.filter((event) => event.type === 'speech').length;
  const choiceEvents = normalized.filter((event) => event.type === 'choice_point');
  const choices = choiceEvents.flatMap((event) => event.choices || []);
  const concreteSignals = storyAssets?.currentScene?.location || storyAssets?.currentScene?.summary ? 1 : 0;
  const hookSignals = (storyAssets?.openQuestions?.length || 0) + (storyAssets?.clues?.length || 0) + (storyAssets?.stakes?.length || 0);
  const relationshipSignals = storyAssets?.relationshipShifts?.length || 0;
  const labels = [
    narrationCount > 0 ? 'has_narration' : '',
    speechCount > 0 ? 'has_speech' : '',
    choices.length >= 2 ? 'has_choice_point' : '',
    concreteSignals > 0 ? 'concrete_scene' : '',
    hookSignals > 0 ? 'has_story_hook' : '',
    relationshipSignals > 0 ? 'has_relationship_pressure' : '',
    choices.length >= 2 && choices.every((choice) => choice.risk && choice.reward) ? 'choices_have_tradeoffs' : '',
  ].filter(Boolean);
  const gaps = [
    narrationCount > 0 ? '' : 'missing_narration',
    !visibleText || concreteSignals > 0 ? '' : 'weak_concrete_scene',
    hookSignals > 0 ? '' : 'missing_story_hook',
    speechCount > 0 ? '' : 'no_character_speech',
    choices.length && choices.length < 2 ? 'too_few_choices' : '',
    choices.length >= 2 && choices.some((choice) => !choice.risk || !choice.reward) ? 'choice_tradeoff_missing' : '',
  ].filter(Boolean);
  const score = Math.max(0, Math.min(100, Math.round(
    (narrationCount > 0 ? 20 : 0)
    + (speechCount > 0 ? 12 : 0)
    + (concreteSignals > 0 ? 22 : 0)
    + (hookSignals > 0 ? 18 : 0)
    + (relationshipSignals > 0 ? 10 : 0)
    + (choices.length >= 2 ? 10 : 0)
    + (choices.length >= 2 && choices.every((choice) => choice.risk && choice.reward) ? 8 : 0)
  )));
  return { score, labels, gaps };
}

function normalizeContinuityText(value: string) {
  return normalizeRepeatText(value);
}

function getStoryContinuityVisibleEvents(events: StoryEvent[]) {
  return normalizeStoryEvents(events)
    .filter((event) => event.type === 'narration' || event.type === 'speech')
    .map((event) => compactText(event.text || '', 800))
    .filter(Boolean);
}

function startsWithStoryRecap(text: string) {
  const normalized = text.replace(/\s+/g, ' ').trim();
  return [
    /^(前情|回顾|上回|上一节|此前|先前|前文|上一段|之前)(?:：|:|，|,|\s)/,
    /^(故事|剧情|这一章|本章)(?:从|开始于|发生在|讲到|来到|回到)/,
    /^(让我们|镜头|画面)(?:回到|来到|转向|重新)/,
    /^(大红喜帐|铜镜里|全京城都羡慕|直到成婚当晚)/,
  ].some((pattern) => pattern.test(normalized));
}

function repeatsLastVisibleBeat(visibleTexts: string[], state: StoryContinuationState) {
  const lastBeat = normalizeContinuityText(state.lastVisibleBeat);
  // A verbatim opening sentence is stronger evidence than a match anywhere in the scene.
  if (lastBeat.length >= 12 && visibleTexts[0]?.startsWith(state.lastVisibleBeat)
    && /[。！？!?]$/u.test(state.lastVisibleBeat)) return true;
  if (lastBeat.length < 18) return false;
  const joined = normalizeContinuityText(visibleTexts.join(''));
  if (!joined) return false;
  if (joined.includes(lastBeat)) return true;
  const first = normalizeContinuityText(visibleTexts[0] || '');
  return first.length >= 24 && textSimilarity(first, lastBeat) >= 0.9;
}

function repeatsInternalStoryBeat(visibleTexts: string[]) {
  const previousTexts: string[] = [];
  const previousFragments: string[] = [];
  for (const text of visibleTexts) {
    const normalized = normalizeContinuityText(text);
    if (normalized.length >= 24 && previousTexts.some((previous) => (
      previous.includes(normalized)
      || normalized.includes(previous)
      || (textSimilarity(normalized, previous) >= 0.72 && sharesDistinctiveStoryFragment(normalized, previous))
    ))) {
      return true;
    }
    const fragments = splitDistinctiveStoryFragments(text)
      .map((fragment) => normalizeContinuityText(fragment))
      .filter((fragment) => fragment.length >= 16);
    const localFragments: string[] = [];
    if (fragments.some((fragment) => {
      const repeated = localFragments.some((previous) => (
        previous.includes(fragment)
        || fragment.includes(previous)
        || textSimilarity(fragment, previous) >= 0.94
      ));
      localFragments.push(fragment);
      return repeated;
    })) {
      return true;
    }
    if (fragments.some((fragment) => previousFragments.some((previous) => (
      previous.includes(fragment)
      || fragment.includes(previous)
      || textSimilarity(fragment, previous) >= 0.94
    )))) {
      return true;
    }
    if (normalized) previousTexts.push(normalized);
    previousFragments.push(...fragments);
  }
  return false;
}

export function evaluateStoryContinuationQuality(events: StoryEvent[], state?: StoryContinuationState | null): StoryContinuationQuality {
  if (!state?.lastVisibleBeat && !state?.lastSpokenLine) {
    return { ok: true, labels: ['continuity_not_required'], gaps: [] };
  }
  const visibleTexts = getStoryContinuityVisibleEvents(events);
  if (!visibleTexts.length) {
    return { ok: false, labels: [], gaps: ['missing_visible_story_for_continuity'], message: '故事房连续性检查缺少可见正文。' };
  }
  const firstText = visibleTexts[0] || '';
  const labels: string[] = [];
  const gaps: string[] = [];
  if (!startsWithStoryRecap(firstText)) labels.push('starts_in_scene');
  if (state.lastVisibleBeat && !repeatsLastVisibleBeat(visibleTexts, state)) labels.push('does_not_repeat_last_beat');
  if (!repeatsInternalStoryBeat(visibleTexts)) labels.push('does_not_repeat_internal_beat');
  if (startsWithStoryRecap(firstText)) gaps.push('starts_with_recap_or_reset');
  if (repeatsLastVisibleBeat(visibleTexts, state)) gaps.push('repeats_last_visible_beat');
  if (repeatsInternalStoryBeat(visibleTexts)) gaps.push('repeats_internal_story_beat');
  const ok = gaps.length === 0;
  return {
    ok,
    labels,
    gaps,
    message: ok ? undefined : `故事房下一节没有按小说连续阅读接续：${gaps.join(', ')}。`,
  };
}

function storyEventToBlocks(event: StoryEvent, index: number, characters: AICharacter[]): NarrativeBlock[] {
  if (event.type === 'narration' && event.text?.trim()) {
    return [{
      id: `block-${index + 1}`,
      actorId: 'narrator',
      actorKind: 'narrator',
      kind: 'prose',
      displayMode: 'paragraph',
      text: event.text.trim(),
    }];
  }
  if (event.type === 'speech' && event.text?.trim()) {
    const character = resolveStoryEventSpeaker(event, characters);
    if (!character) {
      return [{
        id: `block-${index + 1}`,
        actorId: 'narrator',
        actorKind: 'narrator',
        kind: 'prose',
        displayMode: 'paragraph',
        text: event.text.trim(),
      }];
    }
    return [{
      id: `block-${index + 1}`,
      actorId: character.id,
      actorKind: 'character',
      kind: 'dialogue',
      displayMode: 'bubble',
      text: event.text.trim(),
      actorName: character.name,
      characterId: character.id,
    }];
  }
  return [];
}

export function buildNarrativeTurnFromStoryEvents(params: {
  conversation: GroupChat;
  events: StoryEvent[];
  characters: AICharacter[];
  phase?: string;
  turnKind?: NarrativeTurnMetadata['turnKind'];
}): NarrativeTurnMetadata | null {
  const blocks = params.events.flatMap((event, index) => storyEventToBlocks(event, index, params.characters));
  if (!blocks.length) return null;
  const phase = params.phase || params.conversation.scenarioState?.phase || 'scene';
  return {
    turnId: `${params.conversation.id}:${Date.now().toString(36)}`,
    turnKind: params.turnKind || (phase === 'branch' ? 'choice_prompt' : 'narrative_beat'),
    sceneId: String(params.conversation.scenarioState?.sceneId || 'main'),
    phase,
    povActorId: 'narrator',
    blocks,
  };
}

export function buildStoryReadingPanelBlock(params: {
  conversation: GroupChat;
  choices: StoryChoiceSuggestion[];
  id?: string;
}): NarrativeBlock | null {
  const choices = normalizeStoryChoiceSuggestions(params.choices);
  if (choices.length < 2) return null;
  const state = params.conversation.scenarioState;
  const recap = state?.chapterRecap;
  const latestChoice = state?.choiceHistory?.slice(-1)[0];
  const currentContext = [
    state?.currentScene?.summary,
    state?.currentScene?.visibleThreat,
    state?.storySituation,
    latestChoice?.impact,
    latestChoice?.outcome,
    ...(state?.openQuestions || []).slice(-2),
    ...(state?.clues || []).slice(-1),
  ].map((item) => compactStoryAssetText(item || '', 64)).filter(Boolean);
  const recapText = compactStoryAssetText(Array.from(new Set(currentContext)).slice(0, 3).join('；') || recap?.summary || '', 120);
  const stakes = [
    ...(state?.stakes || []).slice(-2),
    ...choices.flatMap((choice) => [choice.risk, choice.reward].filter(Boolean) as string[]),
  ].map((item) => compactStoryAssetText(item, 36)).filter(Boolean);
  const uniqueStakes = Array.from(new Set(stakes)).slice(0, 4);
  const lines = [
    '新的抉择点',
    recapText ? `前情：${recapText}` : '当前压力已经形成，下一步会改变这一章的走向。',
    uniqueStakes.length ? `取舍：${uniqueStakes.join(' / ')}` : '',
  ].filter(Boolean);
  return {
    id: params.id || 'story-reading-panel',
    actorId: 'narrator',
    actorKind: 'system',
    kind: 'system_note',
    displayMode: 'system_panel',
    text: lines.join('\n'),
  };
}

export function appendStoryReadingPanelBlock(params: {
  conversation: GroupChat;
  narrativeTurn: NarrativeTurnMetadata | null;
  choices: StoryChoiceSuggestion[];
}): NarrativeTurnMetadata | null {
  const turn = params.narrativeTurn;
  if (!turn) return null;
  if (turn.blocks.some((block) => block.displayMode === 'system_panel' && block.kind === 'system_note')) return turn;
  const block = buildStoryReadingPanelBlock({
    conversation: params.conversation,
    choices: params.choices,
    id: `${turn.turnId}:story-reading-panel`,
  });
  if (!block) return turn;
  return {
    ...turn,
    blocks: [...turn.blocks, block],
  };
}

export function getCurrentChoiceEpoch(conversation: GroupChat) {
  const explicit = Number(conversation.scenarioState?.choiceEpoch || 0);
  const branchEpochs = (conversation.scenarioState?.branches || []).map((branch) => Number(branch.choiceEpoch || 0));
  return Math.max(explicit, 1, ...branchEpochs);
}

function hasEnoughDecisionPressure(conversation: GroupChat) {
  const state = conversation.scenarioState;
  if (!state) return false;
  const pressureSignals = [
    state.currentScene?.visibleThreat,
    ...(state.openQuestions || []).slice(-2),
    ...(state.clues || []).slice(-2),
    ...(state.stakes || []).slice(-2),
    ...(state.relationshipShifts || []).slice(-2),
  ].map((item) => compactStoryAssetText(item || '', 36)).filter(Boolean);
  const hasScenePressure = Boolean(state.currentScene?.visibleThreat || state.stakes?.length);
  const hasActionAnchor = Boolean(state.clues?.length || state.openQuestions?.length || state.relationshipShifts?.length);
  return pressureSignals.length >= 3 && hasScenePressure && hasActionAnchor;
}

export function resolveStoryBeatPlan(conversation: GroupChat): StoryBeatPlan {
  const phase = conversation.scenarioState?.phase || 'scene';
  const sceneBeatCount = Number(conversation.scenarioState?.sceneBeatCount || 0);
  if (phase === 'choice') {
    return { beatKind: 'decision', choicePolicy: 'require', reason: 'runtime is waiting for user decision' };
  }
  if (phase === 'branch') {
    return { beatKind: 'consequence', choicePolicy: 'forbid', reason: 'resolve selected branch before opening another choice' };
  }
  if (sceneBeatCount <= 0) {
    return { beatKind: 'establish', choicePolicy: 'forbid', reason: 'establish scene before choices' };
  }
  if (sceneBeatCount === 1) {
    return { beatKind: 'pressure', choicePolicy: 'forbid', reason: 'build visible pressure before choices' };
  }
  if (sceneBeatCount >= 2 && hasEnoughDecisionPressure(conversation)) {
    return { beatKind: 'decision', choicePolicy: 'require', reason: 'visible story pressure is ready for a meaningful choice' };
  }
  if (sceneBeatCount >= 3) {
    return { beatKind: 'decision', choicePolicy: 'require', reason: 'enough setup beats have accumulated' };
  }
  return { beatKind: 'new_pressure', choicePolicy: 'allow', reason: 'new pressure may become a decision point' };
}

export function buildChoicePolicyPrompt(plan: StoryBeatPlan) {
  const common = [
    `Story beat plan: beatKind=${plan.beatKind}; choicePolicy=${plan.choicePolicy}; reason=${plan.reason}.`,
    'A choice_point is a chapter decision, not a routine chat button.',
    'Every choice_point choice should include label, prompt, intent, risk, and reward when possible.',
  ];
  if (plan.choicePolicy === 'forbid') {
    return [
      ...common,
      'Do not output storyEvents.choice_point in this beat.',
      'End with readable pressure, consequence, or an unresolved image instead of options.',
    ];
  }
  if (plan.choicePolicy === 'require') {
    return [
      ...common,
      'This beat must reach a real decision point and output exactly one storyEvents.choice_point with 2-4 concrete choices.',
      'Before the choice_point, make the pressure visible in narration or consequential speech.',
      'Each choice must involve a different cost, risk, or likely reward.',
    ];
  }
  return [
    ...common,
    'Output storyEvents.choice_point only if the current beat has visibly created incompatible actions or stakes.',
    'If the pressure is not concrete yet, continue the scene without choices.',
  ];
}

export function compactStoryAssetText(text: string, max = STORY_ASSET_TEXT_LIMIT) {
  const normalized = text
    .replace(/\s+/g, ' ')
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .trim();
  if (!normalized) return '';
  return normalized.length > max ? `${normalized.slice(0, max - 1).trimEnd()}…` : normalized;
}

function mergeStoryAssetList(existing: string[] | undefined, additions: string[], limit = STORY_ASSET_LIMIT) {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const item of [...(existing || []), ...additions]) {
    const compact = compactStoryAssetText(item);
    if (!compact || seen.has(compact)) continue;
    seen.add(compact);
    merged.push(compact);
  }
  return merged.slice(-limit);
}

function buildCurrentScenePatch(params: {
  conversation: GroupChat;
  storyAssets?: StoryAssetMetadata | null;
}): StoryCurrentSceneState | null {
  const previous = params.conversation.scenarioState?.currentScene || null;
  const scene = params.storyAssets?.currentScene;
  if (!scene && !previous) return null;
  const summary = compactStoryAssetText(scene?.summary || previous?.summary || '', 180);
  const location = compactStoryAssetText(scene?.location || previous?.location || '', 64);
  const time = compactStoryAssetText(scene?.time || previous?.time || '', 32);
  const visibleThreat = compactStoryAssetText(scene?.visibleThreat || previous?.visibleThreat || '', 120);
  const mergedActorIds = Array.from(new Set([
    ...(previous?.presentActorIds || []),
    ...(scene?.presentActorIds || []),
  ].filter(Boolean))).slice(-6);
  if (!summary && !location && !time && !visibleThreat && !mergedActorIds.length) return null;
  return {
    ...(location ? { location } : {}),
    ...(time ? { time } : {}),
    ...(mergedActorIds.length ? { presentActorIds: mergedActorIds } : {}),
    ...(visibleThreat ? { visibleThreat } : {}),
    ...(summary ? { summary } : {}),
    updatedAt: Date.now(),
  };
}

function getVisibleStoryText(message: Pick<Message, 'content' | 'metadata'>) {
  const blockText = message.metadata?.narrativeTurn?.blocks
    .filter((block) => block.displayMode !== 'hidden')
    .map((block) => block.text)
    .filter(Boolean)
    .join(' ');
  return compactStoryAssetText(blockText || message.content || '', 360);
}

function getVisibleStoryBlocks(message: Pick<Message, 'content' | 'metadata' | 'type'>, limit = 500) {
  const blocks = message.metadata?.narrativeTurn?.blocks || [];
  const visibleBlocks = blocks
    .filter((block) => block.displayMode !== 'hidden' && block.displayMode !== 'system_panel' && block.displayMode !== 'choice_card')
    .map((block) => ({ text: compactText(block.text, limit), actorKind: block.actorKind, kind: block.kind }))
    .filter((block) => block.text);
  if (visibleBlocks.length) return visibleBlocks;
  const content = compactText(message.content, limit);
  return content && message.type === 'ai' ? [{ text: content, actorKind: 'narrator' as const, kind: 'prose' as const }] : [];
}

function getRecentVisibleStoryBlocks(messages: Array<Pick<Message, 'content' | 'metadata' | 'type'>>) {
  return messages
    .filter((message) => message.type === 'ai')
    .flatMap(message => getVisibleStoryBlocks(message));
}

function getLastClause(text: string) {
  const parts = (text.match(/[^。！？!?；;\n]+[。！？!?；;]?/g) || [text])
    .map((part) => part.trim())
    .filter(Boolean);
  return compactStoryAssetText(parts.at(-1) || text, 120);
}

function getOpeningPhrase(text: string) {
  const sentence = (text.match(/[^。！？!?；;\n]+/) || [text])[0] || text;
  const phrase = sentence.split(/[，,、：:；;]/)[0] || sentence;
  return compactStoryAssetText(phrase, 28);
}

function buildRhythmNotes(blockTexts: string[]) {
  const openings = new Map<string, number>();
  blockTexts.slice(-8).forEach((text) => {
    const opening = getOpeningPhrase(text);
    if (normalizeRepeatText(opening).length < 6) return;
    openings.set(opening, (openings.get(opening) || 0) + 1);
  });
  const repeatedOpenings = Array.from(openings.entries())
    .filter(([, count]) => count >= 2)
    .map(([opening]) => opening)
    .slice(0, 3);
  const motifs = ['烛火', '沉默', '指尖', '呼吸', '目光', '铜镜', '门外', '脚步声', '袖口', '绷紧', '像一根', '像一粒'];
  const repeatedMotifs = motifs
    .map((motif) => ({ motif, count: blockTexts.slice(-10).filter((text) => text.includes(motif)).length }))
    .filter((item) => item.count >= 2)
    .map((item) => item.motif)
    .slice(0, 6);
  return [
    repeatedOpenings.length ? `Recent openings already used: ${repeatedOpenings.join(' / ')}.` : '',
    repeatedMotifs.length ? `Recent surface motifs are saturated: ${repeatedMotifs.join(' / ')}.` : '',
  ].filter(Boolean);
}

export function buildStoryContinuationState(params: {
  conversation: GroupChat;
  messages?: Array<Pick<Message, 'content' | 'metadata' | 'type'>>;
}): StoryContinuationState | null {
  const blocks = getRecentVisibleStoryBlocks(params.messages || []);
  const lastBlock = blocks.at(-1);
  const lastVisibleBeat = compactStoryAssetText(lastBlock ? getLastClause(lastBlock.text) : params.conversation.scenarioState?.storySituation || '', 140);
  const lastSpokenLine = compactStoryAssetText(blocks.slice().reverse().find((block) => block.kind === 'dialogue')?.text || '', 100);
  const rhythmNotes = buildRhythmNotes(blocks.map((block) => block.text));
  if (!lastVisibleBeat && !lastSpokenLine && !rhythmNotes.length) return null;
  return {
    lastVisibleBeat,
    lastSpokenLine,
    entryInstruction: lastVisibleBeat
      ? 'The previous visible beat is already in the transcript. Start after that final moment with the next observable action, reaction, consequence, or spoken line; do not quote or restate the final sentence.'
      : 'Continue from the current scene state; do not summarize the premise again.',
    rhythmNotes,
  };
}

export function buildStoryContinuationPrompt(params: {
  conversation: GroupChat;
  messages?: Array<Pick<Message, 'content' | 'metadata' | 'type'>>;
}) {
  const state = buildStoryContinuationState(params);
  const scene = params.conversation.scenarioState?.currentScene;
  const sceneLine = scene ? [
    scene.location ? `location=${scene.location}` : '',
    scene.time ? `time=${scene.time}` : '',
    scene.visibleThreat ? `visible pressure=${scene.visibleThreat}` : '',
  ].filter(Boolean).join('; ') : '';
  return [
    'Novel-continuity mode: write this as the next page of one continuous novel, not as an isolated chat answer or a recap block.',
    state?.entryInstruction || '',
    state?.lastSpokenLine ? 'The latest spoken line is already in the transcript and still needs a response; answer its pressure without repeating the line.' : '',
    sceneLine ? `Keep physical continuity unless the new beat visibly moves it: ${sceneLine}` : '',
    'Do not restate the previous transcript, the selected option text, or the room premise. Start with the next observable action, reaction, consequence, or line that follows.',
    'Rhythm awareness is not a banned-word list: avoid mechanically reusing the same opening frame, body gesture, metaphor, or sensory prop unless it now changes meaning.',
    ...(state?.rhythmNotes || []),
  ].filter(Boolean);
}

export function extractStoryAssets(params: {
  conversation: GroupChat;
  message: Pick<Message, 'content' | 'metadata'>;
  summary: string;
  characters?: AICharacter[];
}): StoryAssetPatch {
  const text = getVisibleStoryText(params.message);
  const modelAssets = params.message.metadata?.storyAssets;
  const openQuestionCandidates = modelAssets?.openQuestions || [];
  const clueCandidates = modelAssets?.clues || [];
  const relationshipCandidates = modelAssets?.relationshipShifts || [];
  // An option's advertised risk or reward is not an event in the scene.
  const stakeCandidates = modelAssets?.stakes || [];
  const chapterMemory = [params.conversation.scenarioState?.chapterMemory, params.summary]
    .filter(Boolean).join(' / ').slice(-CHAPTER_MEMORY_LIMIT).trim();
  const state = params.conversation.scenarioState;
  const selectedGoal = state?.selectedChoice?.prompt || state?.selectedChoice?.label || '';
  const storyGoal = compactStoryAssetText(
    state?.phase === 'branch'
      ? (state.storyGoal || state.storyDirection || params.conversation.topic || '')
      : (selectedGoal || state?.storyGoal || state?.storyDirection || params.conversation.topic || ''),
    120,
  );
  const storySituation = compactStoryAssetText(modelAssets?.storySituation || params.summary || text || state?.storySituation || state?.storyBackground || '', 180);
  const currentScene = buildCurrentScenePatch({
    conversation: params.conversation,
    storyAssets: modelAssets,
  });
  return {
    ...(currentScene ? { currentScene } : {}),
    openQuestions: mergeStoryAssetList(params.conversation.scenarioState?.openQuestions, openQuestionCandidates),
    clues: mergeStoryAssetList(params.conversation.scenarioState?.clues, clueCandidates),
    stakes: mergeStoryAssetList(params.conversation.scenarioState?.stakes, stakeCandidates),
    relationshipShifts: mergeStoryAssetList(params.conversation.scenarioState?.relationshipShifts, relationshipCandidates),
    chapterMemory,
    ...(storyGoal ? { storyGoal } : {}),
    ...(storySituation ? { storySituation } : {}),
  };
}

export function buildStoryAssetPrompt(conversation: GroupChat) {
  const state = conversation.scenarioState;
  if (!state) return [];
  const recap = state.chapterRecap;
  const recentChoices = state.choiceHistory?.slice(-3) || [];
  const unchosenPaths = recentChoices
    .map((choice) => {
      const epoch = Number(choice.choiceEpoch || 0);
      const alternatives = epoch
        ? (state.branches || [])
          .filter((branch) => Number(branch.choiceEpoch || 0) === epoch && branch.status === 'completed')
          .map((branch) => branch.label)
          .filter(Boolean)
          .slice(0, 2)
        : [];
      return alternatives.length ? `epoch ${epoch || '?'} unchosen=${alternatives.join(' | ')}` : '';
    })
    .filter(Boolean);
  const lines = [
    state.storyGoal ? `Current chapter goal: ${state.storyGoal}` : '',
    state.currentScene ? `Current scene: ${[
      state.currentScene.location ? `location=${state.currentScene.location}` : '',
      state.currentScene.time ? `time=${state.currentScene.time}` : '',
      state.currentScene.visibleThreat ? `visible pressure=${state.currentScene.visibleThreat}` : '',
      state.currentScene.summary ? `summary=${state.currentScene.summary}` : '',
    ].filter(Boolean).join('; ')}` : '',
    state.storySituation ? `Current situation: ${state.storySituation}` : '',
    recap?.summary ? `Latest chapter recap: ${recap.summary}` : '',
    state.chapterMemory ? `Chapter memory: ${state.chapterMemory}` : '',
    state.openQuestions?.length ? `Open questions to preserve or answer deliberately: ${state.openQuestions.slice(-4).join(' / ')}` : '',
    state.clues?.length ? `Known clues to reuse or reframe: ${state.clues.slice(-4).join(' / ')}` : '',
    state.stakes?.length ? `Current stakes: ${state.stakes.slice(-4).join(' / ')}` : '',
    state.relationshipShifts?.length ? `Relationship pressure: ${state.relationshipShifts.slice(-4).join(' / ')}` : '',
    recentChoices.length ? `Recent user choices: ${recentChoices.map((choice) => [choice.label, choice.outcome ? `outcome=${choice.outcome}` : '', choice.impact ? `impact=${choice.impact}` : ''].filter(Boolean).join(' · ')).join(' / ')}` : '',
    unchosenPaths.length ? `Unchosen branches for continuity only: ${unchosenPaths.join(' / ')}` : '',
  ].filter(Boolean);
  if (!lines.length) return [];
  return [
    'Use these story assets as continuity anchors. Do not list them back to the user; weave at most 1-2 into the scene naturally.',
    'Before inventing an unrelated new clue, try to answer, complicate, or reframe one existing open question or known clue when it fits the current beat.',
    'Respect the user-selected path as canon. Do not write an unchosen branch as if it happened; use unchosen branches only as contrast, regret, rumor, or replay context.',
    'Let a relevant choice or relationship change what a character does or leaves unsaid. Preserve consequences without forcing a visible callback.',
    ...lines,
  ];
}

export function buildSelectedChoiceConsequencePrompt(conversation: GroupChat) {
  const state = conversation.scenarioState;
  if (!state || state.phase !== 'branch') return [];
  const selected = state.selectedChoice || state.choiceHistory?.slice().reverse().find((choice) => {
    const selectedEpoch = Number(state.selectedChoiceEpoch || 0);
    const choiceEpoch = Number(choice.choiceEpoch || 0);
    return !choice.outcome && (!selectedEpoch || choiceEpoch === selectedEpoch);
  });
  if (!selected?.label) return [];
  const rows = [
    `Selected choice: ${selected.label}`,
    selected.prompt ? `Choice promise to resolve: ${selected.prompt}` : '',
    selected.intent ? `Dramatic intent: ${selected.intent}` : '',
    selected.risk ? `Possible risk: ${selected.risk}` : '',
    selected.reward ? `Possible benefit: ${selected.reward}` : '',
  ].filter(Boolean);
  return [
    'This turn is the immediate consequence of the user choice. Do not drift to a generic next scene.',
    ...rows,
    'Show a concrete response to the attempt. In storyAssets.chapterMemory quote a short exact passage from one visible event that captures the actual response or its conditions, not the setup or the expected reward. Use null if still unresolved.',
    'If the selected choice is phrased as a command or question, execute it once or begin after it has just been executed; do not both answer it and later restate it as dialogue.',
    'The choice establishes an attempt. Let each character respond according to their own motives and what they know. They may refuse or act differently. Risks and benefits are possibilities, never guaranteed outcomes.',
  ];
}

export function buildChapterRecap(params: {
  conversation: GroupChat;
  storyAssets: StoryAssetPatch;
  summary: string;
  openedChoice: boolean;
  nextSceneBeatCount: number;
}) {
  const previous = params.conversation.scenarioState?.chapterRecap || null;
  const choiceHistory = params.conversation.scenarioState?.choiceHistory || [];
  const choiceImpacts = choiceHistory.slice(-3).map((choice) => choice.impact).filter(Boolean) as string[];
  const previousImpacts = new Set(previous?.choiceImpacts || []);
  const hasNewChoiceImpact = choiceImpacts.some((impact) => !previousImpacts.has(impact));
  const shouldRefresh = params.openedChoice || params.conversation.scenarioState?.phase === 'branch' || params.nextSceneBeatCount >= 4 || hasNewChoiceImpact || !previous;
  if (!shouldRefresh) return previous;
  const lastChoices = choiceHistory.slice(-3).map((choice) => choice.label).filter(Boolean);
  const summary = compactStoryAssetText((params.storyAssets.chapterMemory || params.summary).slice(-140), 140);
  return {
    title: params.openedChoice ? '新的抉择点' : '阶段回顾',
    summary,
    discoveredClues: (params.storyAssets.clues || []).slice(-4),
    unresolvedQuestions: (params.storyAssets.openQuestions || []).slice(-4),
    changedRelationships: (params.storyAssets.relationshipShifts || []).slice(-4),
    stakes: (params.storyAssets.stakes || []).slice(-4),
    lastChoiceLabels: lastChoices,
    ...(choiceImpacts.length ? { choiceImpacts } : {}),
    updatedAt: Date.now(),
    beatCount: params.nextSceneBeatCount,
  };
}

function buildChoiceImpactSummary(conversation: GroupChat, assets?: StoryAssetPatch) {
  if (!assets) return;
  const rows: string[] = [];
  const fields = { relationshipShifts: '关系变化', clues: '新线索', stakes: '代价/风险', openQuestions: '遗留悬念' };
  for (const key of Object.keys(fields) as (keyof typeof fields)[]) {
    const previous = conversation.scenarioState?.[key] ?? [];
    const added = assets[key].findLast(item => !previous.includes(item));
    if (added) rows.push(compactStoryAssetText(fields[key] + '：' + added, 72));
  }
  return compactStoryAssetText(rows.slice(0, 2).join('；'), 120) || undefined;
}

function choiceConsequenceHasEvidence(choice: NonNullable<NonNullable<GroupChat['scenarioState']>['choiceHistory']>[number], outcomeText: string) {
  const evidenceFields = [
    choice.label,
    choice.prompt,
    choice.intent,
    choice.risk,
    choice.reward,
  ].map((item) => compactStoryAssetText(item || '', 80)).filter((item) => normalizeRepeatText(item).length >= 2);
  if (!evidenceFields.length) return false;
  return evidenceFields.some((field) => {
    const normalizedField = normalizeRepeatText(field);
    const normalizedOutcome = normalizeRepeatText(outcomeText);
    if (!normalizedField || normalizedOutcome.length < 2) return false;
    if (normalizedOutcome.includes(normalizedField) || normalizedField.includes(normalizedOutcome)) return true;
    const fieldBigrams = buildNgrams(normalizedField, 2);
    const outcomeBigrams = buildNgrams(normalizedOutcome, 2);
    let bigramOverlap = 0;
    fieldBigrams.forEach((gram) => {
      if (outcomeBigrams.has(gram)) bigramOverlap += 1;
    });
    if (fieldBigrams.size && bigramOverlap / fieldBigrams.size >= 0.24) return true;
    return textSimilarity(normalizedField, normalizedOutcome) >= 0.18;
  });
}

interface StoryBeatSummary {
  summary: string;
  // Omitted only for older output without an explicit response field.
  quotedResponse?: boolean;
}

export function storyBeatSummary(conversation: GroupChat, message: Pick<Message, 'content' | 'type' | 'metadata'>): StoryBeatSummary {
  const blocks = getVisibleStoryBlocks(message, Number.MAX_SAFE_INTEGER);
  const text = blocks.map(block => block.text).join(' ');
  const opening = text.slice(0, 72);
  const choice = conversation.scenarioState?.selectedChoice;
  if (conversation.scenarioState?.phase === 'branch' && choice) {
    const memory = message.metadata?.storyAssets?.chapterMemory;
    const quote = typeof memory === 'string' ? memory.trim() : '';
    // The narrator selects the response. A refusal need not repeat the words of the request.
    const quoted = message.type === 'ai' && quote.length > 0 && quote.length <= 96
      && blocks.some(block => block.text.includes(quote));
    if (memory !== undefined && !quoted) return { summary: opening || '剧情推进', quotedResponse: false };
    if (quoted && (text.length <= 72 || choiceConsequenceHasEvidence(choice, quote))) {
      return { summary: quote, quotedResponse: true };
    }
    const line = text.split(/(?<=[。！？!?；;\n])/u).find(part => choiceConsequenceHasEvidence(choice, part))?.trim();
    if (quoted) {
      // Keep a short visible action alongside the reply when both fit.
      if (line && line.length + quote.length + 1 <= 96) {
        const at = text.indexOf(quote);
        const anchor = text.indexOf(line);
        if (at + quote.length <= anchor) return { summary: quote + '…' + line, quotedResponse: true };
        if (anchor + line.length <= at) return { summary: line + '…' + quote, quotedResponse: true };
      }
      return { summary: quote, quotedResponse: true };
    }
    if (text.length > 72) {
      const complete = opening.match(/^.*[。！？!?；;][”’」』]?/u)?.[0];
      if (complete && choiceConsequenceHasEvidence(choice, complete)) return { summary: complete };
      if (line) return { summary: compactStoryAssetText(line, 96) };
    }
  }
  return { summary: opening || '剧情推进' };
}

export function updateChoiceHistoryOutcome(conversation: GroupChat, beat: StoryBeatSummary, storyAssets?: StoryAssetPatch) {
  const history = conversation.scenarioState?.choiceHistory || [];
  const compactOutcome = compactStoryAssetText(beat.summary, 96);
  if (!history.length || !compactOutcome || conversation.scenarioState?.phase !== 'branch') return history;
  const selected = conversation.scenarioState.selectedChoice;
  const selectedEpoch = conversation.scenarioState.selectedChoiceEpoch ?? selected?.choiceEpoch;
  if (selected?.choiceEpoch != null && selected.choiceEpoch !== selectedEpoch) return history;
  const targetIndex = history.findLastIndex(choice =>
    (!selected?.branchId || choice.branchId === selected.branchId)
    && (selectedEpoch == null || choice.choiceEpoch === selectedEpoch));
  if (targetIndex === -1 || history[targetIndex].outcome) return history;
  if (!(beat.quotedResponse ?? choiceConsequenceHasEvidence(history[targetIndex], compactOutcome))) return history;
  return history.map((choice, index) => (index === targetIndex ? {
    ...choice,
    outcome: compactOutcome,
    impact: buildChoiceImpactSummary(conversation, storyAssets),
  } : choice));
}

export function normalizeStoryBranches(conversation: GroupChat, choices: StoryChoiceSuggestion[]) {
  const existing = conversation.scenarioState?.branches || [];
  const currentEpoch = getCurrentChoiceEpoch(conversation);
  const selectedEpoch = Number(conversation.scenarioState?.selectedChoiceEpoch || 0);
  const active = existing.filter((branch) => branch.status !== 'locked' && branch.status !== 'completed' && branch.status !== 'chosen' && Number(branch.choiceEpoch || currentEpoch) === currentEpoch);
  const normalizedChoices = normalizeStoryChoiceSuggestions(choices);
  if (normalizedChoices.length < 2) return { branches: existing, hasOpenChoice: false, openedChoice: false };
  if (active.length >= 2 && selectedEpoch !== currentEpoch) return { branches: existing, hasOpenChoice: true, openedChoice: false };
  const nextEpoch = currentEpoch + 1;
  const prefix = `${conversation.id}:choice:${nextEpoch}`;
  return {
    branches: [
      ...existing,
      ...normalizedChoices.map((choice, index) => ({
        branchId: `${prefix}:${index + 1}`,
        label: choice.label,
        description: [choice.intent ? `意图：${choice.intent}` : '', choice.risk ? `风险：${choice.risk}` : '', choice.reward ? `收益：${choice.reward}` : ''].filter(Boolean).join('；'),
        prompt: choice.prompt || choice.label,
        intent: choice.intent || undefined,
        risk: choice.risk || undefined,
        reward: choice.reward || undefined,
        status: 'available' as const,
        source: 'suggested' as const,
        choiceEpoch: nextEpoch,
      })),
    ],
    hasOpenChoice: true,
    openedChoice: true,
  };
}
