import { ownServer } from '@gugu/core/cloud/ownServer'
import { egress } from '@gugu/core/shared/egress'
import { claimWindowsProfileSummary } from '@gugu/session-core/agents/plugins/helpers'
import { createHash } from 'node:crypto'
import type { EventEmitter } from 'node:events'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app, ipcMain, BrowserWindow } from 'electron'
import { createErrorSummaryReporter } from '../../shared/error-summary-reporter'
import { errorSummaryFromError, sanitizeErrorSummary, type ErrorSummary } from '../../shared/error-summary'
import { errorSummaryStackLocations } from '../../shared/error-summary-stack'
import { errorSummaryDestination, errorSummaryRequest } from '../../shared/error-summary-transport'

declare const __GUGU_ERROR_REPORTING_ENDPOINT__: string | undefined

// Existing summary transport represents the failure area as a reviewed application location.
// These are fixed source locations, never paths from a user's configuration or an error message.
const migrationLocations = {
  inventory: 'apps/desktop/electron/session/main/core/agents/agent-homes.ts',
  'native-history': 'packages/session-plugins/src/agents/impl/codex/native-history-relocation.ts',
  configuration: 'packages/session-core/src/agents/plugins/helpers/agent-home-import.ts',
  history: 'packages/session-core/src/agents/plugins/helpers/agent-home-import.ts:454:1',
  marker: 'packages/session-core/src/agents/plugins/helpers/agent-home-import.ts:320:1',
  'sign-in': 'apps/desktop/electron/session/main/core/agents/harness-connections.ts',
} as const

// The native main and session host are separate bundles in the same Electron process.
const migrationFailureEvent = Symbol.for('gugu.error-summary.agent-home-migration')
const migrationBus: EventEmitter = process

export function reportAgentHomeMigrationFailure(error: unknown, area: keyof typeof migrationLocations): void {
  if (claimWindowsProfileSummary(error)) migrationBus.emit(migrationFailureEvent, error, area)
}

