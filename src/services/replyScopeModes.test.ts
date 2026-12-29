import { describe, expect, it } from 'vitest';
import { replyScopeModes } from './replyScopeModes';
import { isRoomTemplatePreset, listAvailableRoomTemplates } from './roomTemplates';

describe('reply scope visibility', () => {
  for (const developerMode of [false, true]) for (const agentEntitled of [false, true]) {
    it('matches group creation with developer=' + developerMode + ', agent=' + agentEntitled, () => {
      const options = { developerMode, agentEntitled, isZh: true };
      const rows = replyScopeModes(options);
      const ids = rows.map(row => row.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toEqual(expect.arrayContaining(['direct-chat', 'ai-private-thread', 'general-assistant']));
      expect(ids.includes('agent')).toBe(agentEntitled);
      expect(ids.includes('single-agent-workflow')).toBe(developerMode && agentEntitled);
      expect(ids.includes('werewolf-classic')).toBe(developerMode);
      expect(rows.some(row => row.planned)).toBe(developerMode);
      expect(rows.find(row => row.id === 'learning-progress')?.aliases.includes('面试训练')).toBe(developerMode);
      const groups = listAvailableRoomTemplates(options).filter(t => !isRoomTemplatePreset(t));
      for (const t of groups) {
        const row = rows.find(item => item.id === t.sessionKind.scenarioId)!;
        expect([row.name, ...row.aliases]).toContain(t.label);
      }
    });
  }
});
