import type { ChatCallPreview, ChatItem } from '@gugu/core/shared/types/chat'
import type { SystemNotice } from '@gugu/core/shared/ui/systemNotice'
import { i18n } from '@/i18n'
import { displayAgentReferences } from '../mentionMdast'
import { firstFencedLine, markdownPlainText, type PreviewLinkName } from '../markdownPlainText'
import { sendGroupPreview } from '../sendGroupPreview'

// @@@system-notice-text A system row in the reader's language. The server stores one Chinese sentence in content for
// agents and old clients; the marker says what kind of row it is (systemNotice.ts), so old rows read right too. Only
// the names, and for member-managed which sentence, come from content. A sentence not recognised stays as written.
// The sentences matched here are written by these gugu-backend functions: member-joined by chat.insert_group_member,
// agent-flood by chat.apply_agent_flood_rule and chat.enforce_agent_flood_passive, member-managed (left / removed /
// made admin / admin revoked / owner transferred) by chat.announce_group_management, topic-opened by chat.create_topic,
// webhook-changed (added / disabled / enabled again / deleted) by chat_private.announce_group_webhook.
const say = (key: Parameters<typeof i18n.t>[0], values?: Record<string, string>) => i18n.t(key, { ns: 'messaging', ...values })

const JOINED = ' 加入了群聊'
const JOINED_TOPIC = ' 加入了话题'
const TOPIC_OPENED = ' 开了话题:'
const SERVER_NAME_SEPARATOR = '、'

/** The topic row's actor and topic name, what a row with a link draws apart; null if content is not that sentence. */
export function topicOpenedParts(content: string): { lead: string; name: string } | null {
  const at = content.indexOf(TOPIC_OPENED)
  if (at < 0) return null
  return { lead: say('group.notice.topicOpened', { actor: content.slice(0, at) }), name: content.slice(at + TOPIC_OPENED.length) }
}

function memberManagedText(content: string): string {
  let m: RegExpMatchArray | null
  if ((m = content.match(/^(.*) 退出了群聊$/s))) return say('group.notice.left', { actor: m[1]! })
  if ((m = content.match(/^(.*) 将 (.*) 移出了群聊$/s))) return say('group.notice.removed', { actor: m[1]!, target: m[2]! })
  if ((m = content.match(/^(.*) 将 (.*) 设为管理员$/s))) return say('group.notice.madeAdmin', { actor: m[1]!, target: m[2]! })
  if ((m = content.match(/^(.*) 撤销了 (.*) 的管理员身份$/s))) return say('group.notice.revokedAdmin', { actor: m[1]!, target: m[2]! })
  if ((m = content.match(/^(.*) 将群主转让给 (.*)$/s))) return say('group.notice.transferredOwner', { actor: m[1]!, target: m[2]! })
  return content
}

const WEBHOOK_ACTIONS = { 添加了: 'webhookAdded', 停用了: 'webhookDisabled', 重新启用了: 'webhookEnabled', 删除了: 'webhookDeleted' } as const

function webhookChangedText(content: string): string {
  const m = content.match(/^(.*) (添加了|停用了|重新启用了|删除了) Webhook「(.*)」$/s)
  return m ? say(`group.notice.${WEBHOOK_ACTIONS[m[2] as keyof typeof WEBHOOK_ACTIONS]}`, { actor: m[1]!, name: m[3]! }) : content
}

export function systemNoticeText(notice: SystemNotice | null, content: string): string {
  switch (notice?.kind) {
    case 'migration-placeholder':
      return say('group.notice.migrationPlaceholder')
    case 'agent-flood':
      return content.startsWith('这条话题') ? say('group.notice.agentFloodTopic') : say('group.notice.agentFloodGroup')
    case 'member-joined': {
      const tail = notice.topic ? JOINED_TOPIC : JOINED
      const names = content.endsWith(tail) ? content.slice(0, -tail.length) : content
      return names.split(SERVER_NAME_SEPARATOR).join(say('group.memberJoined.separator')) + say(notice.topic ? 'group.memberJoined.joinedTopic' : 'group.memberJoined.joined')
    }
    case 'topic-opened': {
      const parts = topicOpenedParts(content)
      return parts ? parts.lead + parts.name : content
    }
    case 'member-managed':
      return memberManagedText(content)
    case 'webhook-changed':
      return webhookChangedText(content)
    default:
      return content
  }
}

/**
 * The chat list's last-message line, drawn in the viewer's language: files sent at once as their count, a system row as
 * its notice, anything else its stored preview. Words are made here, not stored, so a language switch redraws them.
 */
export function chatPreviewText(
  chat: Pick<ChatItem, 'last_message_preview' | 'last_message_notice' | 'last_message_send_group_size' | 'last_message_is_sticker'> & Partial<Pick<ChatItem, 'id'>>,
  call?: ChatCallPreview | null,
  resolveLink?: PreviewLinkName,
): string {
  if (call ? call.is_sticker : chat.last_message_is_sticker) return say('attachmentView.types.image')
  // A message that is only code or only a picture has no words: its first line of code, or that it is a picture.
  const preview = (text: string) => markdownPlainText(text, { chartLabel: say('chatPreview.chart'), resolveLink, chatId: call?.chat_id ?? chat.id })
    || firstFencedLine(text) || (/!\[[^\]]*\]\(/.test(text) ? say('quoteLine.image') : '')
  if (call) return preview(call.preview)
  return sendGroupPreview(chat.last_message_send_group_size) ?? (chat.last_message_notice ? systemNoticeText(chat.last_message_notice, chat.last_message_preview ?? '')
    : preview(displayAgentReferences(chat.last_message_preview ?? '', (_id, label) => `@${label}`)))
}
