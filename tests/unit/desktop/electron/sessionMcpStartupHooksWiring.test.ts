import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function setup() {
  const wait = vi.fn(async () => {})
  const hostedMcpToolsListedGate = vi.fn((_hosts: unknown[], _servers: unknown[], _session: string) => wait)
  const integrationMcp = { currentHost: vi.fn(() => 'integration') }
  const currentAppGatewayHost = vi.fn(() => 'extension')
  const globals = { hostedMcpToolsListedGate, primaryGuguMcpHost: 'primary', integrationMcp, currentExtensionGatewayHost: currentAppGatewayHost }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage-ready-stages.ts', import.meta.url), 'utf8')
  const start = source.indexOf('    const { openedProviderSession, sessionToolsListed } =')
  const end = source.indexOf('    emdash.setEmdashMcpInjector(', start)
  if (start < 0 || end < 0) throw new Error('Missing session MCP startup wiring')
  const { outputText } = ts.transpileModule(`${source.slice(start, end)}\n;({ openedProviderSession, sessionToolsListed })`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage/mcp-ready-gate.ts', import.meta.url), 'utf8')
  const factory = helper.indexOf('export function createSessionMcpStartupHooks(')
  if (factory < 0) throw new Error('Missing session MCP startup hook factory')
  const { outputText: helperJs } = ts.transpileModule(helper.slice(factory), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const createSessionMcpStartupHooks = runInNewContext(`${helperJs}\nexports.createSessionMcpStartupHooks`, {
    exports: {}, hostedMcpToolsListedGate,
  })
  const hooks = runInNewContext(outputText, { ...globals, createSessionMcpStartupHooks, state: globals }) as {
    openedProviderSession: (info: { forkFromProviderSessionId?: string; providerSessionId?: string | null }) => string | undefined
    sessionToolsListed: (servers: unknown[], sessionId: string) => () => Promise<void>
  }
  return { ...hooks, ...globals, wait }
}

describe('session MCP startup hooks', () => {
  it('uses the fork source first, then the resumed provider session', () => {
    const f = setup()
    expect(f.openedProviderSession({ forkFromProviderSessionId: 'fork', providerSessionId: 'resume' })).toBe('fork')
    expect(f.openedProviderSession({ providerSessionId: 'resume' })).toBe('resume')
    expect(f.openedProviderSession({ providerSessionId: null })).toBeUndefined()
  })

  it('reads the current hosted MCP sources in order while leaving the wait deferred', async () => {
    const f = setup()
    expect(f.integrationMcp.currentHost).not.toHaveBeenCalled()
    expect(f.currentExtensionGatewayHost).not.toHaveBeenCalled()
    const servers = [{ url: 'test://mcp' }]
    const wait = f.sessionToolsListed(servers, 'session')
    expect(f.hostedMcpToolsListedGate).toHaveBeenCalledExactlyOnceWith(['primary', 'integration', 'extension'], servers, 'session')
    expect(f.integrationMcp.currentHost.mock.invocationCallOrder[0])
      .toBeLessThan(f.currentExtensionGatewayHost.mock.invocationCallOrder[0])
    expect(f.wait).not.toHaveBeenCalled()
    await wait()
    expect(f.wait).toHaveBeenCalledTimes(1)
  })
})
