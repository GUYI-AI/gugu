import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import * as path from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function setup(headless: boolean) {
  const manifests = ['refused', 'granted'].map(id => ({
    id, name: id, apiVersion: 1, contributes: { skills: 'skills', mcpServers: [{ id: 'mcp' }] },
  }))
  const service = {
    list: () => ({ extensions: manifests.map(manifest => ({ manifest, rootDir: '/installed/' + manifest.id })) }),
    settings: vi.fn((id: string) => {
      if (id === 'refused') throw new Error('invalid configuration')
      return { port: '42' }
    }),
    grantedHosts: () => ['example.test'],
    isEnabled: () => true,
    withheld: () => null,
    disclosure: () => 'progressive',
  }
  type ActionOptions = { headless: boolean; requestInstallConsent: (request: unknown) => Promise<unknown>; notifyInstalledChanged?: () => Promise<void> }
  const runAppAgentAction = vi.fn(async (_action: unknown, options: ActionOptions) =>
    options.requestInstallConsent('install request'))
  const askInstallInSession = vi.fn<(
    sessionId: string, request: unknown, requester: unknown, dependencies: unknown, signal: AbortSignal, approval?: unknown,
  ) => Promise<string>>(async () => 'session decision')
  const requestAppInstallConsent = vi.fn(async () => 'window decision')
  const toolResults = {
    saveHumanToolRecord: vi.fn(),
    prepareHumanToolResult: (record: object, result: unknown) => ({ ...record, result }),
    reportHumanToolDelivery: vi.fn(),
  }
  const globals = {
    ...path.posix, createHash,
    process: { env: {} }, app: { getPath: () => '/profile' },
    appSourcesRoot: '/sources', appDataRoot: (id: string) => '/data/' + id, appKey: vi.fn(),
    appsService: () => service,
    appProgramRegistry: { agentToolsRefusal: (id: string) => id === 'refused' },
    bundleContentDigest: (dir: string) => 'digest:' + dir,
    sessionSnapshotDir: (_root: string, id: string, _digest: string) => '/frozen/' + id,
    ensureSessionSnapshot: vi.fn((_installed: string, snapshot: string) => snapshot),
    log: { warn: vi.fn() },
    localAgentForSession: vi.fn(async () => ({ name: 'Agent Here', gugu_user_id: 'agent-1' })),
    agentIdsBySession: async () => new Map([['session-1', 'agent-1']]),
    runAppAgentAction, askInstallInSession, requestAppInstallConsent,
    checkAppSurface: vi.fn(),
  }
  const core = new URL('../../../../apps/desktop/electron/session/main/core/', import.meta.url)
  function load<T>(file: string, require: (path: string) => unknown): T {
    const source = readFileSync(new URL(file, core), 'utf8')
    const exports = {} as T
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    })
    runInNewContext(outputText, { process: globals.process, AbortController, queueMicrotask, exports, require })
    return exports
  }
  const toolWaitDependencies: Record<string, unknown> = {
    'node:async_hooks': { AsyncLocalStorage },
    'node:crypto': { randomUUID },
    './human-tool-results': toolResults,
    '@main/lib/logger': globals,
  }
  const toolWait = load<typeof import('../../../../apps/desktop/electron/session/main/core/asks/human-tool-wait')>(
    'asks/human-tool-wait.ts', (module) => toolWaitDependencies[module],
  )
  const services = load('session-extension-services.ts', (module) => module === './asks/human-tool-wait' ? toolWait : globals)
  const exports = load<typeof import('../../../../apps/desktop/electron/session/main/core/apps/host-app-management')>(
    'apps/host-app-management.ts', (path) => path === '../session-extension-services' ? services : globals,
  )
  return { ...globals, ...exports, ...toolWait, ...toolResults, ...exports.createHostAppManagement(headless) }
}

