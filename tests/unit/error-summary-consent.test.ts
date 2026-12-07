// 「帮助改进咕咕」(owner 11-09):默认开,人关了才不发;按安装 × 账号记,重启还在;读不出记录不当成开着。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { app, ipcMain, BrowserWindow } from 'electron'
import { registerErrorSummaryConsent } from '../../apps/desktop/electron/error-summary-consent-host'
import { registerErrorSummaryReporting } from '../../apps/desktop/electron/error-summary-reporting-host'

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  const { fromIpc } = await import('@gugu/core/shared/ipcError')
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  return {
    app: Object.assign(new EventEmitter(), { getPath: vi.fn(), getVersion: () => '0.3.2' }),
    ipcMain: Object.assign(new EventEmitter(), {
      handle: (channel: string, handler: (...args: unknown[]) => unknown) => { handlers.set(channel, handler) },
      // As a page reads it: through the error envelope handleIpc answers with (@@@ipc-error).
      invoke: async (channel: string, ...args: unknown[]) => fromIpc(Promise.resolve(handlers.get(channel)!({}, ...args))),
      clearHandlers: () => handlers.clear(),
    }),
    BrowserWindow: { getAllWindows: vi.fn(() => []), fromWebContents: () => ({}) },
  }
})
vi.mock('../../apps/desktop/electron/lib/logger', () => ({ createLogger: () => ({ warn: vi.fn() }) }))

type FakeIpc = typeof ipcMain & { invoke: (channel: string, ...args: unknown[]) => Promise<unknown>; clearHandlers: () => void }
const ipc = ipcMain as FakeIpc
const hash = (id: string) => createHash('sha256').update(id).digest('hex')
let root: string
let owner: string | null | undefined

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
  rmSync(root, { recursive: true, force: true })
})

