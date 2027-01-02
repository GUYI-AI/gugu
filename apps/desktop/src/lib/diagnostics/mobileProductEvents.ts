import { egress } from '@gugu/core/shared/egress'
import { Capacitor } from '@capacitor/core'
import { backend } from '@gugu/core/cloud/backend'
import { isReleaseTier } from '@gugu/core/shared/releaseTier'
import type { ErrorSummaryConsentSnapshot } from '../../../shared/error-summary-consent'
import {
  cleanProductEvent, firstFailureToday, productEventFilter, productEventHeaders, productEventRequest, productEventsDestination,
  type ProductEvent,
} from '../../../shared/product-events'
import { replicaAccount, subscribeAccount } from '../replica'

declare const __GUGU_BUILD_DISTRIBUTION__: string
declare const __GUGU_TIER__: string
declare const __APP_VERSION__: string

const unavailable: ErrorSummaryConsentSnapshot = { eligible: false, context: null, decision: 'unknown' }
const choice = (hash: string) => 'gugu.productEvents.allowed.' + hash
const accept = productEventFilter()
let current = unavailable
let pending = new AbortController()

function destination() {
  if (!Capacitor.isNativePlatform() || typeof __GUGU_BUILD_DISTRIBUTION__ === 'undefined' ||
      __GUGU_BUILD_DISTRIBUTION__ !== 'published' || !(__GUGU_TIER__ === 'beta' || isReleaseTier(__GUGU_TIER__))) return null
  const { host = '', key = '' } = backend().productEvents ?? {}
  return productEventsDestination(host, key)
}

/** Bind delayed results to this live sign-in, including a sign-out then sign-in to the same account. */
export function mobileReporter() {
  const { signal } = pending
  return (input: ProductEvent) => {
    const { context, decision } = current
    if (signal.aborted || !context || decision !== 'allowed' || !replicaAccount().live) return
    const to = destination()
    const event = cleanProductEvent(input)
    if (!to || !event || !accept(context, event)) return
    const key = 'gugu.productEvents.day.' + context
    if (!firstFailureToday(event, () => localStorage.getItem(key), value => localStorage.setItem(key, value))) return
    const time = new Date().toISOString()
    void egress.fetch(to.url, {
      method: 'POST', redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer',
      headers: productEventHeaders(to.key, time, crypto.randomUUID(), 'mobile'),
      body: productEventRequest(event, {
        id: crypto.randomUUID(), time, account: context, source: 'mobile',
        system: Capacitor.getPlatform(), version: __APP_VERSION__, channel: __GUGU_TIER__,
      }),
      signal, timeoutMs: 5000,
    }).catch(() => undefined)
  }
}

function invalidate() {
  pending.abort()
  pending = new AbortController()
}

/** Phone reporting is opt-in on this installation, after login. No anonymous error report is attached. */
export function installMobileEvents(publish: (snapshot: ErrorSummaryConsentSnapshot) => void) {
  if (!destination()) return
  const opened = () => mobileReporter()({ event: 'app_opened' })
  const reset = () => {
    invalidate()
    current = unavailable
    publish(current)
    const { id, live } = replicaAccount()
    if (!live || !id) return
    const { signal } = pending
    void crypto.subtle.digest('SHA-256', new TextEncoder().encode(id)).then(bytes => {
      if (signal.aborted) return
      const context = Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, '0')).join('')
      const allowed = localStorage.getItem(choice(context)) === 'yes'
      current = { eligible: true, context, decision: allowed ? 'allowed' : 'denied' }
      publish(current)
      opened()
    }).catch(() => { if (!signal.aborted) publish(unavailable) })
  }
  subscribeAccount(reset)
  window.addEventListener('focus', opened)
  reset()
  return (context: string, allowed: boolean) => {
    if (context !== current.context) throw new Error('Account changed')
    invalidate()
    current = { ...current, decision: 'denied' }
    publish(current)
    localStorage.setItem(choice(context), allowed ? 'yes' : 'no')
    if (allowed) {
      current = { ...current, decision: 'allowed' }
      publish(current)
      opened()
    }
  }
}
