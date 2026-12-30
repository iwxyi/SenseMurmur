import { beforeEach, expect, it, vi } from 'vitest';
import { createTestCharacter, createTestChat } from '../../test/fixtures';
import { buildWerewolfGenerationPromptContext } from './werewolfScenario';
import { DEFAULT_AI_PROFILE } from '../../types/settings';
import { generateJsonResponse } from '../aiClient';
import { createProjectionContext, projectActionSchema, projectPrivatePayloads } from '../sessionProjection';
import { WEREWOLF_ENGINE } from '../engines/werewolfEngine';
import { getRoomTemplate } from '../roomTemplates';
import { chooseNightAction, nextNightChoice } from './nightChoice';

vi.mock('../aiClient', () => ({ generateJsonResponse: vi.fn() }));
const actors = ['alpha','beta','gamma','delta'].map((id, index) => createTestCharacter({ id, name: '角色' + index }));
function room() {
  return createTestChat({ mode: 'werewolf', sessionKind: getRoomTemplate('werewolf').sessionKind,
    memberIds: actors.map(item => item.id), isActive: true,
    scenarioState: { phase: 'night', werewolfRoleConfig: '秘密分配表' } });
}
beforeEach(() => vi.mocked(generateJsonResponse).mockReset());

it('lets the seer inspect and wolves act without exposing the target to bystanders', async () => {
  const chat = room();
  const visible = (id: string) => projectActionSchema(WEREWOLF_ENGINE, createProjectionContext(chat,
    WEREWOLF_ENGINE.buildParticipants(chat), id))?.actions.map(a => a.type);
  expect(visible('alpha')).toContain('inspect_player');
  expect(visible('beta')).not.toContain('inspect_player');
  expect(visible('delta')).toContain('wolf_vote');
  vi.mocked(generateJsonResponse).mockResolvedValueOnce('{"seat":4}').mockResolvedValueOnce('{"seat":2}');
  const inspect = await chooseNightAction(chat, actors, DEFAULT_AI_PROFILE, () => chat);
  expect(JSON.stringify(vi.mocked(generateJsonResponse).mock.calls[0][2])).not.toMatch(/秘密分配表|alpha|delta/);
  expect(inspect?.runtimeEvents).toEqual([]);
  Object.assign(chat, inspect?.chatPatch);
  const panels = (id?: string) => projectPrivatePayloads(chat,
    createProjectionContext(chat, WEREWOLF_ENGINE.buildParticipants(chat), id));
  const prompt = (speaker: typeof actors[number]) => buildWerewolfGenerationPromptContext({ conversation: chat, speaker }).additionalConstraints.join('');
  expect(panels('alpha')).toContainEqual(expect.objectContaining({ text: '你查验了 4 号，结果为狼人阵营。' }));
  expect(panels()).toEqual([]);
  expect(panels('beta').some(p => p.key === 'night-result')).toBe(false);
  expect(prompt(actors[0])).toContain('你查验了 4 号');
  expect(prompt(actors[1])).not.toContain('查验');
  expect(visible('alpha')).not.toContain('inspect_player');
  expect(nextNightChoice(chat)?.actorId).toBe('delta');
  const attack = await chooseNightAction(chat, actors, DEFAULT_AI_PROFILE, () => chat);
  expect(attack?.runtimeEvents).toEqual([]);
  Object.assign(chat, attack?.chatPatch);
  expect(prompt(actors[3])).toContain('狼队昨夜选择了 2 号');
  expect(prompt(actors[0])).not.toContain('狼队昨夜');
  expect(chat.worldState.phase).toBe('debating');
  expect(chat.worldState.recentEvent).not.toContain('对象');
  expect(nextNightChoice(chat)).toBeUndefined();
  expect(visible('alpha')).toContain('vote_player');
  expect(visible('beta')).not.toContain('vote_player');
  chat.memberIds.reverse();
  expect(panels('delta').some(p => p.key === 'night-result')).toBe(false);
  expect(panels('alpha').some(p => p.key === 'night-result')).toBe(false);
});

it('waits for a human seat and discards actions from a stale night', async () => {
  const chat = room();
  chat.memberIds[0] = 'user';
  expect(await chooseNightAction(chat, actors, DEFAULT_AI_PROFILE, () => chat)).toBeUndefined();
  expect(generateJsonResponse).not.toHaveBeenCalled();
  chat.memberIds[0] = 'alpha';
  vi.mocked(generateJsonResponse).mockResolvedValueOnce('{"seat":4}').mockResolvedValueOnce('{"seat":1}');
  expect(await chooseNightAction(chat, actors, DEFAULT_AI_PROFILE,
    () => ({ ...chat, scenarioState: { phase: 'debating' } }))).toBeUndefined();
  await expect(chooseNightAction(chat, actors, DEFAULT_AI_PROFILE, () => chat)).rejects.toThrow('不可用座位');
});
