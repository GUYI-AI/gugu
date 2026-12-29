import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AskSheet, AskText } from '../ui/Ask'
import { Button } from '../ui/Button'
import { Field } from '../ui/Field'
import { useToast } from '../toastContext'
import { Check } from '@/lib/icons'
import { useNotice } from '@/lib/notices'
import { useReplica, valueOf } from '@/lib/replica'
import { messageForUser } from '@/lib/userFacingError'
import { acknowledgeReportResults, REPORT_REASONS, reportResults, sendReport, type ReportReason, type ReportResult, type ReportTarget } from '@/lib/safety/safety'
import { REPORT_OPEN } from './reportRequest'
import '@/i18n/registerSafetyCatalog'

/** The signed-in app's one report sheet, and the word back on reports somebody has handled. */
export function SafetyHost() {
  const [target, setTarget] = useState<ReportTarget | null>(null)
  useEffect(() => {
    const open = (event: Event) => setTarget((event as CustomEvent<ReportTarget>).detail)
    window.addEventListener(REPORT_OPEN, open)
    return () => window.removeEventListener(REPORT_OPEN, open)
  }, [])
  useReportResultNotice()
  return target ? <ReportSheet key={`${target.kind}:${target.id}`} target={target} onClose={() => setTarget(null)} /> : null
}

function ReportSheet({ target, onClose }: { target: ReportTarget; onClose: () => void }) {
  const { t } = useTranslation('safety')
  const { toast } = useToast()
  const [reason, setReason] = useState<ReportReason | null>(null)
  const [note, setNote] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inFlight = useRef(false)
  const close = () => { if (!inFlight.current) onClose() }
  const send = async () => {
    if (inFlight.current || !reason) return
    inFlight.current = true
    setSending(true)
    setError(null)
    try {
      await sendReport(target, reason, note)
    } catch (failure) {
      setError(messageForUser(failure))
      return
    } finally {
      inFlight.current = false
      setSending(false)
    }
    toast(t('sent'), 'success', t('deadline'))
    onClose()
  }
  const title = t('reportTitle', { name: target.name })
  return (
    <AskSheet onClose={close} ariaLabel={title} testId="report-sheet" title={title}
      actions={<>
        <Button disabled={sending} onClick={close}>{t('cancel')}</Button>
        <Button variant="primary" disabled={sending || !reason} focusableWhenDisabled data-testid="report-send" onClick={() => void send()}>
          {sending ? t('submitting') : t('submit')}
        </Button>
      </>}
    >
      <div role="radiogroup" aria-label={t('reasonLabel')} className="flex flex-col">
        {REPORT_REASONS.map((value) => (
          <Button key={value} variant="ghost" size="option" role="radio" aria-checked={reason === value} data-report-reason={value}
            className="justify-between" disabled={sending} onClick={() => setReason(value)}>
            <span>{t(`reasons.${value}`)}</span>
            <Check aria-hidden className={reason === value ? 'size-4 shrink-0' : 'invisible size-4 shrink-0'} />
          </Button>
        ))}
      </div>
      <Field.Root>
        <Field.Textarea rows={2} className="block resize-none" value={note} maxLength={500} readOnly={sending}
          aria-label={t('note')} placeholder={t('note')} onChange={(event) => setNote(event.target.value)} />
      </Field.Root>
      <AskText>{t('deadline')}</AskText>
      {error ? <div role="alert" className="text-[length:var(--font-caption)] leading-[var(--lh-caption)] text-[var(--danger-fg)]">{error}</div> : null}
    </AskSheet>
  )
}

const RESULT_LINE = { removed: 'resultRemoved', banned: 'resultBanned', no_violation: 'resultNone' } as const

/** One card for what has been handled since I last said so: read as the app opens and as its window is looked at again. */
function useReportResultNotice() {
  const { t } = useTranslation('safety')
  const reading = useReplica(reportResults, [])
  useEffect(() => {
    const reread = () => { if (document.visibilityState === 'visible') void reportResults.refresh() }
    document.addEventListener('visibilitychange', reread)
    return () => document.removeEventListener('visibilitychange', reread)
  }, [])
  const results: readonly ReportResult[] = valueOf(reading) ?? []
  useNotice('report-results', results.length ? {
    ongoing: true,
    matter: results.map((result) => result.id).join(),
    title: t('resultTitle'),
    description: <div data-testid="report-results">{results.map((result) => (
      <div key={result.id}>{t(RESULT_LINE[result.outcome], { name: result.target_name ?? t('someone') })}</div>
    ))}</div>,
    action: {
      label: t('gotIt'),
      testId: 'report-results-done',
      onClick: () => { void acknowledgeReportResults(results.map((result) => result.id)) },
    },
  } : reading.state === 'value' ? null : undefined)
}
