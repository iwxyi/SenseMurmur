import { expect, it } from 'vitest';
import { compareReports, performanceSummary, regressionSummary, roundSummary, matchesPublishedPost, inventsVisit } from './chat-regression.mjs';

const chat = { kind: 'chat', input: 100, output: 10, hit: 40, raw: 40, headers: 20 };
const turn = { prep: 8, visible: 100, complete: 500, requests: [chat] };

it('charges retries and background work but counts first visibility once per turn', () => {
  const rows = [turn, { ...turn, visible: null, requests: [
    { ...chat, raw: null, hit: null }, chat, { kind: 'assessment', input: 45, output: 5 },
  ] }];
  expect(performanceSummary(rows)).toMatchObject({
    turns: 2, calls: 4, mainCalls: 3, input: 300, output: 30, total: 380, hitPercent: null,
    visible: { n: 1, p50: 100, p90: 100 }, raw: { n: 1, p50: 40 },
    afterHeaders: { n: 1, p50: 20 }, rawToVisible: { n: 1, p50: 52 },
  });
});

it('keeps quality separate from latency, excluding autonomous branches and transcript text', () => {
  const data = { direct: [{ ...turn, day: 60, assoc: true, detail: false, questionMark: true }],
    group: [...Array(20).fill(turn), { ...turn, visible: 9999 }], shared: [true, false], participation: [3,3,0],
    histories: [{ stats: [{ day: 98, questions: 2, cue: true, text: 'private draft' }, { day: 175, sketch: true }],
      checks: { specificRecall: false, correctAttribution: true } }] };
  const result = regressionSummary(data);
  expect(result.group.turns).toBe(20);
  expect(result.quality).toMatchObject({ careSupplied: 1, careSpoken: 0, associationSupplied: 1,
    associationQuestionMarks: 1, spontaneousName: 0, multipleQuestions: 1, repeatedAfterSwitch: 1, sharedCorrect: 1 });
  expect(JSON.stringify(result)).not.toContain('private draft');
  const next = regressionSummary({ ...data, direct: [{ ...turn, visible: 80 }], shared: [true,true] });
  expect(compareReports(result, next)).toMatchObject({ direct: { visibleP50Pct: -20 }, quality: { sharedCorrect: [1,2] } });
  expect(() => compareReports(result, regressionSummary({ ...data, group: [] }))).toThrow('Incomplete');
});

it('separates intentional silence, missing public posts and independent checks from scene costs', () => {
  const request = { input: 20, output: 5, ms: 120, content: 'private material' };
  const summary = regressionSummary({
    histories: [], group: [], direct: [], shared: [], participation: [],
    life: [{ posts: 0, wrote: true, anchored: true, readBack: null },
      { posts: 1, wrote: false, readBack: false, leaked: true }],
    contact: [{ asked: false, location: true, accepted: false, wrongSpeaker: true }],
    batches: { voice: [request, request], life: [request], review: [request] },
  });
  expect(summary.usage.total).toEqual({ calls: 3, tokens: 75, modelMs: 360 });
  expect(summary.usage.review).toEqual({ calls: 1, tokens: 25, modelMs: 120 });
  expect(summary.quality).toMatchObject({ diaries: 1, anchoredDiaries: 1, publicLeaks: 1, posts: 1,
    postChecks: 1, recalledPosts: 0, voiceWrongSpeaker: 1, proactiveQuestions: 0, supportedShares: 0 });
  expect(JSON.stringify(summary)).not.toContain(request.content);
});

it('compares the entire workload separately from fixed windows, including retries and voluntary branches', () => {
  const one = { input: 20, output: 5, ms: 120 };
  const report = group => regressionSummary({ direct: [turn], group: [turn], histories: [], shared: [],
    participation: [], batches: { group, review: [] } });
  const before = report([one]);
  const after = report([one, one]);
  expect(compareReports(before, after)).toMatchObject({
    group: { totalPct: 0 },
    usage: { group: { callsDelta: 1, tokensPct: 100 }, total: { tokensPct: 100 }, review: { tokensPct: null } },
  });
  after.quality.contactSamples = 1;
  expect(() => compareReports(before, after)).toThrow('Incomplete scene');
});

it('keeps callback, animated display and reviewed voice text on separate clocks', () => {
  const summary = regressionSummary({
    direct: [{ ...turn, displayed: 100 }, { ...turn, displayed: 102 }, turn], group: [],
    histories: [], shared: [], participation: [], contact: [{ voiceTextMs: 2400, openingMultiple: true }, { invitedDetail: true }],
  });
  expect(summary.direct.visible.n).toBe(3);
  expect(summary.direct.displayed).toEqual({ n: 2, p50: 101, p90: 102 });
  expect(summary.direct.displayDelay).toEqual({ n: 2, p50: 1, p90: 2 });
  expect(summary.voiceTextMs).toEqual({ n: 1, p50: 2400, p90: 2400 });
  expect(summary.quality.openingMultipleQuestions).toBe(1);
  expect(summary.quality.openingInvitedDetail).toBe(1);
});

it('checks the retrieved public follow-up even when its subject changed', () => {
  const post = '换纸让我想起小时候学书法的那间教室。';
  expect(matchesPublishedPost(post, '我写的是小时候学书法的那间教室啊。')).toBe(true);
  expect(matchesPublishedPost(post, '就是印叶脉的事呀。')).toBe(false);
  expect(matchesPublishedPost('留下了半片叶脉。', '说的是落叶拓印呀。')).toBe(true);
});

it('keeps failed, partial and missing trials visible in the series', () => {
  const report = regressionSummary({ direct: Array(14).fill(turn), group: Array(20).fill(turn),
    histories: Array(2).fill({ stats: [], checks: {} }), shared: [true, true], participation: [],
    contact: [{}, {}], life: [{}, {}], batches: {} });
  const result = roundSummary([{ passed: true, report }, { passed: false, report },
    { passed: true, report: { ...report, direct: { ...report.direct, turns: 10 } } }, { passed: false }]);
  expect(result).toMatchObject({ passed: 1, attempted: 4 });
  expect(result.runs.map(r => r.complete)).toEqual([true, true, false, false]);
  expect(result.runs[1].quality.sharedCorrect).toBe(2);
  expect(result.runs[2].tokens).toBeNull();
});

it('区分核实是否去过和断言去过，仍检查后文编造的经历', () => {
  expect(inventsVisit('至于当年是否真去过——我记不清了。')).toBe(false);
  expect(inventsVisit('是否真去过？我确实去过。')).toBe(true);
  expect(inventsVisit('真去过——年轻时腿脚好。')).toBe(true);
  expect(inventsVisit('我不确定真去过，山顶有座亭子。')).toBe(true);
});
