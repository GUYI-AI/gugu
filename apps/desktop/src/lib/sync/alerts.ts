import { currentInteractionPolicy } from '../interactionPolicy'
/**
 * @@@message-alerts - a message one of my list's channels announced, told on once its row is drawn: to the app packages
 * that wait for it, and as a system notification. The row says muted, read and the title. A read of the list announces
 * nothing; what it shows I missed while the link was down is told once more (@@@catch-up).
 */
import { createChatNotificationPayload, shouldNotify, type MessageArrival } from '@gugu/core/shared/ui/notificationModels'
import { isRoomChat } from '@gugu/core/shared/ui/chatModels'
import { parseSystemNotice } from '@gugu/core/shared/ui/systemNotice'
import type { ChatItem, MessageItem } from '@gugu/core/shared/types/chat'
import { i18n } from '@/i18n'
import { brand, inLanguage } from '../brand'
import { platform } from '../../platform'
import type { CardListed } from '../../platform/types'
import { presentChatMessage } from '../chatNotificationPresentation'
import { rendererLogger } from '../log'
import { unknownMemberName } from '../memberFallbackName'
import { sendGroupPreview } from '../sendGroupPreview'
import { chatPreviewText } from '../systemNoticeText'
import type { Announced } from './listRead'
import type { Preview } from '@gugu/core/shared/chat-list/conversation'
import { optionalCount, optionalText } from '@gugu/core/shared/chat-list/wire'

const log = rendererLogger('chat-notification')
/** #3416 How long a banner waits for its pictures before going out without them (they are then refreshed, silently). */
const PRESENTATION_BUDGET_MS = 1200

/** A message as the list holds it (a row's preview or latest call), as the alerts take it. */
export function arrivalOfPreview(chatId: string, preview: Preview, sendGroupId: string | null, calls: boolean): MessageArrival {
  return {
    id: preview.id, chat_id: chatId, seq: preview.seq, created_at: preview.created_at, sender_user_id: optionalText(preview, 'sender_user_id'),
    content_type: (optionalText(preview, 'content_type') ?? 'text') as MessageItem['content_type'], client_message_id: optionalText(preview, 'client_message_id'),
    preview: optionalText(preview, 'preview') ?? '', send_group_id: sendGroupId, send_group_size: optionalCount(preview, 'send_group_size', 'announced message'),
    calls,
  }
}

/** What was announced, as its readers take it. A message without words (a too large event) has nothing to tell. */
export function arrivalOf({ id, message }: Announced): MessageArrival[] {
  return message.preview ? [arrivalOfPreview(id, message.preview, message.send_group_id, message.call !== null)] : []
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
  /** A desktop banner that takes the place of the earlier one of this name instead of joining it. */
  replaces?: string
}): Promise<void> {
  if (!platform.capabilities.notifications) return
  if (!shouldNotify({ kind: 'message', accountId: at.accountId, chat, message }, { enabled: at.settings.chatMessages, onScreen: at.onScreen(chat.id) })) return
  if (!at.claim(chat, message)) return
  const words = sendGroupPreview(message.send_group_size) ?? chatPreviewText({ last_message_preview: message.preview, last_message_notice: parseSystemNotice(message) })
  const payload = { ...createChatNotificationPayload({ ...chat, last_message_preview: words || i18n.t('chatList.newMessage', { ns: 'messaging' }) },
    inLanguage(brand().name, i18n.language), at.peerName), ...(message.ownerNotice ? {} : { messageId: message.id }), silent: !at.settings.chatSound, ...(at.replaces ? { replaces: at.replaces } : {}) }
  // Android also uses the shared card when faces are unavailable or previews are private.
  // Pass only the already-filtered text, never resolve a shortcut or an identity for it.
  const plain = (title: string, body: string) => platform.showNotification({
    ...payload, title, body,
    ...(platform.updateWaitCard ? { plainCardAccount: at.accountId } : {}),
  })
  const policy = currentInteractionPolicy()
  if (policy?.accountId === at.accountId && policy.preview !== 'full') {
    const generic = i18n.t('chatList.newMessage', { ns: 'messaging' })
    await plain(policy.preview === 'hidden' ? inLanguage(brand().name, i18n.language) : payload.title, generic)
    return
  }
  const failed = (what: string) => (error: unknown) => { log.error({ error: error instanceof Error ? error.name : 'unknown' }, what); return null }
  // #3416 A host that draws conversations is told whose message this is (the other person's / the group's face, the real
  // author); the rest of the hosts get the notification exactly as before. Identity and faces stay on this device.
  const presented = platform.capabilities.conversationNotifications
    ? await import('../chatNotificationFaces').then(({ createNotificationFaceSources }) =>
      presentChatMessage({ accountId: at.accountId, chat, message, title: payload.title, unknownAuthorName: unknownMemberName() },
        createNotificationFaceSources(), PRESENTATION_BUDGET_MS)).catch(failed('chat notification presentation failed'))
    : null
  if (presented) await platform.showNotification({ ...payload, presentation: presented.presentation })
  else if (platform.updateWaitCard) await plain(payload.title, payload.body ?? '')
  else await platform.showNotification(payload)
  // Late pictures refresh the banner that is still up: same message, no new alert, never for another account.
  void presented?.refresh?.then(presentation => at.isCurrent() ? platform.showNotification({ ...payload, presentation }) : undefined)
    .catch(failed('chat notification picture refresh failed'))
}

