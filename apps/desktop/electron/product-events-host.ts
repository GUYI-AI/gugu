import { ownServer } from '@gugu/core/cloud/ownServer'
import { egress } from '@gugu/core/shared/egress'
import { createHash, randomUUID } from 'node:crypto'
import { app, BrowserWindow, ipcMain } from 'electron'
import { cleanProductEvent, productEventRequest, productEventsDestination } from '../shared/product-events'

declare const __GUGU_PRODUCT_EVENTS_HOST__: string | undefined
declare const __GUGU_PRODUCT_EVENTS_KEY__: string | undefined

/**
 * Follows the same "Help improve Gugu" choice as error summaries, asked again before every event. An event is sent once, as
 * it happens, and nobody waits for it: one the receiver does not take is lost, ❌ kept on disk or tried again.
 */
export function registerProductEvents(deps: { serverMode: boolean; tier: string; distribution: string }): void {
  const eligible = !deps.serverMode && (deps.tier === 'beta' || deps.tier === 'production') && deps.distribution === 'published'
  const destination = productEventsDestination(
    typeof __GUGU_PRODUCT_EVENTS_HOST__ === 'string' ? __GUGU_PRODUCT_EVENTS_HOST__ : '',
    typeof __GUGU_PRODUCT_EVENTS_KEY__ === 'string' ? __GUGU_PRODUCT_EVENTS_KEY__ : '')
  // Community and local builds, and an official app connected to a person's own server: no listener and no request.
  if (!eligible || !destination || ownServer()) return

  /** Who is signed in (hashed; undefined while nobody is, or it is not known yet) and whether they allow sending. */
  const reading = () => {
    let now: { account?: string; allowed: boolean } = { allowed: false }
    ipcMain.emit('error-summary:read-local-consent', (snapshot: { eligible?: unknown; decision?: unknown; context?: unknown } | null) => {
      const context = snapshot?.context
      if (typeof context === 'string' && context !== 'anonymous') now = { account: context, allowed: snapshot?.eligible === true && snapshot.decision === 'allowed' }
    })
    return now
  }
  let onTheWay = new AbortController()
  const send = async (account: string, event: NonNullable<ReturnType<typeof cleanProductEvent>>) => {
    const time = new Date().toISOString()
    // A private connection: never the signed-in Chromium session or its cookies.
    const response = await egress.fetch(destination.url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${destination.key}`, 'content-type': 'application/json', 'user-agent': 'gugu-product-events/1',
        'posthog-sdk-info': 'gugu-desktop/1', 'posthog-request-id': randomUUID(), 'posthog-attempt': '1', 'posthog-request-timestamp': time,
      },
      body: productEventRequest(event, { id: randomUUID(), account, time, version: app.getVersion(), system: process.platform, channel: deps.tier }),
      timeoutMs: 5_000, signal: onTheWay.signal, redirect: 'error', credentials: 'omit',
    })
    await response.body?.cancel()
  }
  /** What an account is told of once in a run: a step, however often its page opens again, and each day the app is used. */
  const told = new Set<string>()
  const report = (input: unknown) => {
    const { account, allowed } = reading()
    const event = account && allowed ? cleanProductEvent(input) : null
    if (!account || !event) return
    const once = event.event === 'onboarding_step' ? event.properties.step : event.event === 'app_opened' ? new Date().toDateString() : null
    if (once !== null) {
      const key = `${account} ${event.event} ${once}`
      if (told.has(key)) return
      told.add(key)
    }
    // Lost statistics are not a user error.
    void send(account, event).catch(() => undefined)
  }

  const opened = () => report({ event: 'app_opened' })
  ipcMain.on('error-summary:consent-changed', () => {
    const { account, allowed } = reading()
    // Signed out, or signing in is still settling.
    if (!account) return
    // Turned off: what has not left yet does not leave.
    if (!allowed) { onTheWay.abort(); onTheWay = new AbortController() }
    opened()
  })
  app.on('browser-window-focus', opened)
  ipcMain.on('product-event:report', (event, input: { account?: unknown; event?: unknown } | null) => {
    if (!BrowserWindow.fromWebContents(event.sender) || typeof input?.account !== 'string') return
    // This process changes accounts before the page does, and a switch fails the calls the page still waits for: only
    // what began under the account signed in now is told.
    if (createHash('sha256').update(input.account).digest('hex') === reading().account) report(input.event)
  })
  opened()
}
