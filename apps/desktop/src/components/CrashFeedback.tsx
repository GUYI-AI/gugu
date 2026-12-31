import { useState } from 'react'
import { useCapability } from '@/lib/installationCapabilities'
import { platform } from '../platform'
import { buildCrashReport, type Crash } from '../lib/diagnostics/crashReport'
import { FeedbackAttachmentError, submitFeedback, submitFeedbackWithScreenshots } from '../lib/diagnostics/feedback'
import { within } from '../lib/diagnostics/within'
import { rendererLogger } from '../lib/log'
import { getCurrentAuthUserId } from '../lib/supabase'
import { Button } from './ui/Button'
import type { CrashFeedbackCopy } from './crashFeedbackCopy'

const log = rendererLogger('shell/error-feedback')
/** The report's text never waits longer than these for its attachment. */
const LOGS_WITHIN_MS = 15_000
const UPLOAD_WITHIN_MS = 30_000
const networkFailures = new Set(['Failed to fetch', 'Load failed', 'NetworkError when attempting to fetch resource.',
  'TypeError: Failed to fetch', 'TypeError: Load failed', 'TypeError: NetworkError when attempting to fetch resource.',
])

/** The app's own log files, on a host that has them (desktop). A report goes without them rather than not at all. */
async function appLogs(): Promise<File[]> {
  if (!platform.collectFeedback) return []
  try {
    const { bundle } = await within(LOGS_WITHIN_MS, platform.collectFeedback({ keysOnly: true }))
    return bundle ? [new File([bundle], 'diagnostics.json.gz', { type: 'application/gzip' })] : []
  } catch (error) {
    log.warn({ error: error instanceof Error ? error.message : String(error) }, 'app logs unavailable for the error report')
    return []
  }
}

type Report = Omit<Parameters<typeof submitFeedback>[0], 'screenshotPaths'>

/** The logs ride along when they can. When they cannot be uploaded, the report is sent once without them. */
async function send(report: Report): Promise<void> {
  const screenshots = await appLogs()
  if (screenshots.length) {
    try {
      await submitFeedbackWithScreenshots({ ...report, screenshots, uploadWithinMs: UPLOAD_WITHIN_MS })
      return
    } catch (error) {
      if (!(error instanceof FeedbackAttachmentError)) throw error
      log.warn({}, 'error report sent without its app logs: the upload failed')
      report = { ...report, diagnostics: { ...report.diagnostics, app_logs: 'not attached: the upload failed' } }
    }
  }
  await submitFeedback({ ...report, screenshotPaths: [] })
}

export function CrashFeedback({ crash, userId, copy }: { crash: Crash; userId: string; copy: CrashFeedbackCopy }) {
  const [state, setState] = useState<'ready' | 'sending' | 'sent' | 'failed' | 'network-failed'>('ready')
  if (!useCapability('feedback')) return null
  const submit = async () => {
    setState('sending')
    try {
      const report = await buildCrashReport(crash)
      if (await getCurrentAuthUserId() !== userId) throw new Error('Not authenticated')
      await send({ userId, module: 'app', platform: platform.kind, ...report })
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
      <p className="mb-0 mt-2 text-[length:var(--font-body)] text-[var(--text-secondary)]">{copy.note}{platform.collectFeedback && ` ${copy.logsNote}`}</p>
      {failure && <p role="status" className="mb-0 mt-2 text-[length:var(--font-body)] text-[var(--danger-fg)]">{failure}</p>}
    </div>
  )
}
