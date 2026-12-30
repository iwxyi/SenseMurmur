import { beforeEach, expect, it, vi } from 'vitest';
import { createTestCharacter, createTestChat } from '../../test/fixtures';
import { buildWerewolfGenerationPromptContext } from './werewolfScenario';
import { DEFAULT_AI_PROFILE } from '../../types/settings';
import { generateJsonResponse } from '../aiClient';
import { createProjectionContext, projectActionSchema, projectPrivatePayloads } from '../sessionProjection';
import { WEREWOLF_ENGINE } from '../engines/werewolfEngine';
import { resolveSidebarProjectionData } from '../sessionEngineKernel';
import { runSessionActionImpl } from '../chatSurfaceActions';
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
  vi.mocked(generateJsonResponse).mockResolvedValueOnce('{"seat":1}');
  expect(await chooseNightAction(chat, actors, DEFAULT_AI_PROFILE,
    () => ({ ...chat, scenarioState: { phase: 'debating' } }))).toBeUndefined();
  expect(generateJsonResponse).not.toHaveBeenCalled();
  await expect(chooseNightAction(chat, actors, DEFAULT_AI_PROFILE, () => chat)).rejects.toThrow('不可用座位');
});

it.each(['fork', 'new leaf', 'new head', 'ref replaced', 'changed seats', 'new roles', 'stopped', 'another night'] as const)(
  'drops an in-flight inspection when the target seat stays put but the game changes (%s)', async change => {
    const chat = room();
    const main = { name: 'main', headNodeId: 'same', createdAt: 1, updatedAt: 1, version: 1 };
    chat.messageBranchState = { activeBranchName: 'main', activeLeafNodeId: 'same', refs: { main } };
    const live = structuredClone(chat);
    vi.mocked(generateJsonResponse).mockImplementationOnce(async () => {
      switch (change) {
        case 'fork': live.messageBranchState = { activeBranchName: 'fork', activeLeafNodeId: 'same' }; break;
        case 'new leaf': live.messageBranchState!.activeLeafNodeId = 'other'; break;
        case 'new head': live.messageBranchState!.refs!.main.headNodeId = 'other'; break;
        case 'ref replaced': live.messageBranchState!.refs!.main.version++; break;
        case 'changed seats': live.memberIds = ['alpha', 'gamma', 'beta', 'delta']; break;
        case 'new roles': live.scenarioState!.roleAssignments = [{ actorId: 'delta', roleId: 'villager' }]; break;
        case 'stopped': live.isActive = false; break;
        case 'another night': live.scenarioState!.sceneId = 'second-night'; break;
      }
      return '{"seat":4}';
    });
    expect(await chooseNightAction(chat, actors, DEFAULT_AI_PROFILE, () => live)).toBeUndefined();
    expect(generateJsonResponse).toHaveBeenCalledTimes(1);
    expect(live.scenarioState?.lastInspection).toBeUndefined();
  });

it('does not send a model request for an already stale or inactive night', async () => {
  const chat = room();
  const stopped = { ...chat, isActive: false };
  vi.mocked(generateJsonResponse).mockResolvedValue('{"seat":4}');
  expect(await chooseNightAction(chat, actors, DEFAULT_AI_PROFILE, () => stopped)).toBeUndefined();
  expect(await chooseNightAction(stopped, actors, DEFAULT_AI_PROFILE, () => stopped)).toBeUndefined();
  expect(generateJsonResponse).not.toHaveBeenCalled();
});

it('projects only the human seat’s actions and inspection in the sidebar', async () => {
  const chat = room();
  const sidebar = () => resolveSidebarProjectionData(WEREWOLF_ENGINE, chat);
  const actions = () => sidebar().actionSchema?.actions.map(action => action.type);
  const result = () => sidebar().privatePayloads.find(item => item.key === 'night-result');
  expect(sidebar().privatePayloads).toEqual([]);
  expect(sidebar().view.availableActions.map(action => action.type)).not.toContain('wolf_vote');
  chat.memberIds[0] = 'user';
  expect(actions()).toContain('inspect_player');
  expect(actions()).not.toContain('wolf_vote');
  const addMessage = vi.fn();
  const appendEventMessage = vi.fn();
  const action = sidebar().actionSchema?.actions.find(item => item.type === 'inspect_player');
  if (!action) throw Error('Missing human inspection action');
  await runSessionActionImpl({
    chat, chats: [chat], characters: actors, actionSchema: sidebar().actionSchema,
    speakAsChar: actors[3], addMessage, appendEventMessage, setSnackbar: vi.fn(),
    updateChat: async (_, patch) => { Object.assign(chat, patch); },
  }, action, { targetId: 'delta' }, vi.fn());
  expect(addMessage).not.toHaveBeenCalled();
  expect(appendEventMessage).not.toHaveBeenCalled();
  expect(result()?.text).toBe('你查验了 4 号，结果为狼人阵营。');
  expect(actions()).not.toContain('inspect_player');
  chat.memberIds = ['alpha', 'user', 'gamma', 'delta'];
  expect(result()).toBeUndefined();
  chat.memberIds = ['alpha', 'beta', 'gamma', 'user'];
  expect(actions()).toContain('wolf_vote');
  expect(result()).toBeUndefined();
  chat.memberIds = actors.map(actor => actor.id);
  expect(sidebar().privatePayloads).toEqual([]);
});

it('releases the seat after a failed save so the unchanged night can be retried', async () => {
  const chat = room();
  vi.mocked(generateJsonResponse).mockResolvedValue('{"seat":4}');
  const save = vi.fn().mockRejectedValueOnce(Error('write failed')).mockResolvedValueOnce(undefined);
  const inspect = () => chooseNightAction(chat, actors, DEFAULT_AI_PROFILE, () => chat, undefined, save);
  await expect(inspect()).rejects.toThrow('write failed');
  expect(chat.scenarioState?.lastInspection).toBeUndefined();
  expect((await inspect())?.chatPatch?.scenarioState?.lastInspection?.actorId).toBe('alpha');
  expect(save).toHaveBeenCalledTimes(2);
});
