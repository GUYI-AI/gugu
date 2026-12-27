import { failureBadge, failureRaw, failureRule } from '@gugu/session-chat-ui/failure-line'
import { Button } from '../ui/Button'

export type FailureAction = { label: string; run: () => void; testId?: string }

/**
 * The one way a failure is drawn outside the session transcript (which draws the same classes in Solid): a red word for
 * what did not happen, the error as the failing side wrote it, whole, at most one action.
 */
export function FailureLine({ word, raw, action, className }: { word: string; raw: string; action?: FailureAction | null; className?: string }) {
  return <div role="alert" data-failure-line="" className={`relative flex flex-wrap items-center gap-x-2 gap-y-1 ps-[14px] ${className ?? ''}`}>
    <span aria-hidden="true" className={failureRule} />
    <span className={`${failureBadge} min-w-0 flex-1 select-text whitespace-pre-wrap [overflow-wrap:anywhere]`}>
      <span data-failure-word="">{word}</span>{' '}<span data-failure-raw="" className={failureRaw}>{raw}</span>
    </span>
    {action ? <Button size="sm" variant="ghost" data-testid={action.testId} onClick={action.run}>{action.label}</Button> : null}
  </div>
}
