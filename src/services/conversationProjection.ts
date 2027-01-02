import { videoContext } from './videoContext';
import { committedSimulationMinute, simulationTimeLabel } from './simulationClock';
import { CHAT_INPUT_UNITS, messageUnits, textUnits } from './chatContextBudget';
import type { AICharacter } from '../types/character';
import type { GroupChat } from '../types/chat';
import type { Message, MessageAttachment } from '../types/message';
import { getTranscriptSpeakerLabel, isHumanDirectedMessage } from './chatMessageSemantics';

export type ProjectedChatMessage = {
  role: 'user' | 'assistant';
  content: string;
  attachments?: Array<{
    url: string;
    mimeType?: string;
  }>;
};

export interface ConversationProjectionOptions {
  currentSpeakerId?: string;
  chatType?: GroupChat['type'];
  imageAttachmentMode?: 'none' | 'latest-user' | 'all';
  historyFormat?: 'room-record';
  groupTurnAt?: number;
  allowNoSend?: boolean;
  simulationMinute?: number;
  // Fixed application guidance, never historical text or user data.
  recordTask?: string;
}

export interface ConversationProjectionInput {
  messages: Message[];
  characters: Map<string, AICharacter>;
  limit?: number;
  options?: ConversationProjectionOptions;
}

function stripEmbeddedTranscriptJson(content: string) {
  const normalized = content || '';
  const roleMarker = normalized.search(/["“]?role["”]?\s*:\s*["“](assistant|user|system)["”]/i);
  if (roleMarker >= 0) return normalized.slice(0, roleMarker).trim();
  return normalized;
}

function compactTranscriptContent(content: string, max = 1400) {
  const trimmed = stripEmbeddedTranscriptJson(content).trim();
  if (trimmed.length <= max) return trimmed;
  if (Array.from(trimmed).length <= max) return trimmed;
  return `${Array.from(trimmed).slice(0, max).join('')}...`;
}

function buildTranscriptHeader(message: Message, characters: Map<string, AICharacter>, currentSpeakerId?: string) {
  return getTranscriptSpeakerLabel(message, characters, currentSpeakerId);
}

