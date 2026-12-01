import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { customModelRefFromOption, customModelRuntimeOption, runtimeModelId } from '@gugu/session-core/models/custom-model'
import { runtimeOptionForPlatformModelId } from '@gugu/session-core/acp/platform-model-address'
import type { applyEmdashSessionModelSelection, ReloadNativeSession } from '../../../../apps/desktop/electron/session/main/embedded-boot'

function loadSelectionForTest() {
  const setModelOption = vi.fn(async () => ({ success: true, data: { status: 'applied' } }))
  const readSessionOptions = vi.fn(async () => ({ model: { available: [{ id: 'gugu-platform/model-a' }] } }))
  const select = vi.fn(() => ({ from: () => ({ where: async () => [{ config: {} }] }) }))
  const recordLiveModelSwitch = vi.fn(async () => {})
  const reloadEmdashSession = vi.fn<(_input: unknown) => Promise<{ warning?: string; nativeSession: ReloadNativeSession }>>(async () => ({ nativeSession: 'preserved' }))
  const source = readFileSync(new URL('../../../../apps/desktop/electron/session/main/embedded-boot.ts', import.meta.url), 'utf8')
  const start = source.indexOf('async function liveWireValue(')
  const end = source.indexOf('export interface SessionpageAgentSessionStartInput', start)
  expect(start).toBeGreaterThanOrEqual(0)
  expect(end).toBeGreaterThan(start)
  const { outputText } = ts.transpileModule(source.slice(start, end), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const exports = {} as { applyEmdashSessionModelSelection: typeof applyEmdashSessionModelSelection }
  runInNewContext(outputText, {
    exports, setModelOption, readSessionOptions, db: { select }, sessions: { config: 'config', id: 'id' }, eq: vi.fn(),
    peekAcpRuntimeClient: async () => ({ setModelOption }), recordLiveModelSwitch, reloadEmdashSession,
    customModelRefFromOption, customModelRuntimeOption, runtimeModelId, runtimeOptionForPlatformModelId,
  })
  return { selectModel: exports.applyEmdashSessionModelSelection, setModelOption, readSessionOptions, select, recordLiveModelSwitch, reloadEmdashSession }
}

const platformModel = { source: 'platform', modelId: 'model-a', protocol: 'openai-chat-completions' } as const

describe('session host model selection', () => {
  it('uses the live runtime address and persists a confirmed hot switch', async () => {
    const f = loadSelectionForTest()
    await expect(f.selectModel({ sessionId: 'session', runningOn: 'platform', selection: platformModel })).resolves.toEqual({ applied: 'hot' })
    expect(f.setModelOption).toHaveBeenCalledWith({ sessionId: 'session', dimension: 'model', value: 'gugu-platform/model-a' })
    expect(f.recordLiveModelSwitch).toHaveBeenCalledWith({ sessionId: 'session', modelId: 'model-a', source: 'platform' })
    expect(f.reloadEmdashSession).not.toHaveBeenCalled()
  })

  it('reloads when the live runtime has not applied the model', async () => {
    const f = loadSelectionForTest()
    f.setModelOption.mockResolvedValueOnce({ success: true, data: { status: 'pending_next_turn' } })
    await expect(f.selectModel({ sessionId: 'session', runningOn: 'platform', selection: platformModel })).resolves.toEqual({ applied: 'reload', nativeSession: 'preserved' })
    expect(f.recordLiveModelSwitch).not.toHaveBeenCalled()
    expect(f.reloadEmdashSession).toHaveBeenCalledWith({ sessionId: 'session', reason: 'model-switch', model: 'model-a', modelSource: 'platform' })
  })

  it('clears the default choice without touching the live runtime', async () => {
    const f = loadSelectionForTest()
    f.reloadEmdashSession.mockResolvedValueOnce({ nativeSession: 'not-started', warning: 'deferred' })
    await expect(f.selectModel({ sessionId: 'session', runningOn: 'own', selection: { source: 'default' } })).resolves.toEqual({ applied: 'next-session', warning: 'deferred' })
    expect(f.reloadEmdashSession).toHaveBeenCalledWith({ sessionId: 'session', reason: 'model-switch', resetModel: true })
    expect(f.setModelOption).not.toHaveBeenCalled()
    expect(f.select).not.toHaveBeenCalled()
  })
})
