import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

type Stopper = (input: { sessionId: string }, mode: string) => Promise<void>

function setup({ browserFeatures = true, server = false } = {}) {
  const order: string[] = []
  const mark = (name: string) => () => { order.push(name) }
  const hostIpc = { ipcMain: {}, onConnectionClosed: vi.fn() }
  const firstRun = { noteProfile: vi.fn(mark('first-run-profile')) }
  const withDatabaseActivity = vi.fn(() => hostIpc)
  const originalIpc = { ipcMain: {} }
  const setHostIpc = vi.fn(mark('host-ipc'))
  const captureAgentHomeUpgradeProfile = vi.fn(() => { order.push('capture-profile'); return 'old-profile' })
  const firstRunAtBoot = vi.fn(() => firstRun)
  const installSessionClearDataShim = vi.fn(mark('clear-data-shim'))
  const registerWebviewAttachPolicy = vi.fn(mark('webview-admission'))
  const setupPreviewProtocol = vi.fn(mark('preview-protocol'))
  const registerExtensionBridge = vi.fn(mark('extension-bridge'))
  const installExtensionBridgeRelay = vi.fn(mark('extension-relay'))
  const releaseSubscriptionsOf = vi.fn()
  const releasePlacementsOf = vi.fn()
  const setSessionAcpSessionStopper = vi.fn<(stopper: Stopper) => void>()
  const interrupt = vi.fn(async () => {})
  const readRuntime = vi.fn(async () => [{ runtime: 'acp' }])
  const warn = vi.fn()
  const globals = {
    options: { hostIpc: originalIpc, browserFeatures },
    HEADLESS_SERVER: server, withDatabaseActivity, setHostIpc, releaseSubscriptionsOf, releasePlacementsOf,
    app: { getPath: () => '/test/data' },
    setWorkspaceRestorer: vi.fn(), markAgentAuthExpired: vi.fn(), clearAgentAuthExpired: vi.fn(),
    agentHookService: { setAuthExpiryWriter: vi.fn() }, setAcpRuntimePorts: vi.fn(), revertPointStartedAt: vi.fn(),
    setSubscriptionMigrationPreparation: vi.fn(), prepareSubscriptionMigration: vi.fn(),
    setAgentScheduleDelivery: vi.fn(), messageSessionDeliveryFrom: vi.fn(),
    setProgramSurfaceBridge: vi.fn(), answerCall: vi.fn(), stopPageWatches: vi.fn(),
    captureAgentHomeUpgradeProfile, firstRunAtBoot, installSessionClearDataShim, registerWebviewAttachPolicy,
    setupPreviewProtocol, registerExtensionBridge, setSessionAcpSessionStopper, installExtensionBridgeRelay,
    db: { select: () => ({ from: () => ({ where: () => ({ limit: readRuntime }) }) }) },
    sessions: { id: 'id', runtime: 'runtime' }, eq: vi.fn(),
    sessionLife: () => ({ interrupt }),
    guguNodeTarget: vi.fn(), installGuguNode: vi.fn(mark('bundled-node')),
    log: { info: vi.fn(), warn }, process: { env: {}, execPath: '/app/binary' },
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/session/main/embedded-boot.ts', import.meta.url), 'utf8')
  const start = source.indexOf('  options = { ...options, hostIpc: withDatabaseActivity(')
  const end = source.indexOf('  await initializeSessionHostDatabase()', start)
  if (start < 0 || end < 0) throw new Error('Missing embedded host preparation')
  const { outputText } = ts.transpileModule(`(() => {
    ${source.slice(start, end)}
    return { ipcMain, firstRun, migrateAgentHomes, priorProfile }
  })\n`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } })
  const run = runInNewContext(outputText, globals) as () => {
    ipcMain: object; firstRun: object; migrateAgentHomes: boolean; priorProfile: string | false
  }
  return { ...globals, run, originalIpc, hostIpc, order, firstRun, interrupt, readRuntime, warn }
}

describe('embedded session host preparation', () => {
  it('attaches host connection cleanup, records a new desktop profile and sets browser policy before the relay', () => {
    const f = setup()
    expect(f.run()).toEqual({ ipcMain: f.hostIpc.ipcMain, firstRun: f.firstRun, migrateAgentHomes: true, priorProfile: 'old-profile' })
    expect(f.withDatabaseActivity).toHaveBeenCalledExactlyOnceWith(f.originalIpc)
    expect(f.setHostIpc).toHaveBeenCalledExactlyOnceWith(f.hostIpc)
    expect(f.hostIpc.onConnectionClosed.mock.calls).toEqual([[f.releaseSubscriptionsOf], [f.releasePlacementsOf]])
    expect(f.order).toEqual([
      'host-ipc', 'capture-profile', 'first-run-profile', 'clear-data-shim', 'webview-admission',
      'preview-protocol', 'extension-bridge', 'extension-relay', 'bundled-node',
    ])
  })

  it('records server home upgrades without installing browser features or making bundled Node failure fatal', () => {
    const f = setup({ browserFeatures: false, server: true })
    f.installGuguNode.mockImplementationOnce(() => { throw new Error('node unavailable') })
    expect(f.run().migrateAgentHomes).toBe(true)
    expect(f.firstRunAtBoot).toHaveBeenCalledExactlyOnceWith(false)
    expect(f.warn).toHaveBeenCalledOnce()
    expect(f.order).toEqual(['host-ipc', 'capture-profile', 'first-run-profile'])
    const web = setup({ browserFeatures: false })
    expect(web.run().priorProfile).toBe(false)
    expect(web.captureAgentHomeUpgradeProfile).not.toHaveBeenCalled()
  })

  it('only sends the normal stop event for an ACP session that has not already been archived', async () => {
    const f = setup()
    f.run()
    const [[stop]] = f.setSessionAcpSessionStopper.mock.calls
    await stop({ sessionId: 'session' }, 'archive')
    f.readRuntime.mockResolvedValueOnce([{ runtime: 'pty' }])
    await stop({ sessionId: 'session' }, 'stop')
    expect(f.interrupt).not.toHaveBeenCalled()
    await stop({ sessionId: 'session' }, 'stop')
    expect(f.interrupt).toHaveBeenCalledExactlyOnceWith('session', { k: 'interrupt', reason: 'user-stop' })
  })
})
