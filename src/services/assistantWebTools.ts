import type { GroupChat } from '../types/chat';
import { allowsAssistantSkill } from './assistantSkills';

export function assistantMessageLinks(content: string) {
  return Array.from(content.matchAll(/https?:\/\/[^\s<>"'，。！？]+/gi), ([url]) => url.replace(/[)\]，。;,]+$/, ''));
}

export function needsAssistantWebTools(chat: GroupChat, content: string) {
  return allowsAssistantSkill(chat, 'network') && assistantMessageLinks(content).length > 0;
}

export function createAssistantWebTools(initialLinks: string[], assertNetwork: () => void) {
  const candidates = new Set(initialLinks);
  const inspected = new Set<string>();
  return {
    hasCandidate: (url: string) => candidates.has(url),
    async inspect(url?: string) {
      assertNetwork();
      if (!url || !candidates.has(url)) throw new Error('请选择用户提供或网页中发现的链接');
      if (inspected.has(url) || inspected.size >= 4) throw new Error('链接已读取或本轮已达到四次网页读取上限');
      inspected.add(url);
      const { fetchNetworkResource } = await import('./networkResourceService');
      const result = await fetchNetworkResource(url, 'readable', { timeoutMs: 12_000 });
      assertNetwork();
      candidates.add(result.finalUrl);
      const links = [];
      let remaining = 9_000;
      for (const link of (result.links || []).slice(0, 30)) {
        remaining -= link.url.length + link.text.length + 32;
        if (remaining < 0) break;
        candidates.add(link.url);
        links.push(link);
      }
      return JSON.stringify({ url: result.finalUrl, type: result.contentType, title: result.title?.slice(0, 200), text: result.text?.slice(0, 3_000), links });
    },
  };
}
