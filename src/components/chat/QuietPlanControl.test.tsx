import 'fake-indexeddb/auto';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { createTestChat } from '../../test/fixtures';
import { useChatStore } from '../../stores/useChatStore';
import QuietPlanControl from './QuietPlanControl';
import { revokeQuietPlans } from '../../services/revokeQuietPlans';

const room = createTestChat({ id: 'sample', memberIds: ['private-actor'], isActive: false,
  scenarioState: { allowQuietPlans: 'each', quietPlanWake: { actorId: 'private-actor', planId: 'hidden-plan', at: 10, sourceAt: 1 } } });

describe('quiet plan permissions in the group sidebar', () => {
  it('describes the grant without revealing pending private decisions', () => {
    const markup = renderToStaticMarkup(<QuietPlanControl chat={room} />);
    expect(markup).toContain('全群最多发一条消息');
    expect(markup).not.toMatch(/private-actor|hidden-plan/);
    const follow = renderToStaticMarkup(<QuietPlanControl chat={{ ...room, scenarioState: { ...room.scenarioState, allowQuietPlans: 'follow' } }} />);
    expect(follow).toContain('预约一次私下跟进');
    expect(follow).not.toMatch(/private-actor|hidden-plan/);
    expect(renderToStaticMarkup(<QuietPlanControl chat={{ ...room, scenarioState: {} }} />)).toBe('');
  });

  it('revokes against current state and rejects stale accounts and permission edits', async () => {
    const previous = useChatStore.getState();
    try {
      const current = { ...room, scenarioState: { ...room.scenarioState, phase: 'new' } };
      useChatStore.setState({ chats: [current] });
      expect(await revokeQuietPlans(room, AbortSignal.abort())).toBe(false);
      const signal = new AbortController().signal;
      expect(await revokeQuietPlans({ ...room, scenarioState: { allowQuietPlans: true } }, signal)).toBe(false);
      expect(useChatStore.getState().chats[0]).toEqual(current);
      expect(await revokeQuietPlans(room, signal)).toBe(true);
      expect(useChatStore.getState().chats[0].scenarioState).toMatchObject({ phase: 'new', quietPlanWake: null, allowQuietPlans: false });
      expect(await revokeQuietPlans(room, signal)).toBe(false);
    } finally { useChatStore.setState(previous, true); }
  });
});
