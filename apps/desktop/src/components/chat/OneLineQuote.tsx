import type { ReactNode } from 'react'
import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { useTranslation } from 'react-i18next'
import { PhoneChatReply } from '@/lib/icons'
import './one-line-quote.css'

/**
 * A quoted message in one grey line: a reply arrow, then "sender: text", 28px high, cut off at the end when long.
 * The one shape for a message shown above a conversation or a composer (a topic's original message, the message a
 * reply quotes). With onOpen the whole line is the button that goes to that message; end holds a control of the
 * place using it (a close button), outside that button.
 */
export function OneLineQuote({ sender, text, label, onOpen, end, className, testId }: {
  sender: string | null
  text: string
  /** What pressing the line does (its tooltip); its accessible name stays the line it shows. */
  label?: string
  onOpen?: () => void
  end?: ReactNode
  className?: string
  testId?: string
}) {
  const { t } = useTranslation('messaging')
  const body = <>
    <PhoneChatReply aria-hidden />
    <span className="gg-one-line-quote-text">
      {sender && <span className="gg-one-line-quote-sender">{t('quoteLine.sender', { name: sender })}</span>}
      {text}
    </span>
  </>
  return <div className={className ? `gg-one-line-quote ${className}` : 'gg-one-line-quote'} data-testid={testId}>
    {onOpen
      ? <ButtonPrimitive type="button" className="gg-one-line-quote-open" title={label} onClick={onOpen}>{body}</ButtonPrimitive>
      : <div className="gg-one-line-quote-open">{body}</div>}
    {end}
  </div>
}
