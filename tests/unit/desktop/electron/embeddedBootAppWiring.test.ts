import { createHash } from 'node:crypto'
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
    disclosure: () => 'progressive',
  }
  type ActionOptions = { headless: boolean; requestInstallConsent: (request: unknown) => Promise<unknown>; notifyInstalledChanged?: () => Promise<void> }
  const runAppAgentAction = vi.fn(async (_action: unknown, options: ActionOptions) =>
    options.requestInstallConsent('install request'))
  const askInstallInSession = vi.fn(async () => 'session decision')
  const requestAppInstallConsent = vi.fn(async () => 'window decision')
  const runHumanTool = vi.fn(async (_id: string, _tool: string, signal: AbortSignal | undefined, work: (signal?: AbortSignal) => Promise<unknown>, _pending: () => unknown) =>
    work(signal))
  const humanToolPending = vi.fn()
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
    checkAppSurface: vi.fn(), runHumanTool, humanToolPending,
    runHumanToolAction: (id: string, tool: string, signal: AbortSignal | undefined, work: (signal?: AbortSignal) => Promise<unknown>) =>
      runHumanTool(id, tool, signal, work, humanToolPending),
  }
  const core = new URL('../../../../apps/desktop/electron/session/main/core/', import.meta.url)
  function load<T>(file: string, require: (path: string) => unknown): T {
    const source = readFileSync(new URL(file, core), 'utf8')
    const exports = {} as T
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    })
    runInNewContext(outputText, { process: globals.process, exports, require })
    return exports
  }
  const services = load('session-extension-services.ts', () => globals)
  const exports = load<typeof import('../../../../apps/desktop/electron/session/main/core/apps/host-app-management')>(
    'apps/host-app-management.ts', (path) => path === '../session-extension-services' ? services : globals,
  )
  return { ...globals, ...exports, ...exports.createHostAppManagement(headless) }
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
    expect(f.runHumanTool).toHaveBeenCalledExactlyOnceWith('session-1', 'app_install', signal, expect.any(Function), f.humanToolPending)
    expect(f.askInstallInSession).toHaveBeenCalledExactlyOnceWith('session-1', 'install request', { name: 'Agent Here', agentUserId: 'agent-1' }, undefined, signal)
    const [[, options]] = f.runAppAgentAction.mock.calls
    await expect(options.notifyInstalledChanged?.()).resolves.toBeUndefined()
    expect(f.requestAppInstallConsent).not.toHaveBeenCalled()
    await expect(f.runEmdashExtensionAction(action)).resolves.toBe('window decision')
    expect(f.runHumanTool).toHaveBeenCalledOnce()
  })
})
