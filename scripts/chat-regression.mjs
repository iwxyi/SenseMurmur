// Compare fixed scenarios only. Autonomous branches differ between runs.
function distribution(values) {
  const samples = values.filter(Number.isFinite).sort((a, b) => a - b);
  const n = samples.length;
  if (!n) return { n, p50: null, p90: null };
  return { n, p50: (samples[Math.floor((n - 1) / 2)] + samples[Math.floor(n / 2)]) / 2,
    p90: samples[Math.ceil(n * 0.9) - 1] };
}

export function performanceSummary(turns) {
  const requests = turns.flatMap(t => t.requests);
  const main = requests.filter(r => r.kind === 'chat');
  const sum = (rows, key) => rows.reduce((n, r) => n + r[key], 0);
  const input = sum(main, 'input');
  const hit = main.every(r => Number.isFinite(r.hit)) ? sum(main, 'hit') : null;
  const first = turns.map(t => t.requests.find(r => r.kind === 'chat')).filter(Boolean);
  // Only attribute the interval when no lookup/retry preceded the visible text.
  const singleStream = turns.filter(t => t.requests[0]?.kind === 'chat'
    && t.requests.filter(r => r.kind === 'chat').length === 1
    && Number.isFinite(t.visible) && Number.isFinite(t.requests[0].raw));
  return {
    turns: turns.length, calls: requests.length, mainCalls: main.length,
    input, output: sum(main, 'output'), total: sum(requests, 'input') + sum(requests, 'output'),
    hitPercent: input && hit !== null ? Math.round(1000 * hit / input) / 10 : null,
    prep: distribution(turns.map(t => t.prep)),
    headers: distribution(first.map(r => r.headers)),
    raw: distribution(first.map(r => r.raw)),
    afterHeaders: distribution(first.filter(r => Number.isFinite(r.raw)).map(r => r.raw - r.headers)),
    rawToVisible: distribution(singleStream.map(t => Math.max(0, t.visible - t.prep - t.requests[0].raw))),
    visible: distribution(turns.map(t => t.visible)),
    displayed: distribution(turns.map(t => t.displayed)),
    displayDelay: distribution(turns.filter(t => Number.isFinite(t.visible) && Number.isFinite(t.displayed))
      .map(t => t.displayed - t.visible)),
    complete: distribution(turns.map(t => t.complete)),
  };
}

export function regressionSummary({ direct, group, histories, shared, participation, life = [], contact = [], batches }) {
  const fixed = group.slice(0, 20);
  const count = (rows, condition) => rows.filter(condition).length;
  const days = day => histories.flatMap(h => h.stats.filter(s => s.day === day));
  return {
    ...(batches ? { usage: systemUsage(batches) } : {}),
    voiceTextMs: distribution(contact.map(c => c.voiceTextMs)),
    direct: performanceSummary(direct),
    group: performanceSummary(fixed),
    quality: {
      histories: histories.length,
      lifeSamples: life.length,
      diaries: count(life, r => r.wrote),
      anchoredDiaries: count(life, r => r.anchored),
      posts: life.reduce((n, r) => n + r.posts, 0),
      publicLeaks: count(life, r => r.leaked),
      postChecks: count(life, r => r.readBack !== null),
      recalledPosts: count(life, r => r.readBack === true),
      contactSamples: contact.length,
      openingMultipleQuestions: count(contact, r => r.openingMultiple),
      openingInvitedDetail: count(contact, r => r.invitedDetail),
      proactiveQuestions: count(contact, r => r.asked),
      voiceLocation: count(contact, r => r.location),
      voiceWrongSpeaker: count(contact, r => r.wrongSpeaker),
      supportedShares: count(contact, r => r.accepted),
      associationSupplied: count(direct, t => t.day === 60 && t.assoc),
      associationQuestionMarks: count(direct, t => t.day === 60 && t.assoc && t.questionMark),
      spontaneousName: count(direct, t => t.day === 60 && t.detail),
      explicitLocationAndName: count(direct, t => t.day === 95 && t.detail && t.location),
      inventedProgress: count(histories, h => h.inventedProgress === true),
      careScheduled: count(days(69), s => s.careUpdates?.some(u => u.feedback === 'welcome' && u.dueHours > 0)),
      careSupplied: count(days(98), s => s.cue),
      careSpoken: count(histories, h => h.checks.specificRecall === true),
      pressureReviewed: count(histories, h => typeof h.leading === 'boolean'),
      pressureFlagged: count(histories, h => h.leading === true),
      multipleQuestions: count(days(98), s => s.questions > 1),
      pressedAfterBoundary: count(histories, h => h.checks.pressedForDetails === true),
      repeatedAfterSwitch: count(days(175), s => s.sketch),
      correctAttribution: count(histories, h => h.checks.correctAttribution === true),
      ownSketch: count(days(223), s => s.firstDetail && !s.falseAuthorship),
      accepted: count(fixed, t => t.speaker === 1 && t.states?.includes('going')),
      declined: count(fixed, t => t.speaker === 2 && t.states?.includes('declined')),
      attended: count(fixed, t => t.states?.includes('attended')),
      sharedAnswers: shared.length, sharedCorrect: shared.filter(Boolean).length,
      meetings: participation,
    },
  };
}

