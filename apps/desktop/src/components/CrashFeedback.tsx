import { useState } from 'react'
import { useCapability } from '@/lib/installationCapabilities'
import { redactReport } from '@gugu/session-shared/logger'
import { platform } from '../platform'
import { buildCrashReport, type Crash } from '../lib/diagnostics/crashReport'
import { FEEDBACK_CONTENT_MAX, FeedbackAttachmentError, submitFeedback, submitFeedbackWithScreenshots } from '../lib/diagnostics/feedback'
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

/** The app's own log files. No files and no failure: this host has none to attach. */
async function appLogs(): Promise<{ files: File[]; failure?: string }> {
  if (!platform.collectFeedback) return { files: [] }
  try {
    const { bundle } = await within(LOGS_WITHIN_MS, platform.collectFeedback({ keysOnly: true }))
    return { files: bundle ? [new File([bundle], 'diagnostics.json.gz', { type: 'application/gzip' })] : [] }
  } catch (error) {
    return { files: [], failure: `gathering failed: ${reason(error)}` }
  }
}

const reason = (error: unknown) => redactReport(error instanceof Error ? error.message : String(error)).slice(0, 300)

type Report = Omit<Parameters<typeof submitFeedback>[0], 'screenshotPaths'>

/** A report whose logs should have come along and did not says so where the support desk reads it. */
function withoutLogs(report: Report, failure: string): Report {
  log.warn({ failure }, 'error report sent without its app logs')
  const line = `\nApp logs not attached, ${failure}`
  return {
    ...report,
    content: report.content.slice(0, FEEDBACK_CONTENT_MAX - line.length) + line,
    diagnostics: { ...report.diagnostics, app_logs: `not attached, ${failure}` },
  }
}

/** The logs ride along when they can. When they cannot, the report is sent once without them. */
async function send(report: Report): Promise<void> {
  const { files, failure } = await appLogs()
  if (files.length) {
    try {
      await submitFeedbackWithScreenshots({ ...report, screenshots: files, uploadWithinMs: UPLOAD_WITHIN_MS })
      return
    } catch (error) {
      if (!(error instanceof FeedbackAttachmentError)) throw error
      report = withoutLogs(report, `the upload failed: ${reason(error)}`)
    }
  } else if (failure) {
    report = withoutLogs(report, failure)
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
