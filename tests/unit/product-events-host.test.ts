import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app, BrowserWindow, ipcMain } from 'electron'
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
const waiting = () => existsSync(join(root, 'pending-product-events.json'))
const sent = () => fetch.mock.calls.flatMap(([, init]) => (JSON.parse(String(init.body)) as { batch: { event: string; distinct_id: string; properties: Record<string, unknown> }[] }).batch)
const report = (event: unknown) => ipcMain.emit('product-event:report', { sender: {} }, event)
/** Disk work is real and nobody waits for it: let it finish. */
const settled = async () => { for (let i = 0; i < 40; i += 1) await new Promise(resolve => setImmediate(resolve)) }
/** However long the disk takes on a busy machine, not a number of rounds. */
const until = async (condition: () => boolean) => { const from = performance.now(); while (!condition() && performance.now() - from < 5_000) await new Promise(resolve => setImmediate(resolve)) }
const flush = async () => { await settled(); await vi.advanceTimersByTimeAsync(10_000); await settled() }

function start(build = PUBLISHED) {
  consent = registerErrorSummaryConsent({ eligible: true, owner: () => owner })
  registerProductEvents(build)
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  root = mkdtempSync(join(tmpdir(), 'gugu-product-events-'))
  vi.mocked(app.getPath).mockReturnValue(root)
  owner = 'u1'
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('__GUGU_PRODUCT_EVENTS_HOST__', 'https://events.example.test')
  vi.stubGlobal('__GUGU_PRODUCT_EVENTS_KEY__', `phc_${'k'.repeat(40)}`)
})
afterEach(async () => {
  await settled()
  ipcMain.removeAllListeners()
  app.removeAllListeners()
  vi.useRealTimers()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  rmSync(root, { recursive: true, force: true })
})

describe('product events host', () => {
  it.each([
    ['no address', '__GUGU_PRODUCT_EVENTS_HOST__', PUBLISHED],
    ['no key', '__GUGU_PRODUCT_EVENTS_KEY__', PUBLISHED],
    ['a local build', null, { ...PUBLISHED, distribution: 'local' }],
    ['a server', null, { ...PUBLISHED, serverMode: true }],
    ['a test tier', null, { ...PUBLISHED, tier: 'acceptance-test' }],
  ])('does nothing at all with %s', async (_name, empty, build) => {
    if (empty) vi.stubGlobal(empty, '')
    start(build)
    expect(ipcMain.listenerCount('product-event:report')).toBe(0)
    report({ event: 'app_opened' })
    await flush()
    expect(waiting()).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('sends opened and reported events under the hashed account, without cookies or unlisted fields', async () => {
    start()
    report({ event: 'agent_create', result: 'ok', engine: 'codex', text: 'private words' })
    await until(waiting)
    expect(waiting()).toBe(true)
    await flush()
    expect(sent().map(row => [row.event, row.distinct_id])).toEqual([['app_opened', hash('u1')], ['agent_create', hash('u1')]])
    expect(JSON.stringify(sent())).not.toMatch(/private words|"u1"/)
    const [url, init] = fetch.mock.calls[0]!
    expect(url).toBe('https://events.example.test/i/v1/analytics/events')
    expect(init).toMatchObject({ method: 'POST', credentials: 'omit', redirect: 'error' })
    await until(() => !waiting())
    expect(waiting()).toBe(false)
  })

  it('sends nothing for an account that turned it off, and drops what was waiting when it does', async () => {
    start()
    await until(waiting)
    expect(waiting()).toBe(true)
    ipc.invoke('error-summary:consent-write', 'denied', hash('u1'))
    await until(() => !waiting())
    expect(waiting()).toBe(false)
    report({ event: 'agent_create', result: 'ok' })
    await flush()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('waits for an account, and never carries one account\'s events to the next', async () => {
    owner = undefined
    start()
    report({ event: 'agent_create', result: 'ok' })
    expect(waiting()).toBe(false)
    owner = 'u1'
    consent.identityChanged()
    owner = 'u2'
    consent.identityChanged()
    await flush()
    expect(sent().map(row => [row.event, row.distinct_id])).toEqual([['app_opened', hash('u2')]])
  })

  it('keeps what waits while signing in settles, for the same account only', async () => {
    start()
    report({ event: 'onboarding_step', flow: 'first_run', step: 'one', action: 'entered' })
    owner = undefined
    consent.identityChanged()
    owner = 'u1'
    consent.identityChanged()
    await flush()
    expect(sent().map(row => row.event)).toEqual(['app_opened', 'onboarding_step'])
  })

  it('counts an app left open once per day it is used', async () => {
    vi.setSystemTime(new Date(2026, 0, 1, 12))
    start()
    app.emit('browser-window-focus')
    await flush()
    vi.setSystemTime(new Date(2026, 0, 2, 12))
    app.emit('browser-window-focus')
    app.emit('browser-window-focus')
    await flush()
    expect(sent().filter(row => row.event === 'app_opened')).toHaveLength(2)
  })

  it('ignores a sender that is not a window', async () => {
    start()
    vi.mocked(BrowserWindow.fromWebContents).mockReturnValueOnce(null)
    report({ event: 'agent_create', result: 'ok' })
    await flush()
    expect(sent().map(row => row.event)).toEqual(['app_opened'])
  })
})