export function registerErrorSummaryReporting(deps: {
  serverMode: boolean
  tier: string
  distribution: string
  owner: () => string | null | undefined
  /** The desktop's account process: consent and sending are the window's, so its errors are captured and handed there. */
  handOver?: (summary: ErrorSummary) => void
}) {
  const safely = (action: () => void) => { try { action() } catch { /* No recursive error-reporting failures. */ } }
  const metadata = () => ({ version: app.getVersion(), system: process.platform, time: new Date().toISOString() })
  const summaryOf = (error: unknown, type?: string) => errorSummaryFromError(error, metadata(), type, errorSummaryStackLocations(error))
  if (deps.handOver) {
    const handOver = deps.handOver
    const hand = (summary: ErrorSummary | null) => { if (summary) handOver(summary) }
    process.prependListener('uncaughtExceptionMonitor', error => safely(() => hand(summaryOf(error))))
    process.prependListener('unhandledRejection', error => safely(() => hand(summaryOf(error))))
    migrationBus.on(migrationFailureEvent, (error: unknown, area: keyof typeof migrationLocations) => safely(() => {
      if (Object.hasOwn(migrationLocations, area)) hand(errorSummaryFromError(error, metadata(), undefined, [migrationLocations[area]]))
    }))
    return
  }
  const eligible = !deps.serverMode && (deps.tier === 'beta' || deps.tier === 'production') && deps.distribution === 'published'
  const destination = errorSummaryDestination(!ownServer() && typeof __GUGU_ERROR_REPORTING_ENDPOINT__ === 'string' ? __GUGU_ERROR_REPORTING_ENDPOINT__ : '')
  // No endpoint means no queue reads/writes, hooks, timers or reporting requests.
  if (!eligible || !destination) return
  const file = join(app.getPath('userData'), 'pending-error-summaries.json')
  const context = () => {
    let allowed = false
    ipcMain.emit('error-summary:read-local-consent', (snapshot: unknown) => {
      if (snapshot && typeof snapshot === 'object') {
        const value = snapshot as { eligible?: unknown; decision?: unknown }
        allowed = value.eligible === true && value.decision === 'allowed'
      }
    })
    const owner = deps.owner()
    return { eligible, allowed, scope: owner === undefined ? undefined : owner === null ? 'anonymous' : createHash('sha256').update(owner).digest('hex') }
  }
  const reporter = createErrorSummaryReporter({
    configured: true,
    context,
    now: Date.now,
    read: () => {
      try { return JSON.parse(readFileSync(file, 'utf8')) } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
        throw error
      }
    },
    save: pending => {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(`${file}.tmp`, JSON.stringify(pending), { mode: 0o600 })
      renameSync(`${file}.tmp`, file)
    },
    send: async (summary, signal) => {
      // A private connection: never use the signed-in Chromium session/cookie jar.
      const body = errorSummaryRequest(summary)
      if (!body) return
      const response = await egress.fetch(destination.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': 'gugu-error-summary/1' },
        body,
        timeoutMs: 5_000, signal: signal,
        redirect: 'error',
        credentials: 'omit',
      })
      if (!response.ok) throw new Error('Error summary receiver rejected event')
      await response.body?.cancel()
    },
  })
  const captureScope = () => {
    const current = context()
    return current.allowed ? current.scope : undefined
  }
  const reportError = (error: unknown, type?: string) => safely(() => {
    if (captureScope() === undefined) return
    reporter.report(summaryOf(error, type))
  })
  // Device upgrade starts before the renderer restores its account. Retain at most one
  // sanitized summary per phase in memory and resolve it against the first known consent.
  const bootMigrationFailures = new Map<keyof typeof migrationLocations, ErrorSummary>()
  migrationBus.on(migrationFailureEvent, (error: unknown, area: keyof typeof migrationLocations) => safely(() => {
    if (!Object.hasOwn(migrationLocations, area)) return
    const current = context()
    if (current.scope !== undefined && !current.allowed) return
    const summary = errorSummaryFromError(error, metadata(), undefined, [migrationLocations[area]])
    if (!summary) return
    if (current.scope === undefined) bootMigrationFailures.set(area, summary)
    else reporter.report(summary)
  }))
  let initialized = false
  let previousOwner = deps.owner()
  ipcMain.on('error-summary:consent-changed', () => safely(() => {
    const owner = deps.owner()
    if (owner === undefined) return
    if (!initialized) {
      initialized = true
      previousOwner = owner
      reporter.start()
      const buffered = [...bootMigrationFailures.values()]
      bootMigrationFailures.clear()
      if (captureScope() !== undefined) for (const summary of buffered) reporter.report(summary)
      return
    }
    if (owner !== previousOwner || !context().allowed) reporter.changed()
    previousOwner = owner
  }))
  ipcMain.on('error-summary:report', (event, candidate: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)) return
    safely(() => {
      const scope = captureScope()
      if (scope === undefined || !candidate || typeof candidate !== 'object') return
      // A renderer approval may have become stale before this IPC was received.
      if (Object.getOwnPropertyDescriptor(candidate, 'context')?.value !== scope) return
      const summary = sanitizeErrorSummary(Object.getOwnPropertyDescriptor(candidate, 'summary')?.value)
      // The main process supplies trusted version, OS and time, not the sender.
      if (summary) reporter.report({ ...summary, ...metadata() })
    })
  })
  // Errors of this computer's account processes (account-process/account-processes.ts `errorReported`).
  ipcMain.on('error-summary:from-account', (candidate: unknown) => safely(() => {
    if (captureScope() === undefined) return
    const summary = sanitizeErrorSummary(candidate)
    if (summary) reporter.report(summary)
  }))
  // Read before ordinary fatal/rejection loggers format and cache the raw stack.
  process.prependListener('uncaughtExceptionMonitor', error => reportError(error))
  process.prependListener('unhandledRejection', error => reportError(error))
  app.on('render-process-gone', (_event, _contents, details) => {
    if (details.reason !== 'clean-exit') reportError(null, 'RendererProcessGone')
  })
  if (context().scope !== undefined) safely(() => { initialized = true; reporter.start() })
  // No hot retries: retry only on restart or another reportable occurrence.
}
