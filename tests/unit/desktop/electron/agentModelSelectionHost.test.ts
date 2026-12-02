import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

const selection = { model: 'picked' }

function loadModelWiring() {
  const localAgent = { gugu_user_id: 'agent' }
  const auth = { getAuth: vi.fn() }
  const sessionIdForAgent = vi.fn<(_agent: string) => string | null>().mockReturnValue(null)
  const applyEmdashSessionModelSelection = vi.fn(async () => ({ applied: 'reload', nativeSession: 'preserved' }))
  const globals = {
    findLocalAgentByUserId: vi.fn<(_agent: string) => Promise<typeof localAgent | null>>().mockResolvedValue(localAgent),
    catalogEngineIdForAgent: vi.fn<() => string | null>().mockReturnValue('catalog-engine'),
    engineIdForAgentType: vi.fn(),
    assertAgentModelSelectionOpen: vi.fn(async () => {}),
    setLocalAgentModelSelection: vi.fn(async () => {}),
    hostCopy: () => ({
      hostErrors: { agentNotOnDevice: 'Unknown Agent', modelSessionUnknown: 'Session unknown', modelRuntimeUnavailable: 'Runtime unavailable' },
    }),
    hostText: (message: string, fields: { detail: string }) => `${message}: ${fields.detail}`,
    getSessionpageLocalDelivery: () => ({ sessionIdForAgent }),
    loadEmdashBridge: vi.fn(() => ({ applyEmdashSessionModelSelection })),
    heldPlatformModelForSession: vi.fn(() => true),
    authProvider: auth,
    process: { env: {} },
  }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage/agent-model-selection-host.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const apply = runInNewContext(`${outputText}\nexports.createAgentModelSelectionHost(options)`, {
    require: () => globals,
    exports: {},
    Error,
    process: globals.process,
    options: {
      currentAuthProvider: () => auth,
      getSessionpageLocalDelivery: globals.getSessionpageLocalDelivery,
      loadEmdashBridge: globals.loadEmdashBridge,
    },
  }) as (
    input: { agentUserId: string; engineId: string | null; selection: typeof selection },
  ) => Promise<unknown>
  return { apply, sessionIdForAgent, applyEmdashSessionModelSelection, ...globals }
}

const input = { agentUserId: 'agent', engineId: 'fallback', selection }

describe('device agent model selection wiring', () => {
  it('validates the catalog engine before persisting a new default', async () => {
    const f = loadModelWiring()
    await expect(f.apply(input)).resolves.toEqual({ applied: 'next-session' })
    expect(f.assertAgentModelSelectionOpen).toHaveBeenCalledExactlyOnceWith({
      authProvider: f.authProvider, engineId: 'catalog-engine', selection,
    })
    expect(f.assertAgentModelSelectionOpen).toHaveBeenCalledBefore(f.setLocalAgentModelSelection)
    expect(f.setLocalAgentModelSelection).toHaveBeenCalledExactlyOnceWith('agent', selection, {})
    expect(f.loadEmdashBridge).not.toHaveBeenCalled()
  })

  it('makes no write if the Agent is absent or access is refused', async () => {
    const f = loadModelWiring()
    f.findLocalAgentByUserId.mockResolvedValueOnce(null)
    await expect(f.apply(input)).rejects.toThrow('Unknown Agent')
    expect(f.assertAgentModelSelectionOpen).not.toHaveBeenCalled()
    f.catalogEngineIdForAgent.mockReturnValueOnce(null)
    f.assertAgentModelSelectionOpen.mockRejectedValueOnce(new Error('Access refused'))
    await expect(f.apply(input)).rejects.toThrow('Access refused')
    expect(f.assertAgentModelSelectionOpen).toHaveBeenCalledWith(expect.objectContaining({ engineId: 'fallback' }))
    expect(f.setLocalAgentModelSelection).not.toHaveBeenCalled()
  })

  it('keeps the saved default and reports an ambiguous active session', async () => {
    const f = loadModelWiring()
    f.sessionIdForAgent.mockImplementationOnce(() => { throw new Error('Two live claims') })
    await expect(f.apply(input)).rejects.toThrow('Session unknown: Two live claims')
    expect(f.setLocalAgentModelSelection).toHaveBeenCalledOnce()
    expect(f.loadEmdashBridge).not.toHaveBeenCalled()
  })

  it('forwards the live platform route and outcome after saving the default', async () => {
    const f = loadModelWiring()
    f.sessionIdForAgent.mockReturnValueOnce('session')
    await expect(f.apply(input)).resolves.toEqual({ applied: 'reload', nativeSession: 'preserved' })
    expect(f.setLocalAgentModelSelection).toHaveBeenCalledBefore(f.applyEmdashSessionModelSelection)
    expect(f.applyEmdashSessionModelSelection).toHaveBeenCalledExactlyOnceWith({ sessionId: 'session', selection, runningOn: 'platform' })
  })
})
