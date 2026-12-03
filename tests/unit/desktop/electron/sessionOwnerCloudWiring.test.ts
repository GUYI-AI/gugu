import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function setup() {
  const auth = { userId: 'owner', accessToken: 'test-token' }
  const emdash = {
    connectionLocal: { setOwnerConnectionControl: vi.fn() },
    setProjectGroupHost: vi.fn(), setAssistantProjectCleanupOwner: vi.fn(),
    runPendingAssistantProjectCleanup: vi.fn(async () => {}),
    notifyProjectGroupBindingChanged: vi.fn(),
  }
  const getSessionpageAuth = vi.fn<() => Promise<typeof auth | null>>().mockResolvedValue(auth)
  const localDeviceId = vi.fn<() => Promise<string | null>>().mockResolvedValue('device')
  const connection = { watch: vi.fn(), dispose: vi.fn() }
  const createConnectionRuntime = vi.fn((_input: {
    getAuth: typeof getSessionpageAuth; instanceId: () => string | null; deviceId: () => Promise<string>;
    subscribeChanges: (ownerId: string, changed: () => void) => unknown
  }) => connection)
  const scope = {
    emdash, getSessionpageAuth, localDeviceId, createConnectionRuntime, deviceRuntimeHost: { instanceId: 'instance' },
    watchOwnerConnections: null,
    nativeInbox: { dispose: vi.fn() },
    resolveGuguHome: () => '/gugu-home',
    subscribeDesktopOwnerBroadcast: vi.fn(() => () => {}),
    supabase: {},
    createLogger: () => ({ warn: vi.fn(), error: vi.fn() }),
    app: { once: vi.fn() },
    createSessionpageProjectGroupHost: vi.fn(() => 'project-group-host'),
    retiredAssistantSessionBindings: vi.fn(async () => ['assistant-session']),
    listAgents: vi.fn(async () => ['roster']),
    onElectronCloudAnswer: vi.fn(),
    onProjectGroupMappingChanged: vi.fn(),
    setSessionpageAgentCardRevoker: vi.fn(),
    revokeAgentCards: vi.fn(),
    process: { env: {} },
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage-ready-stages.ts', import.meta.url), 'utf8')
  const start = source.indexOf('    const ownerConnections =')
  const end = source.indexOf('    emdash.setSessionAdmissionPreparation', start)
  const projectStart = source.indexOf('    // 项目的跨设备身份', end)
  const projectEnd = source.indexOf('    const { sessionpagePlatformHooks, reconcile }', projectStart)
  if ([start, end, projectStart, projectEnd].some(pos => pos < 0)) throw new Error('Missing session owner cloud wiring')
  const { outputText } = ts.transpileModule(source.slice(start, end) + source.slice(projectStart, projectEnd), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const ownerConnections = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage/desktop-owner-connections.ts', import.meta.url), 'utf8')
  const { outputText: ownerJs } = ts.transpileModule(ownerConnections, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const createDesktopOwnerConnectionRuntime = runInNewContext(`${ownerJs}\nexports.createDesktopOwnerConnectionRuntime`, {
    process: scope.process, exports: {}, require: () => scope,
  })
  const projects = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage/desktop-project-host.ts', import.meta.url), 'utf8')
  const { outputText: projectJs } = ts.transpileModule(projects, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const installDesktopProjectHost = runInNewContext(`${projectJs}\nexports.installDesktopProjectHost`, {
    process: scope.process, exports: {}, require: () => scope,
  })
  runInNewContext(outputText, Object.assign(scope, { createDesktopOwnerConnectionRuntime, installDesktopProjectHost, state: scope }))
  return { scope, connection, auth }
}

describe('session owner cloud wiring', () => {
  it('uses current owner and device facts and releases inbox before connections at quit', async () => {
    const { scope: f, connection } = setup()
    const [ports] = f.createConnectionRuntime.mock.calls[0]
    expect(ports.getAuth).toBe(f.getSessionpageAuth)
    expect(ports.instanceId()).toBe('instance')
    expect(await ports.deviceId()).toBe('device')
    f.localDeviceId.mockResolvedValueOnce(null)
    await expect(ports.deviceId()).rejects.toThrow('CONNECTION_DEVICE_UNAVAILABLE')
    const changed = vi.fn()
    ports.subscribeChanges('owner', changed)
    expect(f.subscribeDesktopOwnerBroadcast).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      event: 'connection_changed', topic: 'gugu:user:owner:events', onChanged: changed,
    }))
    expect(f.watchOwnerConnections).toBe(connection.watch)
    expect(f.emdash.connectionLocal.setOwnerConnectionControl).toHaveBeenCalledExactlyOnceWith(connection)
    const [event, stop] = f.app.once.mock.calls[0]
    expect(event).toBe('will-quit')
    stop()
    expect(f.nativeInbox.dispose.mock.invocationCallOrder[0]).toBeLessThan(connection.dispose.mock.invocationCallOrder[0])
  })

  it('defers assistant cleanup across an account change and wires project notifications', async () => {
    const { scope: f, auth } = setup()
    const [owner, device, bindings] = f.emdash.setAssistantProjectCleanupOwner.mock.calls[0]
    expect(await owner()).toBe('owner')
    expect(device).toBe(f.localDeviceId)
    expect(await bindings()).toEqual(['assistant-session'])
    f.getSessionpageAuth.mockResolvedValueOnce(auth).mockResolvedValueOnce({ ...auth, userId: 'other' })
    await expect(bindings()).rejects.toThrow('Assistant cleanup account changed')
    f.getSessionpageAuth.mockResolvedValueOnce(null)
    expect(await bindings()).toEqual([])
    expect(f.emdash.setProjectGroupHost).toHaveBeenCalledExactlyOnceWith('project-group-host')
    const [projectChanged] = f.onProjectGroupMappingChanged.mock.calls[0]
    projectChanged({ projectId: 'project' })
    expect(f.emdash.notifyProjectGroupBindingChanged).toHaveBeenCalledExactlyOnceWith('project')
    const [cloudAnswered] = f.onElectronCloudAnswer.mock.calls[0]
    cloudAnswered()
    expect(f.emdash.runPendingAssistantProjectCleanup).toHaveBeenCalledTimes(1)
    expect(f.setSessionpageAgentCardRevoker).toHaveBeenCalledExactlyOnceWith(f.revokeAgentCards)
  })
})
