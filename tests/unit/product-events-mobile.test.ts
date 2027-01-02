import { expect, it, vi } from 'vitest'
import { installMobileEvents, mobileReporter } from '../../apps/desktop/src/lib/diagnostics/mobileProductEvents'
import type { ErrorSummaryConsentSnapshot } from '../../apps/desktop/shared/error-summary-consent'

const state = vi.hoisted(() => ({ id: 'first', live: false, change: () => {} }))
vi.mock('../../apps/desktop/src/lib/replica', () => ({
  replicaAccount: () => state,
  subscribeAccount: (fn: () => void) => { state.change = fn },
}))
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => true, getPlatform: () => 'ios' } }))

it('waits for a live account and opt-in, cancels on switch and drops stale success', async () => {
  const memory = new Map<string, string>()
  const post = vi.fn(async (_url: string, _options: RequestInit) => new Response())
  vi.stubGlobal('window', { addEventListener: vi.fn() })
  vi.stubGlobal('localStorage', { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => memory.set(key, value) })
  vi.stubGlobal('fetch', post)
  vi.stubGlobal('__GUGU_BUILD_DISTRIBUTION__', 'published')
  vi.stubGlobal('__GUGU_TIER__', 'beta')
  vi.stubGlobal('__APP_VERSION__', '1')
  vi.stubGlobal('__GUGU_BACKEND__', { productEvents: { host: 'https://events.example.test', key: 'phc_' + 'a'.repeat(40) } })
  let choice: ErrorSummaryConsentSnapshot | undefined
  const write = installMobileEvents(next => { choice = next })
  expect(choice?.eligible).toBe(false)
  state.live = true
  state.change()
  await vi.waitFor(() => expect(choice?.eligible).toBe(true))
  const first = choice!.context!
  expect(first).toMatch(/^[a-f0-9]{64}$/)
  expect(post).not.toHaveBeenCalled()
  write!(first, true)
  const report = mobileReporter()
  post.mockImplementationOnce((_url, options) => new Promise<Response>((_, reject) => {
    options.signal!.addEventListener('abort', () => reject(options.signal!.reason), { once: true })
  }))
  report({ event: 'purchase_opened', entry: 'usage' })
  await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(2))
  const init = post.mock.calls[1]![1]
  expect(init.credentials).toBe('omit')
  expect(JSON.parse(String(init.body)).batch[0]).toMatchObject({ distinct_id: first, properties: { source: 'mobile', entry: 'usage' } })
  expect(init.signal?.aborted).toBe(false)
  state.id = 'second'
  state.change()
  await vi.waitFor(() => expect(choice?.eligible).toBe(true))
  expect(init.signal?.aborted).toBe(true)
  expect(choice?.decision).toBe('denied')
  expect(() => write!(first, true)).toThrow()
  write!(choice!.context!, true)
  report({ event: 'engine_login', engine: 'codex', result: 'ok' })
  write!(choice!.context!, false)
  mobileReporter()({ event: 'app_opened' })
  expect(post).toHaveBeenCalledTimes(3)
  state.id = 'first'
  state.change()
  await vi.waitFor(() => expect(choice?.context).toBe(first))
  expect(choice?.decision).toBe('allowed')
  const beforeLogout = mobileReporter()
  state.live = false
  state.change()
  expect(choice?.eligible).toBe(false)
  state.live = true
  state.change()
  await vi.waitFor(() => expect(choice?.context).toBe(first))
  beforeLogout({ event: 'engine_login', engine: 'codex', result: 'ok' })
  report({ event: 'engine_login', engine: 'codex', result: 'ok' })
  expect(post).toHaveBeenCalledTimes(3)
  mobileReporter()({ event: 'engine_login', engine: 'codex', result: 'ok' })
  await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(4))
  expect(JSON.parse(String(post.mock.calls[3]![1].body)).batch[0].distinct_id).toBe(first)
  vi.unstubAllGlobals()
})
