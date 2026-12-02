import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function setup() {
  const programs = { active: 'programs' }
  const emdash = {
    emdashExtensionPrograms: vi.fn(() => programs),
    emdashAgentSessionContext: vi.fn(async (_id: string) => ({ workspaceRoot: '/work' })),
    runEmdashExtensionAction: vi.fn((_action: unknown, input: {
      sessionId: string; signal?: AbortSignal; workspaceRoot: () => Promise<string | null>; hasApp: (id: string) => boolean
    }) => input),
  }
  const loadEmdashBridge = vi.fn<() => typeof emdash | null>().mockReturnValue(emdash)
  const stableMcpPersistence = vi.fn(() => 'endpoint-persistence')
  const createExtensionGatewayHost = vi.fn((_programs: () => object, _persistence: string, _ports: {
    sessionContext: (agentId: string) => Promise<{ workspaceRoot: string }>
  }) => ({ name: 'gateway' }))
  const inScopeOf = vi.fn(() => true)
  const globals = {
    loadEmdashBridge, stableMcpPersistence, createExtensionGatewayHost,
    emdashBridge: emdash, inScopeOf, sessionpageSurfaceKey: (id: string) => `taskpage:${id}`,
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const start = source.indexOf('const {\n  currentHost: currentExtensionGatewayHost')
  const end = source.indexOf('let sessionpageArchival:', start)
  if (start < 0 || end < 0) throw new Error('Missing extension gateway startup wiring')
  const { outputText } = ts.transpileModule(`${source.slice(start, end)}\n;({
    getExtensionGatewayHost, extensionActionsFor, extensionCallerSessionContext, currentHost: currentExtensionGatewayHost,
  })`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } })
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/extension-gateway-runtime-host.ts', import.meta.url), 'utf8')
  const { outputText: helperJs } = ts.transpileModule(helper, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const createExtensionGatewayRuntimeHost = runInNewContext(`${helperJs}\nexports.createExtensionGatewayRuntimeHost`, {
    exports: {}, require: () => globals,
  })
  const host = runInNewContext(outputText, { ...globals, createExtensionGatewayRuntimeHost }) as {
    getExtensionGatewayHost: () => object; currentHost: () => object | null
    extensionActionsFor: (session: string) => (action: unknown, signal?: AbortSignal) => ReturnType<typeof emdash.runEmdashExtensionAction>
    extensionCallerSessionContext: (agent: string) => Promise<{ workspaceRoot: string }>
  }
  return { ...globals, host, emdash, programs }
}

describe('extension gateway runtime host', () => {
  it('creates the gateway on first use and reads programs and caller context when requested', async () => {
    const f = setup()
    expect(f.host.currentHost()).toBeNull()
    expect(f.createExtensionGatewayHost).not.toHaveBeenCalled()
    const gateway = f.host.getExtensionGatewayHost()
    expect(f.host.getExtensionGatewayHost()).toBe(gateway)
    expect(f.host.currentHost()).toBe(gateway)
    expect(f.stableMcpPersistence).toHaveBeenCalledExactlyOnceWith('extension-gateway')
    const [getPrograms, persistence, ports] = f.createExtensionGatewayHost.mock.calls[0]
    expect(persistence).toBe('endpoint-persistence')
    expect(getPrograms()).toBe(f.programs)
    await expect(ports.sessionContext('agent')).resolves.toEqual({ workspaceRoot: '/work' })
    expect(f.emdash.emdashAgentSessionContext).toHaveBeenCalledExactlyOnceWith('agent')
    f.loadEmdashBridge.mockReturnValue(null)
    expect(getPrograms).toThrow('session-page extensions are unavailable')
  })

  it('binds each extension action to its session workspace, signal and app scope', async () => {
    const f = setup()
    const signal = new AbortController().signal
    const actions = f.host.extensionActionsFor('session')
    const input = actions({ action: 'list' }, signal)
    expect(input).toMatchObject({ sessionId: 'session', signal })
    await expect(input.workspaceRoot()).resolves.toBe('/work')
    expect(input.hasApp('app')).toBe(true)
    expect(f.inScopeOf).toHaveBeenCalledExactlyOnceWith('taskpage:session', 'app')
    expect(actions({ action: 'list' })).not.toHaveProperty('signal')
  })
})
