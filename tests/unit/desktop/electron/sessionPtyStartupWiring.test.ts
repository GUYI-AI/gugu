import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function install() {
  const hooks = { hook: vi.fn(), envelope: vi.fn(), teardown: vi.fn() }
  const emdash = {
    setEmdashPtySessionpageHook: hooks.hook,
    setEmdashPtyChatStartupEnvelope: hooks.envelope,
    setEmdashPtySessionpageTeardown: hooks.teardown,
    emitSessionpageAgentEvent: vi.fn(),
  }
  const authProvider = { label: 'current-auth' }
  const primaryGuguMcpHost = { label: 'current-mcp' }
  const bridge = { recordFailedSessionDirectMessage: vi.fn() }
  const sessionpagePlatformRecovery = { label: 'current-recovery' }
  const sessionpageIdentityDeps = { provision: 'identity-port' }
  const sessionpagePlatformHooks = { release: vi.fn() }
  const landChatPageFirstTurn = vi.fn()
  const createSessionpagePtyHook = vi.fn((options: unknown) => options)
  const createEmdashPtySessionpageHook = vi.fn(() => 'tty-hook')
  const createEmdashPtyChatStartupEnvelope = vi.fn(() => 'envelope')
  const createEmdashPtySessionpageTeardown = vi.fn(() => 'teardown')
  const relayTurnLifecycleEvent = vi.fn(() => ({ type: 'relayed-edge' }))
  const ptySessionCallerContext = vi.fn(() => 'terminal-session-context')
  const runLocalSessionAction = vi.fn(() => 'dispatched')
  const sessionSocialBridge = vi.fn(() => 'social-bridge')
  const autonomyDebugLogger = { warn: vi.fn() }
  const console = { error: vi.fn() }
  const process = { env: { GUGU_DEBUG_AUTONOMY: '1' } }
  const current = { authProvider, primaryGuguMcpHost, bridge, sessionpagePlatformRecovery }
  const globals = {
    emdash, sessionpageIdentityDeps, sessionpagePlatformHooks, landChatPageFirstTurn,
    createSessionpagePtyHook, createEmdashPtySessionpageHook, createEmdashPtyChatStartupEnvelope,
    createEmdashPtySessionpageTeardown, relayTurnLifecycleEvent, ptySessionCallerContext,
    runLocalSessionAction, sessionSocialBridge, autonomyDebugLogger, console, process,
    loadEmdashBridge: () => current.bridge, reportMissingProject: console.error,
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage-ready-stages.ts', import.meta.url), 'utf8')
  const start = source.indexOf('    const sessionTuiHostContext = createDesktopSessionTuiHostContext')
  const end = source.indexOf('    // TEST-ONLY, env-gated', start)
  if (start < 0 || end < 0) throw new Error('Missing terminal startup wiring')
  const { outputText } = ts.transpileModule(`${source.slice(start, end)}\n;({sessionpageProvisionDeps, sessionTuiHostContext})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const scope = {
    ...globals,
    get authProvider() { return current.authProvider },
    get primaryGuguMcpHost() { return current.primaryGuguMcpHost },
    get sessionpagePlatformRecovery() { return current.sessionpagePlatformRecovery },
  }
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage-pty-start.ts', import.meta.url), 'utf8')
  const { outputText: helperJs } = ts.transpileModule(helper, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const createDesktopSessionTuiHostContext = runInNewContext(
    `${helperJs}\nexports.createDesktopSessionTuiHostContext`,
    { ...scope, exports: {}, require: () => globals },
  )
  const wiring = runInNewContext(outputText, Object.assign(scope, { createDesktopSessionTuiHostContext, state: scope })) as {
    sessionpageProvisionDeps: { onTurnLifecycle: (info: { sessionId: string; providerId: string; projectId?: string }, edge: string) => void }
    sessionTuiHostContext: {
      runtime: (what: string) => unknown
      mcpHost: (what: string) => unknown
      socialBridge: (info: { sessionId: string }, host: object) => unknown
      platformRecovery: () => unknown
      recordFailedSessionDirectMessage: (...args: unknown[]) => void
    }
  }
  return { ...wiring, ...globals, current, hooks }
}

describe('session terminal startup wiring', () => {
  it('registers hook, first-turn envelope and teardown in order with shared provisioning deps', () => {
    const f = install()
    expect(f.createEmdashPtyChatStartupEnvelope).toHaveBeenCalledExactlyOnceWith({
      sessionpageProvisionDeps: f.sessionpageProvisionDeps,
      landChatPageFirstTurn: f.landChatPageFirstTurn,
    })
    expect(f.createSessionpagePtyHook).toHaveBeenCalledExactlyOnceWith({
      autonomyDebugLogger: f.autonomyDebugLogger,
      sessionpagePlatformHooks: f.sessionpagePlatformHooks,
      sessionTuiHostContext: f.sessionTuiHostContext,
    })
    expect(f.hooks.hook).toHaveBeenCalledExactlyOnceWith('tty-hook')
    expect(f.hooks.envelope).toHaveBeenCalledExactlyOnceWith('envelope')
    expect(f.hooks.teardown).toHaveBeenCalledExactlyOnceWith('teardown')
    expect(f.hooks.hook.mock.invocationCallOrder[0]).toBeLessThan(f.hooks.envelope.mock.invocationCallOrder[0])
    expect(f.hooks.envelope.mock.invocationCallOrder[0]).toBeLessThan(f.hooks.teardown.mock.invocationCallOrder[0])
  })

  it('uses the current host, recovery and auth and surfaces first-turn delivery failures', () => {
    const f = install()
    const context = f.sessionTuiHostContext
    f.current.authProvider = { label: 'rotated-auth' }
    f.current.primaryGuguMcpHost = { label: 'rotated-mcp' }
    f.current.sessionpagePlatformRecovery = { label: 'rotated-recovery' }
    expect(context.runtime('terminal')).toEqual({ authProvider: f.current.authProvider, env: f.process.env })
    expect(context.mcpHost('terminal')).toBe(f.current.primaryGuguMcpHost)
    expect(context.platformRecovery()).toBe(f.current.sessionpagePlatformRecovery)
    const reason = new Error('delivery failed')
    context.recordFailedSessionDirectMessage({ sessionId: 'session' }, 'message', reason)
    expect(f.current.bridge.recordFailedSessionDirectMessage).toHaveBeenCalledExactlyOnceWith({ sessionId: 'session' }, 'message', reason)
    expect(context.socialBridge({ sessionId: 'session' }, f.current.primaryGuguMcpHost)).toBe('social-bridge')
    expect(f.sessionSocialBridge).toHaveBeenCalledExactlyOnceWith(f.current.primaryGuguMcpHost, 'session', expect.any(Function), 'terminal')
  })

  it('relays a turn edge only when the session has a project id', () => {
    const f = install()
    const info = { sessionId: 'session', providerId: 'codex' }
    f.sessionpageProvisionDeps.onTurnLifecycle(info, 'start')
    expect(f.console.error).toHaveBeenCalledTimes(1)
    expect(f.emdash.emitSessionpageAgentEvent).not.toHaveBeenCalled()
    f.sessionpageProvisionDeps.onTurnLifecycle({ ...info, projectId: 'project' }, 'end')
    expect(f.relayTurnLifecycleEvent).toHaveBeenCalledExactlyOnceWith('end', { ...info, projectId: 'project' }, expect.any(Number))
    expect(f.emdash.emitSessionpageAgentEvent).toHaveBeenCalledExactlyOnceWith({ type: 'relayed-edge' })
  })
})

describe('terminal launch options', () => {
  const override = { command: 'sidecar-ui', args: ['--attach'], env: { MODE: 'override' } }
  const platform = { clientArgs: ['--relay'], env: { MODE: 'relay', RELAY: 'enabled' }, spawnEnv: { SESSION: 'local' } }
  const merged = { ...override, args: ['--attach', '--relay'], env: { MODE: 'override', RELAY: 'enabled' } }

  it.each([
    { name: 'a rejected provider after a fresh issue', reusedHeld: false, launchOverride: null, env: platform.env, expected: 'failed' },
    { name: 'a rejected provider during reattach', reusedHeld: true, launchOverride: null, env: platform.env, expected: 'failed' },
    { name: 'held with an override', reusedHeld: true, launchOverride: override, env: platform.env, expected: merged },
    { name: 'new with an override', reusedHeld: false, launchOverride: override, env: platform.env, expected: merged },
    { name: 'held with no override', reusedHeld: true, launchOverride: null, env: platform.env, expected: null },
    { name: 'new with no relay environment', reusedHeld: false, launchOverride: override, env: {}, expected: override },
    {
      name: 'new with a native launch',
      reusedHeld: false,
      launchOverride: null,
      env: platform.env,
      expected: { command: 'native-tui', args: ['--resume', '--relay'], env: { ...platform.env, SESSION: 'local' } },
    },
  ])('keeps the launch contract for $name', async ({ reusedHeld, launchOverride, env, expected }) => {
    const startSessionTuiHost = vi.fn(async () => {
      if (expected === 'failed') throw new Error('provider setup failed')
      return launchOverride
    })
    const release = vi.fn()
    const platformResult = { ...platform, env, accessSessionId: 'launch' }
    const globals = {
      startSessionTuiHost,
      createLogger: () => ({ info: vi.fn() }),
      findInjectionContract: () => ({}),
      hasCredentialSink: () => true,
    }
    const source = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage-pty-start.ts', import.meta.url), 'utf8')
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    })
    const run: () => Promise<unknown> = runInNewContext(
      `${outputText}\n() => exports.createSessionpagePtyHook(options)(info)`,
      {
        exports: {}, require: () => globals, process: { env: {} },
        options: { sessionpagePlatformHooks: { release, ptyPlatform: async () => ({ platform: platformResult, reusedHeld }) } },
        info: { sessionId: 'terminal', providerId: 'codex', baseCommand: 'native-tui', baseArgs: ['--resume'] },
      },
    )
    if (expected === 'failed') {
      await expect(run()).rejects.toThrow('provider setup failed')
      if (!reusedHeld) expect(release).toHaveBeenCalledExactlyOnceWith('terminal', 'launch')
      else expect(release).not.toHaveBeenCalled()
    } else await expect(run()).resolves.toEqual(expected)
    expect(startSessionTuiHost).toHaveBeenCalledOnce()
  })
})
