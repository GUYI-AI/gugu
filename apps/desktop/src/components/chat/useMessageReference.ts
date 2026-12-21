import { useEffect } from 'react'
import { currentAuthSessionSignal } from '@/lib/authSessionLoss'
import { readAuthorizedReplyPreviews } from '@/lib/chat'
import { visibleMessageRows } from '@/lib/messageIngest'
import type { MessageReferenceTarget } from '@gugu/session-shared/markdown/dialect'
import { readMessageReference, widgetForOriginal, type WidgetOriginMessage } from '../../lib/widgetRegistry'
import { replica, useReplica, type Replica } from '../../lib/replica'
import { subscribeMessageGone } from '../../lib/messageGone'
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

/**
 * The read for this request: its value, the Error of a read that failed, or undefined while it is not read yet. Read
 * again when its chat's members change (account stream) or a message of its chat is gone (@@@message-gone): its own,
 * once the read says which seq it is (null: retracted or unreadable, nothing more to tell); any, while that is not known
 * yet. A new message changes no quote.
 */
function useAccountRead<Q, T>(model: Replica<[Q], T>, request: Q, chatOf: (request: Q, value: T | undefined) => string | undefined,
  seqOf: (value: T | undefined) => number | null | undefined = () => undefined): T | Error | undefined {
  const reading = useReplica(model, [request])
  const value = reading.state === 'value' ? reading.value : undefined
  const chatId = chatOf(request, value)
  const seq = seqOf(value)
  const key = JSON.stringify(request)
  useEffect(() => {
    const refresh = () => { void model.refresh(JSON.parse(key) as Q) }
    // Who may read it moved (@@@roster-changes). Not yet known (a widget quote before its first read): any change may be its.
    const members = subscribeRosterChanges((_viewer, changes) => {
      if (!chatId || changes.some(change => change.chatId === chatId)) refresh()
    })
    const gone = subscribeMessageGone((goneChat, goneSeq) => { if (seq !== null && (!chatId || (goneChat === chatId && (seq === undefined || goneSeq === undefined || goneSeq === seq)))) refresh() })
    return () => { members(); gone() }
  }, [chatId, seq, model, key])
  return reading.state === 'error' ? reading.error : value
}

type ReferenceRead = Awaited<ReturnType<typeof readMessageReference>>
const referenceChat = (target: MessageReferenceTarget, read: ReferenceRead | undefined) =>
  target.kind === 'message' ? target.chatId : read?.status === 'readable' ? read.message.chat_id : undefined
const referenceSeq = (read: ReferenceRead | undefined) => !read ? undefined : read.status === 'readable' ? read.message.seq : null
export const useMessageReference = (target: MessageReferenceTarget) => useAccountRead(messageReference, target, referenceChat, referenceSeq)
// The read is keyed by these fields alone: a row's receipts, delivery or reactions changing is not a new read, which would
// drop the widget's page until it is read again.
export const useWidgetOriginal = ({ id, chat_id, content }: WidgetOriginMessage) =>
  useAccountRead(widgetOriginal, { id, chat_id, content }, original => original.chat_id)

export type SentReplyTarget = { chatId: string; messageId: string }

async function loadSentRows(owner: string, session: AbortSignal, ids: Set<string>) {
  session.throwIfAborted()
  const rows = await readAuthorizedReplyPreviews([...ids], owner, session)
  const visible = await visibleMessageRows(owner, rows.flatMap(row => [
    { id: row.id, chat_id: row.chat_id },
    ...(row.reply_to_message_id ? [{ id: row.reply_to_message_id, chat_id: row.chat_id }] : []),
  ]))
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
export const useSentReply = (target: SentReplyTarget) => useAccountRead(sentReply, target, sent => sent.chatId)
