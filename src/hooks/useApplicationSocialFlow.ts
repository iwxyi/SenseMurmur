import { isOrdinarySocialGroup } from '../services/recallScope';
import { currentQuietWake, sameQuietReview, sameQuietCheckpoint } from '../services/quietReviewSchedule';
import { canContinueConversationsInBackground, subscribeBackgroundExecutionPreferences } from '../services/backgroundExecutionPreferences';
import { BackgroundExecutionDisabledError, scheduleBackgroundExecution } from '../services/backgroundExecutionScheduler';
import { ChatExecutionLeaseOwnedError, commitChatExecutionCheckpoint } from '../services/chatExecutionLease';
import { runWithConversationExecutionLock } from '../services/conversationExecutionLock';
import { currentWorkflowScope } from '../services/workflowRunRuntime';
import { getWorkspaceSignal } from '../services/workspaceLifecycle';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { readCommittedChatForExecution, useChatStore } from '../stores/useChatStore';
import { useCharacterStore } from '../stores/useCharacterStore';
import { useSettingsStore } from '../stores/useSettingsStore';
import { createApplicationSocialScheduler } from '../services/worldSocialScheduler';
export { createApplicationSocialScheduler } from '../services/worldSocialScheduler';
import type { AutoSocialEventFlowContext } from '../services/chatSurfaceActions';
import { buildPrivateSessionEvent } from '../services/directSessionHelpers';
import { buildRuntimeEventMessageContent, normalizeRuntimeEvent } from '../services/runtimeEventFactory';
import { persistLocalFirstMessage } from '../services/chatCommitMessage';
import { reportRecoverableError } from '../services/diagnostics';
import { getLocalDataUserId } from '../services/authStorageScope';
import type { GroupChat } from '../types/chat';
import { getUsablePreferredAIProfile } from '../types/settings';

export function getDailyMomentImageErrorMessage(error: unknown) {
  const diagnostic = error && typeof error === 'object' && 'diagnostic' in error
    ? error.diagnostic as { status?: number; code?: string } | undefined : undefined;
  const code = diagnostic?.code?.toLowerCase() || '';
  if (diagnostic?.status === 429) return '朋友圈配图服务请求受限，本次发布文字动态。';
  if (diagnostic?.status === 402 || /quota|insufficient|balance|points/.test(code)) {
    return '朋友圈配图额度不足，本次发布文字动态。';
  }
  if (diagnostic?.status === 401 || diagnostic?.status === 403) {
    return '朋友圈配图服务无权访问，本次发布文字动态。';
  }
  return '朋友圈配图生成失败，本次发布文字动态。';
}

const appendEventMessage: AutoSocialEventFlowContext['appendEventMessage'] = async (chatId, payload) => {
  const { useMessageStore } = await import('../stores/useMessageStore');
  const chat = useChatStore.getState().getChat(chatId);
  if (!chat || chat.deletedAt != null) return;
  const event = normalizeRuntimeEvent(buildPrivateSessionEvent(chat, payload));
  await persistLocalFirstMessage({
    message: { chatId, type: 'event', senderId: 'system', senderName: 'System',
      content: buildRuntimeEventMessageContent(event), emotion: 0 },
    timestamp: event.createdAt,
    upsertMessage: useMessageStore.getState().upsertMessage,
  });
};

export async function runScheduledQuietPlan(chat: GroupChat) {
  const wake = currentQuietWake(chat);
  if (!wake) return;
  if (!canContinueConversationsInBackground()) return 'busy' as const;
  const scope = currentWorkflowScope();
  const workspace = getWorkspaceSignal();
  const isCurrentSource = () => !workspace.aborted && scope === currentWorkflowScope()
    && canContinueConversationsInBackground();
  let started = false;
  return scheduleBackgroundExecution(chat.id, () => runWithConversationExecutionLock(scope, chat.id, async (signal, quietDeferredUntil) => {
    started = true;
    if (signal.aborted || workspace.aborted || scope !== currentWorkflowScope()) return;
    if (!canContinueConversationsInBackground()) return 'busy' as const;
    const { runQuietGroupPlan } = await import('../services/dailyMomentRuntime');
    const loaded = await useChatStore.getState().loadChat(chat.id);
    const current = loaded && currentQuietWake(loaded);
    if (!loaded || !current || !sameQuietReview(current, wake) || signal.aborted || workspace.aborted || scope !== currentWorkflowScope()) return;
    if (!canContinueConversationsInBackground()) return 'busy' as const;
    if (!current.claimed && !current.personalTime && !(quietDeferredUntil && quietDeferredUntil > Date.now())) {
      const { warmQuietSources } = await import('../services/factualMemory');
      await warmQuietSources(loaded, signal);
      if (signal.aborted || !isCurrentSource()) return;
    }
    return runQuietGroupPlan(loaded, {
      quietDeferredUntil,
      isCurrentSource,
      getChats: () => useChatStore.getState().chats,
      getCharacters: () => useCharacterStore.getState().characters,
      getProfiles: () => useSettingsStore.getState().aiProfiles,
      loadCharacter: useCharacterStore.getState().loadCharacter,
      applyChatRuntimePatch: async (id, build) => {
        if (signal.aborted || !isCurrentSource()) return false;
        const saved = await readCommittedChatForExecution(id);
        if (signal.aborted || !isCurrentSource()) return false;
        if (!saved) throw new Error('无法确认已保存的个人预约');
        let expected: { room: GroupChat; addedEventIds: string[] } | undefined;
        const changed = await useChatStore.getState().applyChatRuntimePatch(id, room => {
          if (!sameQuietCheckpoint(room, saved)) throw new Error('已保存的个人预约发生变化，请同步后核对');
          const patch = build(room);
          if (!patch) return null;
          const previous = new Set(room.runtimeEventsV2?.map(event => event.id));
          expected = { room: { ...room, ...patch },
            addedEventIds: patch.runtimeEventsV2?.filter(event => !previous.has(event.id)).map(event => event.id) ?? [] };
          return patch;
        });
        if (!changed || !expected || !isCurrentSource()) return false;
        await commitChatExecutionCheckpoint(id, signal, expected);
        return isCurrentSource() && !signal.aborted;
      },
    }, signal, async claimed => {
      const { offerQuietGroupMessage } = await import('../services/proactiveOpeningRuntime');
      const published = await offerQuietGroupMessage(chat.id, claimed, signal, isCurrentSource);
      const updated = useChatStore.getState().getChat(chat.id);
      if (published && updated && currentQuietWake(updated) && !signal.aborted && isCurrentSource()) {
        await commitChatExecutionCheckpoint(chat.id, signal, { room: updated, addedEventIds: [] });
      }
      return published;
    });
  }, workspace, wake.actorId), workspace, 'quiet-plan-' + chat.id + '-' + wake.planId).catch((error: unknown) => {
    if (!started && (error instanceof ChatExecutionLeaseOwnedError || error instanceof BackgroundExecutionDisabledError)) return 'busy' as const;
    throw error;
  });
}

