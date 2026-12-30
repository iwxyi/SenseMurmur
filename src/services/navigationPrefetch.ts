import { useMessageStore } from '../stores/useMessageStore';

export async function prefetchChatDetail(chatId: string) {
  await useMessageStore.getState().prefetchMessages(chatId, { limit: 20 });
}
