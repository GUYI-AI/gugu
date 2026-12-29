import { useEffect } from 'react'
import { mapWithConcurrency } from '@gugu/core/shared/mapWithConcurrency'
import { currentAuthSessionSignal } from '@/lib/authSessionLoss'
import { readAuthorizedReplyPreviews } from '@/lib/chat'
import { confirmRejoinedView } from '@/lib/conversationReads'
import { visibleMessageRows } from '@/lib/messageIngest'
import type { MessageReferenceTarget } from '@gugu/session-shared/markdown/dialect'
import { readMessageReference, widgetForOriginal, type WidgetOriginMessage } from '../../lib/widgetRegistry'
import { replica, replicaAccount, useReplica, type Replica } from '../../lib/replica'
import { subscribeMessageGone } from '../../lib/messageGone'
import { readChatSummaries, subscribeChatNames } from '../../lib/chatSummariesBridge'
import { subscribeRosterChanges } from '../../lib/rosterChanges'

// A card or widget mounted again (back in a conversation) shows its last read in the first frame while it is read again,
// instead of a loading frame. Kept for half an hour after nothing shows it: these are many and small.
const KEEP_MS = 30 * 60_000

const messageReference = replica({
  name: 'messageReference',
  scope: 'account',
  read: (owner: string, target: MessageReferenceTarget) => readMessageReference(target, owner),
  keep: KEEP_MS,
})
const widgetOriginal = replica({
  name: 'widgetOriginal',
  scope: 'account',
  read: (_owner: string, message: WidgetOriginMessage) => widgetForOriginal(message),
  keep: KEEP_MS,
})

// Topics inherit the source group's membership. A remote departure may drop the list row without
// delivering a roster change for the topic itself. Compare both sides of the list change.
export function observeReferenceAccess(chatId: string | undefined, reset: () => void, refresh: () => void) {
  let listed = readChatSummaries()
  const members = subscribeRosterChanges((viewer, changes) => {
    const room = chatId && listed?.get(chatId)
    const relevant = changes.filter(change => change.chatId === chatId || (room && change.chatId === room.sourceChatId))
    if (relevant.some(change => change.left && change.memberId === viewer)) reset()
    else if (relevant.length || !room || (room.kind === 'topic' && !room.sourceChatId
      && changes.some(change => change.left && change.memberId === viewer))) refresh()
  })
  const names = subscribeChatNames(() => {
    const before = listed
    const next = readChatSummaries()
    listed = next
    if (!before || !next || before === next) return
    const source = chatId && (before.get(chatId)?.sourceChatId || next.get(chatId)?.sourceChatId)
    const lost = (id: string | null | undefined) => id && before.has(id) && !next.has(id)
    if (lost(chatId) || lost(source)) reset()
    else if ((chatId && next.has(chatId) && !before.has(chatId)) || (source && next.has(source) && !before.has(source))) refresh()
    // A linked topic outside the list may inherit a membership we cannot identify yet.
    else if ((!chatId || !before.has(chatId)) && [...before.keys()].some(lost)) refresh()
  })
  return () => { members(); names() }
}

/**
 * The read for this request: its value, the Error of a read that failed, or undefined while it is not read yet. Read
 * again when its chat's members change (account stream) or a message of its chat is gone (@@@message-gone): its own,
 * once the read says which seq it is (null: retracted or unreadable, nothing more to tell); any, while that is not known
 * yet. A new message changes no quote.
 */
type ReferenceRow = { chatId?: string; seq?: number | null; messageId?: string; originalId?: string }

function useAccountRead<Q, T>(model: Replica<[Q], T>, request: Q, rowOf: (request: Q, value: T | undefined) => ReferenceRow): T | Error | undefined {
  const reading = useReplica(model, [request])
  const value = reading.state === 'value' ? reading.value : undefined
  const { chatId, seq, messageId, originalId } = rowOf(request, value)
  const key = JSON.stringify(request)
  useEffect(() => {
    const target = JSON.parse(key) as Q
    // A reset tears down a running widget. Keep the page while rechecking an ambiguous change.
    const reset = () => { void model.reset(target) }
    const refresh = () => { void model.refresh(target) }
    const members = observeReferenceAccess(chatId, reset, refresh)
    const gone = subscribeMessageGone((goneChat, goneSeq, local) => {
      if (seq === null || (chatId && goneChat !== chatId)) return
      if (local) {
        if (local.accountId !== replicaAccount().id) return
        if (local.messageId === messageId || local.messageId === originalId) reset()
        else if (!messageId || originalId) refresh()
      } else if (seq === undefined || goneSeq === undefined) refresh()
      else if (goneSeq === seq) reset()
    })
    return () => { members(); gone() }
  }, [chatId, seq, messageId, originalId, model, key])
  return reading.state === 'error' ? reading.error : value
}

