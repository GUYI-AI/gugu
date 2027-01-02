import type { ChatPassage } from './messageQuoteContent'
import { SelectionChips } from './SelectionChips'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { EyeOff, X } from '@/lib/icons'
import type { ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels'
import { useAttachmentObjectUrl } from '@/lib/attachmentBytes'
import { Button } from '../ui/Button'
import { IconButton } from '../ui/IconButton'
import type { ChatMessageComposerProps, ComposerAudience } from './chatComposerModels'
import { FileStorageNotice } from './FileStorageNotice'
import { PersonalFileStorageNotice } from './PersonalFileStorageNotice'
import { OneLineQuote } from './OneLineQuote'
import { quoteLineText } from './quoteLineText'
import { useChatStore } from '../../store/chatContext'
import { shownMemberName } from '../../lib/memberFallbackName'
import { shownAs } from '../../lib/contactDisplayName'
import { useContactAliases } from '../../hooks/useContactAliases'

function hasAttachment(messages: ChatMessageComposerProps['messages'], draft?: boolean) {
  return draft || messages?.some(row => row.content_type === 'attachment')
}

export function ChatComposerContextBands({ chatId, currentUserId, messages, hasDraftFile, isGroupChat, hidden, quoteContent, onQuoteConsumed, onRemovePassage, onLocatePassage, whisperTarget, onExitWhisper, phone }: ChatMessageComposerProps & ComposerAudience & {
  hasDraftFile?: boolean
  /** On a phone each line above the composer takes the whole width (ComposerContextRow). */
  phone?: boolean
}) {
  const { t } = useTranslation('messaging')
  const quote = useWholeQuote(quoteContent?.passages ? null : quoteContent)
  return <>
    {chatId && currentUserId && !hidden && hasAttachment(messages, hasDraftFile)
      && <PersonalFileStorageNotice key={currentUserId} userId={currentUserId} />}
    {chatId && isGroupChat && !hidden && <FileStorageNotice chatId={chatId} />}
    {(whisperTarget || quote) && <ComposerContextRow phone={phone}>
      {whisperTarget && <OneLineQuote variant="bar" testId="composer-whisper" className="gg-composer-whisper" mark={<EyeOff size={14} aria-hidden className="shrink-0 text-[var(--text-secondary)]" />}
        sender={t('composer.whisperTo', { name: whisperTarget.displayName })} text={t('composer.whisperOnlyYouTwo')}
        // On a phone the lines stack: a second × here would sit right over the quote's, and this one makes the words public.
        end={onExitWhisper && (phone
          ? <Button variant="ghost" size="sm" className="gg-composer-exit-whisper" onClick={onExitWhisper}>{t('composer.exitWhisper')}</Button>
          : <IconButton size="sm" aria-label={t('composer.exitWhisper')} title={t('composer.exitWhisper')} onClick={onExitWhisper}><X /></IconButton>)} />}
      {quote && <MessageQuotePreview quote={quote} onClear={onQuoteConsumed} testId={phone ? 'phone-composer-quote' : 'composer-quote'} />}
    </ComposerContextRow>}
    {quoteContent?.passages && <SelectionChips<ChatPassage> items={quoteContent.passages}
      remove={onRemovePassage && (item => onRemovePassage(item.id))}
      reveal={onLocatePassage && (item => onLocatePassage(item.anchor.itemId))} />}
  </>
}

/**
 * What the next message is attached to (a whisper, a reply), above the composer: one 28px line each, in one row. On
 * desktop each line is as wide as its words, up to 560 and never wider than the input; a reply that does not fit beside
 * the whisper wraps below it. On a phone each line takes the width, so the input area plus the keyboard stays within
 * 5/9 of the screen.
 */
export function ComposerContextRow({ phone, children }: { phone?: boolean; children: ReactNode }) {
  return <div className="gg-composer-context" data-phone={phone || undefined}>{children}</div>
}

/** The task composer, agent sessions and IM use the same quote line. Source ids are never presentation. */
export function MessageQuotePreview({ quote, onClear, testId = 'composer-quote' }: { quote: { senderName: string; content: string; attachment?: ParsedAttachment; unloaded?: boolean }; onClear?: () => void; testId?: string }) {
  const { t } = useTranslation('messaging')
  // The words given are the quote's (a whole message already written by quoteLineText, an excerpt, a session's prompt):
  // they are made one line the same way.
  return <OneLineQuote variant="bar" testId={testId} sender={quote.senderName} text={quoteLineText(t, { id: '', content: quote.content, unloaded: quote.unloaded }, quote.content).text}
    lead={quote.attachment?.kind === 'image' && <QuoteThumb attachment={quote.attachment} />}
    end={onClear && <IconButton size="sm" aria-label={t('composer.cancelQuote')} title={t('composer.cancelQuote')} onClick={onClear}><X /></IconButton>} />
}

/** The quoted image itself, 20px, so a reply to a picture reads as that picture rather than a label. */
function QuoteThumb({ attachment }: { attachment: ParsedAttachment }) {
  const view = useAttachmentObjectUrl(attachment.source, 'thumb', true, attachment.fileMetadata)
  return <span data-testid="quote-thumb" className="gg-one-line-quote-thumb">
    {view.status === 'ready' && <img src={view.objectUrl} alt="" />}
  </span>
}

function useWholeQuote(quoteContent: ChatMessageComposerProps['quoteContent']) {
  const { identitiesById } = useChatStore('identitiesById')
  const aliases = useContactAliases()
  // The band shows my alias and marks a removed sender (#4028); the draft keeps the bare name, which an excerpt quote
  // sends as text. A head that is not the sender's name (a card's, a file's) stays.
  const quotedId = quoteContent?.source?.sender_user_id
  const quoted = quotedId ? identitiesById[quotedId] : undefined
  const quote = quoteContent && { ...quoteContent, senderName: shownMemberName(shownAs(quoteContent.senderName,
    quoted && quoted.display_name === quoteContent.senderName ? aliases[quoted.id] : null), quoted?.removed_at) }
  return quote
}
