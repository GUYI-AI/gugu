import type { MessageItem } from '@gugu/core/shared/types/chat'
import { parseAttachmentContent } from '@gugu/core/shared/ui/attachmentModels'
import { sendGroupLayoutEntry, type SendGroupLayout } from '@gugu/core/shared/sendGroupLayout'
import { originalSize } from './originalSize'
import { forwardQuote, type ForwardQuoteItem } from '@gugu/core/shared/ui/forwardQuote'
import { useCallback, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { useAuth } from '../../store/auth'
import { useChatStore, type ChatContextValue } from '../../store/chatContext'
import { markdownPlainText } from '../../lib/markdownPlainText'
import { unknownMemberName } from '../../lib/memberFallbackName'
import type { AppForwardFilesDetail } from '../../session/shared/extensions/app-runtime-protocol'

/**
 * What a forward carries, in reading order: chat messages, and words that have no chat message behind them
 * (a task's prompt and its agent's answer), under the name they were shown with; `sender: null` is the forwarder. A message's
 * `sender` names a speaker its row does not carry (what an agent sent, seen from its task). `senderId` is who said delivered
 * words: their name as this account knows it wins over the label the delivery wrote. `files` are bytes in no chat (a
 * working copy's files, an App packed to send): made once, sent as one send into each chat. A `folder` file is one in a
 * chat's folder, forwarded as that file.
 */
export type ForwardPiece =
  | { kind: 'message'; message: MessageItem; sender?: string }
  | { kind: 'text'; sender: string | null; text: string; senderId?: string | null }
  | { kind: 'files'; files: () => Promise<File[]> }
  | { kind: 'folder'; file: Extract<AppForwardFilesDetail, { files: unknown }>['files'][number] }

/** Opens the app's forward page from a view outside the chat (the task timeline); MessageForwardHost draws it. */
export const FORWARD_PIECES_OPEN = 'gugu:forward-pieces-open'

export function openForward(pieces: ForwardPiece[]): void {
  window.dispatchEvent(new CustomEvent<ForwardPiece[]>(FORWARD_PIECES_OPEN, { detail: pieces }))
}

/** The forwarder's note, and who it addresses (its @, resolved against the one chat it goes into). */
export type ForwardNote = { text: string; toUserIds: string[] }

type Send = Pick<ChatContextValue, 'forwardMessage' | 'sendMessageToChat' | 'sendAttachmentsToChat'>

/** #2581 Files of one send forwarded together land as one send (a new one in each chat); a file forwarded alone is on its own. */
function sendsForwardedTogether(own: readonly MessageItem[]): Map<string, MessageItem[]> {
  const sends = new Map<string, MessageItem[]>()
  for (const message of own) {
    if (message.content_type === 'attachment' && message.send_group_id) sends.set(message.send_group_id, [...sends.get(message.send_group_id) ?? [], message])
  }
  for (const [group, members] of sends) if (members.length < 2 || members.length > 10) sends.delete(group)
  return sends
}

/** gugu#4903 The album of the files forwarded together, as this side knows them: each file's kind and a picture's size. */
function forwardedLayout(members: readonly MessageItem[]): SendGroupLayout {
  return members.map((message) => {
    const meta = parseAttachmentContent(message.content, message)
    return meta ? sendGroupLayoutEntry(meta.fileName, meta.mimeType, originalSize(meta)) : { kind: 'file' as const }
  })
}
type Names = {
  /** A name this account knows for a user (`null` = the forwarder), if any: a big group's profiles load lazily, a member may have left. */
  knownName: (userId: string | null) => string | undefined
  /** Said for a speaker no name is known for (the chat's own 「未知成员」). */
  unknownName: string
}

const nameOf = (userId: string | null, names: Names) => names.knownName(userId) ?? names.unknownName

/** Who said a plain-text piece, by name. */
export function pieceSender(piece: Extract<ForwardPiece, { kind: 'text' }>, names: Names): string {
  return (piece.senderId ? names.knownName(piece.senderId) : undefined) ?? piece.sender ?? nameOf(null, names)
}

function prepareForwardPieces(pieces: readonly ForwardPiece[], names: Names) {
  const words: ForwardQuoteItem[] = []
  const own: MessageItem[] = []
  let source: MessageItem | undefined
  for (const piece of pieces) {
    if (piece.kind === 'files' || piece.kind === 'folder') continue
    if (piece.kind === 'text') {
      if (piece.text.trim()) words.push({ sender: pieceSender(piece, names), text: piece.text })
      continue
    }
    const { message } = piece
    if (message.content_type !== 'text') { own.push(message); continue }
    if (message.retracted_at || !message.content?.trim()) continue
    source ??= message
    words.push({
      sender: piece.sender ?? nameOf(message.sender_user_id, names),
      text: message.content,
      replyTo: message.reply_to_content ? { sender: message.reply_to_sender_user_id ? nameOf(message.reply_to_sender_user_id, names) : names.unknownName, text: markdownPlainText(message.reply_to_content) } : null,
    })
  }
  return { words, own, source }
}

/** Quote by speaker in one message. The note carries its @s and follows files when there are no quotes.
 *  Report each completed chat so partial retries send only the remaining copies. */
async function forwardToChats(pieces: readonly ForwardPiece[], targetChatIds: readonly string[], note: ForwardNote, io: Send & Names,
  sent: (chatId: string) => void = () => {}): Promise<void> {
  // Made before the first write: a failure to make them (an App that will not pack) sends nothing anywhere.
  const uploads = (await Promise.all(pieces.flatMap((piece) => piece.kind === 'files' ? [piece.files()] : []))).flat()
  // The first quoted chat message preserves source rights and the forwarded badge.
  const { words, own, source } = prepareForwardPieces(pieces, io)
  const body = words.length ? forwardQuote(words, note.text) : null
  const noteText = note.text.trim()
  const addressed = { toUserIds: note.toUserIds }
  const together = sendsForwardedTogether(own)
  for (const chatId of targetChatIds) {
    const landed = new Map([...together].map(([group, members]) => [group, { id: crypto.randomUUID(), size: members.length, layout: forwardedLayout(members) }]))
    if (body !== null) {
      if (source) await io.forwardMessage({ ...source, content: body, reply_to_message_id: null, reply_to_content: null, reply_to_sender_user_id: null }, chatId, addressed)
      else await io.sendMessageToChat(chatId, body, addressed)
    }
    for (const message of own) {
      const sendGroup = message.send_group_id ? landed.get(message.send_group_id) : undefined
      await (sendGroup ? io.forwardMessage(message, chatId, { sendGroup }) : io.forwardMessage(message, chatId))
    }
    for (const piece of pieces) if (piece.kind === 'folder') await io.forwardMessage(piece.file, chatId)
    // The uploads are a row once this returns; the note after them is delivered after them.
    const uploaded = uploads.length ? await io.sendAttachmentsToChat(chatId, uploads) : undefined
    if (body === null && noteText) await io.sendMessageToChat(chatId, noteText, { ...addressed, ...(uploaded ? { dependsOn: uploaded } : {}) })
    sent(chatId)
  }
}

/** `forwardToChats` with this account's chat store: senders named as the chat names them. */
export function useForwardToChats() {
  const { forwardMessage, sendMessageToChat, sendAttachmentsToChat } = useChatStore('forwardMessage', 'sendMessageToChat', 'sendAttachmentsToChat')
  const names = useForwardNames()
  return useCallback((pieces: readonly ForwardPiece[], targetChatIds: readonly string[], note: ForwardNote, sent?: (chatId: string) => void) =>
    forwardToChats(pieces, targetChatIds, note, { forwardMessage, sendMessageToChat, sendAttachmentsToChat, ...names }, sent),
  [forwardMessage, sendMessageToChat, sendAttachmentsToChat, names])
}

/** Names as this account's chat store knows them. */
export function useForwardNames(): Names {
  const { identitiesById }: { identitiesById: Partial<ChatContextValue['identitiesById']> } = useChatStore('identitiesById')
  const { user } = useAuth()
  useTranslation('messaging') // re-renders on a language change, so the label below is read again
  const unknownName = unknownMemberName()
  return useMemo(() => ({
    knownName: (userId: string | null) => {
      const id = userId ?? user?.id
      return (id ? identitiesById[id]?.display_name : undefined) || undefined
    },
    unknownName,
  }), [identitiesById, user, unknownName])
}
