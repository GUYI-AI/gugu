import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app, BrowserWindow, ipcMain } from 'electron'
import { OWN_SERVER_ENV } from '@gugu/core/cloud/ownServer'
import { registerErrorSummaryConsent } from '../../apps/desktop/electron/error-summary-consent-host'
import { registerProductEvents } from '../../apps/desktop/electron/product-events-host'

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  return {
    app: Object.assign(new EventEmitter(), { getPath: vi.fn(), getVersion: () => '0.3.2' }),
    ipcMain: Object.assign(new EventEmitter(), {
      handle: (channel: string, handler: (...args: unknown[]) => unknown) => { handlers.set(channel, handler) },
      invoke: (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args),
    }),
    BrowserWindow: { getAllWindows: () => [], fromWebContents: vi.fn(() => ({})) },
  }
})
vi.mock('../../apps/desktop/electron/lib/logger', () => ({ createLogger: () => ({ warn: vi.fn() }) }))

const ipc = ipcMain as typeof ipcMain & { invoke: (channel: string, ...args: unknown[]) => unknown }
const hash = (id: string) => createHash('sha256').update(id).digest('hex')
const PUBLISHED = { serverMode: false, tier: 'production', distribution: 'published' }
let root: string
let owner: string | undefined
let consent: ReturnType<typeof registerErrorSummaryConsent>
const fetch = vi.fn(async (_url: string, _init: RequestInit) => ({ ok: true, body: null }))
const sent = () => fetch.mock.calls.flatMap(([, init]) => (JSON.parse(String(init.body)) as { batch: { event: string; distinct_id: string; properties: Record<string, unknown> }[] }).batch)
const told = () => sent().map(row => [row.event, row.properties.step, row.distinct_id].filter(Boolean).join(' '))
const report = (event: unknown, account = owner) => ipcMain.emit('product-event:report', { sender: {} }, { account, event })
const step = (name: string) => report({ event: 'onboarding_step', step: name })
const settled = async () => { for (let i = 0; i < 10; i += 1) await new Promise(resolve => setImmediate(resolve)) }

function start(build = PUBLISHED) {
  consent = registerErrorSummaryConsent({ eligible: true, owner: () => owner })
  registerProductEvents(build)
}
const signIn = (id: string | undefined) => { owner = id; consent.identityChanged() }
const quit = () => { ipcMain.removeAllListeners(); app.removeAllListeners() }