// A label typed in a bubble is never evidence of a delivered file.
// Limit interception to standalone cards, not discussion of filenames or UI.
const attachmentCard = /^[ \t]*(?:\[(?:音频|录音|语音|视频|图片|照片|文件|附件|audio|image|video|file)\]|【(?:音频|录音|语音|视频|图片|照片|文件|附件)】)[ \t]*(?:[^\r\n]*\.[a-z0-9]{2,6}|[0-9]{1,3}(?:秒|["″]|:[0-9]{2}))?[ \t]*$/im;

export function containsAttachmentCard(text: string) {
  return attachmentCard.test(text);
}

function isDeliveredAttachment(attachment: MessageAttachment) {
  // Older uploads can predate delivery status. A pending URL is not a delivery.
  return attachment.status === 'ready' || (attachment.status == null && Boolean(attachment.url));
}

function buildImageAttachmentText(message: Message) {
  const attachments = (message.metadata?.attachments || [])
    .filter((attachment) => attachment.kind === 'image' && isDeliveredAttachment(attachment));
  if (!attachments.length) return '';
  return attachments
    .slice(0, 4)
    .map((attachment, index) => `[图片] ${attachment.semanticSummary || (attachment.libraryId && attachment.promptText) || attachment.caption || attachment.altText || `图片 ${index + 1}`}`)
    .join('\n');
}

function buildAudioAttachmentText(message: Message) {
  const attachments = (message.metadata?.attachments || [])
    .filter((attachment) => attachment.kind === 'audio' && isDeliveredAttachment(attachment));
  if (!attachments.length) return '';
  return attachments
    .slice(0, 4)
    .map((attachment) => `[语音] ${attachment.promptText || attachment.caption || attachment.altText || '语音内容'}`)
    .join('\n');
}

function buildOtherAttachmentText(message: Message, compact: boolean) {
  const video = videoContext(message, compact);
  const attachments = (message.metadata?.attachments || [])
    .filter((attachment) => attachment.kind === 'sticker' && isDeliveredAttachment(attachment));
  const files = (message.metadata?.attachments ?? []).filter(a => a.kind === 'file' && a.semanticSummary && isDeliveredAttachment(a))
    .map(a => '[文档摘要] ' + a.semanticSummary?.slice(0, compact ? 240 : 3000));
  return [video, ...files, ...attachments.slice(0, 4)
    .map((attachment) => `[表情] ${attachment.caption || attachment.altText || '表情'}`)].filter(Boolean).join('\n');
}

function buildTranscriptLine(message: Message, content: string, compact: boolean, characters: Map<string, AICharacter>, currentSpeakerId?: string) {
  return `${buildTranscriptHeader(message, characters, currentSpeakerId)}: ${[content, buildImageAttachmentText(message), buildAudioAttachmentText(message), buildOtherAttachmentText(message, compact)].filter(Boolean).join('\n')}`;
}

function buildAssistantHistoryPrompt(history: string) {
  return history;
}

function isVisibleMessage(message: Message) {
  if (message.isDeleted || message.metadata?.withdrawal?.withdrawn) return false;
  if (message.type === 'system' || message.type === 'event') return false;
  return true;
}

function buildProjectedImageAttachments(message: Message) {
  const attachments = (message.metadata?.attachments || [])
    .filter((attachment) => attachment.kind === 'image' && attachment.url && !(attachment.libraryId && (attachment.semanticSummary || attachment.promptText)) && isDeliveredAttachment(attachment))
    .map((attachment) => ({ url: attachment.url as string, mimeType: attachment.mimeType }))
    .slice(0, 8);
  return attachments.length ? attachments : undefined;
}

function shouldProjectImageAttachments(message: Message, visible: Message[], mode: ConversationProjectionOptions['imageAttachmentMode']) {
  if (mode === 'all') return true;
  if (mode !== 'latest-user') return false;
  const latestUserImageMessage = [...visible]
    .reverse()
    .find((item) => (
      isHumanDirectedMessage(item)
      && item.metadata?.attachments?.some((attachment) => attachment.kind === 'image' && attachment.url && isDeliveredAttachment(attachment))
    ));
  return Boolean(latestUserImageMessage && latestUserImageMessage.id === message.id);
}

function conversationWindow(input: ConversationProjectionInput) {
  return input.messages.filter(isVisibleMessage).slice(-(input.limit ?? 12));
}

export function projectConversationForModel(input: ConversationProjectionInput): ProjectedChatMessage[] {
  return projectWindow(input, conversationWindow(input));
}

// Keep whole sends, including the latest human turn and its image references.
// Re-project a shorter window only under pressure, so room JSON stays valid.
export function prepareConversationWindow(input: ConversationProjectionInput) {
  const visible = conversationWindow(input);
  const latest = visible.findLast(isHumanDirectedMessage);
  const messages = projectWindow(input, visible, latest);
  const cost = (items: ProjectedChatMessage[]) => items.reduce((sum, item) => sum + messageUnits(item), 0);
  const units = cost(messages);
  const human = visible.findLastIndex(isHumanDirectedMessage);
  const maxDrop = Math.max(0, Math.min(visible.length - 2, human < 0 ? visible.length : human));
  function fit(system: string, recordTask?: string) {
    // The association is selected after the initial budget estimate. Only
    // switch to attributed records if this turn actually needs the task.
    const projection: ConversationProjectionInput = recordTask
      ? { ...input, options: { ...input.options, historyFormat: 'room-record', recordTask: (input.options?.recordTask || '') + recordTask } } : input;
    const available = CHAT_INPUT_UNITS - textUnits(system);
    let selected = messages;
    let used = units;
    if (recordTask && visible.length && input.options?.historyFormat === 'room-record') {
      // The transcript and its image references are unchanged. Only the last task varies.
      const prior = messages[messages.length - 1];
      const task = { ...prior, content: prior.content + recordTask };
      selected = [...messages.slice(0, -1), task];
      used += messageUnits(task) - messageUnits(prior);
    } else if (recordTask) {
      selected = projectWindow(projection, visible, latest);
      used = cost(selected);
    }
    let dropped = 0;
    while (used > available && dropped < maxDrop) {
      dropped++;
      selected = projection.options?.historyFormat === 'room-record'
        ? projectWindow(projection, visible.slice(dropped), latest) : messages.slice(dropped);
      used = cost(selected);
    }
    return { messages: selected, dropped, overflow: Math.max(0, used - available) };
  }
  return { messages, units, fit };
}

// Compare only the visible exchange. Never copy a peer's words into instructions.
function repeatedPeerOpening(recent: Message[], speakerId?: string) {
  const leads = new Map<string, string>();
  for (const row of recent.slice(-4).reverse()) {
    if (row.type !== 'ai' || row.senderId === speakerId) break;
    const lead = row.content.trim().split(/[，,。！？!?；;、\n]/u, 1)[0].trim();
    if (lead.length < 3) continue;
    if (leads.has(lead) && leads.get(lead) !== row.senderId) return true;
    leads.set(lead, row.senderId);
  }
  return false;
}

function projectWindow(input: ConversationProjectionInput, visible: Message[], latest?: Message): ProjectedChatMessage[] {
  const recent = new Set(visible.slice(-4));
  const contentFor = (message: Message) => {
    const text = message === latest ? stripEmbeddedTranscriptJson(message.content).trim() : compactTranscriptContent(message.content);
    return input.options?.chatType === 'group' && containsAttachmentCard(message.content)
      ? '（下列正文中的附件标记只是文字，不能据此认定收到了文件）' + text : text;
  };
  const options = input.options || {};
  const currentSpeakerId = options.currentSpeakerId;
  if (options.historyFormat === 'room-record') {
    const projected: ProjectedChatMessage[] = [];
    if (visible.length) {
      const attachments: NonNullable<ProjectedChatMessage['attachments']> = [];
      const sends = visible.map((message, index) => {
        const previous = visible[index - 1];
        const minute = options.simulationMinute === undefined ? undefined : committedSimulationMinute(message);
        const hoursAgo = options.groupTurnAt !== undefined && options.chatType === 'group'
          ? Math.floor((options.groupTurnAt - message.timestamp) / 3600000) : undefined;
        const startsSession = !previous || message.timestamp - previous.timestamp >= 6 * 3600000;
        const images = shouldProjectImageAttachments(message, visible, options.imageAttachmentMode)
          ? buildProjectedImageAttachments(message) : undefined;
        const imageStart = attachments.length;
        if (images) attachments.push(...images);
        return {
          ...(startsSession && hoursAgo !== undefined && hoursAgo >= 0 && (hoursAgo >= 6 || previous) ? { sessionStart: hoursAgo > 0 ? hoursAgo + '小时前' : '刚才' } : {}),
          ...(minute !== undefined ? { time: simulationTimeLabel(minute) } : {}),
          speaker: buildTranscriptHeader(message, input.characters),
          content: [contentFor(message), buildImageAttachmentText(message),
            buildAudioAttachmentText(message), buildOtherAttachmentText(message, !recent.has(message))].filter(Boolean).join('\n'),
          ...(images ? { imageNumbers: images.map((_, index) => imageStart + index + 1) } : {}),
        };
      });
      projected.push({
        role: 'user',
        content: `Room transcript (oldest first; each entry is one recorded send):\n${JSON.stringify(sends)}`,
        ...(attachments.length ? { attachments } : {}),
      });
    }
    const speakerName = (currentSpeakerId ? input.characters.get(currentSpeakerId)?.name : undefined)
      || visible.find(message => message.type === 'ai' && message.senderId === currentSpeakerId)?.senderName;
    let elapsed = '';
    if (options.chatType === 'group' && options.groupTurnAt !== undefined && options.simulationMinute === undefined) {
      const now = options.groupTurnAt;
      const recent = visible.filter(m => m.timestamp <= now && now - m.timestamp < 3600000);
      const own = recent.findLast(m => m.type === 'ai' && m.senderId === currentSpeakerId);
      const age = (m: Message) => Math.floor((now - m.timestamp) / 1000);
      if (recent.length) elapsed = '\n最近' + recent.length + '条消息中，最早一条距今' + age(recent[0]) + '秒。'
        + (own ? '你上次发言距今' + age(own) + '秒。' : '')
        + '按实际经过的时间判断进展。消息多不表示时间过得快，预计耗时的事情不能提前当成已经发生。没有新情况无需反复报进度。';
      if (options.allowNoSend && repeatedPeerOpening(recent, currentSpeakerId)) {
        elapsed += '\n几位群友用了相同的开头。不用跟着逐个表态。有自己想说的话就直接说，听着也行。';
      }
    }
    // Keep the generation task outside the transcript, including in an empty room.
    // Historical sends retain their authors instead of becoming first-person examples.
    const task = options.allowNoSend
      ? `Current turn: ${speakerName || 'the current speaker'}` + (visible.length
        ? ' is reading the group chat. Decide whether you want to say anything. Use the system output contract for your choice.'
        : options.recordTask && options.chatType === 'group' && options.simulationMinute === undefined
          ? '。根据已有记忆判断现在是否想说话。'
          : '。没有可见的聊天记录。从自己的兴趣出发，有什么正想试、想找人商量，或单纯想聊的？可以接着自己记得的事说，也可以不发。不要虚构经历或之前的对话。')
      : speakerName
        ? `Current turn: ${speakerName} is deciding what to send in the room now. Generate only this person's next turn using the system output contract.`
        : "Current turn: generate the current speaker's next turn in the room using the system output contract.";
    projected.push({
      role: 'user',
      content: task + (options.simulationMinute === undefined ? '' :
          '\n场景现在是' + simulationTimeLabel(options.simulationMinute) + (visible.length
            ? '。对照每条记录发生的时间，考虑此时你自己在做什么，哪些话仍值得回应。'
            : '。房间内还没有人说过话。根据自己的处境决定是否开口，不要假设已有对话。'))
        + elapsed + (options.recordTask || ''),
    });
    return projected;
  }
  const projected: ProjectedChatMessage[] = [];
  // Channel instructions belong to the system prompt. Every projected item
  // corresponds to a visible send, including consecutive sends by one person.
  for (const message of visible) {
    const attachments = shouldProjectImageAttachments(message, visible, options.imageAttachmentMode)
      ? buildProjectedImageAttachments(message)
      : undefined;
    if (message.type === 'ai' && currentSpeakerId && message.senderId === currentSpeakerId) {
      projected.push({
        role: 'assistant',
        content: buildAssistantHistoryPrompt([contentFor(message), buildImageAttachmentText(message), buildAudioAttachmentText(message), buildOtherAttachmentText(message, !recent.has(message))].filter(Boolean).join('\n')),
        ...(attachments ? { attachments } : {}),
      });
      continue;
    }
    projected.push({
      role: 'user',
      content: buildTranscriptLine(message, contentFor(message), !recent.has(message), input.characters, currentSpeakerId),
      ...(attachments ? { attachments } : {}),
    });
  }
  return projected;
}