describe('embedded session host extension wiring', () => {
  it('keeps refused extensions visible without freezing them, while an admitted package uses its frozen copy', () => {
    const f = setup(false)
    const [refused, granted] = f.emdashAppAgentContributions()
    expect(f.ensureSessionSnapshot).toHaveBeenCalledExactlyOnceWith('/installed/granted', '/frozen/granted')
    expect(refused).toMatchObject({
      extensionId: 'refused', rootDir: '/installed/refused', settings: {}, settingsInvalid: true,
    })
    expect(granted).toMatchObject({
      extensionId: 'granted', rootDir: '/frozen/granted', skillsDir: '/frozen/granted/skills',
      networkHosts: ['example.test'], settings: { port: '42' },
    })
    expect(f.log.warn).toHaveBeenCalledOnce()
  })

  it('uses the session consent path with the real requester, without waiting for a window on a headless host', async () => {
    const f = setup(true)
    const signal = new AbortController().signal
    const action = { kind: 'install' }
    await expect(f.runEmdashExtensionAction(action, { sessionId: 'session-1', signal })).resolves.toBe('session decision')
    expect(f.askInstallInSession).toHaveBeenCalledExactlyOnceWith('session-1', 'install request', { name: 'Agent Here', agentUserId: 'agent-1' }, undefined, expect.any(AbortSignal), undefined)
    const [[, options]] = f.runAppAgentAction.mock.calls
    await expect(options.notifyInstalledChanged?.()).resolves.toBeUndefined()
    expect(f.requestAppInstallConsent).not.toHaveBeenCalled()
    await expect(f.runEmdashExtensionAction(action)).resolves.toBe('window decision')
    expect(f.askInstallInSession).toHaveBeenCalledOnce()
  })

  it('passes the private destination to the consent of its own session', async () => {
    const f = setup(true)
    const approval = { chatId: 'room', agentUserId: 'agent-1', post: vi.fn() }
    await f.runEmdashExtensionAction({ action: 'install', market: 'day-calendar' }, { sessionId: 'session-1', approval })
    expect(f.askInstallInSession).toHaveBeenCalledExactlyOnceWith('session-1', 'install request',
      { name: 'Agent Here', agentUserId: 'agent-1' }, undefined, expect.any(AbortSignal), approval)
    expect(approval.post).not.toHaveBeenCalled()
  })

  it('ends a pending App installation approval when the caller cancels', async () => {
    const f = setup(true)
    const caller = new AbortController()
    const waiting = Promise.withResolvers<AbortSignal>()
    const consent = Promise.withResolvers<string>()
    f.askInstallInSession.mockImplementationOnce(async (sessionId, _request, _requester, _timeout, signal) => {
      const unregister = f.registerHumanToolAsk(sessionId, 'approval-1')
      const cancel = () => consent.reject(signal.reason)
      signal.addEventListener('abort', cancel, { once: true })
      waiting.resolve(signal)
      try { return await consent.promise } finally {
        signal.removeEventListener('abort', cancel)
        unregister()
      }
    })
    const answer = f.runEmdashExtensionAction({ kind: 'install' }, { sessionId: 'session-1', signal: caller.signal })
    try {
      const approvalSignal = await waiting.promise
      caller.abort()
      expect(approvalSignal.aborted).toBe(true)
      await expect(answer).rejects.toMatchObject({ name: 'AbortError' })
    } finally {
      consent.resolve('session decision')
    }
  })

  it('answers pending for the registered App install if a new message interrupts its wait', async () => {
    const f = setup(true)
    const consent = Promise.withResolvers<string>()
    const waiting = Promise.withResolvers<void>()
    f.askInstallInSession.mockImplementationOnce(async () => {
      const unregister = f.registerHumanToolAsk('session-1', 'approval-1')
      waiting.resolve()
      try { return await consent.promise } finally { unregister() }
    })
    const answer = f.runEmdashExtensionAction({ kind: 'install' }, { sessionId: 'session-1' })
    try {
      await waiting.promise
      f.yieldHumanToolWaits('session-1')
      await expect(answer).resolves.toEqual(f.humanToolPending('approval-1'))
      expect(f.saveHumanToolRecord).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        sessionId: 'session-1', tool: 'app_install', requestId: 'approval-1',
      }))
    } finally {
      consent.resolve('session decision')
    }
    await vi.waitFor(() => expect(f.reportHumanToolDelivery).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      sessionId: 'session-1', requestId: 'approval-1', result: 'session decision',
    })))
  })
})
