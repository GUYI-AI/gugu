import { useId, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { Alert } from '@renderer/lib/ui/alert'
import { log } from '@renderer/utils/logger'
import { PaneEmptyState } from '@/components/ui/PaneEmptyState'
import { Illustration } from '@/components/ui/Illustration'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { AlertCircle, ChevronDown, X } from '@/lib/icons'
import { notify } from '@/lib/notices'

export type MachineConnectionIssue = {
  id: string
  name: string
  offline: boolean
  cached: boolean
  /** Already-localized, specific failure (sign-in, version, SSH or cloud lifecycle). */
  detail?: string
}

type NoticeProps = {
  issues: readonly MachineConnectionIssue[]
  content: 'sessions' | 'settings' | 'automations' | 'actions' | 'apps' | 'folders'
  onRetry?: (ids: readonly string[]) => Promise<boolean | void> | boolean | void
  className?: string
  hidden?: boolean
}

function byDevice(issues: readonly MachineConnectionIssue[]) {
  const unique = new Map<string, MachineConnectionIssue>()
  for (const issue of issues) {
    const previous = unique.get(issue.id)
    unique.set(issue.id, previous ? { ...issue, cached: issue.cached || previous.cached } : issue)
  }
  return [...unique.values()]
}

function describeIssues(visible: readonly MachineConnectionIssue[], content: NoticeProps['content'], language: string, t: TFunction<'common'>) {
  const single = visible.length === 1 ? visible[0] : undefined
  const allOffline = visible.every(issue => issue.offline)
  const allCached = visible.every(issue => issue.cached)
  const someCached = visible.some(issue => issue.cached)
  const names = visible.slice(0, visible.length > 3 ? 2 : 3).map(issue => issue.name)
    .join(language.startsWith('zh') ? '、' : ', ')
  const subject = single
    ? single.detail ?? t(single.offline ? 'machineNotice.singleOffline' : 'machineNotice.singleUnreachable', { device: single.name })
    : t(allOffline ? 'machineNotice.manyOffline' : 'machineNotice.manyUnreachable', {
      count: visible.length,
      names: visible.length > 3 ? t('machineNotice.moreNames', { names }) : names,
    })
  const impact = allCached ? t('machineNotice.cached') : someCached ? t('machineNotice.partlyCached')
    : t(single ? 'machineNotice.unavailableOne' : 'machineNotice.unavailable', { content: t(`machineNotice.content.${content}`) })

  return { subject, impact }
}

/** Return the active incidents even when hidden so recovery resets the dismissal without a timer or subscription. */
export function MachineConnectionNotice({ issues, content, onRetry, className, hidden }: NoticeProps) {
  const { t, i18n } = useTranslation('common')
  const detailsId = useId()
  const [dismissed, setDismissed] = useState<readonly string[]>([])
  const [expanded, setExpanded] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const active = byDevice(issues)
  const stillDismissed = dismissed.filter(id => active.some(issue => issue.id === id))
  if (stillDismissed.length !== dismissed.length) setDismissed(stillDismissed)
  const visible = active.filter(issue => !stillDismissed.includes(issue.id))
  const single = visible.length === 1 ? visible[0] : undefined
  if (hidden || !visible.length) return null

  const { subject, impact } = describeIssues(visible, content, i18n.language, t)
  const retry = () => retryMachineContent(onRetry ? () => onRetry(visible.map(issue => issue.id)) : undefined,
    retrying, setRetrying, t('machineNotice.retryFailed'))

  const statement: ReactNode = <><span>{subject}</span>{' '}<span>{impact}</span></>
  return (
    <Alert variant="warning" data-testid="machine-connection-notice" className={`rounded-lg border border-l px-3 py-2 ${className ?? ''}`}>
      <div className="flex min-w-0 items-center gap-2">
        <AlertCircle aria-hidden className="size-4 shrink-0" />
        {single ? <p className="min-w-0 flex-1 text-foreground">{statement}</p>
          : <Button variant="ghost" size="sm" className="min-w-0 flex-1 justify-start whitespace-normal p-0 text-left text-foreground" aria-expanded={expanded} aria-controls={expanded ? detailsId : undefined}
              onClick={() => setExpanded(value => !value)}>
              <span>{statement} <ChevronDown aria-hidden className="inline size-4 text-foreground-muted" /></span>
            </Button>}
        {onRetry && <Button variant="ghost" size="sm" className="shrink-0" disabled={retrying} onClick={() => void retry()}>
          {t(single ? 'machineNotice.retry' : 'machineNotice.retryAll')}
        </Button>}
        <IconButton aria-label={t('machineNotice.dismiss')} title={t('machineNotice.dismiss')} size="sm" onClick={() => {
          setDismissed([...stillDismissed, ...visible.map(issue => issue.id)])
          setExpanded(false)
        }}><X className="size-4" /></IconButton>
      </div>
      {!single && expanded && <ul id={detailsId} className="m-0 list-none ps-6 text-foreground-muted">
        {visible.map(issue => <li key={issue.id}>{issue.detail ?? t(issue.offline ? 'machineNotice.singleOffline' : 'machineNotice.singleUnreachable', { device: issue.name })}</li>)}
      </ul>}
    </Alert>
  )
}


/** Full content failure: the existing result layout, without an additional inline alert. */
export function MachineConnectionEmpty({ reason, onRetry }: {
  reason: string
  onRetry: () => Promise<boolean | void> | boolean | void
}) {
  const { t } = useTranslation('common')
  const [retrying, setRetrying] = useState(false)
  const retry = () => retryMachineContent(onRetry, retrying, setRetrying, t('machineNotice.retryFailed'))
  return <div className="grid min-h-0 flex-1 place-items-center p-6" data-testid="machine-connection-empty"><PaneEmptyState caption={reason} art={<Illustration name="no-tasks" className="w-24" />}
    action={<Button size="sm" disabled={retrying} onClick={() => void retry()}>{t('machineNotice.retry')}</Button>} /></div>
}


async function retryMachineContent(
  retry: (() => Promise<boolean | void> | boolean | void) | undefined,
  pending: boolean,
  setPending: (pending: boolean) => void,
  failure: string,
) {
  if (!retry || pending) return
  setPending(true)
  try {
    if (await retry() === false) notify({ title: failure, tier: 'error' })
  } catch (error) {
    log.warn('Machine content retry failed', error)
    notify({ title: failure, tier: 'error' })
  } finally {
    setPending(false)
  }
}