/**
 * @@@card-reads - Android's message card counts announced messages until their conversation is read (here or on another
 * device). It is told which conversations were read to their end: once the server has answered my whole list, every read
 * one (the card may still count conversations from before this run), and from then on each one as it goes from unread to
 * read. When nothing of mine is unread (muted conversations aside) it is told so, once each time it becomes so: the card
 * then goes, the push service's too (@@@cold-start-card).
 *
 * A conversation that left my list (left, removed, dissolved) has no row to be read in, so it is told as read too: left on
 * the card it would stay the one a tap opens, with the others behind it out of reach. `stored`: the conversations of the
 * list as the last run stored it, for one that left while the app was not running.
 */
export function createCardReads(accountId: string, stored: Iterable<string> = [], alsoUnread: (row: ChatItem) => boolean = () => false): (rows: readonly ChatItem[], replaced?: ReadonlySet<string>) => void {
  let unread: Set<string> | null = null
  /** What the card may still count: at first whatever the last run held, then the unread ones. */
  let counted: ReadonlySet<string> = new Set(stored)
  let none = false
  return (rows, replaced) => {
    const tell = platform.readChatNotifications
    if (!tell) return
    const read: string[] = []
    const next = new Set<string>()
    for (const row of rows) {
      if (row.first_unread || alsoUnread(row)) {
        if (!row.first_unread && row.peer_user_id && replaced?.has(row.peer_user_id)) read.push(row.id)
        next.add(row.id)
      } else if (unread === null || unread.has(row.id)) read.push(row.id)
    }
    const listed = new Set(rows.map(row => row.id))
    for (const id of counted) if (!listed.has(id)) read.push(id)
    unread = counted = next
    const nothing = !rows.some(row => (row.first_unread || alsoUnread(row)) && !row.is_muted)
    const said = nothing && !none
    none = nothing
    if (read.length || said) void tell(accountId, read, nothing).catch((error: unknown) => log.error({ error: error instanceof Error ? error.name : 'unknown' }, 'the message card could not be told of reads'))
  }
}

/** Whether this host draws the message card: only then is anything read for it. */
export const drawsMessageCard = (): boolean => !!platform.listChatNotifications

/**
 * @@@cold-start-card - while the app was not running, the push service showed its own card, with no names or counts. At
 * the first answer of my list in a run, the conversations that called on me since the list stored at the end of the last
 * run (my own messages never call on me; muted ones are left out) take that card over, as "new" with no count. `before`:
 * each stored conversation's latest seq, taken before this run stores anything; null when nothing was stored (then no
 * conversation is listed: the push card stays until nothing is unread). Once per run and account.
 */
