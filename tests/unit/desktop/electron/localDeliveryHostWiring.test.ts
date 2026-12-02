import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function setup() {
  const targets = new Map()
  const ensureEmdashSession = vi.fn(async () => {})
  const emdash = {
    ensureEmdashSession,
    emdashSessionArchivalState: vi.fn(() => ({ session: 'archival' })),
    emdashSessionMessageRefused: vi.fn(() => true),
    sessionProcess: vi.fn(() => ({})),
    getRuntimeUpgradeRequirement: vi.fn(() => ({})),
  }
  const loadEmdashBridge = vi.fn<() => typeof emdash | null>().mockReturnValue(emdash)
  const kickInboxForAgent = vi.fn()
  const confirmedRevision = vi.fn(() => 4)
  const rehydration = Promise.resolve()
  const globals = {
    sessionpageDeliveryTargets: vi.fn(() => targets), loadEmdashBridge, kickInboxForAgent,
    sessionpageLocalDelivery: null, sessionpageArchival: { sync: { confirmedRevision } },
    sessionpageAgentRehydration: rehydration, isQuitting: false,
  }
  class SessionpageLocalDeliveryRouter {
    constructor(readonly targets: Map<unknown, unknown>, readonly options: {
      waitUntilReady: () => Promise<void>
      wakeSession: (sessionId: string) => Promise<void>
      archivalState: (sessionId: string) => unknown
      confirmedRevision: (agentId: string, state: unknown) => number
      messageRefused: (...args: unknown[]) => boolean
      processRunning: (sessionId: string) => boolean
      runtimeUpgradeRequired: (sessionId: string) => boolean
      onWakeComplete: (agentUserId: string) => void
    }) {}
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const start = source.indexOf('function getSessionpageLocalDelivery()')
  const end = source.indexOf('\n}', source.indexOf('function getSessionpageLocalDelivery()', start)) + 2
  if (start < 0 || end < 0) throw new Error('Missing local session delivery host wiring')
  const init = source.indexOf('const localDeliveryHost = createDesktopLocalDeliveryHost')
  const initEnd = source.indexOf('// 开机重注册那一份 promise', init)
  if (init < 0 || initEnd < 0) throw new Error('Missing local delivery host construction')
  const inbox = source.indexOf('const { kickInboxForAgent, settleSessionLifeSources, onSessionpageSessionLive } = createSessionInboxHost(')
  const inboxEnd = source.indexOf('\n})', inbox)
  if (inbox < 0 || inboxEnd < 0) throw new Error('Missing inbox construction')
  const { outputText } = ts.transpileModule(`${source.slice(inbox, inboxEnd + '\n})'.length)}\n${source.slice(init, initEnd)}\n${source.slice(start, end)}\ngetSessionpageLocalDelivery`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const scope = { ...globals, SessionpageLocalDeliveryRouter }
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage/desktop-local-delivery-host.ts', import.meta.url), 'utf8')
  const { outputText: helperJs } = ts.transpileModule(helper, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const createDesktopLocalDeliveryHost = runInNewContext(`${helperJs}\nexports.createDesktopLocalDeliveryHost`, {
    exports: {}, require: () => scope,
  })
  const createSessionInboxHost = vi.fn((_deps: { getSessionpageLocalDelivery: () => SessionpageLocalDeliveryRouter }) => ({ kickInboxForAgent }))
  const getSessionpageLocalDelivery = runInNewContext(outputText, Object.assign(scope, {
    createDesktopLocalDeliveryHost, createSessionInboxHost, createDeviceSessionpageBridge: vi.fn(),
  })) as () => SessionpageLocalDeliveryRouter
  const [inboxDeps] = createSessionInboxHost.mock.calls[0]
  return { scope, getSessionpageLocalDelivery, inboxDeps, emdash, targets, rehydration }
}

describe('local session delivery host wiring', () => {
  it('creates a single router with the registered targets and current readiness and archive data', () => {
    const f = setup()
    expect(f.scope.sessionpageDeliveryTargets).not.toHaveBeenCalled()
    const router = f.getSessionpageLocalDelivery()
    expect(f.getSessionpageLocalDelivery()).toBe(router)
    expect(f.inboxDeps.getSessionpageLocalDelivery()).toBe(router)
    expect(f.scope.sessionpageDeliveryTargets).toHaveBeenCalledTimes(1)
    expect(router.targets).toBe(f.targets)
    expect(router.options.waitUntilReady()).toBe(f.rehydration)
    const next = Promise.resolve()
    f.scope.sessionpageAgentRehydration = next
    expect(router.options.waitUntilReady()).toBe(next)
    expect(router.options.archivalState('session')).toEqual({ session: 'archival' })
    expect(router.options.confirmedRevision('agent', 'live')).toBe(4)
    expect(router.options.messageRefused('session', 'message', 33, 8)).toBe(true)
    expect(f.emdash.emdashSessionMessageRefused).toHaveBeenCalledExactlyOnceWith('session', 'message', 33, 8)
    expect(router.options.runtimeUpgradeRequired('session')).toBe(true)
    expect(router.options.processRunning('session')).toBe(true)
    f.scope.loadEmdashBridge.mockReturnValue(null)
    expect(router.options.archivalState('session')).toBeNull()
    expect(router.options.messageRefused('session', 'message', 33, 8)).toBe(false)
    expect(router.options.processRunning('session')).toBe(false)
  })

  it('rejects wakes during shutdown or without the bridge and signals the inbox when the router reports readiness', async () => {
    const f = setup()
    const { options } = f.getSessionpageLocalDelivery()
    await options.wakeSession('session')
    expect(f.emdash.ensureEmdashSession).toHaveBeenCalledExactlyOnceWith('session')
    f.scope.loadEmdashBridge.mockReturnValue(null)
    await expect(options.wakeSession('session')).rejects.toThrow('session-page session lifecycle is unavailable')
    f.scope.isQuitting = true
    await expect(options.wakeSession('session')).rejects.toThrow('session-page host is shutting down')
    expect(f.emdash.ensureEmdashSession).toHaveBeenCalledTimes(1)
    options.onWakeComplete('agent')
    expect(f.scope.kickInboxForAgent).toHaveBeenCalledExactlyOnceWith('agent', 'wake-complete')
  })
})
