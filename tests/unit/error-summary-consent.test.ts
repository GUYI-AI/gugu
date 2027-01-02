// 「帮助改进咕咕」(owner 11-09):默认开,人关了才不发;按安装 × 账号记,重启还在;读不出记录不当成开着。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import type { EventEmitter } from 'node:events'
import { app, ipcMain, BrowserWindow } from 'electron'
import { accountErrorSummaryAllowed, registerErrorSummaryConsent, reportsSomewhere } from '../../apps/desktop/electron/error-summary-consent-host'
import { registerErrorSummaryReporting } from '../../apps/desktop/electron/error-summary-reporting-host'

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  return {
    app: Object.assign(new EventEmitter(), { getPath: vi.fn(), getVersion: () => '0.3.2' }),
    ipcMain: Object.assign(new EventEmitter(), {
      handle: (channel: string, handler: (...args: unknown[]) => unknown) => { handlers.set(channel, handler) },
      invoke: (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args),
      clearHandlers: () => handlers.clear(),
    }),
    BrowserWindow: { getAllWindows: vi.fn(() => []), fromWebContents: () => ({}) },
  }
})
vi.mock('../../apps/desktop/electron/lib/logger', () => ({ createLogger: () => ({ warn: vi.fn() }) }))

type FakeIpc = typeof ipcMain & { invoke: (channel: string, ...args: unknown[]) => unknown; clearHandlers: () => void }
const ipc = ipcMain as FakeIpc
const hash = (id: string) => createHash('sha256').update(id).digest('hex')
let root: string
let owner: string | null | undefined

const toWindow = { allowed: () => false, send: () => undefined }

function localConsent() {
  let seen: unknown
  ipcMain.emit('error-summary:read-local-consent', (snapshot: unknown) => { seen = snapshot })
  return seen
}

function start() {
  ipcMain.removeAllListeners()
  ipc.clearHandlers()
  return registerErrorSummaryConsent({ eligible: true, owner: () => owner })
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'gugu-summary-consent-'))
  vi.mocked(app.getPath).mockReturnValue(root)
  owner = 'u1'
})

