import { isReleaseTier } from '@gugu/core/shared/releaseTier'
import { backend } from '@gugu/core/cloud/backend'
import { egress } from '@gugu/core/shared/egress'
import { createHash, randomUUID } from 'node:crypto'
import { app, BrowserWindow, ipcMain } from 'electron'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { dataPath } from '@gugu/core/local/state/localData'
import { cleanProductEvent, firstFailureToday, productEventFilter, productEventHeaders, productEventRequest, productEventsDestination } from '../shared/product-events'

/**
 * Follows the same "Help improve Gugu" choice as error summaries, asked again before every event. An event is sent once, as
 * it happens, and nobody waits for it: one the receiver does not take is lost, ❌ kept on disk or tried again.
 */
export function registerProductEvents(deps: { serverMode: boolean; tier: string; distribution: string }): void {
  const eligible = !deps.serverMode && (deps.tier === 'beta' || isReleaseTier(deps.tier)) && deps.distribution === 'published'
  const { host = '', key = '' } = backend().productEvents ?? {}
  const destination = productEventsDestination(host, key)
  // A backend that names no receiver (community builds, a server a person typed): no listener and no request.
  if (!eligible || !destination) return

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
      headers: { ...productEventHeaders(destination.key, time, randomUUID(), 'desktop'), 'user-agent': 'gugu-product-events/1' },
      body: productEventRequest(event, { id: randomUUID(), account, time, version: app.getVersion(), system: process.platform, channel: deps.tier }),
      timeoutMs: 5_000, signal: onTheWay.signal, redirect: 'error', credentials: 'omit',
    })
    await response.body?.cancel()
  }
  /** What an account is told of once in a run: a step, however often its page opens again, and each day the app is used. */
  const accept = productEventFilter()
  const report = (input: unknown) => {
    const { account, allowed } = reading()
    const event = account && allowed ? cleanProductEvent(input) : null
    if (!account || !event || !accept(account, event)) return
    if (event.event === 'agent_later_failed') {
      const file = dataPath(app.getPath('userData'), 'product-failure-days', `${account}.json`)
      if (!firstFailureToday(event, () => {
        try { return readFileSync(file, 'utf8') } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
          throw error
        }
      }, value => {
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file + '.tmp', value, { mode: 0o600 })
        renameSync(file + '.tmp', file)
      })) return
    }
    // Lost statistics are not a user error.
    void send(account, event).catch(() => undefined)
  }

  const opened = () => report({ event: 'app_opened' })
  ipcMain.on('error-summary:consent-changed', () => {
    // A different account, sign-out or withdrawal invalidates all outstanding requests.
    onTheWay.abort()
    onTheWay = new AbortController()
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
