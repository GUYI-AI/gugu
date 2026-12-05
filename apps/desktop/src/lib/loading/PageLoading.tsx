import { useState } from 'react'
import { LoadingIndicator } from './LoadingIndicator'
import { translateSessionMessage } from '../../session/renderer/localization/locale-store'

/** How long a wait goes on before it shows its spinner: what arrives sooner (a picture already read) never shows one. */
const SPINNER_DELAY_MS = 200

/**
 * An App page or a file not drawn yet: the loading mark, filling the page's box over whatever is there. `since`: when the
 * wait began (a file's click); the mark then shows once the wait has gone on 200 ms, counted from there — a file's waiting
 * page and its read are one wait, so the read does not start the count again.
 */
export function PageLoading({ since }: { since?: number } = {}) {
  const [shownAt] = useState(Date.now)
  const mark = <LoadingIndicator ariaLabel={translateSessionMessage('session.loading')} />
  return (
    <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-background" data-testid="page-loading">
      {since === undefined ? mark : <div data-delayed="" className="gg-delayed-in" style={{ animationDelay: `${Math.max(0, SPINNER_DELAY_MS - (shownAt - since))}ms` }}>{mark}</div>}
    </div>
  )
}
