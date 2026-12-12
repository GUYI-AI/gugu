import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function installForTest() {
  const onProviderChanged = vi.fn<(listener: () => void) => void>()
  const onConnectionChanged = vi.fn<(listener: () => void) => void>()
  const notifyToolsListChanged = vi.fn(async () => {})
  const host = { notifyToolsListChanged }
  const createIntegrationMcpHost = vi.fn(() => host)
  const persistence = {}
  const stableMcpPersistence = vi.fn(() => persistence)
  const entries = [{ integrationId: 'fixture' }]
  const connectedSessionIntegrations = vi.fn(async () => entries)
  const originalServer = { name: 'bridge' }
  const buildIntegrationBridge = vi.fn(async (_host: typeof host, _grant: string, _owner: string, _subject: string, _read: () => Promise<typeof entries>) => [originalServer])
  const auth = { userId: 'owner-1' }
  const requireRuntimeAuth = vi.fn(async () => auth)
  const logger = { info: vi.fn(), warn: vi.fn() }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage/session-integration-mcp-host.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const state: { authProvider: object | null } = { authProvider: {} }
  const imports: Record<string, unknown> = {
    '@gugu/core': { requireRuntimeAuth },
    '../integration-mcp-bridge': { createIntegrationMcpHost, buildIntegrationBridge },
    './host-api/session-state': {
      providerAccountRegistry: { onChanged: onProviderChanged },
      platformCredentials: { onConnectionChanged },
      connectedSessionIntegrations,
    },
  }
  const exports = {} as { installSessionIntegrationMcp: (deps: {
    getAuthProvider: () => object | null
    persistence: typeof stableMcpPersistence
    logger: typeof logger
  }) => { serversFor: (grant: string, subject: string) => Promise<typeof originalServer[]> } }
  runInNewContext(outputText, { exports, require: (id: string) => imports[id] })
  const { serversFor } = exports.installSessionIntegrationMcp({
    getAuthProvider: () => state.authProvider,
    persistence: stableMcpPersistence,
    logger,
  })
  return { serversFor, state, auth, host, persistence, entries, originalServer, connectedSessionIntegrations, createIntegrationMcpHost,
    onProviderChanged, onConnectionChanged, notifyToolsListChanged, buildIntegrationBridge, logger }
}

describe('session integration MCP wiring', () => {
  it('stays idle without auth, and notifies both change sources only after the bridge is created', async () => {
    const f = installForTest()
    const provider = f.state.authProvider
    f.state.authProvider = null
    f.onProviderChanged.mock.calls[0][0]()
    f.onConnectionChanged.mock.calls[0][0]()
    expect(f.notifyToolsListChanged).not.toHaveBeenCalled()
    await expect(f.serversFor('grant', 'subject')).resolves.toEqual([])
    expect(f.connectedSessionIntegrations).not.toHaveBeenCalled()
    f.state.authProvider = provider
    await expect(f.serversFor('grant', 'subject')).resolves.toEqual([f.originalServer])
    expect(f.createIntegrationMcpHost).toHaveBeenCalledWith(f.persistence)
    f.onProviderChanged.mock.calls[0][0]()
    f.onConnectionChanged.mock.calls[0][0]()
    expect(f.notifyToolsListChanged).toHaveBeenCalledTimes(2)
  })

  it('re-reads integrations for the original owner and skips setup failures', async () => {
    const f = installForTest()
    await f.serversFor('grant', 'subject')
    expect(f.buildIntegrationBridge).toHaveBeenCalledWith(f.host, 'grant', 'owner-1', 'subject', expect.any(Function))
    const read = f.buildIntegrationBridge.mock.calls[0][4]
    await expect(read()).resolves.toEqual(f.entries)
    f.auth.userId = 'owner-2'
    await expect(read()).rejects.toThrow('This session belongs to a different signed-in account.')
    f.connectedSessionIntegrations.mockRejectedValueOnce(new Error('integrations unavailable'))
    await expect(f.serversFor('grant', 'subject')).resolves.toEqual([])
    expect(f.logger.warn).toHaveBeenCalledWith({ error: 'integrations unavailable' }, 'integration MCP bridge skipped for this session')
  })
})