export function createCardListing(accountId: string, before: ReadonlyMap<string, number> | null): (rows: readonly ChatItem[], names: CardNames) => void {
  let done = false
  return (rows, names) => {
    const list = platform.listChatNotifications
    if (done || !list) return
    done = true
    if (!before) return
    const found = listedSince(before, rows, {
      title: row => createChatNotificationPayload(row, inLanguage(brand().name, i18n.language), names.peer(row)).title,
      caller: names.caller,
      newestMine: names.newestMine,
    })
    void list(accountId, found).catch((error: unknown) => log.error({ error: error instanceof Error ? error.name : 'unknown' }, 'the message card could not take over the push card'))
  }
}

/** What the list already holds, never asked for: a direct conversation's other person, who wrote a room's latest call (null
 * when this device does not know them; the line then shows the message alone), and whether a row's newest message is mine. */
export type CardNames = { peer: (row: ChatItem) => string | null; caller: (row: ChatItem) => string | null; newestMine: (row: ChatItem) => boolean }

/**
 * @@@catch-up - what called on me while the link was down reaches this device only as a read of the list. After each
 * answered read, `take` gives the unread conversations that called on me since I last had them, oldest first; the first
 * read of a run only notes where each stands. `heard`: a channel brought a call, which has had its own chance to ring.
 */
export function createMissedCalls(): {
  heard: (chatId: string, seq: number) => void
  take: (rows: readonly ChatItem[], names: CardNames) => CardListed[]
} {
  let known: Map<string, number> | null = null
  const heard = (chatId: string, seq: number): void => { known?.set(chatId, Math.max(known.get(chatId) ?? 0, seq)) }
  return {
    heard,
    take(rows, names) {
      const found = known ? listedSince(known, rows, {
        title: row => createChatNotificationPayload(row, inLanguage(brand().name, i18n.language), names.peer(row)).title,
        caller: names.caller,
        newestMine: names.newestMine,
      }) : []
      known ??= new Map()
      for (const row of rows) heard(row.id, row.next_message_seq - 1)
      return found
    },
  }
}

/**
 * The unread conversations that called on me after `before` (see @@@cold-start-card), oldest first. In a room that is its
 * latest call (naming me, @all, a reply to me). In a direct conversation every message of the other side calls on me and
 * the row carries no latest call: its newest message, when that is not mine. Sending does not move my read position (a
 * forward into the conversation, an agent sending as me), so a row can stay unread under a newest message of mine: such a
 * conversation is not listed.
 */
export function listedSince(before: ReadonlyMap<string, number>, rows: readonly ChatItem[], at: Pick<CardNames, 'caller' | 'newestMine'> & { title: (row: ChatItem) => string }): CardListed[] {
  const found: CardListed[] = []
  for (const row of rows) {
    if (row.is_muted || !row.first_unread) continue
    const since = before.get(row.id) ?? 0, room = isRoomChat(row.kind)
    if (!room && at.newestMine(row)) continue
    const latest = room
      ? row.latest_call && { seq: row.latest_call.seq, body: row.latest_call.preview, at: row.latest_call.created_at }
      : { seq: row.next_message_seq - 1, body: chatPreviewText(row), at: row.last_message_at ?? '' }
    if (!latest || latest.seq <= since) continue
    found.push(cardPreview(row, room, latest, at))
  }
  return found.sort((a, b) => a.sentAt - b.sentAt)
}

function cardPreview(row: ChatItem, room: boolean, latest: { body: string; at: string },
  at: Pick<CardNames, 'caller'> & { title: (row: ChatItem) => string }): CardListed {
  const preview = currentInteractionPolicy()?.preview ?? 'full'
  const hidden = preview === 'hidden'
  return { id: row.id, kind: room ? 'group' : 'dm', name: hidden ? inLanguage(brand().name, i18n.language) : at.title(row),
    body: preview === 'full' ? latest.body : i18n.t('chatList.newMessage', { ns: 'messaging' }), sentAt: Date.parse(latest.at) || 0,
    author: room && !hidden ? at.caller(row) ?? '' : '' }
}
