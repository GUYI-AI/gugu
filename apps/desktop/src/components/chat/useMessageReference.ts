import { useEffect } from 'react'
import type { MessageReferenceTarget } from '@gugu/session-shared/markdown/dialect'
import { readMessageReference, widgetForOriginal, type WidgetOriginMessage } from '../../lib/widgetRegistry'
import { replica, useReplica, type Replica } from '../../lib/replica'
import { useChatStore } from '../../store/chatContext'
import { subscribeMessageGone } from '../../lib/messageGone'

// A card or widget mounted again (back in a conversation) shows its last read in the first frame while it is read again,
// instead of a loading frame. Kept for half an hour after nothing shows it: these are many and small.
const KEEP_MS = 30 * 60_000

const messageReference = replica({
  name: 'messageReference',
  scope: 'account',
  networkRead: ({ signal }, owner: string, target: MessageReferenceTarget) => readMessageReference(target, owner, signal),
  keep: KEEP_MS,
})
const widgetOriginal = replica({
  name: 'widgetOriginal',
  scope: 'account',
  networkRead: ({ signal }, _owner: string, message: WidgetOriginMessage) => widgetForOriginal(message, signal),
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
  const { subscribeAccountRevision } = useChatStore('subscribeAccountRevision')
  const reading = useReplica(model, [request])
  const value = reading.state === 'value' ? reading.value : undefined
  const chatId = chatOf(request, value)
  const seq = seqOf(value)
  const key = JSON.stringify(request)
  useEffect(() => {
    const refresh = () => { void model.refresh(JSON.parse(key) as Q) }
    // Not yet known (a widget quote before its first read): any change may be its.
    const members = subscribeAccountRevision('chat_members_changed', operations => {
      if (!chatId || operations.some(operation => (operation.payload as { chat_id?: unknown } | null)?.chat_id === chatId)) refresh()
    }, refresh)
    const gone = subscribeMessageGone((goneChat, goneSeq) => { if (seq !== null && (!chatId || (goneChat === chatId && (seq === undefined || goneSeq === undefined || goneSeq === seq)))) refresh() })
    return () => { members(); gone() }
  }, [subscribeAccountRevision, chatId, seq, model, key])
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
