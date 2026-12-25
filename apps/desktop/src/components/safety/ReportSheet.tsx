import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { X } from '@/lib/icons'
import { messageForUser } from '@/lib/account/userFacingError'
import { openReport, reportReasons, submitReport, useReportTarget, type ReportTarget } from '@/lib/safety'
import { useReplica, valueOf } from '@/lib/replica'
import { useMobileShell } from '@/hooks/useMobileShell'
import { Sheet } from '../ui/Sheet'
import { IconButton } from '../ui/IconButton'
import { Button } from '../ui/Button'
import { Field } from '../ui/Field'
import { ReadFailed } from '../ui/ReadFailed'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { useToast } from '../toastContext'
import './report.css'

const titleKey = (target: ReportTarget) => target.kind === 'message' ? 'safety.reportMessage'
  : target.kind === 'group' ? 'safety.reportGroup' : target.agent ? 'safety.reportAgent' : 'safety.reportUser'

function ReportForm({ target, titleId }: { target: ReportTarget; titleId: string }) {
  const { t } = useTranslation('messaging')
  const { t: tc } = useTranslation('common')
  const { toast } = useToast()
  const mobile = useMobileShell()
  const reading = useReplica(reportReasons, [])
  const [reason, setReason] = useState<string>()
  const [note, setNote] = useState('')
  const [sending, setSending] = useState(false)
  const send = async () => {
    if (!reason || sending) return
    setSending(true)
    try {
      await submitReport(target, reason, note)
      openReport(null)
      toast(t('safety.submitted'), 'success')
    } catch (error) {
      // What was picked and typed stays for the next try.
      setSending(false)
      toast(t('safety.submitFailed'), 'error', messageForUser(error))
    }
  }
  return <form className="gg-report" data-mobile={mobile || undefined} onSubmit={event => { event.preventDefault(); void send() }}>
    <div className="gg-report-head">
      <h2 id={titleId} className="gg-report-title">{t(titleKey(target))}</h2>
      <IconButton size="md" aria-label={tc('dialog.close')} onClick={() => openReport(null)}><X /></IconButton>
    </div>
    <p className="gg-report-target">{target.quote ? `${target.name}：${target.quote}` : target.name}</p>
    {reading.state === 'error' ? <ReadFailed kind="block" message={t('safety.reasonsFailed')} onRetry={reading.retry} /> : null}
    <div role="radiogroup" aria-label={t('safety.reason')} className="gg-report-reasons">
      {valueOf(reading)?.map(one => <label key={one.code} className="gg-report-reason">
        <span>{one.label}</span>
        <input type="radio" name="reason" checked={reason === one.code} onChange={() => setReason(one.code)} />
      </label>)}
      {reading.state === 'unknown' ? <div className="gg-report-reading"><LoadingIndicator size="inline" /></div> : null}
    </div>
    <Field.Root className="gg-report-note">
      <Field.Textarea className="block resize-none" rows={3} aria-label={t('safety.note')} placeholder={t('safety.notePlaceholder')}
        value={note} maxLength={500} onChange={event => setNote(event.target.value)} />
    </Field.Root>
    <Button type="submit" variant="primary" size="xl" disabled={!reason || sending} aria-busy={sending} className="gg-report-submit">
      {sending ? <LoadingIndicator size="inline" /> : t('safety.submit')}
    </Button>
  </form>
}

/** The one report sheet, opened from wherever something is reported (`openReport`). */
export function ReportSheetHost() {
  const target = useReportTarget()
  const titleId = useId()
  const mobile = useMobileShell()
  return <Sheet open={!!target} onClose={() => openReport(null)} desktopWidth="min(400px, 100%)" mobileFitContent={mobile} titleId={titleId} zIndex="var(--z-settings-modal)">
    {target ? <ReportForm key={`${target.kind}:${target.id}`} target={target} titleId={titleId} /> : null}
  </Sheet>
}
