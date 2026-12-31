// Classic worker required by the MediaPipe WASM loader. No microphone data leaves this worker.
const events = new Map([[6,'喊声'],[7,'喊声'],[8,'欢呼声'],[9,'喊声'],[11,'尖叫声'],[12,'耳语'],
  [13,'笑声'],[15,'笑声'],[16,'笑声'],[17,'笑声'],[18,'笑声'],[19,'哭声'],[21,'呜咽声'],
  [23,'叹气声'],[24,'歌声'],[32,'哼唱声'],[39,'吸气声']]);
let classifier;
async function load(urls) {
  const { AudioClassifier } = await import(urls.bundle);
  classifier = await AudioClassifier.createFromOptions({ wasmLoaderPath: urls.loader, wasmBinaryPath: urls.wasm },
    { baseOptions: { modelAssetPath: urls.model }, scoreThreshold: 0.02, maxResults: 8 });
  self.postMessage({ready:true});
}

const clip = new Float32Array(15600);
let turn, length, stride, sinceClassification, previous, reported;
let sampleOffset = 0, started = false, framePower = 0;
const pitch = [], levels = [];
function measure() {
  const start = length - 640;
  let power = 0;
  for (let i = start; i < length; i += 2) power += clip[i] ** 2;
  if (power / 320 < 0.000144) return;
  levels.push(10 * Math.log10(power / 320));
  // Normalized autocorrelation over voiced windows, sampled at 8 kHz.
  let peak = 0.7, period = 0;
  for (let lag = 18; lag <= 110; lag++) {
    let cross = 0, a = 0, b = 0;
    for (let i = start; i < start + 420; i += 2) {
      const x = clip[i], y = clip[i + lag * 2];
      cross += x * y; a += x*x; b += y*y;
    }
    const score = cross / Math.sqrt(a*b);
    if (score > peak + 0.01) { peak = score; period = lag; }
  }
  if (period) pitch.push(12 * Math.log2(8000 / period));
}
function span(values) {
  if (values.length < 5) return;
  const sorted = [...values].sort((a,b) => a-b);
  return Math.round(sorted[Math.floor(sorted.length * .9)] - sorted[Math.floor(sorted.length * .1)]);
}
self.onmessage = ({data}) => {
  if (data.urls) {
    load(data.urls).catch(() => self.postMessage({failed:true}));
    return;
  }
  if (data.turn !== turn) {
    turn = data.turn;
    length = stride = sinceClassification = sampleOffset = pitch.length = levels.length = 0;
    previous = reported = undefined;
    started = false;
    framePower = 0;
    clip.fill(0);
  }
  const ratio = data.rate / 16000;
  for (; sampleOffset < data.samples.length; sampleOffset += ratio) {
    clip[length++] = data.samples[Math.floor(sampleOffset)];
    // Keep only 60 ms of lookback before the first voiced 10 ms frame.
    // The ASR buffer deliberately includes more silence than a short event needs.
    if (!started) {
      framePower += clip[length - 1] ** 2;
      if (length % 160 !== 0) continue;
      started = framePower / 160 >= 0.01 ** 2;
      framePower = 0;
      if (!started) {
        if (length > 960) {
          clip.copyWithin(0, length - 960, length);
          length = 960;
        }
        continue;
      }
    }
    sinceClassification++;
    stride++;
    if (length % 640 === 0) measure();
    // Zero-padded early windows, then a rolling 975 ms view every 240 ms.
    if (length === 7680 || length === 11520 || length === clip.length) classify();
    if (length === clip.length) {
      clip.copyWithin(0, 3840);
      length -= 3840;
      clip.fill(0, length);
    }
  }
  sampleOffset -= data.samples.length;
  if (data.end && sinceClassification >= 2400) classify();
  if (data.end || stride >= 4000) {
    self.postMessage({turn, pitchSpan:span(pitch), volumeSpan:span(levels)});
    stride = 0;
  }
};
function classify() {
  if (!classifier) return;
  sinceClassification = 0;
  const results = classifier.classify(clip, 16000)[0]?.classifications[0]?.categories || [];
  const hit = results.slice(0, 2).find(category => events.has(category.index) && category.score >= 0.03);
  if (!hit) { previous = undefined; return; }
  const sound = events.get(hit.index);
  const continuing = previous?.sound === sound;
  const count = continuing ? previous.count + 1 : 1;
  const peak = continuing ? Math.max(hit.score, previous.peak) : hit.score;
  // Parent and subclass scores are correlated. Count agreement, never add scores.
  const related = results.some(other => other.index !== hit.index && events.get(other.index) === sound);
  const support = (continuing ? previous.support : 0) + Number(related);
  const sustained = count >= 2 && (peak >= 0.14 || (count >= 3 && support >= 2 && peak >= 0.055));
  // A single competing window must not flip a sustained event back and forth.
  if (sound !== reported && ((!reported && hit.score >= 0.25) || sustained)) {
    reported = sound;
    self.postMessage({turn, sound});
  }
  previous = { sound, count, peak, support };
}
