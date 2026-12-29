import { describe, expect, it } from 'vitest';
import { changeDay, choiceFeedback, dayKey, lanes, monthDays, planColumns } from './replyPlanning';
import { ReplyCache } from './replyCache';

describe('interactive schedule', () => {
  it('recognizes unambiguous columns and keeps empty dates available', () => {
    expect(planColumns(['状态', '开始', '结束', '金额'], [
      ['待办', '2024年2月29日', '2024/3/1', '30'],
      ['已完成', '', '2024-03-12', '32'],
    ])).toEqual({ status: 0, dates: [1, 2] });
    expect(planColumns(['任务', '日期'], [['A','2025-02-29'],['B','2025-02-23']])).toEqual({ status: -1, dates: [] });
    expect(planColumns(['标题'], [])).toEqual({ status: -1, dates: [] });
  });
  it('does not guess date fragments or normalize impossible dates', () => {
    for (const day of ['明天', '02/03/2025', '2026-02-29', '2026-05/04', '2026年13月1日', '2026-03-04 14:00']) {
      expect(dayKey(day)).toBe('');
    }
    expect(dayKey('2028.2.29')).toBe('2028-02-29');
    expect(changeDay('2025年1月1日', '2026-10-02')).toBe('2026年10月2日');
    expect(changeDay('', '2026-10-02')).toBe('2026-10-02');
    expect(changeDay('2025/11/30', '2026-12-01')).toBe('2026/12/01');
    expect(changeDay('2025/11/30', '2026-02-30')).toBe('2025/11/30');
  });
  it('starts weeks on Monday without local timezone shifts', () => {
    expect(monthDays('2024-02').slice(0, 4)).toEqual(['', '', '', '2024-02-01']);
    expect(monthDays('2024-02').at(-1)).toBe('2024-02-29');
    expect(monthDays('2026-12').at(-1)).toBe('2026-12-31');
  });
  it('keeps the original lanes after moving their last card', () => {
    expect(lanes([['待办']], [['已完成']], 0)).toEqual(['待办', '进行中', '已完成']);
    expect(lanes([['草稿'],['审核']], [['审核'],['发布']], 0)).toEqual(['草稿', '审核', '发布']);
  });
});

describe('personal choices', () => {
  it('keeps vote order separate from scores and omits unrated items', () => {
    const labels = ['甲', '乙', '丙'];
    expect(choiceFeedback(labels, [], [0,0,0])).toBe('');
    expect(choiceFeedback(labels, [2,1], [4,0,0])).toBe('我的选择（按优先级排列）\n1. 丙\n2. 乙\n我的评分（满分 5 分）\n甲：4 分');
    expect(choiceFeedback(labels, [], [0,0,5])).toBe('我的评分（满分 5 分）\n丙：5 分');
  });
  it('restores valid choices only for their own list and rejects invalid scores', () => {
    const cache = new ReplyCache();
    cache.saveChoices('one', [1,0], [5,2]);
    expect(cache.choices('one', 2)).toEqual({ selected: [1,0], scores: [5,2], notice: '' });
    expect(cache.choices('two', 2).selected).toEqual([]);
    cache.saveChoices('one', [1], [7,0]);
    expect(cache.choices('one', 2).notice).not.toBe('');
  });
});
