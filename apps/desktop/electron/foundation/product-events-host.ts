import { egress } from '@gugu/core/shared/egress'
import { ranFrom } from '@gugu/session-core/session-record/runtime-turn'
import type { TranscriptTurn } from '@gugu/session-core/acp'
import { randomUUID } from 'node:crypto'
import type { EventEmitter } from 'node:events'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app, BrowserWindow, ipcMain } from 'electron'
import { createProductEventQueue } from '../../shared/product-events-queue'
import { productEventsDestination, productEventsRequest, type PendingProductEvent, type ProductEvent } from '../../shared/product-events'

declare const __GUGU_PRODUCT_EVENTS_HOST__: string | undefined
declare const __GUGU_PRODUCT_EVENTS_KEY__: string | undefined

const FLUSH_AFTER_MS = 10_000
const MAX_AWAITED_SESSIONS = 50

// The native main and session host are separate bundles in the same Electron process.
const turnCommitted = Symbol.for('gugu.product-events.turn-committed')
const turnBus: EventEmitter = process

/** The session host tells of each live turn that ended; only a newly created agent's first one becomes an event. */
export function noteTurnForProductEvents(sessionId: string, turn: TranscriptTurn): void {
  turnBus.emit(turnCommitted, sessionId, turn)
}

/** What a finished first turn says, in categories only: never the failure's own words. Null while it has not ended. */
export function firstTurnEvent(turn: TranscriptTurn): Extract<ProductEvent, { event: 'agent_first_turn' }> | null {
  const { outcome } = turn
  if (!outcome) return null
  const from = ranFrom(turn)
  const reply = turn.items.find(item => item.kind === 'message' && item.role === 'assistant')
  const repliedAt = reply?.kind === 'message' ? reply.at : undefined
  const reason = outcome.kind !== 'error' ? undefined
    : outcome.guguReason ? 'platform_refused' : outcome.signInRequired ? 'sign_in_required' : outcome.reason
  return {
    event: 'agent_first_turn',
    result: outcome.kind === 'done' ? 'completed' : outcome.kind === 'cancelled' ? 'stopped' : 'failed',
    ...(reason ? { reason } : {}),
    ...(from !== undefined && repliedAt !== undefined ? { first_reply_ms: Math.max(0, repliedAt - from) } : {}),
    ...(from !== undefined && turn.endedAt !== undefined ? { duration_ms: Math.max(0, turn.endedAt - from) } : {}),
  }
}

/** Follows the same "Help improve Gugu" choice as error summaries, asked again before every event is kept or sent. */
export function registerProductEvents(deps: { serverMode: boolean; tier: string; distribution: string }): void {
  const eligible = !deps.serverMode && (deps.tier === 'beta' || deps.tier === 'production') && deps.distribution === 'published'
  const destination = productEventsDestination(
    typeof __GUGU_PRODUCT_EVENTS_HOST__ === 'string' ? __GUGU_PRODUCT_EVENTS_HOST__ : '',
    typeof __GUGU_PRODUCT_EVENTS_KEY__ === 'string' ? __GUGU_PRODUCT_EVENTS_KEY__ : '')
  // Not configured (community and local builds): no file, listener, timer or request.
  if (!eligible || !destination) return

  const file = join(app.getPath('userData'), 'pending-product-events.json')
  const scope = () => {
    let account: string | undefined
    ipcMain.emit('error-summary:read-local-consent', (snapshot: { eligible?: unknown; decision?: unknown; context?: unknown } | null) => {
      if (snapshot?.eligible === true && snapshot.decision === 'allowed' && typeof snapshot.context === 'string' && snapshot.context !== 'anonymous') account = snapshot.context
    })
    return account
  }
  const queue = createProductEventQueue({
    scope,
    now: Date.now,
    stamp: () => ({ id: randomUUID(), time: new Date().toISOString(), version: app.getVersion(), system: process.platform, channel: deps.tier }),
    read: () => { try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return [] } },
    save: pending => {
      if (pending.length === 0) {
        try { unlinkSync(file) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
        return
      }
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(`${file}.tmp`, JSON.stringify(pending), { mode: 0o600 })
      renameSync(`${file}.tmp`, file)
    },
    send: async (batch: readonly PendingProductEvent[], signal) => {
      const now = new Date().toISOString()
      // A private connection: never the signed-in Chromium session or its cookies.
      const response = await egress.fetch(destination.url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${destination.key}`, 'content-type': 'application/json', 'user-agent': 'gugu-product-events/1',
          'posthog-sdk-info': 'gugu-desktop/1', 'posthog-request-id': randomUUID(), 'posthog-attempt': '1', 'posthog-request-timestamp': now,
        },
        body: productEventsRequest(batch, now),
        timeoutMs: 5_000, signal, redirect: 'error', credentials: 'omit',
      })
      if (!response.ok) throw new Error('Product event receiver refused the batch')
      await response.body?.cancel()
    },
  })
  // Statistics never become a second problem for the person using the app.
  const quietly = (action: () => void) => { try { action() } catch { /* lost statistics are not a user error */ } }
  let timer: ReturnType<typeof setTimeout> | null = null
  const flush = () => { timer = null; void queue.flush().catch(() => undefined) }
  const report = (event: unknown) => quietly(() => {
    if (queue.add(event)) timer ??= setTimeout(flush, FLUSH_AFTER_MS)
  })

  let account: string | undefined
  let openedOn: string | null = null
  /** Once a day in one run: an app left open for a week is opened on each day it is used. */
  const opened = () => {
    const today = new Date().toDateString()
    if (!account || openedOn === today) return
    openedOn = today
    report({ event: 'app_opened' } satisfies ProductEvent)
  }
  const follow = () => quietly(() => {
    const now = scope()
    if (now === account) return
    account = now
    openedOn = null
    queue.clear()
    if (!now) return
    queue.start()
    opened()
  })
  ipcMain.on('error-summary:consent-changed', follow)
  app.on('browser-window-focus', opened)

  // Sessions created here whose first turn has not ended yet. Kept in memory: an app closed before that has no result to tell.
  const awaited = new Set<string>()
  ipcMain.on('product-event:report', (event, input: unknown) => {
    if (BrowserWindow.fromWebContents(event.sender)) report(input)
  })
  ipcMain.on('product-event:await-first-turn', (event, sessionId: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender) || typeof sessionId !== 'string') return
    awaited.add(sessionId)
    // One that never ran here (creation failed, or it runs on another machine) makes room for the next.
    if (awaited.size > MAX_AWAITED_SESSIONS) awaited.delete(awaited.values().next().value!)
  })
  turnBus.on(turnCommitted, (sessionId: string, turn: TranscriptTurn) => quietly(() => {
    if (!awaited.has(sessionId)) return
    const event = firstTurnEvent(turn)
    if (!event) return
    awaited.delete(sessionId)
    report(event)
  }))
  follow()
}
