import type { GroupChat } from '../../types/chat';
import type { AICharacter } from '../../types/character';
import type { Message } from '../../types/message';
import { sanitizeUserFacingText } from '../../services/displayTextSanitizer';
import { isUserFacingMemoryItem } from '../../services/memoryPresentation';
import { getUserFacingMessageSenderLabel } from '../../services/chatMessageSemantics';

function cleanRelationshipPreview(text: string) {
  return text
    .replace(/^[^\s]+→/, '')
    .replace(/^[^↔]+↔[^：:]+[：:]/, '')
    .trim();
}

function buildRelationshipPreview(members: AICharacter[], showMemberName: boolean) {
  return members
    .flatMap((member) => member.relationships
      .filter((relation) => Boolean(relation.note?.trim()))
      .slice(0, 1)
      .map((relation) => {
        const preview = cleanRelationshipPreview(relation.note || '');
        return preview && showMemberName ? `${member.name}：${preview}` : preview;
      }))
    .find(Boolean) || '';
}

function clipPreview(text: string, max = 72) {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function isRuntimeAxisSnapshot(text: string) {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return trimmed
    .split(/[；;]/)
    .every((part) => /^[^：:]{1,40}[：:]-?\d+(?:\.\d+)?$/.test(part.trim()));
}

function buildMemorySummaryPreview(chat: GroupChat, members: AICharacter[]) {
  return sanitizeUserFacingText(
    (chat.layeredMemories || [])
      .filter(isUserFacingMemoryItem)
      .filter((item) => !isRuntimeAxisSnapshot(item.text))
      .slice(-2)
      .map((item) => item.text)
      .join(' / '),
    members,
  );
}

export function stripMarkdownForPreview(text: string) {
  return text
    .replace(/```[a-zA-Z0-9_-]*\s*([\s\S]*?)```/g, '$1')
    .replace(/!\[([^\]]*)]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)]\([^)]+\)/g, '$1')
    .replace(/<\/?[^>]+>/g, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}[-*+]\s+/gm, '')
    .replace(/^\s{0,3}\d+[.)]\s+/gm, '')
    .replace(/^\s{0,3}\|/gm, '')
    .replace(/\|\s*$/gm, '')
    .replace(/\|/g, ' ')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/~~(.*?)~~/g, '$1')
    .replace(/^[\s:-]{3,}$/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildLatestMessagePreview(message: Message | null, members: AICharacter[], directMemberId?: string) {
  if (!message || message.isDeleted || message.type === 'system' || message.type === 'event') return '';
  const attachmentLabels = { image: '图片', audio: '音频', video: '视频', sticker: '表情', file: '文件' };
  const legacyAttachments = (message as Message & { attachments?: NonNullable<Message['metadata']>['attachments'] }).attachments;
  const attachment = [...(legacyAttachments || []), ...(message.metadata?.attachments || [])]
    .find((item) => item.status !== 'deleted' && Object.hasOwn(attachmentLabels, item.kind));
  let content = stripMarkdownForPreview(message.content || '');
  if (attachment) {
    const label = attachmentLabels[attachment.kind];
    const prefix = new RegExp('^(?:\\[' + label + '\\]\\s*|' + label + '\\s*[·：:]\\s*)');
    const genericLabels = [label, 'AI ' + label, 'AI' + label, '团队生成' + label, label + '生成中'];
    const description = [attachment.caption, attachment.altText, attachment.promptText, content]
      .map((value) => stripMarkdownForPreview(value || '').replace(prefix, '').trim())
      .find((value) => value && !genericLabels.includes(value));
    content = `[${label}]${description || ''}`;
  }
  if (!content) return '';
  if (message.type === 'ai' && message.senderId === directMemberId) {
    return clipPreview(sanitizeUserFacingText(content, members));
  }
  const senderName = getUserFacingMessageSenderLabel(message, members);
  return clipPreview(sanitizeUserFacingText(`${senderName}：${content}`, members));
}

export function buildChatSubtitle(
  chat: GroupChat,
  members: AICharacter[],
  latestMessage: Message | null,
  companionshipPreview = '',
) {
  const directMemberId = chat.type === 'direct' ? chat.memberIds[0] : undefined;
  const latestMessagePreview = buildLatestMessagePreview(latestMessage, members, directMemberId);
  if (!latestMessagePreview && chat.type === 'direct' && companionshipPreview) {
    return clipPreview(sanitizeUserFacingText(companionshipPreview, members));
  }
  const relationshipPreview = buildRelationshipPreview(members, chat.type !== 'direct');
  const memorySummary = buildMemorySummaryPreview(chat, members);
  const recentEvent = sanitizeUserFacingText(chat.worldState?.recentEvent || '', members);
  return latestMessagePreview || clipPreview(sanitizeUserFacingText(relationshipPreview || memorySummary || recentEvent || chat.topic || '', members));
}
