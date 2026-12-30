// Stop output at speech onset. Transcription may finish before the remote stop is acknowledged.
export function beginSpokenTurn(previous: Promise<void> | null, interrupt: () => Promise<boolean>) {
  if (!previous) return Promise.resolve(true);
  return Promise.all([interrupt(), previous]).then(([stopped]) => stopped);
}

// Measure the processed microphone signal, keeping the start of the utterance in the recorder.
export function createCallVoiceDetector() {
  let voiced = 0;
  let quiet = 0;
  let elapsed = 0;
  let started = false;
  let lastText = '';
  let stableMs = 0;
  return (rms: number, ms: number, outputPlaying: boolean, transcript = '') => {
    stableMs = transcript === lastText ? stableMs + ms : 0;
    lastText = transcript;
    const overlap = !started && outputPlaying;
    if (rms >= (overlap ? 0.024 : 0.012)) {
      voiced += ms;
      quiet = 0;
    } else {
      quiet += ms;
      if (!started && quiet >= (overlap ? 120 : 300)) voiced = 0;
    }
    if (!started) {
      if (quiet || voiced < (overlap ? 240 : 160)) return 'waiting';
      started = true;
      elapsed = voiced;
      return 'start';
    }
    elapsed += ms;
    // Let a changing hypothesis or an unfinished clause keep the microphone open.
    const complete = /[。！？!?][”’」]?$/u.test(transcript);
    const continuing = /(?:[，、：…,:]|然后|因为|所以|但是|就是|那个|嗯|呃)[。！？!?]?$/u.test(transcript);
    const pause = !transcript || continuing || stableMs < 180 ? 750 : complete ? 340 : 440;
    return quiet >= pause || elapsed >= 30_000 ? 'end' : 'speaking';
  };
}
