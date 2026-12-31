// Interrupt audible output at speech onset. While thinking, a microphone spike
// alone must not cancel the reply. Wait for the first non-empty transcript.
export function beginSpokenTurn(previous: Promise<void> | null, interrupt: () => Promise<boolean>,
  thinking: boolean, onFailure: (error: unknown) => void) {
  let ready: Promise<boolean> | undefined;
  const confirm = () => ready ??= previous
    ? Promise.all([interrupt(), previous]).then(([stopped]) => stopped).catch((error: unknown) => {
      onFailure(error);
      return false;
    })
    : Promise.resolve(true);
  if (!thinking) void confirm();
  return confirm;
}

// AnalyserNode reports decibels. Compare power fractions so a quiet voice
// gets the same treatment as a loud one. Never filter the recorded PCM.
export function hasCallSpeechBand(bins: Float32Array, sampleRate: number) {
  const hzPerBin = sampleRate / (2 * bins.length);
  const first = Math.ceil(100 / hzPerBin);
  const last = Math.floor(4200 / hzPerBin);
  let total = 0;
  let speech = 0;
  for (let i = 1; i < bins.length; i++) {
    const power = 10 ** (bins[i] / 10);
    total += power;
    if (i >= first && i <= last) speech += power;
  }
  return total > 0 && speech >= total * 0.35;
}

// Measure the processed microphone signal, keeping the start of the utterance in the recorder.
export function createCallVoiceDetector(onVoiceLevel?: (level: number) => void) {
  let noiseFloor: number | undefined;
  let voiced = 0;
  let quiet = 0;
  let elapsed = 0;
  let started = false;
  let lastText = '';
  let stableMs = 0;
  return (rms: number, ms: number, outputPlaying: boolean, transcript = '', speechBand = true) => {
    // The recognizer often appends the final syllable well into the silence.
    // Preserve stability for a short extension, but restart it on corrections.
    const tail = lastText.length >= 2 && transcript.startsWith(lastText) && transcript.length - lastText.length <= 3;
    stableMs = transcript === lastText ? stableMs + ms : tail ? Math.min(stableMs, 100) : 0;
    lastText = transcript;
    const overlap = !started && outputPlaying;
    // Estimate the room level between utterances. Follow quieter frames immediately,
    // but don't learn the caller's voice or playback as background noise.
    if (!started && !overlap && (speechBand || rms < 0.0035)) {
      const previous: number = noiseFloor ?? Math.min(rms, 0.006);
      if (noiseFloor === undefined || rms < Math.max(0.0035, previous * 2)) {
        noiseFloor = Math.min(rms, previous + (rms - previous) * (1 - Math.exp(-ms / 1500)));
      }
    }
    const floor = noiseFloor ?? 0;
    const threshold = overlap ? 0.024 : Math.min(0.012, started
      ? Math.max(0.0025, floor * 1.5)
      : Math.max(0.0035, floor * 2));
    if (speechBand && rms >= threshold) {
      onVoiceLevel?.(rms);
      voiced += ms;
      quiet = 0;
    } else {
      quiet += ms;
      if (!started && quiet >= 120) voiced = 0;
    }
    if (!started) {
      if (quiet || voiced < (overlap ? 240 : 120)) return 'waiting';
      started = true;
      elapsed = voiced;
      return 'start';
    }
    elapsed += ms;
    // Let a changing hypothesis or an unfinished clause keep the microphone open.
    const complete = /[。！？!?][”’」]?$/u.test(transcript);
    const continuing = /(?:[，、：…,:]|然后|因为|所以|但是|就是|那个|嗯|呃)[。！？!?]?$/u.test(transcript);
    const pause = !transcript || continuing || stableMs < 100 ? 750 : complete ? 320 : 400;
    return quiet >= pause || elapsed >= 30_000 ? 'end' : 'speaking';
  };
}