describe('help improve Gugu consent', () => {
  it('is on for an account that never chose, and the reporting host reads it as allowed', async () => {
    start()
    expect(await ipc.invoke('error-summary:consent-read')).toEqual({ eligible: true, context: hash('u1'), decision: 'allowed' })
    expect(localConsent()).toEqual({ eligible: true, context: hash('u1'), decision: 'allowed' })
  })

  it('remembers turning it off per account across restarts, and turning it back on', async () => {
    start()
    const changed = vi.fn()
    ipcMain.on('error-summary:consent-changed', changed)
    expect(await ipc.invoke('error-summary:consent-write', 'denied', hash('u1'))).toMatchObject({ decision: 'denied' })
    expect(changed).toHaveBeenCalled()

    start()
    expect(await ipc.invoke('error-summary:consent-read')).toMatchObject({ context: hash('u1'), decision: 'denied' })
    owner = 'u2'
    expect(await ipc.invoke('error-summary:consent-read')).toMatchObject({ context: hash('u2'), decision: 'allowed' })
    owner = 'u1'
    expect(await ipc.invoke('error-summary:consent-write', 'allowed', hash('u1'))).toMatchObject({ decision: 'allowed' })
    start()
    expect(await ipc.invoke('error-summary:consent-read')).toMatchObject({ decision: 'allowed' })
    expect(JSON.parse(readFileSync(join(root, 'error-summary-consent.json'), 'utf8'))).toEqual({ version: 1, denied: {} })
  })

  it('stops reporting when turned off even if saving the choice fails', async () => {
    writeFileSync(join(root, 'pending-error-summaries.json'), '[]')
    mkdirSync(join(root, 'error-summary-consent.json.tmp'))
    start()
    await expect(ipc.invoke('error-summary:consent-write', 'denied', hash('u1'))).rejects.toThrow()
    expect(existsSync(join(root, 'pending-error-summaries.json'))).toBe(false)
    expect(localConsent()).toMatchObject({ decision: 'unknown' })
  })

  it('stops reporting at once when turned off and drops what was waiting', async () => {
    writeFileSync(join(root, 'pending-error-summaries.json'), '[]')
    start()
    await ipc.invoke('error-summary:consent-write', 'denied', hash('u1'))
    expect(existsSync(join(root, 'pending-error-summaries.json'))).toBe(false)
    expect(localConsent()).toMatchObject({ decision: 'denied' })
  })

  it('does not treat an unreadable record as on', async () => {
    writeFileSync(join(root, 'error-summary-consent.json'), '{not json')
    start()
    expect(await ipc.invoke('error-summary:consent-read')).toMatchObject({ eligible: true, decision: 'unknown' })
    expect(await ipc.invoke('error-summary:consent-write', 'allowed', hash('u1'))).toMatchObject({ decision: 'allowed' })
  })

  it('refuses a choice made for an account that is no longer signed in', async () => {
    start()
    owner = 'u2'
    await expect(ipc.invoke('error-summary:consent-write', 'denied', hash('u1'))).rejects.toThrow()
    expect(await ipc.invoke('error-summary:consent-read')).toMatchObject({ context: hash('u2'), decision: 'allowed' })
  })

  it('has nothing to show before the account is known or in a build that does not record it', async () => {
    owner = undefined
    start()
    expect(await ipc.invoke('error-summary:consent-read')).toEqual({ eligible: false, context: null, decision: 'unknown' })
    ipcMain.removeAllListeners()
    ipc.clearHandlers()
    owner = 'u1'
    registerErrorSummaryConsent({ eligible: false, owner: () => owner })
    expect(await ipc.invoke('error-summary:consent-read')).toMatchObject({ eligible: false, decision: 'unknown' })
    await expect(ipc.invoke('error-summary:consent-write', 'denied', hash('u1'))).rejects.toThrow()
  })

  it('tells windows and the reporting host when the signed-in account changes', async () => {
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
    { serverMode: false, tier: 'beta', distribution: 'local' },
    { serverMode: false, tier: 'production', distribution: 'local' },
    { serverMode: true, tier: 'beta', distribution: 'published' },
    { serverMode: true, tier: 'production', distribution: 'published' },
    { serverMode: false, tier: 'acceptance-test', distribution: 'published' },
  ])('does not start a reporting host for $tier / $distribution / server=$serverMode', build => {
    vi.stubGlobal('__GUGU_ERROR_REPORTING_ENDPOINT__', 'https://errors.example.test/v1/beta-errors')
    start()
    const before = process.listeners('uncaughtExceptionMonitor')
    registerErrorSummaryReporting({ ...build, owner: () => owner })
    expect(process.listeners('uncaughtExceptionMonitor')).toEqual(before)
    expect(ipcMain.listenerCount('error-summary:report')).toBe(0)
    expect(existsSync(join(root, 'pending-error-summaries.json'))).toBe(false)
  })

  it.each(['', 'http://errors.example.test/v1/beta-errors', 'https://errors.example.test/other'])('does not start a published production reporter without a valid endpoint: %s', endpoint => {
    vi.stubGlobal('__GUGU_ERROR_REPORTING_ENDPOINT__', endpoint)
    start()
    const before = process.listeners('uncaughtExceptionMonitor')
    registerErrorSummaryReporting({ serverMode: false, tier: 'production', distribution: 'published', owner: () => owner })
    expect(process.listeners('uncaughtExceptionMonitor')).toEqual(before)
    expect(ipcMain.listenerCount('error-summary:report')).toBe(0)
    expect(existsSync(join(root, 'pending-error-summaries.json'))).toBe(false)
  })

  it.each(['beta', 'production'])('lets published %s use the same choice, then stop after it is turned off', async tier => {
    vi.stubGlobal('__GUGU_ERROR_REPORTING_ENDPOINT__', 'https://errors.example.test/v1/beta-errors')
    const fetch = vi.fn(async () => ({ ok: true, body: null }))
    vi.stubGlobal('fetch', fetch)
    const before = process.listeners('uncaughtExceptionMonitor')
    const rejections = process.listeners('unhandledRejection')
    try {
      start()
      registerErrorSummaryReporting({ serverMode: false, tier, distribution: 'published', owner: () => owner })
      const summary = { type: 'TypeError', locations: ['apps/desktop/src/App.tsx:12:3'], version: '0.3.2', system: 'darwin', time: new Date().toISOString() }
      ipcMain.emit('error-summary:report', { sender: {} }, { context: hash('u1'), summary: { ...summary, message: 'private raw error', account: 'person@example.test', path: '/Users/private/document.txt' } })
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
      const request = (fetch.mock.calls[0] as unknown as [string, RequestInit])[1]
      expect(JSON.parse(String(request.body))).toEqual({ schemaVersion: 1, summary: { ...summary, version: '0.3.2', system: process.platform, time: expect.any(String) } })
      expect(request).toMatchObject({ credentials: 'omit', redirect: 'error' })
      await ipc.invoke('error-summary:consent-write', 'denied', hash('u1'))
      ipcMain.emit('error-summary:report', { sender: {} }, { context: hash('u1'), summary })
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(fetch).toHaveBeenCalledTimes(1)
    } finally {
      for (const listener of process.listeners('uncaughtExceptionMonitor')) if (!before.includes(listener)) process.removeListener('uncaughtExceptionMonitor', listener)
      for (const listener of process.listeners('unhandledRejection')) if (!rejections.includes(listener)) process.removeListener('unhandledRejection', listener)
    }
  })
})
