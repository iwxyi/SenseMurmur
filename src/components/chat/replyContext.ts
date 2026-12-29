import type { ChatExtensions } from '../../services/chatExtensions';
import { createContext } from 'react';
import type { Capability } from '../../services/replyCapabilities';
import type { ChatInputHandle } from './ChatInput';

import type { ReplyCache } from '../../services/replyCache';

export const ReplyContext = createContext<{
  enabled: (key: Capability, actor?: string) => boolean;
  composer: { readonly current: ChatInputHandle | null };
  canAttach: boolean;
  cache: ReplyCache;
  plugins?: ChatExtensions['plugins'];
} | null>(null);

export const ReplySource = createContext<{ actor: string; block: string } | null>(null);