export const useMessageReference = (target: MessageReferenceTarget) => useAccountRead(messageReference, target, (reference, read) => {
  if (read?.status === 'readable') return { chatId: read.message.chat_id, seq: read.message.seq, messageId: read.message.id }
  return { ...(reference.kind === 'message' && { chatId: reference.chatId, messageId: reference.messageId }), seq: read ? null : undefined }
})
// The sequence identifies a retraction, but only these three fields key the registry read.
export const useWidgetOriginal = ({ id, chat_id, content, seq }: WidgetOriginMessage & { seq?: number }) =>
  useAccountRead(widgetOriginal, { id, chat_id, content }, original => ({ chatId: original.chat_id, messageId: original.id, seq }))

export type SentReplyTarget = { chatId: string; messageId: string }

// A successful preview read can race a membership change. Never infer access from the list itself.
async function confirmDepartures(owner: string, keys: { id: string; chat_id: string }[], visible: { id: string }[], session: AbortSignal) {
  const shown = new Set(visible.map(row => row.id))
  const chats = new Set(keys.filter(row => !shown.has(row.id)).map(row => row.chat_id))
  const restored = await mapWithConcurrency([...chats], async id =>
    !!readChatSummaries()?.has(id) && confirmRejoinedView(owner, id, session))
  return restored.some(Boolean)
}

async function loadSentRows(owner: string, session: AbortSignal, ids: Set<string>) {
  session.throwIfAborted()
  const rows = await readAuthorizedReplyPreviews([...ids], owner, session)
  const keys = rows.flatMap(row => [
    { id: row.id, chat_id: row.chat_id },
    ...(row.reply_to_message_id ? [{ id: row.reply_to_message_id, chat_id: row.chat_id }] : []),
  ])
  let visible = await visibleMessageRows(owner, keys)
  if (visible.length < keys.length) {
    const restored = await confirmDepartures(owner, keys, visible, session)
    if (restored) visible = await visibleMessageRows(owner, keys)
  }
  session.throwIfAborted()
  const live = new Set(visible.map(row => row.id))
  return new Map(rows.filter(row => live.has(row.id) && row.reply_to_message_id && live.has(row.reply_to_message_id))
    .map(row => [row.id, row]))
}

type Batch = { owner: string; session: AbortSignal; ids: Set<string>; rows: ReturnType<typeof loadSentRows> }
let pending: Batch | undefined

// A paint shares one read. A disappearing row cancels its own result, never the adjacent rows' read.
function sentRows(owner: string, messageId: string) {
  const session = currentAuthSessionSignal()
  if (!pending || pending.owner !== owner || pending.session !== session) {
    const ids = new Set<string>()
    pending = { owner, session, ids, rows: Promise.resolve().then(() => {
      if (pending?.ids === ids) pending = undefined
      return loadSentRows(owner, session, ids)
    }) }
  }
  pending.ids.add(messageId)
  return pending.rows
}

// The receipt identifies the sent row. Only that row knows which original a #seq or short id resolved to.
export async function readSentReply(owner: string, { chatId, messageId }: SentReplyTarget, signal: AbortSignal) {
  signal.throwIfAborted()
  const row = (await sentRows(owner, messageId)).get(messageId)
  signal.throwIfAborted()
  if (!row || row.chat_id !== chatId || row.retracted_at || row.unreadable) return null
  if (!row.reply_to_message_id || !row.reply_to_content) return null
  return { id: row.reply_to_message_id, content: row.reply_to_content, sender: row.reply_to_sender_user_id }
}

const sentReply = replica({
  name: 'sentReplyQuote',
  scope: 'account',
  keep: 0,
  networkRead: ({ signal }, owner: string, sent: SentReplyTarget) => readSentReply(owner, sent, signal),
})

// Either end can be withdrawn. The sent row's sequence is different from the original's.
export const useSentReply = (target: SentReplyTarget) => useAccountRead(sentReply, target, (sent, row) => ({ ...sent, originalId: row?.id }))
