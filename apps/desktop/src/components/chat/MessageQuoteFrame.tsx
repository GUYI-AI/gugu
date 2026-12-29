import type { MouseEvent, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { citationExcerpt, citationFrame, citationHeading } from '@gugu/session-chat-ui/source-preview-style'
import { SourcePreview } from '../markdown/SourcePreview'

/** A quote's face as a block: a quote written into a message (`> [name]: text`) and a task bubble's source preview. */
export function MessageQuoteFrame({ mine, head, text, onClick, preview }: {
  mine: boolean
  head: ReactNode
  text: string
  onClick?: (event: MouseEvent) => void
  preview?: boolean
}) {
  const { t } = useTranslation('messaging')
  return (
    <div className={citationFrame} data-citation-frame="" data-citation-tier="body" data-mine={String(mine)} role={onClick ? 'button' : undefined}
      title={t('message.showQuoted')} aria-label={onClick ? t('message.showQuoted') : undefined} tabIndex={onClick ? 0 : undefined}
      onKeyDown={event => { if (onClick && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); event.currentTarget.click() } }}
      onClick={onClick}>
      {head && <div className={citationHeading}>{head}</div>}
      {preview ? <SourcePreview text={text} className={citationExcerpt} /> : <span className={citationExcerpt} data-citation-excerpt>{text}</span>}
    </div>
  )
}
