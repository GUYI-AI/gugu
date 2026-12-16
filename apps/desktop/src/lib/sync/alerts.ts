/**
 * @@@message-alerts - a message one of my list's channels announced, told on once its row is drawn: to the app packages
 * that wait for it, and as a system notification. The row says muted, read and the title. Live only: a read of the list
 * announces nothing, so what came while I was away raises nothing.
 */
import { createChatNotificationPayload, shouldNotify, type MessageArrival } from '@gugu/core/shared/ui/notificationModels'
import { parseSystemNotice } from '@gugu/core/shared/ui/systemNotice'
import type { ChatItem, MessageItem } from '@gugu/core/shared/types/chat'
import { i18n } from '@/i18n'
import { platform } from '../../platform'
import { presentChatMessage } from '../chatNotificationPresentation'
import { rendererLogger } from '../log'
import { unknownMemberName } from '../memberFallbackName'
import { sendGroupPreview } from '../sendGroupPreview'
import { chatPreviewText } from '../systemNoticeText'
import type { Announced } from './listRead'
import { optionalCount, optionalText } from './wire'

const log = rendererLogger('chat-notification')
/** #3416 How long a banner waits for its pictures before going out without them (they are then refreshed, silently). */
const PRESENTATION_BUDGET_MS = 1200

/** What was announced, as its readers take it. A message without words (a too large event) has nothing to tell. */
export function arrivalOf({ id, message }: Announced): MessageArrival[] {
  const raw = message.preview
  if (!raw) return []
  return [{
    id: message.id, chat_id: id, seq: message.seq, created_at: raw.created_at, sender_user_id: optionalText(raw, 'sender_user_id'),
    content_type: (optionalText(raw, 'content_type') ?? 'text') as MessageItem['content_type'], client_message_id: optionalText(raw, 'client_message_id'),
    preview: optionalText(raw, 'preview') ?? '', send_group_id: message.send_group_id, send_group_size: optionalCount(raw, 'send_group_size', 'announced message'),
    calls: message.call !== null,
  }]
}

export type AlertSettings = { chatMessages: boolean; chatSound: boolean }

/**
 * @@@alert-claims (#4493) - one banner per message, and one for a send's files together: taken only once a banner is due,
 * so one that came muted or read does not take the place of a later one that rings. Per account, for as long as it is
 * signed in; let go as the conversation is read past (a send's, kept, are as many as banners shown).
 */
export function createAlertClaims(): (chat: ChatItem, message: MessageArrival) => boolean {
  const chats = new Map<string, { readSeq: number; sends: Map<string, number | null> }>()
  return (chat, message) => {
    let history = chats.get(chat.id)
    if (!history) chats.set(chat.id, history = { readSeq: chat.last_read_seq, sends: new Map() })
    if (chat.last_read_seq > history.readSeq) {
      history.readSeq = chat.last_read_seq
      for (const [id, seq] of history.sends) if (seq !== null && seq <= history.readSeq) history.sends.delete(id)
    }
    const id = message.send_group_id ? `send:${message.send_group_id}` : message.id
    if (history.sends.has(id)) return false
    history.sends.set(id, message.send_group_id ? null : message.seq)
    return true
  }
}

export async function notify(message: MessageArrival, chat: ChatItem, at: {
  accountId: string; settings: AlertSettings; peerName: string | null; onScreen: (chatId: string) => boolean
  /** The account is still the one signed in. */
  isCurrent: () => boolean
  claim: ReturnType<typeof createAlertClaims>
}): Promise<void> {
  if (!platform.capabilities.notifications) return
  if (!shouldNotify({ kind: 'message', accountId: at.accountId, chat, message }, { enabled: at.settings.chatMessages, onScreen: at.onScreen(chat.id) })) return
  if (!at.claim(chat, message)) return
  const words = sendGroupPreview(message.send_group_size) ?? chatPreviewText({ last_message_preview: message.preview, last_message_notice: parseSystemNotice(message) })
  const payload = { ...createChatNotificationPayload({ ...chat, last_message_preview: words || i18n.t('chatList.newMessage', { ns: 'messaging' }) },
    i18n.t('brand.name', { ns: 'main' }), at.peerName), silent: !at.settings.chatSound }
  const failed = (what: string) => (error: unknown) => { log.error({ error: error instanceof Error ? error.name : 'unknown' }, what); return null }
  // #3416 A host that draws conversations is told whose message this is (the other person's / the group's face, the real
  // author); the rest of the hosts get the notification exactly as before. Identity and faces stay on this device.
  const presented = platform.capabilities.conversationNotifications
    ? await import('../chatNotificationFaces').then(({ createNotificationFaceSources }) =>
      presentChatMessage({ accountId: at.accountId, chat, message, title: payload.title, unknownAuthorName: unknownMemberName() },
        createNotificationFaceSources(), PRESENTATION_BUDGET_MS)).catch(failed('chat notification presentation failed'))
    : null
  await platform.showNotification(presented ? { ...payload, presentation: presented.presentation } : payload)
  // Late pictures refresh the banner that is still up: same message, no new alert, never for another account.
  void presented?.refresh?.then(presentation => at.isCurrent() ? platform.showNotification({ ...payload, presentation }) : undefined)
    .catch(failed('chat notification picture refresh failed'))
}

/**
 * @@@card-reads - Android's message card counts announced messages until their conversation is read (here or on another
 * device). It is told which conversations were read to their end: once the server has answered my whole list, every read
 * one (the card may still count conversations from before this run), and from then on each one as it goes from unread to
 * read. A conversation the card does not count is ignored there.
 */
export function createCardReads(accountId: string): (rows: readonly ChatItem[]) => void {
  let unread: Set<string> | null = null
  return (rows) => {
    const tell = platform.readChatNotifications
    if (!tell) return
    const read: string[] = []
    const next = new Set<string>()
    for (const row of rows) {
      if (row.first_unread) next.add(row.id)
      else if (unread === null || unread.has(row.id)) read.push(row.id)
    }
    unread = next
    if (read.length) void tell(accountId, read).catch((error: unknown) => log.error({ error: error instanceof Error ? error.name : 'unknown' }, 'the message card could not be told of reads'))
  }
}
