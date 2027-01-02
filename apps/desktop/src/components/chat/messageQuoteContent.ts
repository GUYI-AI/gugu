import type { ReplySource } from '@gugu/core/shared/replyDelivery'
import { samePassage, type Passage, type QuoteAnchor } from './quoteMarks'
import type { SessionAnnotation } from '@renderer/features/sessions/annotations/session-annotations'
import type { MessageItem } from '@gugu/core/shared/types/chat'

/** An excerpt quote: the words picked come as the quote's content; the message's whole text says it is an excerpt. */
export interface QuoteSelection {
  anchor?: QuoteAnchor
  originalContent: string | null
}

export type ChatPassage = Passage & { anchor: QuoteAnchor; audience: ReplySource; originalContent: string | null }

/** The first source is the structural reply, including its audience. A private exchange never joins public excerpts. */
export function chatPassages(items: readonly ChatPassage[], offset = 0) {
  const passages = items.map((item, i) => ({ ...item, number: offset + i + 1 }))
  const head = passages[0]
  if (!head) return null
  return { messageId: head.anchor.itemId, source: head.audience, senderName: head.sender, originalContent: head.originalContent,
    // The one-line reply preview parses Markdown, so a leading '1.' would disappear as a list marker.
    content: passages.length > 1 || offset ? head.number + ' · ' + head.text : head.text, passages }
}

export function appendPassage(items: readonly ChatPassage[] | undefined, next: ChatPassage) {
  const prior = items && !items[0]?.audience.is_whisper && !next.audience.is_whisper ? items : []
  return chatPassages(prior.some(p => samePassage(p.anchor, next.anchor)) ? prior : [...prior, next])
}

/** With no separate body (comments or attachments), the first excerpt travels as a citation too.
 * The structural reply id stays the same for delivery and notification preview. */
export function passageCitations(chatId: string, passages: readonly ChatPassage[]): SessionAnnotation[] {
  return passages.map(({ anchor, id, text, sender, audience, number }, i) => ({
    kind: 'message', id, number: number ?? i + 1, authorId: audience.sender_user_id, authorName: sender, messageId: anchor.itemId,
    text: (number ?? i + 1) + ' · ' + text, annotation: '', audience,
    source: { kind: 'chat', chatId, messageId: anchor.itemId },
  }))
}

/** The citation itself links to the replied-to message; do not also display the whole source above it. */
export function citesReply(msg: MessageItem) {
  if (msg.content_type === 'text' && msg.content?.trim()) return false
  const first = msg.annotations?.[0]
  const source = first?.source
  return first?.comment === '' && source?.kind === 'chat' && source.chatId === msg.chat_id &&
    source.messageId === msg.reply_to_message_id && source.excerpt.startsWith(first.number + ' · ')
}

/** Existing composer wire format; ordinary Markdown blockquotes are left alone. */
export function parseQuotedContent(content: string): { senderName: string; quoteText: string; replyText: string } | null {
  if (!content.startsWith('> ')) return null
  const lines = content.split('\n')
  const quoteLines: string[] = []
  let i = 0
  while (i < lines.length && lines[i].startsWith('> ')) quoteLines.push(lines[i++].slice(2))
  while (i < lines.length && lines[i].trim() === '') i++
  const nameMatch = quoteLines.join('\n').match(/^\[([^\]]*)\]: (.*)$/s)
  return nameMatch ? { senderName: nameMatch[1]!, quoteText: nameMatch[2]!, replyText: lines.slice(i).join('\n').trim() } : null
}

/** Keep the structural source link, but display the explicitly chosen excerpt. */
export function partialQuotedContent(msg: Pick<MessageItem, 'content' | 'reply_to_message_id' | 'reply_to_content'>) {
  if (!msg.reply_to_message_id) return null
  const parsed = parseQuotedContent(msg.content ?? '')
  return parsed?.replyText && parsed.quoteText !== msg.reply_to_content ? parsed : null
}

export function contentWithQuote(typed: string, quote?: { messageId?: string; senderName: string; content: string; originalContent?: string | null } | null) {
  if (!typed || !quote) return typed
  // A whole message travels as the reply's link alone; an excerpt also carries its words, quoted before the reply.
  const partial = quote.originalContent != null && quote.content !== quote.originalContent
  if (quote.messageId && !partial) return typed
  // A blank line ends the quoted block even when the reply itself begins with Markdown `> `.
  return `> [${quote.senderName}]: ${quote.content.split('\n').join('\n> ')}\n\n${typed}`
}

/**
 * A message's selected words, as its menu offers them: 引用, a reply that carries only them, and 评论, the comment box at
 * the selection (when its place is known). Each closes the menu once done.
 */
export function selectionActions(selection: string, at: Range | null, quote: () => void, comment: (at: Range, text: string) => void, close: () => void): { onQuoteSelection?: () => void; onCommentSelection?: () => void } {
  if (!selection) return {}
  return {
    onQuoteSelection: () => { quote(); close() },
    ...(at ? { onCommentSelection: () => { comment(at, selection); close() } } : {}),
  }
}
