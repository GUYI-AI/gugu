import { egress } from '@gugu/core/shared/egress'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { app, BrowserWindow, ipcMain } from 'electron'
import { createProductEventQueue } from '../shared/product-events-queue'
import { productEventsDestination, productEventsRequest, type PendingProductEvent, type ProductEvent } from '../shared/product-events'

declare const __GUGU_PRODUCT_EVENTS_HOST__: string | undefined
declare const __GUGU_PRODUCT_EVENTS_KEY__: string | undefined

const FLUSH_AFTER_MS = 10_000

/** Follows the same "Help improve Gugu" choice as error summaries, asked again before every event is kept or sent. */
export function registerProductEvents(deps: { serverMode: boolean; tier: string; distribution: string }): void {
  const eligible = !deps.serverMode && (deps.tier === 'beta' || deps.tier === 'production') && deps.distribution === 'published'
  const destination = productEventsDestination(
    typeof __GUGU_PRODUCT_EVENTS_HOST__ === 'string' ? __GUGU_PRODUCT_EVENTS_HOST__ : '',
    typeof __GUGU_PRODUCT_EVENTS_KEY__ === 'string' ? __GUGU_PRODUCT_EVENTS_KEY__ : '')
  // Not configured (community and local builds): no file, listener, timer or request.
  if (!eligible || !destination) return

  const file = join(app.getPath('userData'), 'pending-product-events.json')
  /** Who is signed in (hashed; undefined while nobody is, or it is not known yet) and whether they allow sending. */
  const reading = () => {
    let now: { account?: string; allowed: boolean } = { allowed: false }
    ipcMain.emit('error-summary:read-local-consent', (snapshot: { eligible?: unknown; decision?: unknown; context?: unknown } | null) => {
      const context = snapshot?.context
      if (typeof context === 'string' && context !== 'anonymous') now = { account: context, allowed: snapshot?.eligible === true && snapshot.decision === 'allowed' }
    })
    return now
  }
  const scope = () => { const now = reading(); return now.allowed ? now.account : undefined }
  const queue = createProductEventQueue({
    scope,
    now: Date.now,
    stamp: () => ({ id: randomUUID(), time: new Date().toISOString(), version: app.getVersion(), system: process.platform, channel: deps.tier }),
    read: async () => { try { return JSON.parse(await readFile(file, 'utf8')) } catch { return [] } },
    save: async pending => {
      if (pending.length === 0) return rm(file, { force: true })
      await mkdir(dirname(file), { recursive: true })
      await writeFile(`${file}.tmp`, JSON.stringify(pending), { mode: 0o600 })
      await rename(`${file}.tmp`, file)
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
  const report = (event: unknown) => {
    let kept = false
    quietly(() => {
      kept = queue.add(event)
      if (kept) timer ??= setTimeout(flush, FLUSH_AFTER_MS)
    })
    return kept
  }

  let account: string | undefined
  let openedOn: string | null = null
  /** Once a day in one run: an app left open for a week is opened on each day it is used. */
  const opened = () => {
    const today = new Date().toDateString()
    if (!account || openedOn === today) return
    if (report({ event: 'app_opened' } satisfies ProductEvent)) openedOn = today
  }
  const follow = () => quietly(() => {
    const now = reading()
    // Signed out, or signing in is still settling: what waits stays for the same account, and nobody else's leaves with it.
    if (!now.account) return
    const next = now.allowed ? now.account : undefined
    if (next === account) return
    account = next
    openedOn = null
    queue.clear()
    if (!next) return
    queue.start()
    opened()
  })
  ipcMain.on('error-summary:consent-changed', follow)
  app.on('browser-window-focus', opened)

  ipcMain.on('product-event:report', (event, input: unknown) => {
    if (BrowserWindow.fromWebContents(event.sender)) report(input)
  })
  follow()
}
