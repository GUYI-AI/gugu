import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function setup(persisted: string[], boot: Promise<void> = Promise.resolve()) {
  const startPrimary = vi.fn(async () => {})
  const startIntegration = vi.fn(async () => {})
  const startApp = vi.fn(async () => {})
  const persistedMcpGrantCount = vi.fn((_directory: string, name: string) => Number(persisted.includes(name)))
  const createLogger = vi.fn(() => ({ warn: vi.fn(), info: vi.fn() }))
  const createStableMcpPersistence = vi.fn((input: {
    name: string; dataDir: string; ready: () => Promise<unknown>; quitting: () => boolean; wake: (id: string) => Promise<void>
  }) => input)
  const createDesktopGuguMcpHost = vi.fn(() => ({ start: startPrimary }))
  const integrationMcp = { ensureHost: vi.fn(() => ({ start: startIntegration })) }
  const getAppGatewayHost = vi.fn(() => ({ start: startApp }))
  const ensureEmdashSession = vi.fn(async () => {})
  const loadEmdashBridge = vi.fn<() => { ensureEmdashSession: typeof ensureEmdashSession } | null>()
    .mockReturnValue({ ensureEmdashSession })
  const globals = {
    createDesktopGuguMcpHost, persistedMcpGrantCount, createLogger, createStableMcpPersistence,
    integrationMcp, getExtensionGatewayHost: getAppGatewayHost, loadEmdashBridge, primaryGuguMcpHost: null,
    app: { getPath: () => '/user-data' }, isQuitting: false, sessionpageAgentRehydration: boot,
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const factoryStart = source.indexOf('const stableMcpPersistence = createSessionMcpPersistence')
  const factoryEnd = source.indexOf('const integrationMcp =', factoryStart)
  const hostStart = source.indexOf('  mcpHosts: {')
  const hostEnd = source.indexOf('\n  },', hostStart) + '\n  }'.length
  const ready = readFileSync(new URL('../../../../apps/desktop/electron/desktop-ready-stages.ts', import.meta.url), 'utf8')
  const start = ready.indexOf('    startPersistedMcpHosts({')
  const end = ready.indexOf('    installNativeSleepActivity(', start)
  if ([factoryStart, factoryEnd, hostStart, start, end].some(pos => pos < 0) || hostEnd < hostStart) {
    throw new Error('Missing persisted MCP startup wiring')
  }
  const wiring = source.slice(hostStart, hostEnd).replace('  mcpHosts: ', 'const mcpHosts = ')
  const { outputText } = ts.transpileModule(`${source.slice(factoryStart, factoryEnd)}\n${wiring}\n${ready.slice(start, end)}`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/mcp-startup-host.ts', import.meta.url), 'utf8')
  const { outputText: helperJs } = ts.transpileModule(helper, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const factory = runInNewContext(`${helperJs}\nexports`, { exports: {}, require: () => globals })
  runInNewContext(outputText, { ...globals, ...factory })
  return { ...globals, ensureEmdashSession, startPrimary, startIntegration, startExtension: startApp }
}

describe('persisted MCP startup wiring', () => {
  it('rebinds only the endpoints with saved grants, starting the primary first', () => {
    const f = setup(['gugu-mcp', 'extension-gateway'])
    expect(f.persistedMcpGrantCount.mock.calls).toEqual([
      ['/user-data', 'gugu-mcp'], ['/user-data', 'integration-mcp'], ['/user-data', 'extension-gateway'],
    ])
    expect(f.startPrimary).toHaveBeenCalledTimes(1)
    expect(f.startExtension).toHaveBeenCalledTimes(1)
    expect(f.startPrimary.mock.invocationCallOrder[0]).toBeLessThan(f.startExtension.mock.invocationCallOrder[0])
    expect(f.integrationMcp.ensureHost).not.toHaveBeenCalled()
  })

  it('supplies the pending readiness promise and uses the current session bridge when waking a grant', async () => {
    let complete!: () => void
    const boot = new Promise<void>(resolve => { complete = resolve })
    const f = setup(['gugu-mcp', 'integration-mcp'], boot)
    const persistence = f.createStableMcpPersistence.mock.calls[0][0]
    expect(persistence).toMatchObject({ name: 'gugu-mcp', dataDir: '/user-data' })
    let ready = false
    const waiter = persistence.ready().then(() => { ready = true })
    await Promise.resolve()
    expect(ready).toBe(false)
    complete()
    await waiter
    expect(ready).toBe(true)
    expect(f.startIntegration).toHaveBeenCalledTimes(1)
    await persistence.wake('session')
    expect(f.ensureEmdashSession).toHaveBeenCalledExactlyOnceWith('session')
    f.loadEmdashBridge.mockReturnValue(null)
    await expect(persistence.wake('missing')).rejects.toThrow('session-page session lifecycle is unavailable')
  })
})