afterEach(() => {
  ipcMain.removeAllListeners()
  ipc.clearHandlers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

describe('help improve Gugu consent', () => {
  it('is offered only where the backend names somewhere to send to', () => {
    vi.stubGlobal('__GUGU_BACKEND__', { url: 'https://api.example.test' })
    expect(reportsSomewhere()).toBe(false)
    vi.stubGlobal('__GUGU_BACKEND__', { errorReporting: 'https://errors.example.test/v1/beta-errors' })
    expect(reportsSomewhere()).toBe(true)
    vi.stubGlobal('__GUGU_BACKEND__', { productEvents: { host: 'https://events.example.test', key: 'key' } })
    expect(reportsSomewhere()).toBe(true)
  })

  it('is on for an account that never chose, and the reporting host reads it as allowed', () => {
    start()
    expect(ipc.invoke('error-summary:consent-read')).toEqual({ eligible: true, context: hash('u1'), decision: 'allowed' })
    expect(localConsent()).toEqual({ eligible: true, context: hash('u1'), decision: 'allowed' })
  })

  it('remembers turning it off per account across restarts, and turning it back on', () => {
    start()
    const changed = vi.fn()
    ipcMain.on('error-summary:consent-changed', changed)
    expect(ipc.invoke('error-summary:consent-write', 'denied', hash('u1'))).toMatchObject({ decision: 'denied' })
    expect(changed).toHaveBeenCalled()

    start()
    expect(ipc.invoke('error-summary:consent-read')).toMatchObject({ context: hash('u1'), decision: 'denied' })
    owner = 'u2'
    expect(ipc.invoke('error-summary:consent-read')).toMatchObject({ context: hash('u2'), decision: 'allowed' })
    owner = 'u1'
    expect(ipc.invoke('error-summary:consent-write', 'allowed', hash('u1'))).toMatchObject({ decision: 'allowed' })
    start()
    expect(ipc.invoke('error-summary:consent-read')).toMatchObject({ decision: 'allowed' })
    expect(JSON.parse(readFileSync(join(root, 'error-summary-consent.json'), 'utf8'))).toEqual({ version: 1, denied: {} })
  })

  it('stops reporting when turned off even if saving the choice fails', () => {
    writeFileSync(join(root, 'pending-error-summaries.json'), '[]')
    mkdirSync(join(root, 'error-summary-consent.json.tmp'))
    start()
    expect(() => ipc.invoke('error-summary:consent-write', 'denied', hash('u1'))).toThrow()
    expect(existsSync(join(root, 'pending-error-summaries.json'))).toBe(false)
    expect(localConsent()).toMatchObject({ decision: 'unknown' })
  })

  it('stops reporting at once when turned off and drops what was waiting', () => {
    writeFileSync(join(root, 'pending-error-summaries.json'), '[]')
    start()
    ipc.invoke('error-summary:consent-write', 'denied', hash('u1'))
    expect(existsSync(join(root, 'pending-error-summaries.json'))).toBe(false)
    expect(localConsent()).toMatchObject({ decision: 'denied' })
  })

  it('does not treat an unreadable record as on', () => {
    writeFileSync(join(root, 'error-summary-consent.json'), '{not json')
    start()
    expect(ipc.invoke('error-summary:consent-read')).toMatchObject({ eligible: true, decision: 'unknown' })
    expect(ipc.invoke('error-summary:consent-write', 'allowed', hash('u1'))).toMatchObject({ decision: 'allowed' })
  })

  it('refuses a choice made for an account that is no longer signed in', () => {
    start()
    owner = 'u2'
    expect(() => ipc.invoke('error-summary:consent-write', 'denied', hash('u1'))).toThrow()
    expect(ipc.invoke('error-summary:consent-read')).toMatchObject({ context: hash('u2'), decision: 'allowed' })
  })

  it('has nothing to show before the account is known or in a build that does not record it', () => {
    owner = undefined
    start()
    expect(ipc.invoke('error-summary:consent-read')).toEqual({ eligible: false, context: null, decision: 'unknown' })
    ipcMain.removeAllListeners()
    ipc.clearHandlers()
    owner = 'u1'
    registerErrorSummaryConsent({ eligible: false, owner: () => owner })
    expect(ipc.invoke('error-summary:consent-read')).toMatchObject({ eligible: false, decision: 'unknown' })
    expect(() => ipc.invoke('error-summary:consent-write', 'denied', hash('u1'))).toThrow()
  })

  it('tells windows and the reporting host when the signed-in account changes', () => {
    const send = vi.fn()
    vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([{ webContents: { isDestroyed: () => false, send } }] as never)
    owner = undefined
    const consent = start()
    const changed = vi.fn()
    ipcMain.on('error-summary:consent-changed', changed)
    owner = 'u1'
    consent.identityChanged()
    expect(changed).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith('error-summary:consent-changed')
    writeFileSync(join(root, 'pending-error-summaries.json'), '[]')
    owner = 'u2'
    consent.identityChanged()
    expect(existsSync(join(root, 'pending-error-summaries.json'))).toBe(false)
  })

  it.each([
    { screen: 'here', tier: 'beta', distribution: 'local' },
    { screen: 'here', tier: 'production', distribution: 'local' },
    { screen: 'window', tier: 'beta', distribution: 'local' },
    { screen: 'none', tier: 'beta', distribution: 'published' },
    { screen: 'none', tier: 'production', distribution: 'published' },
    { screen: 'here', tier: 'acceptance-test', distribution: 'published' },
  ] as const)('does not start a reporting host for $tier / $distribution / screen=$screen', build => {
    vi.stubGlobal('__GUGU_BACKEND__', { errorReporting: 'https://errors.example.test/v1/beta-errors' })
    start()
    const before = process.listeners('uncaughtExceptionMonitor')
    registerErrorSummaryReporting({ ...build, owner: () => owner, toWindow })
    expect(process.listeners('uncaughtExceptionMonitor')).toEqual(before)
    expect(ipcMain.listenerCount('error-summary:report')).toBe(0)
    expect(existsSync(join(root, 'pending-error-summaries.json'))).toBe(false)
  })

  it.each(['', 'http://errors.example.test/v1/beta-errors', 'https://errors.example.test/other'])('does not start a published production reporter without a valid endpoint: %s', endpoint => {
    vi.stubGlobal('__GUGU_BACKEND__', { errorReporting: endpoint })
    start()
    const before = process.listeners('uncaughtExceptionMonitor')
    registerErrorSummaryReporting({ screen: 'here', tier: 'production', distribution: 'published', owner: () => owner, toWindow })
    expect(process.listeners('uncaughtExceptionMonitor')).toEqual(before)
    expect(ipcMain.listenerCount('error-summary:report')).toBe(0)
    expect(existsSync(join(root, 'pending-error-summaries.json'))).toBe(false)
  })

  it.each(['beta', 'production'])('lets published %s use the same choice, then stop after it is turned off', async tier => {
    vi.stubGlobal('__GUGU_BACKEND__', { errorReporting: 'https://errors.example.test/v1/beta-errors' })
    const fetch = vi.fn(async () => ({ ok: true, body: null }))
    vi.stubGlobal('fetch', fetch)
    const before = process.listeners('uncaughtExceptionMonitor')
    const rejections = process.listeners('unhandledRejection')
    try {
      start()
      registerErrorSummaryReporting({ screen: 'here', tier, distribution: 'published', owner: () => owner, toWindow })
      const summary = { type: 'TypeError', locations: ['apps/desktop/src/App.tsx:12:3'], version: '0.3.2', system: 'darwin', time: new Date().toISOString() }
      ipcMain.emit('error-summary:report', { sender: {} }, { context: hash('u1'), summary: { ...summary, message: 'private raw error', account: 'person@example.test', path: '/Users/private/document.txt' } })
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
      const request = (fetch.mock.calls[0] as unknown as [string, RequestInit])[1]
      expect(JSON.parse(String(request.body))).toEqual({ schemaVersion: 1, summary: { ...summary, version: '0.3.2', system: process.platform, time: expect.any(String) } })
      expect(request).toMatchObject({ credentials: 'omit', redirect: 'error' })
      ipc.invoke('error-summary:consent-write', 'denied', hash('u1'))
      ipcMain.emit('error-summary:report', { sender: {} }, { context: hash('u1'), summary })
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(fetch).toHaveBeenCalledTimes(1)
    } finally {
      for (const listener of process.listeners('uncaughtExceptionMonitor')) if (!before.includes(listener)) process.removeListener('uncaughtExceptionMonitor', listener)
      for (const listener of process.listeners('unhandledRejection')) if (!rejections.includes(listener)) process.removeListener('unhandledRejection', listener)
    }
  })

  /** Runs `body` with what reporting adds to the process, and takes it away again. */
  async function withProcessListeners(body: (added: () => ((error: unknown) => void)[]) => unknown) {
    const before = process.listeners('unhandledRejection'), monitors = process.listeners('uncaughtExceptionMonitor')
    const added = () => process.listeners('unhandledRejection').filter(listener => !before.includes(listener)) as ((error: unknown) => void)[]
    try {
      await body(added)
    } finally {
      for (const listener of added()) process.removeListener('unhandledRejection', listener)
      for (const listener of process.listeners('uncaughtExceptionMonitor')) if (!monitors.includes(listener)) process.removeListener('uncaughtExceptionMonitor', listener)
    }
  }

  it('hands what the account process catches to the window, and reads nothing for a person who turned it off', () => withProcessListeners(added => {
    vi.stubGlobal('__GUGU_BACKEND__', { errorReporting: 'https://errors.example.test/v1/beta-errors' })
    const sink = vi.fn()
    vi.stubEnv('GUGU_SERVER_ACCOUNT', 'u1')
    vi.mocked(app.getPath).mockReturnValue(join(root, 'accounts', 'u1'))
    registerErrorSummaryReporting({ screen: 'window', tier: 'beta', distribution: 'published', owner: () => undefined, toWindow: { allowed: accountErrorSummaryAllowed, send: sink } })
    const [rejected] = added()
    rejected(new TypeError('private text'))
    expect(sink).toHaveBeenCalledWith(expect.objectContaining({ type: 'TypeError' }))
    expect(JSON.stringify(sink.mock.calls)).not.toContain('private text')
    const migrations: EventEmitter = process
    migrations.emit(Symbol.for('gugu.error-summary.agent-home-migration'), new TypeError('private text'), 'inventory')
    expect(sink).toHaveBeenLastCalledWith(expect.objectContaining({ locations: ['apps/desktop/electron/session/main/core/agents/agent-homes.ts'] }), 'inventory')
    sink.mockClear()
    rejected(new TypeError('private text'))

    // The window's record of the choice, one level above the account's directory.
    writeFileSync(join(root, 'error-summary-consent.json'), JSON.stringify({ version: 1, denied: { [hash('u1')]: true } }))
    const error = new TypeError('private text')
    rejected(error)
    expect(sink).toHaveBeenCalledTimes(1)
    expect(error.stack).toContain('private text')
    writeFileSync(join(root, 'error-summary-consent.json'), '{not json')
    rejected(new TypeError('private text'))
    expect(sink).toHaveBeenCalledTimes(1)
    expect(existsSync(join(root, 'accounts'))).toBe(false)
  }))

  it('reports what the account process hands over as the signed-in account\'s, not another\'s nor after it is turned off', () => withProcessListeners(async () => {
    vi.stubGlobal('__GUGU_BACKEND__', { errorReporting: 'https://errors.example.test/v1/beta-errors' })
    const fetch = vi.fn(async () => ({ ok: true, body: null }))
    vi.stubGlobal('fetch', fetch)
    start()
    registerErrorSummaryReporting({ screen: 'here', tier: 'beta', distribution: 'published', owner: () => owner, toWindow })
    const summary = (type: string) => ({ type, locations: [], version: '0.3.2', system: process.platform, time: new Date().toISOString() })
    ipcMain.emit('error-summary:from-account', 'u2', summary('RangeError'), undefined)
    ipcMain.emit('error-summary:from-account', 'u1', { ...summary('TypeError'), message: 'private text' }, undefined)
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    const body = String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body)
    expect(body).toContain('TypeError')
    expect(body).not.toContain('private text')
    ipc.invoke('error-summary:consent-write', 'denied', hash('u1'))
    ipcMain.emit('error-summary:from-account', 'u1', summary('SyntaxError'), undefined)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(fetch).toHaveBeenCalledTimes(1)
  }))
})
