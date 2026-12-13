import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import type { createSessionTitleNamer } from '../../../../apps/desktop/electron/session-title-namer'
import type { installSessionTitleNaming } from '../../../../apps/desktop/electron/sessionpage/session-title-naming'

type Namer = ReturnType<typeof createSessionTitleNamer>

function installForTest() {
  const namer = {
    sessionCreated: vi.fn<Namer['sessionCreated']>(),
    agentProvisioned: vi.fn<Namer['agentProvisioned']>().mockResolvedValue('named'),
  }
  const createNamer = vi.fn<typeof createSessionTitleNamer>().mockReturnValue(namer)
  const authProvider = vi.fn(() => null)
  const awaitIdentity = vi.fn(async (_agentUserId: string) => {})
  const getSettings = vi.fn(async (_key: string) => ({ titleModel: 'chosen-model', titleInstructions: 'Keep it short' }))
  const titleState = vi.fn((_sessionId: string) => ({ fallback: true, firstUtterance: undefined }))
  const applyTitle = vi.fn(async (_sessionId: string, _title: string) => true)
  const onCreated = vi.fn<(channel: string, listener: Namer['sessionCreated']) => void>()
  const onProvisioned = vi.fn<(listener: (event: { sessionId: string; agentUserId: string }) => void) => void>()
  const error = vi.fn()
  const createLogger = vi.fn(() => ({ error }))

  const path = new URL('../../../../apps/desktop/electron/sessionpage/session-title-naming.ts', import.meta.url)
  const { outputText } = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const imports: Record<string, unknown> = {
    '../session-title-namer': { createSessionTitleNamer: createNamer },
    './emdash-agent-provisioning': { awaitSessionpageCloudIdentity: awaitIdentity, onSessionpageAgentProvisioned: onProvisioned },
    './host-api/session-state': {
      appSettingsService: { get: getSettings },
      sessionTitleIsFallback: titleState,
      applyGeneratedTitle: applyTitle,
      sessionEvents: { on: onCreated },
    },
    '../lib/logger': { createLogger },
  }
  const exports = {} as { installSessionTitleNaming: typeof installSessionTitleNaming }
  runInNewContext(outputText, {
    exports,
    require: (id: string) => imports[id],
  })
  exports.installSessionTitleNaming(authProvider)

  return { namer, createNamer, authProvider, awaitIdentity, getSettings, titleState, applyTitle, onCreated, onProvisioned, createLogger, error }
}

describe('desktop session title wiring', () => {
  it('registers the creation and provisioning listeners and reads title settings on demand', async () => {
    const setup = installForTest()
    expect(setup.createNamer).toHaveBeenCalledOnce()
    const [deps] = setup.createNamer.mock.calls[0]
    expect(deps.titleState).toBe(setup.titleState)
    expect(deps.applyTitle).toBe(setup.applyTitle)
    expect(deps.awaitAgentIdentity).toBe(setup.awaitIdentity)
    expect(setup.getSettings).not.toHaveBeenCalled()
    expect(setup.authProvider).not.toHaveBeenCalled()
    expect(deps.authProvider()).toBeNull()
    expect(setup.authProvider).toHaveBeenCalledOnce()
    await expect(deps.titleSettings()).resolves.toEqual({ model: 'chosen-model', instructions: 'Keep it short' })
    expect(setup.getSettings).toHaveBeenCalledWith('sessions')

    expect(setup.onCreated).toHaveBeenCalledOnce()
    expect(setup.onProvisioned).toHaveBeenCalledOnce()
    const [channel, created] = setup.onCreated.mock.calls[0]
    expect(channel).toBe('session:created')
    const session = { id: 's1', createdAt: '2026-12-01 00:00:00' }
    created(session)
    setup.onProvisioned.mock.calls[0][0]({ sessionId: 's1', agentUserId: 'agent-1' })
    expect(setup.namer.sessionCreated).toHaveBeenCalledWith(session)
    expect(setup.namer.agentProvisioned).toHaveBeenCalledWith('s1', 'agent-1')
  })

  it('logs a rejected naming attempt with the session id', async () => {
    const setup = installForTest()
    const failure = new Error('fixture naming failure')
    setup.namer.agentProvisioned.mockRejectedValueOnce(failure)
    setup.onProvisioned.mock.calls[0][0]({ sessionId: 's1', agentUserId: 'agent-1' })
    await Promise.resolve()
    expect(setup.createLogger).toHaveBeenCalledWith('session-title-namer')
    expect(setup.error).toHaveBeenCalledWith({ sessionId: 's1', err: failure }, 'session title: namer crashed')
  })
})
