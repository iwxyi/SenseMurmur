import { describe, expect, it } from 'vitest';
import { resolveReplyCapability, setPreference, type ReplyPreferences } from './replyCapabilities';
import { chartSeries, tableCsv, tableFeedback, taskFeedback } from './replyData';

describe('reply capabilities', () => {
  it('resolves every three-state combination in both default profiles', () => {
    for (const mode of ['agent', 'open-chat']) {
      const levels = ['global', 'mode:' + mode, 'chat:c', 'role:r'];
      for (let n = 0; n < 81; n++) {
        let prefs: ReplyPreferences = {};
        let expected = { enabled: mode === 'agent', source: 'preset' };
        levels.forEach((level, i) => {
          const choice = [undefined, true, false][Math.floor(n / 3 ** i) % 3];
          prefs = setPreference(prefs, level, 'tables', choice);
          if (choice !== undefined) expected = { enabled: choice, source: level };
        });
        expect(resolveReplyCapability(prefs, 'tables', { mode, chatId: 'c', actor: 'r' })).toEqual(expected);
      }
    }
  });
  it('removes overrides without affecting unrelated scopes and keys', () => {
    const prefs = { 'role:a': { tasks: true, tables: false }, global: { tasks: false } };
    expect(resolveReplyCapability(prefs, 'tasks', { mode: 'agent', chatId: 'c', actor: 'b' }).enabled).toBe(false);
    expect(setPreference(prefs, 'role:a', 'tasks')).toEqual({ 'role:a': { tables: false }, global: { tasks: false } });
  });
});

describe('interactive Markdown feedback', () => {
  it('keeps the completion status of each task', () => {
    expect(taskFeedback(['写作', '检查'], [true, false])).toBe('清单进度（已完成 1/2）\n- [x] 写作\n- [ ] 检查');
  });
  it('distinguishes changed and selected rows', () => {
    const original = [['甲', '12'], ['乙', '30']];
    const edited = [['甲', '15'], ['乙', '30']];
    expect(tableFeedback(['项目','金额'], original, original, [])).toBe('');
    const changes = tableFeedback(['项目','金额'], original, edited, []);
    expect(changes).toContain('12 → 15');
    expect(changes).not.toContain('乙');
    const selected = tableFeedback(['项目','金额'], original, edited, [1]);
    expect(selected).toContain('乙');
    expect(selected).not.toContain('甲');
    expect(tableFeedback(['项目', '金额'], original, edited, [0])).toBe('我选择了以下内容\n第 1 行 项目：甲，金额：12 → 15');
  });
  it('handles negative and zero values and rejects noncomparable units', () => {
    expect(chartSeries([['-20%'], ['80%']], 0)).toEqual([{ left: 0, width: 20 }, { left: 20, width: 80 }]);
    expect(chartSeries([['0']], 0)).toEqual([{ left: 0, width: 0 }]);
    expect(chartSeries([['1,200'], ['2%']], 0)).toBeNull();
    expect(chartSeries([[''], ['4']], 0)).toBeNull();
  });
  it('quotes cells and prevents formula execution on CSV open', () => {
    expect(tableCsv([['a"b', '=1+2', '-5']])).toBe('\uFEFF"a""b","\'=1+2","-5"');
  });
});