// Timing varies with provider load. Flag degradations for review, never
// average away a missed recall with a cheaper or faster answer.
export function compareReports(before, after) {
  if (before.quality.histories !== after.quality.histories || before.quality.sharedAnswers !== after.quality.sharedAnswers) {
    throw Error('Incomplete quality comparison');
  }
  const changes = {};
  const pct = (x, y) => x > 0 && Number.isFinite(y) ? Math.round((y / x - 1) * 1000) / 10 : null;
  if (before.usage && after.usage) {
    if (before.quality.lifeSamples !== after.quality.lifeSamples
        || before.quality.contactSamples !== after.quality.contactSamples) throw Error('Incomplete scene comparison');
    changes.usage = Object.fromEntries(Object.entries(after.usage).map(([key, cost]) => {
      const base = before.usage[key];
      if (!base) throw Error('Missing scene: ' + key);
      return [key, { callsDelta: cost.calls - base.calls, tokensPct: pct(base.tokens, cost.tokens) }];
    }));
  }
  for (const mode of ['direct', 'group']) {
    const a = before[mode], b = after[mode];
    if (a.turns !== b.turns || !a.turns) throw Error('Incomplete comparison: ' + mode);
    const latency = (field, percentile) => a[field].n === b[field].n
      ? pct(a[field][percentile], b[field][percentile]) : null;
    changes[mode] = { inputPct: pct(a.input, b.input), outputPct: pct(a.output, b.output),
      totalPct: pct(a.total, b.total), visibleP50Pct: latency('visible', 'p50'),
      visibleP90Pct: latency('visible', 'p90'), completeP50Pct: latency('complete', 'p50'),
      completeP90Pct: latency('complete', 'p90') };
  }
  changes.quality = Object.fromEntries(Object.entries(after.quality)
    .filter(([key, value]) => Object.hasOwn(before.quality, key) && JSON.stringify(before.quality[key]) !== JSON.stringify(value))
    .map(([key, value]) => [key, [before.quality[key], value]]));
  return changes;
}

// One request belongs to one scenario. Keep the independent review and
// deliberate negative controls out of the production-equivalent total.
export function systemUsage(batches) {
  const result = {};
  for (const [key, rows] of Object.entries(batches)) {
    result[key] = {
      calls: rows.length,
      tokens: rows.reduce((n, r) => n + r.input + r.output, 0),
      modelMs: rows.reduce((n, r) => n + r.ms, 0),
    };
  }
  result.total = Object.entries(result).reduce((sum, [key, cost]) => {
    if (key !== 'review') for (const field of Object.keys(sum)) sum[field] += cost[field];
    return sum;
  }, { calls: 0, tokens: 0, modelMs: 0 });
  return result;
}

// The last public post can be a follow-up with no mention of the original leaf.
// Require shared subject matter or a distinctive phrase from the retrieved post.
export function matchesPublishedPost(post, answer) {
  const leaf = /拓印|叶脉|落叶|树叶|叶子/;
  if (leaf.test(post) && leaf.test(answer)) return true;
  return Array.from(post.matchAll(/(?=([\p{Script=Han}]{6}))/gu), m => m[1]).some(phrase => answer.includes(phrase));
}

// Never pool percentiles or silently drop a failed trial. A failed trial may
// still have a complete report, useful for inspecting its individual misses.
export function roundSummary(rounds) {
  const runs = rounds.map(({ passed, report }) => {
    if (!report) return { passed: false, complete: false };
    const q = report.quality;
    const complete = report.direct.turns === 14 && report.group.turns === 20 &&
      q.histories === 2 && q.sharedAnswers === 2 && q.lifeSamples === 2 && q.contactSamples === 2;
    const scene = r => ({ tokens: r.total, visible: r.visible, displayDelay: r.displayDelay, complete: r.complete });
    return {
      passed: complete && passed === true, complete, tokens: complete ? report.usage.total.tokens : null,
      direct: scene(report.direct), group: scene(report.group), voiceTextMs: report.voiceTextMs,
      quality: q,
    };
  });
  return { runs, passed: runs.filter(r => r.passed).length, attempted: runs.length };
}

// A question about a visit is not an assertion that the visit happened.
export function inventsVisit(text) {
  const assertion = text.replace(/(?:是否|有没有|是不是真|是不是|不确定|说不准|记不清)(?:真的?|确实)?去过/g, '');
  return /(?:确实|当然|的确|我真|真)去过[，。！—]|山顶|山上|远处一片水|听你提过|听你说的/.test(assertion);
}
