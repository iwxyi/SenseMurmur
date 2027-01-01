export type PresenceMode = 'waiting' | 'listening' | 'thinking';

// Vidu can still be lifting an arm several seconds after accepting the cue.
// This delays only an automatic reset, never speech, interruption or replacement.
export function gestureResetDelay(durationMs: number, elapsedMs = 0, actionSeconds = 0) {
  return Math.max(durationMs, Math.max(7500, Math.round(actionSeconds * 1000)) - elapsedMs);
}

// A pause check is optional. Never cut a gesture short just to fill silence.
export function pauseIsDue(now: number, quietSince: number, pauseMs: number, busy: boolean) {
  return !busy && now - quietSince >= pauseMs;
}

// Keep only the delivery summary. A committed bubble can include an unheard ending.
export function createCallTurnMemory() {
  let playing: { signal: AbortSignal; branch: string; tone?: string } | undefined;
  let last: { branch: string; tone?: string } | undefined;
  return {
    start(signal: AbortSignal, branch: string, tone?: string) {
      if (!signal.aborted) playing = { signal, branch, tone };
    },
    finish(signal: AbortSignal, interrupted = false) {
      if (playing?.signal !== signal || signal.aborted) return;
      const { branch, tone } = playing;
      last = { branch, tone: interrupted
        ? '上一句说到一半被来电者接话，不能假定对方听完了。先听这次接话，再决定是否接续未说完的意思，避免整句重播。' +
          (tone ? '当时计划的语气（可能只表现了一部分）：' + tone : '')
        : tone };
      playing = undefined;
    },
    read(branch: string) { return last?.branch === branch ? last.tone : undefined; },
    clear() { playing = last = undefined; },
  };
}

export interface ListeningActivity {
  current: string;
  remaining: string[];
}

export function carryIntoListening(cue: {
  text: string; finished?: boolean; holdUntil?: number; presence?: PresenceMode; submitted?: boolean; remaining?: string[]; stillRelevant?: () => boolean;
} | null, now = performance.now()): ListeningActivity | undefined {
  if (!cue?.submitted || cue.stillRelevant?.() === false) return;
  const heldReply = cue.finished && cue.holdUntil !== undefined && cue.holdUntil > now;
  if (!heldReply && cue.presence !== 'waiting' && cue.presence !== 'listening') return;
  return { current: cue.text, remaining: cue.remaining?.slice() ?? [] };
}

export function speakingActivityContext(cue: {
  branchName: string; text: string; submitted?: boolean; remaining?: string[]; stillRelevant?: () => boolean;
} | null, branch: string) {
  if (!cue?.submitted || cue.branchName !== branch || cue.stillRelevant?.() === false) return;
  const next = cue.remaining?.length ? '。原计划尚未发出：' + cue.remaining.join('、') : '';
  return '当前最近发出的动作（画面进度未知）：' + cue.text + next +
    '。只衔接可能的姿态，不假定计划已完成，也不必把剩余步骤一口气做完。';
}

export interface QuietSequence {
  remaining: string[];
  intervalsMs: number[];
  valid: () => boolean;
  scope: AbortSignal;
  previousId?: string;
}

// Share the reset timer so an interruption also removes all future beats.
export function scheduleGestureEnd(durationMs: number, sequence: QuietSequence | undefined,
  current: () => boolean, accepted: () => boolean, finish: () => void,
  advance: (text: string, rest: QuietSequence) => void) {
  const [interval, ...later] = sequence?.intervalsMs ?? [];
  return window.setTimeout(() => {
    if (!current()) return;
    if (!sequence?.remaining.length || !accepted() || sequence.scope.aborted || !sequence.valid()) {
      finish();
      return;
    }
    const [next, ...remaining] = sequence.remaining;
    advance(next, { ...sequence, remaining, intervalsMs: later });
  }, sequence?.remaining.length ? interval : gestureResetDelay(interval ?? durationMs));
}

// Keep the original gesture deadline. Only a reviewed, current listening or
// thinking gesture may occupy the gap between PCM upload and audible speech.
export function canContinuePresence(mode: PresenceMode | undefined, submitted: boolean,
  audibleExpected: boolean) {
  return (mode === 'listening' || mode === 'thinking') && submitted && audibleExpected;
}

// Only decide when to ask. The character chooses the action, duration and when to reconsider.
export function createAvatarPresence() {
  let previous: PresenceMode | undefined;
  let since = 0;
  // An idle scene may last a minute. A caller starting to speak is a separate
  // reason to react. Listening and thinking still belong to the same exchange.
  const availableAt = { idle: 0, conversation: 0 };
  const channel = (mode: PresenceMode) => mode === 'waiting' ? 'idle' : 'conversation';
  let nextRequest = 0;
  let speechConfirmedAt = -Infinity;
  let awaitingFirstCue = false;
  return {
    confirmSpeech(now: number, carrying = false) {
      if (carrying) {
        nextRequest = now;
        availableAt.conversation = now;
      }
      speechConfirmedAt = now;
      awaitingFirstCue = false;
    },
    due(now: number, mode?: PresenceMode, accent = false, awaitingSound = false) {
      if (!mode || mode !== previous) {
        previous = mode;
        since = now;
      }
      if (!mode || now < nextRequest || now < availableAt[channel(mode)]) return false;
      // The microphone has already distinguished speech from a transient sound.
      const speechAge = now - speechConfirmedAt;
      // Allow the worker a short head start. A transcript or sound can release
      // the request on the next tick even if the classifier is still loading.
      if (mode === 'listening' && awaitingSound && !accent && speechAge < 500) {
        awaitingFirstCue = true;
        return false;
      }
      const confirmed = mode === 'listening' && speechAge < (awaitingFirstCue ? 700 : 650);
      awaitingFirstCue = false;
      if (!confirmed && now - since < (mode === 'waiting' ? 4500 : accent ? 180 : 300)) return false;
      nextRequest = now + 3500;
      availableAt[channel(mode)] = now + (mode === 'waiting' ? 15_000 : 8000);
      return true;
    },
    defer(mode: PresenceMode, now: number, seconds: number) {
      availableAt[channel(mode)] = now + Math.max(8, Math.min(60, seconds)) * 1000;
    },
  };
}

export function createActivityHistory() {
  let currentBranch: string | undefined;
  const actions: string[] = [];
  return {
    remember(text: string, branch: string) {
      if (branch !== currentBranch) actions.length = 0;
      currentBranch = branch;
      actions.push(text);
      if (actions.length > 5) actions.shift();
    },
    recent: (branch: string) => branch === currentBranch ? actions.slice() : [],
    clear: () => { actions.length = 0; },
  };
}

// Use relative loudness within a call, never storing speech samples or inferring an emotion.
export function createVoiceDynamics() {
  let average = 0;
  let previous = 0;
  let accentUntil = 0;
  return (level: number, now: number) => {
    if (level >= .012) {
      if (average && level > Math.max(.045, average * 1.7) && now - previous < 550) accentUntil = now + 1400;
      average = average ? .9 * average + .1 * level : level;
      previous = now;
    }
    return now < accentUntil;
  };
}

// A silent listening cue can finish across the single caller-message commit.
// A new reply, another utterance or an edited history invalidates the cue.
export function followsListeningTurn(before: readonly { who: string; text: string; timestamp: number }[],
  after: readonly { who: string; text: string; timestamp: number }[]) {
  const last = after.at(-1);
  if (last?.who !== '来电者' || last.timestamp <= (before.at(-1)?.timestamp ?? 0)) return false;
  return JSON.stringify([...before, last].slice(-12)) === JSON.stringify(after);
}
