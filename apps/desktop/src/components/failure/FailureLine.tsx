import { useState } from 'react'
import { messageForUser, serverDenial } from '@/lib/userFacingError'
import { FAILURE_INSET, FAILURE_SEPARATOR, failureAction, failureBadge, failureDetail, failurePreview, failureRaw, failureRule } from '@gugu/session-chat-ui/failure-line'

export type FailureAction = { label: string; run: () => void; testId?: string }

/**
 * The one way a failure is drawn outside the session transcript (which draws the same classes in Solid): a red word for
 * what did not happen, the error as the failing side wrote it, at most one action. A long error clamps to two lines and
 * opens in place to the whole text.
 */
export function FailureLine({ word, raw, action, className }: { word: string; raw: string; action?: FailureAction | null; className?: string }) {
  const [open, setOpen] = useState(false)
  return <div role="alert" data-failure-line="" className={`relative flex flex-wrap items-center gap-x-2 gap-y-1 ${className ?? ''}`} style={{ paddingInlineStart: FAILURE_INSET }}>
    <span aria-hidden="true" className={failureRule} />
    <button type="button" data-detail-toggle="" aria-expanded={open} className={`${failureBadge} min-w-0 flex-1`} title={raw} onClick={() => setOpen(value => !value)}>
      {open
        ? <pre data-failure-raw="" className={failureDetail}>{raw}</pre>
        : <span className={failurePreview}><span data-failure-word="">{word}</span>{FAILURE_SEPARATOR}<span data-failure-raw="" className={failureRaw}>{raw}</span></span>}
    </button>
    {action ? <button type="button" data-testid={action.testId} className={failureAction} onClick={action.run}>{action.label}</button> : null}
  </div>
}

/** An error's own words, as raised: what a failure line says. */
export function rawError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** What a failure says: the error as raised; a refusal Gugu's server names by its code is Gugu's own, in Gugu's words. */
export function failureWords(error: unknown): string {
  return serverDenial(error) ? messageForUser(error) : rawError(error)
}
