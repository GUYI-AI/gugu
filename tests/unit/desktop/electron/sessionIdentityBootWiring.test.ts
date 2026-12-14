import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function setup(ownerReady: Promise<void> = Promise.resolve()) {
  const identityHost = {
    provisionDeps: { name: 'provision' },
    defaultSessionName: vi.fn(),
    renameBound: vi.fn(async () => {}),
    publishPendingNames: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    adoptCloudNames: vi.fn(async () => {}),
    ensureAgentAddress: vi.fn(async () => ({ chatId: 'chat' })),
    nativePublication: vi.fn(),
  }
  const nativeInbox = { dispose: vi.fn(), kick: vi.fn() }
  const emdash = {
    setSessionIdentityHost: vi.fn(),
    setSessionNamer: vi.fn(),
    setSessionNameOwner: vi.fn(() => ownerReady),
    hasPendingSessionNames: vi.fn(() => true),
    adoptLegacySessionNames: vi.fn(async () => {}),
    startNativeConversationInboxHost: vi.fn(() => nativeInbox),
  }
  const globals = {
    emdash,
    createSessionpageIdentityHost: vi.fn(() => identityHost),
    deviceRuntimeHost: null,
    getSessionpageAuth: vi.fn(),
    localDeviceId: vi.fn(),
    tellRenamedAgentsSession: vi.fn(),
    sendUiEvent: vi.fn(),
    MAIN_UI_EVENTS: { ownedAgentRenamed: 'owned-rename' },
    accountId: vi.fn(() => 'owner'),
    onElectronCloudAnswer: vi.fn(),
    createCloudSessionNameAdopter: ({ adopt }: { adopt: () => Promise<void> }) => adopt,
    createLogger: () => ({ warn: vi.fn(), error: vi.fn() }),
    onSessionpageAgentProvisioned: vi.fn<(listener: () => void) => () => void>(() => () => {}),
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage-ready-stages.ts', import.meta.url), 'utf8')
  const start = source.indexOf('    const sessionpageIdentityHost = installDesktopSessionIdentity')
  const end = source.indexOf('    return { bootOwnerWithin, sessionpageIdentityHost', start)
  const ownerStart = source.indexOf('    return emdash.setSessionNameOwner(', end)
  const ownerEnd = source.indexOf('\n  }', ownerStart)
  const publicationStart = source.indexOf('    const { adoptSessionNames, nativeInbox } =', ownerEnd)
  const publicationEnd = source.indexOf('    const ownerConnections =', publicationStart)
  if ([start, end, ownerStart, ownerEnd, publicationStart, publicationEnd].some(offset => offset < 0)) {
    throw new Error('Missing session identity startup wiring')
  }
  const publishOwner = source.slice(ownerStart, ownerEnd).replace('return emdash.', 'await emdash.')
  const { outputText } = ts.transpileModule(`(async () => {
    ${source.slice(start, end)}
    ${publishOwner}
    ${source.slice(publicationStart, publicationEnd)}
    return { sessionpageIdentityDeps, adoptSessionNames, nativeInbox }
  })()`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } })
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage/desktop-identity-boot.ts', import.meta.url), 'utf8')
  const { outputText: helperJs } = ts.transpileModule(helper, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const factory = runInNewContext(`${helperJs}\nexports`, { exports: {}, require: () => globals })
  const installed = runInNewContext(outputText, {
    ...globals, ...factory, state: globals,
    notifyAgentRenamed: (value: unknown) => globals.sendUiEvent(globals.MAIN_UI_EVENTS.ownedAgentRenamed, value),
  }) as Promise<{
    sessionpageIdentityDeps: object; adoptSessionNames: () => Promise<void>; nativeInbox: object
  }>
  return { ...globals, installed, identityHost, nativeInbox }
}

describe('session identity startup wiring', () => {
  it('registers identity and naming before owner readiness, then starts the native inbox', async () => {
    let releaseOwner!: () => void
    const f = setup(new Promise<void>(resolve => { releaseOwner = resolve }))
    expect(f.emdash.setSessionIdentityHost).toHaveBeenCalledExactlyOnceWith(f.identityHost)
    expect(f.emdash.setSessionNameOwner).toHaveBeenCalledExactlyOnceWith('owner')
    expect(f.emdash.setSessionNamer).toHaveBeenCalledTimes(1)
    expect(f.identityHost.publishPendingNames).not.toHaveBeenCalled()
    expect(f.emdash.startNativeConversationInboxHost).not.toHaveBeenCalled()
    releaseOwner()
    const boot = await f.installed
    expect(boot.sessionpageIdentityDeps).toBe(f.identityHost.provisionDeps)
    expect(boot.nativeInbox).toBe(f.nativeInbox)
    // A session's identity landing asks the inbox for another pass (a new session's first turn was committed before it).
    const [landed] = f.onSessionpageAgentProvisioned.mock.calls[0]!
    landed()
    expect(f.nativeInbox.kick).toHaveBeenCalledTimes(1)
    await boot.adoptSessionNames()
    expect(f.identityHost.adoptCloudNames.mock.invocationCallOrder[0]).toBeLessThan(f.emdash.adoptLegacySessionNames.mock.invocationCallOrder[0])
  })

  it('deduplicates pending publication and tells the agent only about a manual rename', async () => {
    const f = setup()
    await f.installed
    await new Promise<void>(resolve => setImmediate(resolve))
    let finishPublish!: () => void
    f.identityHost.publishPendingNames.mockReset()
    f.identityHost.publishPendingNames.mockImplementation(() => new Promise<void>(resolve => { finishPublish = resolve }))
    const [cloudAnswered] = f.onElectronCloudAnswer.mock.calls[0]
    cloudAnswered()
    cloudAnswered()
    expect(f.identityHost.publishPendingNames).toHaveBeenCalledTimes(1)
    finishPublish()

    const [namer] = f.emdash.setSessionNamer.mock.calls[0]
    await namer.renameBound('session', 'agent', 'Initial name', 'automatic')
    await namer.renameBound('session', 'agent', 'Manual name', 'manual')
    expect(f.tellRenamedAgentsSession).toHaveBeenCalledExactlyOnceWith({ sessionId: 'session', agentUserId: 'agent', displayName: 'Manual name' })
    expect(f.sendUiEvent.mock.calls).toEqual([
      ['owned-rename', { agentUserId: 'agent', displayName: 'Initial name' }],
      ['owned-rename', { agentUserId: 'agent', displayName: 'Manual name' }],
    ])
  })
})
