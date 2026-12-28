import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { platformMembershipChangedEvent, platformRecoveryChangedEvent } from '../../../../apps/desktop/src/session/shared/core/agents/platform-model'

function setup() {
  const configurePlatformRelayPersistence = vi.fn()
  const configurePlatformCredentialRefusalSink = vi.fn()
  const configurePlatformMembershipListener = vi.fn()
  const ensureReady = vi.fn()
  const emdash = { setPlatformRecoveryReadyGate: vi.fn(), announceEmdashSession: vi.fn(), emitSessionHostEvent: vi.fn() }
  const hooks = { name: 'platform-hooks' }
  const resume = vi.fn()
  const sessionpageIdentityDeps = { name: 'identity' }
  const options = <T>(input: T) => input
  const createSessionpagePlatformHooks = vi.fn((_input: {
    authProvider: () => object | null
    provisionDeps: object
    sessionpagePlatformRecovery: () => unknown
  }) => hooks)
  const createReconcileSessionpagePlatformOnResume = vi.fn(() => resume)
  class SessionpagePlatformRecoveryCoordinator {
    constructor(readonly ports: {
      sessionpagePlatformRecoveryHooks: () => typeof hooks | null
    }) {}
    ensureReady = ensureReady
  }
  const globals = {
    configurePlatformRelayPersistence, configurePlatformCredentialRefusalSink, configurePlatformMembershipListener,
    createLogger: () => ({ info: vi.fn(), warn: vi.fn() }),
    app: { getPath: () => 'account-data' },
    keepCustomModelForwarder: vi.fn(),
    emdash,
    loadEmdashBridge: () => emdash,
    getSessionpageLocalDelivery: vi.fn(),
    platformMembershipChangedEvent,
    authProvider: null as object | null,
    sessionpageProvisionDeps: { name: 'terminal' },
    sessionpageIdentityDeps,
    sessionpagePlatformRecovery: null as SessionpagePlatformRecoveryCoordinator | null,
    sessionpagePlatformRecoveryHooks: null as typeof hooks | null,
    reconcileSessionpagePlatformOnResume: null,
    createSessionpagePlatformHooks,
    sessionpagePlatformHooksOptions: options,
    sessionpagePlatformRecoveryOptions: options,
    SessionpagePlatformRecoveryCoordinator,
    createReconcileSessionpagePlatformOnResume,
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage-ready-stages.ts', import.meta.url), 'utf8')
  const start = source.indexOf('    const { sessionpagePlatformHooks, reconcile } = installSessionpagePlatformRecovery')
  const end = source.indexOf('    const landChatPageFirstTurn =', start)
  if (start < 0 || end < 0) throw new Error('Missing platform recovery startup wiring')
  const { outputText } = ts.transpileModule(source.slice(start, end), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage-platform-boot.ts', import.meta.url), 'utf8')
  const { outputText: helperJs } = ts.transpileModule(helper, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const installSessionpagePlatformRecovery = runInNewContext(`${helperJs}\nexports.installSessionpagePlatformRecovery`, {
    exports: {}, require: () => globals,
  })
  runInNewContext(outputText, Object.assign(globals, { installSessionpagePlatformRecovery, state: globals }))
  return { globals, ensureReady, hooks, resume }
}

describe('session platform recovery startup', () => {
  it('configures persisted relay and installs the recovery gate with live auth and terminal provisioning', () => {
    const f = setup()
    const g = f.globals
    expect(g.configurePlatformRelayPersistence).toHaveBeenCalledExactlyOnceWith({
      dataDir: 'account-data', log: { info: expect.any(Function), warn: expect.any(Function) },
    })
    expect(g.keepCustomModelForwarder).toHaveBeenCalledExactlyOnceWith('account-data')
    expect(g.configurePlatformRelayPersistence.mock.invocationCallOrder[0])
      .toBeLessThan(g.createSessionpagePlatformHooks.mock.invocationCallOrder[0])
    expect(g.sessionpagePlatformRecoveryHooks).toBe(f.hooks)
    const [ports] = g.createSessionpagePlatformHooks.mock.calls[0]
    expect(ports.authProvider()).toBeNull()
    g.authProvider = { id: 'current' }
    expect(ports.authProvider()).toBe(g.authProvider)
    expect(ports.provisionDeps).toBe(g.sessionpageIdentityDeps)
    expect(ports.sessionpagePlatformRecovery()).toBe(g.sessionpagePlatformRecovery)
    expect(g.sessionpagePlatformRecovery?.ports.sessionpagePlatformRecoveryHooks()).toBe(f.hooks)
    expect(g.reconcileSessionpagePlatformOnResume).toBe(f.resume)
    const [gate] = g.emdash.setPlatformRecoveryReadyGate.mock.calls[0]
    gate('session', 'open')
    expect(f.ensureReady).toHaveBeenCalledExactlyOnceWith('session', 'open')
  })

  it('forwards refusals to the live session and membership changes to every session view over the host bus', async () => {
    const { globals: g } = setup()
    const [refusal] = g.configurePlatformCredentialRefusalSink.mock.calls[0]
    await refusal('session', { code: 'expired', said: 'Expired' })
    expect(g.emdash.announceEmdashSession).toHaveBeenCalledExactlyOnceWith({
      sessionId: 'session', credentialRefusal: { code: 'expired', said: 'Expired' },
    })
    const [membership] = g.configurePlatformMembershipListener.mock.calls[0]
    membership({ sessionId: 'session' })
    expect(g.emdash.emitSessionHostEvent).toHaveBeenCalledExactlyOnceWith(platformMembershipChangedEvent, { sessionId: 'session' })
  })
})

describe('platform recovery state', () => {
  it('goes to every session view over the host bus', () => {
    const source = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage-platform-recovery-host.ts', import.meta.url), 'utf8')
    const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } })
    const modules = new Proxy({ platformRecoveryChangedEvent, createLogger: () => ({ info: vi.fn(), warn: vi.fn() }) } as Record<string, unknown>, {
      get: (known, name: string) => known[name] ?? vi.fn(),
    })
    const recoveryOptions = runInNewContext(`${outputText}\nexports.sessionpagePlatformRecoveryOptions`, { exports: {}, require: () => modules, process })
    const emdash = { sessionBootTasks: {}, emitSessionHostEvent: vi.fn() }
    const ports = recoveryOptions({ emdash, sessionpagePlatformRecoveryHooks: () => null, loadEmdashBridge: () => emdash, getSessionpageLocalDelivery: vi.fn() })
    ports.onStateChange({ sessionId: 'session', providerId: 'codex', surface: 'tui' }, { status: 'expired', error: 'gone' })
    expect(emdash.emitSessionHostEvent).toHaveBeenCalledExactlyOnceWith(platformRecoveryChangedEvent, {
      sessionId: 'session', providerId: 'codex', surface: 'tui', status: 'expired', error: 'gone',
    })
  })
})
