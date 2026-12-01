import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function install() {
  const auth = { userId: 'owner', accessToken: 'session-token' }
  const getAuth = vi.fn<() => Promise<typeof auth | null>>().mockResolvedValue(auth)
  const desktopAuthProvider = () => ({ getAuth })
  const runEmdashExtensionAction = vi.fn()
  const runRemoteSessionAction = vi.fn()
  const answerAppMessage = vi.fn()
  const spawnAgentForExtension = vi.fn()
  const answerAppCall = vi.fn()
  const setAgentSessionHost = vi.fn()
  const setOtherMachines = vi.fn()
  const setSessionOpening = vi.fn()
  const emdash = {
    runEmdashExtensionAction, runRemoteSessionAction, answerAppMessage, spawnAgentForExtension, answerAppCall,
    setAgentSessionHost, setOtherMachines, setSessionOpening,
  }
  const answer = vi.fn()
  const remote = { answer, archiveOn: vi.fn(), sessionOfAgent: vi.fn() }
  const crossMachine = () => remote
  const localSessionPeers = vi.fn()
  const appInstallFrom = vi.fn(() => ({ action: 'incoming-install' }))
  const readSessionpageOpenTarget = vi.fn<() => Promise<{ sessionId: string } | null>>().mockResolvedValue(null)
  const ensureSessionpageSessionReady = vi.fn(async () => ({ status: 'failed', error: 'recovery error' }))
  const error = vi.fn()
  class CrossMachineError extends Error {
    constructor(readonly code: string, message: string) { super(message) }
  }
  const globals = {
    desktopAuthProvider, emdash, crossMachine, localSessionPeers, appInstallFrom, readSessionpageOpenTarget,
    ensureSessionpageSessionReady, createLogger: () => ({ error }), CrossMachineError, AbortController,
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const start = source.indexOf('    installCrossMachineSessionHost({')
  const end = source.indexOf('    subscribeToLocalSessionStatus(', start)
  if (start < 0 || end < 0) throw new Error('Missing cross-machine session host wiring')
  const { outputText } = ts.transpileModule(source.slice(start, end), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/cross-machine-host.ts', import.meta.url), 'utf8')
  const { outputText: helperJs } = ts.transpileModule(helper, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const installCrossMachineSessionHost = runInNewContext(`${helperJs}\nexports.installCrossMachineSessionHost`, {
    exports: {}, require: () => globals, AbortController,
  })
  runInNewContext(outputText, { ...globals, installCrossMachineSessionHost })
  return { ...globals, getAuth, auth, remote, error }
}

describe('cross-machine session host wiring', () => {
  const caller = { deviceId: 'remote-device' }

  it('reads fresh auth and sends app management, installation and session actions to their original handlers', async () => {
    const f = install()
    const host = f.emdash.setAgentSessionHost.mock.calls[0][0]
    f.getAuth.mockResolvedValueOnce(null)
    await expect(host('name', caller, {})).rejects.toMatchObject({ code: 'host_not_signed_in' })
    expect(f.remote.answer).not.toHaveBeenCalled()
    await host('name', caller, { action: 'session' })
    const ports = f.remote.answer.mock.calls[0][3]
    ports.peers('session')
    expect(f.localSessionPeers).toHaveBeenCalledExactlyOnceWith(f.emdash, f.auth, 'session')
    ports.run(caller, { action: 'app_manage' })
    const consent = { kind: 'install' }
    ports.run(caller, { action: 'app_manage', consent })
    const installAction = { action: 'app_install' }
    ports.run(caller, installAction)
    const action = { action: 'session:list' }
    ports.run(caller, action)
    expect(f.appInstallFrom).toHaveBeenCalledExactlyOnceWith('remote-device', installAction)
    expect(f.emdash.runEmdashExtensionAction.mock.calls).toEqual([
      [{ action: 'manage', consent: { kind: 'return' } }],
      [{ action: 'manage', consent }],
      [{ action: 'incoming-install' }],
    ])
    expect(f.emdash.runRemoteSessionAction).toHaveBeenCalledExactlyOnceWith(caller, action, expect.any(AbortSignal))
  })

  it('checks the local target first, keeps remote archive flags and logs failed open recovery', async () => {
    const f = install()
    const otherMachines = f.emdash.setOtherMachines.mock.calls[0][0]
    otherMachines.archive('remote-device', 'session', true)
    expect(f.remote.archiveOn).toHaveBeenCalledExactlyOnceWith('remote-device', 'session', true)
    const opening = f.emdash.setSessionOpening.mock.calls[0][0]
    f.readSessionpageOpenTarget.mockResolvedValueOnce({ sessionId: 'local-session' })
    await expect(opening.agentSession('agent', 'remote-device')).resolves.toEqual({ sessionId: 'local-session' })
    expect(f.remote.sessionOfAgent).not.toHaveBeenCalled()
    await opening.agentSession('agent', 'remote-device')
    expect(f.remote.sessionOfAgent).toHaveBeenCalledExactlyOnceWith('agent', 'remote-device')
    await opening.ensureReady('session')
    expect(f.ensureSessionpageSessionReady).toHaveBeenCalledExactlyOnceWith('session', 'sessionpage-open')
    expect(f.error).toHaveBeenCalledExactlyOnceWith({ sessionId: 'session', error: 'recovery error' }, 'sessionpage-open platform recovery failed')
  })
})
