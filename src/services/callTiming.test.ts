import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useSettingsStore } from '../stores/useSettingsStore';
import { captureSpeechText } from './callSpeechDebug';
import { beginSynthesis, callDebugReport, recordCallLine, callTimings, finishTiming, markTiming, serverTiming, startTiming, timingSummary } from './callTiming';

const original = useSettingsStore.getState().developerMode;
beforeEach(() => { useSettingsStore.setState({ developerMode: true }); });
afterEach(() => {
  vi.restoreAllMocks();
  useSettingsStore.setState({ developerMode: original });
});

it('measures overlapping speech and generation from the last voiced frame, never by adding spans', () => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(700);
  startTiming('spoken', 'a', 'video', { end: 100, stop: 500, final: 650 });
  clock.mockReturnValue(720);
  markTiming('spoken', 'model');
  clock.mockReturnValue(970);
  markTiming('spoken', 'token');
  clock.mockReturnValue(1100);
  beginSynthesis('spoken');
  clock.mockReturnValue(1300);
  markTiming('spoken', 'generated');
  clock.mockReturnValue(1600);
  markTiming('spoken', 'pcm');
  serverTiming('spoken', 'serverMs', 460);
  serverTiming('spoken', 'upstreamMs', 420);
  clock.mockReturnValue(1650);
  markTiming('spoken', 'submit');
  clock.mockReturnValue(3100);
  markTiming('spoken', 'play');
  finishTiming('spoken', '已完成');
  const turn = callTimings('a')[0];
  expect(timingSummary(turn).total).toBe(3000);
  expect(Object.fromEntries(timingSummary(turn).rows)).toMatchObject({
    '停声 → 转写定稿': 550, '模型首包': 250, '合成与生成重叠': 200, '合成 → 浏览器首包': 500,
    '其中上游合成请求至首包': 420, '提交视频 → 检测到人声': 1450,
  });
});

it('isolates turns and discards stale synthesis markers and late events after interruption', () => {
  startTiming('first', 'b', 'voice');
  beginSynthesis('first');
  markTiming('first', 'pcm');
  serverTiming('first', 'serverMs', 350);
  beginSynthesis('first');
  finishTiming('first', '已中断');
  startTiming('second', 'b', 'video');
  markTiming('first', 'play');
  finishTiming('first', '已完成');
  const [second, first] = callTimings('b');
  expect(second.number).toBe(2);
  expect(first.status).toBe('已中断');
  expect(first.serverMs).toBeUndefined();
  expect(first.at.pcm).toBeUndefined();
  expect(timingSummary(first).total).toBeUndefined();
  expect(callTimings(undefined, 'first')).toEqual([first]);
  expect(first.syntheses).toBe(2);
});

it('does not collect or return diagnostics outside developer mode', () => {
  startTiming('visible', 'c', 'voice');
  useSettingsStore.setState({ developerMode: false });
  startTiming('ignored', 'c', 'video');
  expect(callTimings('c')).toEqual([]);
  useSettingsStore.setState({ developerMode: true });
  expect(callTimings('c').map(turn => turn.key)).toEqual(['visible']);
});

it('exports only this call in chronological order, with dialogue, synthesis and measured stages', () => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(500);
  startTiming('private-key', 'private-call', 'video', { end: 100, stop: 300, final: 400 });
  recordCallLine('private-key', 'userLine', '晚上好 https://private.example/path');
  recordCallLine('private-key', 'roleLine', '你好呀');
  captureSpeechText('private-key', '（轻笑）你好呀');
  markTiming('private-key', 'model');
  clock.mockReturnValue(800);
  markTiming('private-key', 'token');
  clock.mockReturnValue(2000);
  markTiming('private-key', 'play');
  finishTiming('private-key', '已完成');
  startTiming('another', 'unrelated', 'voice');
  recordCallLine('another', 'userLine', '无关台词');
  startTiming('interrupted', 'private-call', 'video', { end: 2000, final: 2000 });
  recordCallLine('interrupted', 'userLine', 'token=private-secret');
  finishTiming('interrupted', '已中断');
  startTiming('ongoing', 'private-call', 'voice', 2000);
  recordCallLine('ongoing', 'roleLine', '还在吗');
  const report = callDebugReport('private-call');
  expect(report?.count).toBe(3);
  expect(report?.text).toContain('视频停声至开口（已完成）共 1 轮，中位 1900，最长 1900，2 秒内 1 轮');
  expect(report?.text).toMatch(/我：晚上好.*\n角色台词：你好呀\n合成文本：（轻笑）你好呀/);
  expect(report?.text).toMatch(/模型首包 300.*已中断.*主动发言 · 进行中.*角色台词：还在吗/s);
  expect(report?.text).not.toMatch(/private|无关台词/);
  expect(callDebugReport('empty')).toBeUndefined();
  useSettingsStore.setState({ developerMode: false });
  expect(callDebugReport('private-call')).toBeUndefined();
});

it('includes overlapping resource steps even when the video arrives after speech', async () => {
  const { resourceTiming } = await import('./callTiming');
  startTiming('visual', 'images', 'video');
  resourceTiming('visual', 'AI 选材', 120);
  resourceTiming('visual', 'AI 选材', 90);
  finishTiming('visual', '已完成');
  resourceTiming('visual', '画面请求至确认', 715);
  expect(callDebugReport('images')?.text).toMatch(/AI 选材 210.*画面请求至确认 715/);
});
