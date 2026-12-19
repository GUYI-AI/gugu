import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { EyeOff, X } from '@/lib/icons'
import { cn } from '@/lib/cn'
import type { ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels'
import { displayAgentReferences } from '@/lib/mentionMdast'
import { useAttachmentObjectUrl } from '@/lib/attachmentBytes'
import { IconButton } from '../ui/IconButton'
import type { ChatMessageComposerProps } from './chatComposerModels'
import { FileStorageNotice } from './FileStorageNotice'
import { OneLineQuote } from './OneLineQuote'
import { useChatStore } from '../../store/chatContext'
import { shownMemberName } from '../../lib/memberFallbackName'

export function ChatComposerContextBands({ chatId, isGroupChat, hidden, quoteContent, onQuoteConsumed, whisperTarget, onExitWhisper, phone }: ChatMessageComposerProps & {
  /** On a phone the reply is one 28px line (OneLineQuote `bar`), so the input area plus the keyboard stays within 5/9 of the screen. */
  phone?: boolean
}) {
  const { t } = useTranslation('messaging')
  const { identitiesById } = useChatStore('identitiesById')
  // The band shows a removed sender marked (#4028); the draft keeps the bare name, which an excerpt quote sends as text.
  const quotedRemovedAt = quoteContent?.source?.sender_user_id ? identitiesById[quoteContent.source.sender_user_id]?.removed_at : null
  const quote = quoteContent && { ...quoteContent, senderName: shownMemberName(quoteContent.senderName, quotedRemovedAt) }
  return <>
    {chatId && isGroupChat && !hidden && <FileStorageNotice chatId={chatId} />}
    {/* 回复和悄悄话是同一种卡,浮在消息流上,底只给卡自己(owner 10-25)。 */}
    {(whisperTarget || quote && !phone) && <ComposerContextRow>
      {whisperTarget && <ComposerContextCard className="shrink-0" lead={<EyeOff size={16} className="shrink-0 text-[var(--text-secondary)]" />}
        title={t('composer.whisperTo', { name: whisperTarget.displayName })} titleClassName="text-[var(--fg)]"
        detail={t('composer.whisperOnlyYouTwo')} closeLabel={t('composer.exitWhisper')} onClose={onExitWhisper} />}
      {quote && !phone && <MessageQuotePreview quote={quote} onClear={onQuoteConsumed} />}
    </ComposerContextRow>}
    {quote && phone && <OneLineQuote variant="bar" className="mb-1" testId="phone-composer-quote" sender={quote.senderName}
      text={displayAgentReferences(quote.content, (_id, label) => `@${label}`)}
      end={onQuoteConsumed && <IconButton size="sm" aria-label={t('composer.cancelQuote')} title={t('composer.cancelQuote')} onClick={onQuoteConsumed}><X /></IconButton>} />}
  </>
}


/** The cards above a composer sit in one row, 8 apart; when the reply card would get less than 120 it wraps below. */
export function ComposerContextRow({ children }: { children: ReactNode }) {
  return <div className="mb-1.5 flex max-w-full flex-wrap items-end gap-2">{children}</div>
}

/** One card above the composer: what the next message is attached to (a reply, a whisper). */
function ComposerContextCard({ lead, title, titleClassName, detail, closeLabel, onClose, className }: {
  lead: ReactNode; title?: string; titleClassName: string; detail: ReactNode; closeLabel: string; onClose?: () => void; className?: string
}) {
  return <div className={cn('flex items-center gap-2 rounded-[var(--radius-document)] bg-[var(--card)] px-2 py-1 shadow-[var(--shadow-lift)]', className)}>
    {lead}
    <div className="min-w-0 max-w-60 overflow-hidden py-1">
      {title && <div className={cn('truncate text-[length:var(--font-body)] font-medium leading-[var(--lh-body)]', titleClassName)}>{title}</div>}
      <div className="truncate text-[length:var(--font-body)] leading-[var(--lh-body)] text-[var(--text-secondary)]">{detail}</div>
    </div>
    {onClose && <IconButton size="sm" tone="strong" aria-label={closeLabel} title={closeLabel} onClick={onClose}><X /></IconButton>}
  </div>
}

/** The task composer and IM use the same quote preview. Source ids are never presentation. */
export function MessageQuotePreview({ quote, onClear }: { quote: { senderName: string; content: string; attachment?: ParsedAttachment }; onClear?: () => void }) {
  const { t } = useTranslation('messaging')
  return <ComposerContextCard className="min-w-[120px] max-w-max grow basis-[120px]"
    lead={<>
      <div className="h-6 w-1 shrink-0 rounded-[var(--radius-control)] bg-[var(--primary)]" />
      {quote.attachment?.kind === 'image' && <QuoteThumb attachment={quote.attachment} />}
    </>}
    title={quote.senderName} titleClassName="text-[var(--primary)]"
    detail={displayAgentReferences(quote.content, (_id, label) => `@${label}`)} closeLabel={t('composer.cancelQuote')} onClose={onClear} />
}

/** The quoted image itself, so a reply to a picture reads as that picture rather than a label. */
function QuoteThumb({ attachment }: { attachment: ParsedAttachment }) {
  const view = useAttachmentObjectUrl(attachment.source, 'thumb', true, attachment.fileMetadata)
  return <div data-testid="quote-thumb" className="size-8 shrink-0 overflow-hidden rounded-[var(--radius-control)] bg-[var(--bg)]">
    {view.status === 'ready' && <img src={view.objectUrl} alt="" className="size-full object-cover" />}
  </div>
}
