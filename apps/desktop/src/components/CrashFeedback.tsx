import { useState } from 'react'
import { useCapability } from '@/lib/installationCapabilities'
import { platform } from '../platform'
import { buildCrashReport, type Crash } from '../lib/diagnostics/crashReport'
import { submitFeedback, submitFeedbackWithScreenshots } from '../lib/diagnostics/feedback'
import { rendererLogger } from '../lib/log'
import { getCurrentAuthUserId } from '../lib/supabase'
import { Button } from './ui/Button'

const log = rendererLogger('shell/error-feedback')
const networkFailures = new Set(['Failed to fetch', 'Load failed', 'NetworkError when attempting to fetch resource.',
  'TypeError: Failed to fetch', 'TypeError: Load failed', 'TypeError: NetworkError when attempting to fetch resource.',
])

/** The words come from the boundary: the root one reads them without a hook, since nothing stands above it. */
export type CrashFeedbackCopy = { send: string; sending: string; sent: string; note: string; offline: string; failed: string }

export function crashFeedbackCopy(t: (key: string) => string): CrashFeedbackCopy {
  return {
    send: t('errorBoundary.shell.feedbackSend'),
    sending: t('errorBoundary.shell.feedbackSending'),
    sent: t('errorBoundary.shell.feedbackSent'),
    note: t('errorBoundary.shell.feedbackNote'),
    offline: t('errorBoundary.shell.feedbackOffline'),
    failed: t('errorBoundary.shell.feedbackFailed'),
  }
}

/** The app's own log files, on a host that has them (desktop). A report goes without them rather than not at all. */
async function appLogs(): Promise<File[]> {
  if (!platform.collectFeedback) return []
  try {
    const { bundle } = await platform.collectFeedback({})
    return bundle ? [new File([bundle], 'diagnostics.json.gz', { type: 'application/gzip' })] : []
  } catch (error) {
    log.warn({ error: error instanceof Error ? error.message : String(error) }, 'app logs unavailable for the error report')
    return []
  }
}

export function CrashFeedback({ crash, userId, copy }: { crash: Crash; userId: string; copy: CrashFeedbackCopy }) {
  const [state, setState] = useState<'ready' | 'sending' | 'sent' | 'failed' | 'network-failed'>('ready')
  if (!useCapability('feedback')) return null
  const submit = async () => {
    setState('sending')
    try {
      const report = await buildCrashReport(crash)
      if (await getCurrentAuthUserId() !== userId) throw new Error('Not authenticated')
      const row = { userId, module: 'app', platform: platform.kind, ...report }
      const screenshots = await appLogs()
      if (screenshots.length) await submitFeedbackWithScreenshots({ ...row, screenshots })
      else await submitFeedback({ ...row, screenshotPaths: [] })
      setState('sent')
    } catch (err) {
      const message = err instanceof Error ? err.message : ''
      const network = networkFailures.has(message)
      // Only exact browser transport diagnostics are safe to record; never include request or backend text.
      log.warn(network ? { message } : {}, 'error report delivery failed')
      setState(network ? 'network-failed' : 'failed')
    }
  }
  const failure = state === 'network-failed' ? copy.offline : state === 'failed' ? copy.failed : null
  return (
    <div className="mt-4 border-t border-[var(--border-subtle)] pt-4">
      <Button onClick={submit} disabled={state === 'sending' || state === 'sent'}>
        {state === 'sent' ? copy.sent : state === 'sending' ? copy.sending : copy.send}
      </Button>
      <p className="mb-0 mt-2 text-[length:var(--font-body)] text-[var(--text-secondary)]">{copy.note}</p>
      {failure && <p role="status" className="mb-0 mt-2 text-[length:var(--font-body)] text-[var(--danger-fg)]">{failure}</p>}
    </div>
  )
}
