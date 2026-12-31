import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { useMobileShell } from '@/hooks/useMobileShell'
import { cn } from '@/lib/cn'
import { AlertCircle, RefreshCw } from '@/lib/icons'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { besideRetry, ReadFailedLine, type ReadFailedLineProps } from '../../session/renderer/lib/ui/read-failed-line'
import './read-failed.css'

/** A retry that answers at once (or is only sent) still shows that the tap was taken. */
const SEEN_MS = 500

/**
 * How much is missing decides how much is said (phone):
 * `page` nothing on the page is read: an icon, the sentence, a 「重试」 pill.
 * `block` one block of the page: a round ↻ in its middle, what is missing under it.
 * `item` one value: a ↻ where it would be, the sentence for a screen reader only.
 * `stale` the last content is shown: a small ↻ and 「不是最新内容」.
 */
type ReadFailedKind = 'page' | 'block' | 'item' | 'stale'

export interface ReadFailedProps extends ReadFailedLineProps {
  kind: ReadFailedKind
  /** What a phone says, where the computer's sentence is longer than a phone needs. */
  phoneMessage?: string
  /** Why, in a second smaller line (phone `page` only). */
  reason?: string
  /** In place of `reason`: what to do about it, shown as written (「…后再试」 is the advice here, not a second 「重试」). */
  advice?: string
  /** For tests: on the phone's retry button. */
  retryTestId?: string
}

/** A failed reading where its content would be. A computer shows it as one line (read-failed-line). */
export function ReadFailed({ kind, phoneMessage, reason, advice, retryTestId, ...line }: ReadFailedProps) {
  const mobile = useMobileShell()
  if (!mobile) return <ReadFailedLine {...line} />
  const { message, center: _center, onRetry, ...rest } = line
  return <PhoneReadFailed {...rest} kind={kind} message={phoneMessage ?? message} reason={reason} advice={advice} onRetry={onRetry} retryTestId={retryTestId} />
}

/** Drawn on a phone only, where a page needs more than swapping one look for the other. */
export function OnPhone({ children }: { children: ReactNode }) {
  return useMobileShell() ? children : null
}

/** Drawn on a computer only. */
export function OnComputer({ children }: { children: ReactNode }) {
  return useMobileShell() ? null : children
}

type PhoneProps = Omit<ReadFailedProps, 'center' | 'phoneMessage'>

function PhoneReadFailed({ kind, message, reason, advice, onRetry, className, retryTestId, ...marks }: PhoneProps) {
  const { t } = useTranslation('common')
  const [reading, setReading] = useState(false)
  // The wait ends with the button: a retry that takes the failure off the screen leaves nothing to set.
  const seenTimer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(seenTimer.current), [])
  // Beside its button a sentence leaves the asking to it, as the computer's line does.
  const said = onRetry ? besideRetry(message) : message
  const why = advice ?? (reason && onRetry ? besideRetry(reason) : reason)

  const retry = async () => {
    if (reading || !onRetry) return
    setReading(true)
    const seen = new Promise((resolve) => { seenTimer.current = window.setTimeout(resolve, SEEN_MS) })
    // A retry that fails leaves its reading failed, and that is what stays on screen.
    await Promise.allSettled([Promise.resolve().then((): unknown => onRetry()), seen])
    setReading(false)
  }

  const button = onRetry ? (
    <Button
      variant="ghost"
      data-testid={retryTestId}
      className={kind === 'page' ? 'gg-read-failed-pill' : 'gg-read-failed-round'}
      aria-label={kind === 'page' ? t('staleRead.retry') : `${said} ${t('staleRead.retry')}`}
      aria-busy={reading}
      onClick={(event) => { event.stopPropagation(); void retry() }}
    >
      {reading ? <LoadingIndicator size="inline" /> : kind === 'page' ? t('staleRead.retry') : <RefreshCw size={kind === 'block' ? 18 : 16} aria-hidden="true" />}
    </Button>
  ) : null

  return (
    <div {...marks} role="alert" data-read-failed={kind} className={cn('gg-read-failed', className)}>
      {kind === 'page' ? <AlertCircle size={24} aria-hidden="true" /> : null}
      {kind === 'page' ? <p className="gg-read-failed-message">{said}</p> : null}
      {kind === 'page' && why ? <p className="gg-read-failed-reason">{why}</p> : null}
      {button}
      {kind === 'block' || kind === 'stale' ? <p className="gg-read-failed-reason">{said}</p> : null}
      {kind === 'item' && !onRetry ? <span className="sr-only">{message}</span> : null}
    </div>
  )
}
