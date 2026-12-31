// Only a new transcript can take over an active reply. Count Unicode letters
// and numbers in the current hypothesis, not repeated partial updates.
export function beginSpokenTurn(previous: Promise<void> | null, interrupt: () => Promise<boolean>,
  onFailure: (error: unknown) => void) {
  let ready: Promise<boolean> | undefined;
  return (text: string) => {
    if (!text.trim()) return undefined;
    if (previous && !ready && (text.match(/[\p{L}\p{N}]/gu)?.length ?? 0) < 3) return undefined;
    return ready ??= previous
      ? Promise.all([interrupt(), previous]).then(([stopped]) => stopped).catch((error: unknown) => {
        onFailure(error);
        return false;
      })
      : Promise.resolve(true);
  };
}

// Fans can sit inside the speech band. Compare each band with its recent
// energy so steady noise stops counting as voice even during an utterance.
export function createCallSpeechBandDetector(sampleRate: number) {
  const edges = [350, 800, 1600, 2600, 4200];
  const energy = new Float64Array(edges.length);
  const average = new Float64Array(edges.length);
  let initialized = false;
  return (bins: Float32Array | null, ms: number) => {
    energy.fill(0);
    let total = 0;
    let speech = 0;
    if (bins) {
      const hzPerBin = sampleRate / (2 * bins.length);
      let band = 0;
      for (let i = 1; i < bins.length; i++) {
        const power = 10 ** (bins[i] / 10);
        total += power;
        const hz = i * hzPerBin;
        if (hz < 100 || hz > 4200) continue;
        while (hz > edges[band]) band++;
        energy[band] += power;
        speech += power;
      }
    }
    // Follow decreases quickly. A stable fan settles into the background,
    // while changing syllables keep producing peaks in different bands.
    const rise = 1 - Math.exp(-ms / 350);
    let excess = 0;
    for (let i = 0; i < energy.length; i++) {
      const power = energy[i];
      if (initialized) excess += Math.max(0, power - 1.7 * average[i]);
      const weight = !initialized ? 1 : power < average[i] ? 0.5 : rise;
      average[i] += (power - average[i]) * weight;
    }
    initialized = true;
    return total > 0 && speech >= total * 0.35 && excess >= speech * 0.06;
  };
}

// Measure the processed microphone signal, keeping the start of the utterance in the recorder.
export function createCallVoiceDetector(onVoiceLevel?: (level: number) => void) {
  let noiseFloor: number | undefined;
  let voiced = 0;
  let quiet = 0;
  let elapsed = 0;
  let resumeMs = 0;
  let started = false;
  let lastText = '';
  let stableMs = 0;
  return (rms: number, ms: number, outputPlaying: boolean, transcript = '', speechBand?: boolean) => {
    // The recognizer often appends the final syllable well into the silence.
    // Preserve stability for a short extension, but restart it on corrections.
    const tail = lastText.length >= 2 && transcript.startsWith(lastText) && transcript.length - lastText.length <= 3;
    stableMs = transcript === lastText ? stableMs + ms : tail ? Math.min(stableMs, 100) : 0;
    lastText = transcript;
    const overlap = !started && outputPlaying;
    // Estimate the room level between utterances. Follow quieter frames immediately,
    // but don't learn the caller's voice or playback as background noise.
    if (!started && !overlap && !speechBand) {
      const previous: number = noiseFloor ?? Math.min(rms, 0.006);
      if (noiseFloor === undefined || rms < Math.max(0.0035, previous * 2)) {
        noiseFloor = Math.min(rms, previous + (rms - previous) * (1 - Math.exp(-ms / 1500)));
      }
    }
    const floor = noiseFloor ?? 0;
    const threshold = overlap ? 0.024 : Math.min(0.012, started
      ? Math.max(0.0025, floor * 1.5)
      : Math.max(0.0035, floor * 2));
    const candidate = speechBand !== false && rms >= threshold;
    // A single noisy frame during a pause should not restart the end timer.
    resumeMs = candidate ? resumeMs + ms : 0;
    if (candidate && (!started || quiet < 120 || resumeMs >= 60)) {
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
    return (!candidate && quiet >= pause) || elapsed >= 30_000 ? 'end' : 'speaking';
  };
}
