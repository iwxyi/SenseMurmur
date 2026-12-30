import { describe, expect, it } from 'vitest';
import { DEFAULT_CHARACTER_MEMORY } from '../../types/character';
import { buildCharacterFormTabs, hasManualMemory } from './characterFormTabs';

describe('buildCharacterFormTabs', () => {
  it('starts with auto and keeps manual settings and persona while creating a character', () => {
    const tabs = buildCharacterFormTabs({ isEditingExistingCharacter: false, isZh: true });

    expect(tabs.map((item) => item.label)).toEqual(['自动', '设定', '人格']);
  });

  it('places activities inside the existing character editor before diary', () => {
    const tabs = buildCharacterFormTabs({ isEditingExistingCharacter: true, isZh: true });

    expect(tabs.map((item) => item.label)).toEqual(['设定', '人格', '关系', '记忆', '状态', '活动', '日记']);
    expect(tabs.find((item) => item.label === '活动')?.value).toBe(5);
    expect(tabs.find((item) => item.label === '日记')?.value).toBe(6);
  });

  it('keeps the same order in English', () => {
    const tabs = buildCharacterFormTabs({ isEditingExistingCharacter: true, isZh: false });

    expect(tabs.map((item) => item.label)).toEqual(['Config', 'Persona', 'Relations', 'Memory', 'Status', 'Activities', 'Diary']);
  });
});

describe('manual memory initial expansion', () => {
  it('collapses blank memory including whitespace', () => {
    expect(hasManualMemory(DEFAULT_CHARACTER_MEMORY)).toBe(false);
    expect(hasManualMemory({ ...DEFAULT_CHARACTER_MEMORY, shortTermSummary: ' ', secrets: ['  '] })).toBe(false);
  });

  it('expands a summary or any populated list', () => {
    expect(hasManualMemory({ ...DEFAULT_CHARACTER_MEMORY, shortTermSummary: '摘要' })).toBe(true);
    for (const field of ['longTerm', 'secrets', 'obsessions', 'tabooTopics', 'userMemories']) {
      expect(hasManualMemory({ ...DEFAULT_CHARACTER_MEMORY, [field]: [' ', '内容'] })).toBe(true);
    }
  });
});
