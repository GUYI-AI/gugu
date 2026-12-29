import { ownServer } from '@gugu/core/cloud/ownServer'
import { egress } from '@gugu/core/shared/egress'
import { claimWindowsProfileSummary } from '@gugu/session-core/agents/plugins/helpers'
import { createHash } from 'node:crypto'
import type { EventEmitter } from 'node:events'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { app, ipcMain, BrowserWindow } from 'electron'
import { createErrorSummaryReporter } from '../../shared/error-summary-reporter'
import { errorSummaryFromError, sanitizeErrorSummary, type ErrorSummary } from '../../shared/error-summary'
import { errorSummaryStackLocations } from '../../shared/error-summary-stack'
import { errorSummaryDestination, errorSummaryRequest } from '../../shared/error-summary-transport'
import type { screenOf } from '../../shared/device-kind'
import { dataPath } from '@gugu/core/local/state/localData'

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
type MigrationArea = keyof typeof migrationLocations

// The native main and session host are separate bundles in the same Electron process.
const migrationFailureEvent = Symbol.for('gugu.error-summary.agent-home-migration')
const migrationBus: EventEmitter = process

export function reportAgentHomeMigrationFailure(error: unknown, area: MigrationArea): void {
  if (claimWindowsProfileSummary(error)) migrationBus.emit(migrationFailureEvent, error, area)
}

const safely = (action: () => void) => { try { action() } catch { /* No recursive error-reporting failures. */ } }
const metadata = () => ({ version: app.getVersion(), system: process.platform, time: new Date().toISOString() })

/**
 * What goes wrong in this process, sanitized, to `take`. Nothing is read from an error unless `allowed` says yes; a
 * migration failure is also read while that is not known yet (undefined).
 */
function catchErrors(allowed: () => boolean | undefined, take: (summary: ErrorSummary, area?: MigrationArea) => void) {
  const reportError = (error: unknown, type?: string) => safely(() => {
    if (allowed() !== true) return
    const summary = errorSummaryFromError(error, metadata(), type, errorSummaryStackLocations(error))
    if (summary) take(summary)
  })
  migrationBus.on(migrationFailureEvent, (error: unknown, area: MigrationArea) => safely(() => {
    if (!Object.hasOwn(migrationLocations, area) || allowed() === false) return
    const summary = errorSummaryFromError(error, metadata(), undefined, [migrationLocations[area]])
    if (summary) take(summary, area)
  }))
  // Read before ordinary fatal/rejection loggers format and cache the raw stack.
  process.prependListener('uncaughtExceptionMonitor', error => reportError(error))
  process.prependListener('unhandledRejection', error => reportError(error))
  return reportError
}

export function registerErrorSummaryReporting(deps: {
  /** Who has the screen (shared/device-kind.ts): `window` is the desktop's account process. */
  screen: ReturnType<typeof screenOf>
  tier: string
  distribution: string
  owner: () => string | null | undefined
  /**
   * @@@account-process-errors - The account process's way out: the choice, the queue and the sender are the window's, so
   * what goes wrong there goes to the window sanitized, on the report channel (written at once: a fatal error is out
   * before the exit), and the window reports it as its own. `allowed` reads the window's choice first, so nothing is read
   * from an error of a person who turned it off.
   */
  toWindow: { allowed: () => boolean; send: (summary: ErrorSummary, area?: string) => void }
}) {
  const published = (deps.tier === 'beta' || deps.tier === 'production') && deps.distribution === 'published'
  const destination = errorSummaryDestination(!ownServer() && typeof __GUGU_ERROR_REPORTING_ENDPOINT__ === 'string' ? __GUGU_ERROR_REPORTING_ENDPOINT__ : '')
  // No endpoint means no queue reads/writes, hooks, timers or reporting requests. A Gugu server reports nothing.
  if (!published || !destination || deps.screen === 'none') return
  if (deps.screen === 'window') return void catchErrors(deps.toWindow.allowed, deps.toWindow.send)
  const file = dataPath(app.getPath('userData'), 'pending-error-summaries.json')
  const context = () => {
    let allowed = false
    ipcMain.emit('error-summary:read-local-consent', (snapshot: unknown) => {
      if (snapshot && typeof snapshot === 'object') {
        const value = snapshot as { eligible?: unknown; decision?: unknown }
        allowed = value.eligible === true && value.decision === 'allowed'
      }
    })
    const owner = deps.owner()
    return { eligible: true, allowed, scope: owner === undefined ? undefined : owner === null ? 'anonymous' : createHash('sha256').update(owner).digest('hex') }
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
  // Device upgrade starts before the renderer restores its account. Retain at most one
  // sanitized summary per phase in memory and resolve it against the first known consent.
  const bootMigrationFailures = new Map<MigrationArea, ErrorSummary>()
  const take = (summary: ErrorSummary, area?: MigrationArea) => {
    if (area && context().scope === undefined) bootMigrationFailures.set(area, summary)
    else reporter.report(summary)
  }
  const reportError = catchErrors(() => {
    const current = context()
    return current.scope === undefined ? undefined : current.allowed
  }, take)
  // From the account process (account-process-host.ts).
  ipcMain.on('error-summary:from-account', (account: unknown, candidate: unknown, area: unknown) => safely(() => {
    const owner = deps.owner()
    // Not the process of the account now signed in.
    if (typeof account !== 'string' || (owner !== undefined && owner !== account)) return
    const summary = sanitizeErrorSummary(candidate)
    if (summary) take({ ...summary, ...metadata() }, typeof area === 'string' && Object.hasOwn(migrationLocations, area) ? area as MigrationArea : undefined)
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
  app.on('render-process-gone', (_event, _contents, details) => {
    if (details.reason !== 'clean-exit') reportError(null, 'RendererProcessGone')
  })
  if (context().scope !== undefined) safely(() => { initialized = true; reporter.start() })
  // No hot retries: retry only on restart or another reportable occurrence.
}
