import { useEffect, useRef } from 'react';
import { createChatAutoSocialScheduler, type SocialScheduleInput } from '../services/worldSocialScheduler';

export { createChatAutoSocialScheduler, getAutoSocialFlowDelayMs, hasPendingAutoSocialEventCandidate } from '../services/worldSocialScheduler';

export function useChatAutoSocialFlow(params: SocialScheduleInput) {
  const schedulerRef = useRef<ReturnType<typeof createChatAutoSocialScheduler> | null>(null);
  const chatId = params.chat?.id;
  useEffect(() => {
    const scheduler = createChatAutoSocialScheduler();
    schedulerRef.current = scheduler;
    return () => {
      scheduler.dispose();
      schedulerRef.current = null;
    };
  }, [chatId]);
  useEffect(() => {
    schedulerRef.current?.update(params);
  }, [params]);
}