const EVENTS = { host: 'https://events.example.test', key: `phc_${'k'.repeat(40)}` }

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'gugu-product-events-'))
  vi.mocked(app.getPath).mockReturnValue(root)
  owner = 'u1'
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('__GUGU_BACKEND__', { productEvents: EVENTS })
})
afterEach(() => {
  quit()
  vi.useRealTimers()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

describe('product events host', () => {
  it.each([
    ['no address', { events: { ...EVENTS, host: '' } }],
    ['no key', { events: { ...EVENTS, key: '' } }],
    ['a local build', { build: { ...PUBLISHED, distribution: 'local' } }],
    ['a server', { build: { ...PUBLISHED, serverMode: true } }],
    ['a test tier', { build: { ...PUBLISHED, tier: 'acceptance-test' } }],
    ['an app connected to a person\'s own server', { own: true }],
  ] as [string, { events?: typeof EVENTS; build?: typeof PUBLISHED; own?: boolean }][])('starts nothing and sends nothing with %s', async (_name, { events, build, own }) => {
    if (events) vi.stubGlobal('__GUGU_BACKEND__', { productEvents: events })
    if (own) vi.stubEnv(OWN_SERVER_ENV, JSON.stringify({ url: 'https://own.example', anonKey: 'own-key' }))
    start(build)
    expect([ipcMain.listenerCount('product-event:report'), ipcMain.listenerCount('error-summary:consent-changed'), app.listenerCount('browser-window-focus')]).toEqual([0, 0, 0])
    report({ event: 'agent_create', result: 'ok' })
    signIn('u2')
    app.emit('browser-window-focus')
    await settled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('sends what happens at once under the hashed account, without cookies, unlisted fields or a file', async () => {
    start()
    report({ event: 'agent_create', result: 'ok', engine: 'codex', text: 'private words' })
    await settled()
    expect(told()).toEqual([`app_opened ${hash('u1')}`, `agent_create ${hash('u1')}`])
    expect(JSON.stringify(sent())).not.toMatch(/private words|"u1"/)
    const [url, init] = fetch.mock.calls[0]!
    expect(url).toBe('https://events.example.test/i/v1/analytics/events')
    expect(init).toMatchObject({ method: 'POST', credentials: 'omit', redirect: 'error' })
    expect(readdirSync(root)).toEqual([])
  })

  it('stops at once when it is turned off, a request still on its way included', async () => {
    let leaving: AbortSignal | null | undefined
    fetch.mockImplementationOnce((_url, init) => { leaving = init.signal; return new Promise(() => undefined) })
    start()
    await settled()
    ipc.invoke('error-summary:consent-write', 'denied', hash('u1'))
    expect(leaving?.aborted).toBe(true)
    fetch.mockClear()
    step('home')
    report({ event: 'agent_create', result: 'ok' })
    app.emit('browser-window-focus')
    await settled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('sends nothing for somebody who turned it off before signing in', async () => {
    owner = undefined
    consent = registerErrorSummaryConsent({ eligible: true, owner: () => owner === undefined ? null : owner })
    registerProductEvents(PUBLISHED)
    ipc.invoke('error-summary:consent-write', 'denied', 'anonymous')
    signIn('u1')
    step('home')
    await settled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('tells a step once for each account in a run, and once more after the app is started again', async () => {
    start()
    step('home'); step('card_sales'); step('home')
    signIn('u2')
    step('home')
    signIn('u1')
    step('home')
    await settled()
    expect(told().filter(row => row.startsWith('onboarding_step'))).toEqual([
      `onboarding_step home ${hash('u1')}`, `onboarding_step card_sales ${hash('u1')}`, `onboarding_step home ${hash('u2')}`])
    quit()
    fetch.mockClear()
    start()
    step('home')
    await settled()
    expect(told()).toEqual([`app_opened ${hash('u1')}`, `onboarding_step home ${hash('u1')}`])
  })

  it.each([
    { event: 'engine_install', engine: 'codex', result: 'failed', reason: 'unknown' },
    { event: 'agent_create', result: 'failed', reason: 'engine-not-installed' },
    { event: 'agent_first_turn', result: 'failed' },
  ])('does not count what began under another account: $event', async (event) => {
    start()
    signIn('u2')
    fetch.mockClear()
    report(event, 'u1')
    await settled()
    expect(fetch).not.toHaveBeenCalled()
    // Back with the account it began under, it is that account's again.
    signIn('u1')
    report(event, 'u1')
    await settled()
    expect(told()).toContain(`${event.event} ${hash('u1')}`)
  })

  it('tells every agent created, not only the first', async () => {
    start()
    report({ event: 'agent_create', result: 'ok' })
    report({ event: 'agent_create', result: 'ok' })
    await settled()
    expect(sent().filter(row => row.event === 'agent_create')).toHaveLength(2)
  })

  it('counts an app left open once per day it is used', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 0, 1, 12) })
    start()
    app.emit('browser-window-focus')
    vi.setSystemTime(new Date(2026, 0, 2, 12))
    app.emit('browser-window-focus')
    app.emit('browser-window-focus')
    await settled()
    expect(sent().filter(row => row.event === 'app_opened')).toHaveLength(2)
  })

  it('goes on when the receiver refuses or is out of reach, without trying again', async () => {
    fetch.mockRejectedValueOnce(new Error('offline'))
    start()
    step('home')
    await settled()
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('ignores a sender that is not a window', async () => {
    start()
    vi.mocked(BrowserWindow.fromWebContents).mockReturnValueOnce(null)
    report({ event: 'agent_create', result: 'ok' })
    await settled()
    expect(sent().map(row => row.event)).toEqual(['app_opened'])
  })
})

it('bounds later failures by UTC day, account and category across restarts', async () => {
  const failure = { event: 'agent_later_failed', engine: 'codex', reason: 'timeout' }
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2027-01-02T23:59:00Z'))
  start()
  report(failure)
  report(failure)
  quit()
  start()
  report(failure)
  report({ ...failure, reason: 'authentication' })
  signIn('u2')
  report(failure)
  vi.setSystemTime(new Date('2027-01-03T00:00:00Z'))
  report(failure)
  await settled()
  expect(sent().filter(x => x.event === failure.event).map(x => [x.distinct_id, x.properties.reason])).toEqual([
    [hash('u1'), 'timeout'], [hash('u1'), 'authentication'], [hash('u2'), 'timeout'], [hash('u2'), 'timeout'],
  ])
})

it('aborts a pending event on sign-out', async () => {
  let leaving: AbortSignal | null | undefined
  fetch.mockImplementationOnce((_url, init) => { leaving = init.signal; return new Promise(() => undefined) })
  start()
  await settled()
  signIn(undefined)
  expect(leaving?.aborted).toBe(true)
})
