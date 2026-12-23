// Runs inside the isolated browser context. No microphone or external RTC service.
export async function checkChatTransport(importLive) {
  const { generateDuringTyping } = await importLive('/src/services/typingDelay.ts');
  const { AVATAR_FIRST_AUDIO_PROBE_MS, AVATAR_PLAYING_PROBE_MS } = await importLive('/src/services/avatarCallPlayout.ts');
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const writes = [];
  const cancellationMs = [];
  const late = [];
  for (const ms of [200, 20, 0]) {
    const controller = new AbortController();
    const run = generateDuringTyping(ms, controller.signal, text => writes.push(text), async push => {
      push('start');
      await new Promise(resolve => late.push(resolve));
      push('stale');
    });
    await wait(60);
    const start = performance.now();
    controller.abort();
    await Promise.race([run.then(() => { throw Error('Cancelled generation completed'); }, error => {
      if (error.name !== 'GenerationCancelledError') throw error;
    }), wait(1500).then(() => { throw Error('Cancellation stalled'); })]);
    cancellationMs.push(Math.round(performance.now() - start));
  }
  late.forEach(resolve => resolve());
  await wait(220);
  if (writes.join() !== 'start,start') throw Error('Unexpected display after interruption');

  const context = new AudioContext();
  const remote = new Audio();
  remote.muted = true;
  const sender = new RTCPeerConnection({ iceServers: [] });
  const receiver = new RTCPeerConnection({ iceServers: [] });
  const output = context.createMediaStreamDestination();
  try {
    await context.resume();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    gain.gain.value = 0;
    oscillator.connect(gain).connect(output);
    oscillator.start();
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    const muted = context.createGain();
    muted.gain.value = 0;
    analyser.connect(muted).connect(context.destination);
    receiver.ontrack = e => {
      remote.srcObject = e.streams[0];
      context.createMediaStreamSource(e.streams[0]).connect(analyser);
    };
    sender.addTrack(output.stream.getAudioTracks()[0], output.stream);
    const negotiate = async (from, to, description) => {
      await from.setLocalDescription(description);
      const deadline = performance.now() + 5000;
      while (from.iceGatheringState !== 'complete' && performance.now() < deadline) await wait(20);
      await to.setRemoteDescription(from.localDescription);
    };
    await negotiate(sender, receiver, await sender.createOffer());
    await negotiate(receiver, sender, await receiver.createAnswer());
    const deadline = performance.now() + 5000;
    while (receiver.connectionState !== 'connected' && performance.now() < deadline) await wait(20);
    if (receiver.connectionState !== 'connected') throw Error('RTC loopback unavailable');
    const samples = new Float32Array(analyser.fftSize);
    await remote.play();
    const onset = [];
    for (const offset of [0, 18, 35, 52, 75]) {
      await wait(300);
      analyser.getFloatTimeDomainData(samples);
      if (samples.some(value => Math.abs(value) > 0.012)) throw Error('RTC probe did not return to silence');
      const start = performance.now();
      const probe = ms => new Promise((resolve, reject) => {
        const timer = setInterval(() => {
          analyser.getFloatTimeDomainData(samples);
          if (samples.some(value => Math.abs(value) > 0.012)) {
            clearInterval(timer);
            resolve(performance.now());
          } else if (performance.now() - start > 3000) {
            clearInterval(timer);
            reject(Error('No RTC audio detected'));
          }
        }, ms);
      });
      const detected = Promise.all([probe(AVATAR_FIRST_AUDIO_PROBE_MS), probe(AVATAR_PLAYING_PROBE_MS)]);
      await wait(offset);
      const sent = performance.now();
      gain.gain.value = 0.25;
      const [fast, normal] = await detected;
      gain.gain.value = 0;
      onset.push({ fastMs: Math.round(fast - sent), normalMs: Math.round(normal - sent) });
    }
    return { cancellationMs, onset };
  } finally {
    remote.pause();
    remote.srcObject = null;
    sender.close();
    receiver.close();
    output.stream.getTracks().forEach(track => track.stop());
    await context.close();
  }
}
