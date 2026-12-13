import type { MessageItem } from '@gugu/core/shared/types/chat'
import { forwardQuote, type ForwardQuoteItem } from '@gugu/core/shared/ui/forwardQuote'
import { parseAttachmentContent } from '@gugu/core/shared/ui/attachmentModels'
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
function sendsForwardedTogether(own: readonly OwnPiece[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const { message } of own) {
    if (message.content_type === 'attachment' && message.send_group_id) counts.set(message.send_group_id, (counts.get(message.send_group_id) ?? 0) + 1)
  }
  for (const [group, count] of counts) if (count < 2 || count > 10) counts.delete(group)
  return counts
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

/** A chat message forwarded as itself (a file, a card), with who said it, by name. */
type OwnPiece = { message: MessageItem; sender: string }

function prepareForwardPieces(pieces: readonly ForwardPiece[], names: Names) {
  const words: ForwardQuoteItem[] = []
  const own: OwnPiece[] = []
  let source: MessageItem | undefined
  for (const piece of pieces) {
    if (piece.kind === 'files' || piece.kind === 'folder') continue
    if (piece.kind === 'text') {
      if (piece.text.trim()) words.push({ sender: pieceSender(piece, names), text: piece.text })
      continue
    }
    const { message } = piece
    if (message.content_type !== 'text') { own.push({ message, sender: piece.sender ?? nameOf(message.sender_user_id, names) }); continue }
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

/**
 * A forward is one send, as the composer's: every message of it goes to the people the note addresses, and the note is
 * said once. @@@forward-note - Where the composer puts typed words: in the forward's text when it quotes anything; else as
 * the caption of its last file (the composer's caption rule), a file's own caption quoted under its speaker ahead of it;
 * else, with no file to carry it, as the text itself. Report each completed chat so partial retries send only the
 * remaining copies.
 */
async function forwardToChats(pieces: readonly ForwardPiece[], targetChatIds: readonly string[], note: ForwardNote, io: Send & Names,
  sent: (chatId: string) => void = () => {}): Promise<void> {
  // Made before the first write: a failure to make them (an App that will not pack) sends nothing anywhere.
  const uploads = (await Promise.all(pieces.flatMap((piece) => piece.kind === 'files' ? [piece.files()] : []))).flat()
  // The first quoted chat message preserves source rights and the forwarded badge.
  const { words, own, source } = prepareForwardPieces(pieces, io)
  const folders = pieces.filter((piece): piece is Extract<ForwardPiece, { kind: 'folder' }> => piece.kind === 'folder')
  const noteText = note.text.trim()
  const lastFile: OwnPiece | ForwardPiece | 'uploads' | undefined = uploads.length ? 'uploads' : folders.at(-1)
    ?? own.filter(({ message }) => message.content_type === 'attachment').at(-1)
  const body = words.length ? forwardQuote(words, note.text) : !lastFile && noteText ? noteText : null
  const captioned = !words.length && noteText ? lastFile : undefined
  const captionOf = ({ message, sender }: OwnPiece) => {
    const said = parseAttachmentContent(message.content, message)?.caption
    return said ? forwardQuote([{ sender, text: said }], noteText) : noteText
  }
  const addressed = { toUserIds: note.toUserIds }
  const together = sendsForwardedTogether(own)
  for (const chatId of targetChatIds) {
    const landed = new Map([...together].map(([group, size]) => [group, { id: crypto.randomUUID(), size, next: 0 }]))
    if (body !== null) {
      if (source) await io.forwardMessage({ ...source, content: body, reply_to_message_id: null, reply_to_content: null, reply_to_sender_user_id: null }, chatId, addressed)
      else await io.sendMessageToChat(chatId, body, addressed)
    }
    for (const piece of own) {
      const sendGroup = piece.message.send_group_id ? landed.get(piece.message.send_group_id) : undefined
      await io.forwardMessage(piece.message, chatId, { ...addressed, ...(piece === captioned ? { caption: captionOf(piece) } : {}),
        ...(sendGroup ? { sendGroup: { id: sendGroup.id, size: sendGroup.size, index: sendGroup.next++ } } : {}) })
    }
    for (const piece of folders) await io.forwardMessage(piece.file, chatId, { ...addressed, ...(piece === captioned ? { caption: noteText } : {}) })
    if (uploads.length) await io.sendAttachmentsToChat(chatId, uploads, { ...addressed, ...(captioned === 'uploads' ? { caption: noteText } : {}) })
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
