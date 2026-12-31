export type PresenceMode = 'waiting' | 'listening' | 'thinking';

// Keep the original gesture deadline. Only a reviewed, current listening or
// thinking gesture may occupy the gap between PCM upload and audible speech.
export function carryPresenceUntilSpeech(mode: PresenceMode | undefined, submitted: boolean,
  audibleExpected: boolean, replacingGesture: boolean) {
  return (mode === 'listening' || mode === 'thinking') && submitted && audibleExpected && !replacingGesture;
}

// Only decide when to ask. The character chooses the action, duration and when to reconsider.
export function createAvatarPresence() {
  let previous: PresenceMode | undefined;
  let since = 0;
  let availableAt = 0;
  return {
    due(now: number, mode?: PresenceMode, accent = false) {
      if (!mode || mode !== previous) {
        previous = mode;
        since = now;
      }
      if (!mode || now < availableAt || now - since < (mode === 'waiting' ? 4500 : accent ? 180 : 300)) return false;
      availableAt = now + 15_000;
      return true;
    },
    defer(now: number, seconds: number) {
      availableAt = now + Math.max(8, Math.min(60, seconds)) * 1000;
    },
  };
}

export function createActivityHistory() {
  const actions: string[] = [];
  return {
    remember(text: string) {
      actions.push(text);
      if (actions.length > 5) actions.shift();
    },
    recent: () => actions.slice(),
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