export function useApplicationSocialFlow() {
  const backgroundEnabled = useSyncExternalStore(subscribeBackgroundExecutionPreferences, canContinueConversationsInBackground);
  const chats = useChatStore((state) => state.chats);
  const characters = useCharacterStore((state) => state.characters);
  const aiProfiles = useSettingsStore((state) => state.aiProfiles);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        if (!document.hidden && useChatStore.getState().chats.some(c => c.type === 'direct' && !c.deletedAt)) {
          const { runOpeningTick, runDirectLifeTick } = await import('../services/proactiveOpeningRuntime');
          if (!controller.signal.aborted) await runOpeningTick(controller.signal);
          if (!controller.signal.aborted) await runDirectLifeTick(controller.signal);
        }
      } catch (error) {
        if (!controller.signal.aborted) reportRecoverableError({ location: 'proactive-opening', error,
          userMessage: '主动陪伴本次未完成，正常聊天仍可使用。' });
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(tick, 15 * 60000);
      }
    };
    timer = setTimeout(tick, 60000);
    return () => { controller.abort(); clearTimeout(timer); };
  }, []);
  const schedulerRef = useRef<ReturnType<typeof createApplicationSocialScheduler> | null>(null);
  useEffect(() => {
    const scheduler = createApplicationSocialScheduler();
    schedulerRef.current = scheduler;
    return () => { scheduler.dispose(); schedulerRef.current = null; };
  }, []);
  useEffect(() => {
    schedulerRef.current?.update(chats, async (chat) => {
      const dataUserId = getLocalDataUserId();
      const isCurrentSource = () => {
        const source = useChatStore.getState().getChat(chat.id);
        return getLocalDataUserId() === dataUserId && source != null && isOrdinarySocialGroup(source) && source.deletedAt == null;
      };
      const loaded = await useChatStore.getState().loadChat(chat.id);
      if (!loaded || loaded.deletedAt != null || !isCurrentSource()) return;
      let dailyFailure: { error: unknown } | undefined;
      let nextCheckAt: number | undefined;
      try {
        const { runDailyMomentFlow } = await import('../services/dailyMomentRuntime');
        if (!isCurrentSource()) return;
        const dailyResult = await runDailyMomentFlow(chat.id, {
          isCurrentSource,
          getChats: () => useChatStore.getState().chats,
          getCharacters: () => useCharacterStore.getState().characters,
          getProfiles: () => useSettingsStore.getState().aiProfiles,
          loadCharacter: (id) => useCharacterStore.getState().loadCharacter(id),
          applyChatRuntimePatch: useChatStore.getState().applyChatRuntimePatch,
          onImageError: (error) => {
            const profile = getUsablePreferredAIProfile(useSettingsStore.getState().aiProfiles, 'image');
            reportRecoverableError({ location: 'daily-moment-image', error,
              extra: { provider: profile?.provider, model: profile?.model },
              userMessage: getDailyMomentImageErrorMessage(error) });
          },
        });
        nextCheckAt = dailyResult?.nextCheckAt;
      } catch (error) {
        dailyFailure = { error };
      }
      const [{ runAutoSocialEventFlowImpl }, { useMessageStore }] = await Promise.all([
        import('../services/chatSurfaceActions'),
        import('../stores/useMessageStore'),
      ]);
      if (!isCurrentSource()) return;
      const result = await runAutoSocialEventFlowImpl(loaded, {
        chats: useChatStore.getState().chats,
        characters: useCharacterStore.getState().characters,
        aiProfiles: useSettingsStore.getState().aiProfiles,
        updateChat: useChatStore.getState().updateChat,
        addMessage: useMessageStore.getState().addMessage,
        appendEventMessage,
      });
      if (dailyFailure) throw dailyFailure.error;
      return nextCheckAt ? { nextCheckAt } : result;
    }, (error) => reportRecoverableError({ location: 'application-social-flow', error,
      userMessage: '自动社交活动未完成，将按重试策略处理。' }), backgroundEnabled ? async chat => {
      try {
        return await runScheduledQuietPlan(chat);
      } catch (error) {
        reportRecoverableError({ location: 'quiet-personal-plan', error,
          userMessage: '角色的个人计划未能处理，本次不会自动重复请求。' });
      }
    } : undefined);
  }, [chats, characters, aiProfiles, backgroundEnabled]);
}
