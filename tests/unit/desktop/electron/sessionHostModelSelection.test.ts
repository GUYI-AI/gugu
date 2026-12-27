import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { customModelRefFromOption, customModelRuntimeOption, runtimeModelId } from '@gugu/session-core/models/custom-model'
import { runtimeOptionForPlatformModelId } from '@gugu/session-core/acp/platform-model-address'
import { normalizeAgentModelSelection } from '../../../../packages/core/src/shared/agentModelSelection'
import type { applyEmdashSessionModelSelection, ReloadNativeSession } from '../../../../apps/desktop/electron/session/main/embedded-boot'

function loadSelectionForTest(runningModel?: string) {
  const setModelOption = vi.fn(async () => ({ success: true, data: { status: 'applied' } }))
  const readSessionOptions = vi.fn(async () => ({ model: { available: [{ id: 'gugu-platform/model-a' }] } }))
  const select = vi.fn(() => ({ from: () => ({ where: async () => [{ config: { model: runningModel } }] }) }))
  const recordLiveModelSwitch = vi.fn(async () => {})
  const reloadEmdashSession = vi.fn<(_input: unknown) => Promise<{ warning?: string; nativeSession: ReloadNativeSession }>>(async () => ({ nativeSession: 'preserved' }))
  const source = readFileSync(new URL('../../../../apps/desktop/electron/session/main/core/sessions/host-model-selection.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const imports: Record<string, unknown> = {
    '@gugu/session-core/models/custom-model': { customModelRefFromOption, customModelRuntimeOption, runtimeModelId },
    '@main/core/acp/controller': { peekAcpRuntimeClient: async () => ({ setModelOption }) },
    '@main/core/session-timeline/live-options': { readSessionOptions },
    '@main/db/client': { db: { select } },
    '@main/db/schema': { sessions: { config: 'config', id: 'id' } },
    '@shared/platform-model-id': { runtimeOptionForPlatformModelId },
    'drizzle-orm': { eq: vi.fn() },
    './live-model-switch': { recordLiveModelSwitch },
    './session-reload': { reloadEmdashSession },
  }
  const exports = {} as { applyEmdashSessionModelSelection: typeof applyEmdashSessionModelSelection }
  runInNewContext(outputText, { exports, require: (id: string) => imports[id] })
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
    f.setModelOption.mockResolvedValueOnce({ success: true, data: { status: 'restart_required' } })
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

  it('keeps the current own-model selection separate from a same-named platform model', async () => {
    const f = loadSelectionForTest('model-a')
    await expect(f.selectModel({ sessionId: 'session', runningOn: 'own', selection: platformModel }))
      .resolves.toEqual({ applied: 'reload', nativeSession: 'preserved' })
    expect(f.reloadEmdashSession).toHaveBeenCalledWith({ sessionId: 'session', reason: 'model-switch', model: 'model-a', modelSource: 'platform' })
    expect(f.setModelOption).not.toHaveBeenCalled()
  })

  it('uses the native Codex model id for a same-route change', async () => {
    const f = loadSelectionForTest('gpt-6.2-sol')
    const modelId = 'gpt-6.2-sol'
    await expect(f.selectModel({ sessionId: 'session', runningOn: 'own', selection: { source: 'byok', modelId } }))
      .resolves.toEqual({ applied: 'hot' })
    expect(f.setModelOption).toHaveBeenCalledWith({ sessionId: 'session', dimension: 'model', value: 'gpt-6.2-sol' })
    expect(f.recordLiveModelSwitch).toHaveBeenCalledWith({ sessionId: 'session', modelId: 'gpt-6.2-sol', source: 'own' })
    expect(f.reloadEmdashSession).not.toHaveBeenCalled()
  })

  it.each(['hot', 'reload'] as const)('drops the old subscription account from a queued model choice on %s', async mode => {
    const f = loadSelectionForTest('gpt-6-luna')
    const selection = normalizeAgentModelSelection({ source: 'byok', modelId: 'subscription:old-account:gpt-6.2-sol' })
    if (mode === 'reload') f.setModelOption.mockResolvedValueOnce({ success: true, data: { status: 'restart_required' } })
    await expect(f.selectModel({ sessionId: 'session', runningOn: 'own', selection })).resolves.toMatchObject({ applied: mode })
    if (mode === 'hot') {
      expect(f.setModelOption).toHaveBeenCalledExactlyOnceWith({ sessionId: 'session', dimension: 'model', value: 'gpt-6.2-sol' })
      expect(f.recordLiveModelSwitch).toHaveBeenCalledExactlyOnceWith({ sessionId: 'session', modelId: 'gpt-6.2-sol', source: 'own' })
    } else {
      expect(f.reloadEmdashSession).toHaveBeenCalledExactlyOnceWith({ sessionId: 'session', reason: 'model-switch', model: 'gpt-6.2-sol', modelSource: 'own' })
      expect(f.recordLiveModelSwitch).not.toHaveBeenCalled()
    }
  })

  it('leaves platform, nested and malformed IDs alone', () => {
    const platform = { ...platformModel, modelId: 'subscription:personal:model-a' }
    expect(normalizeAgentModelSelection(platform)).toEqual(platform)
    for (const modelId of ['subscription::m', 'subscription:x:', 'subscription:a.b:m', 'subscription:x:custom:a:m',
      'subscription:x:platform:m', 'subscription:x:subscription:y:m']) {
      expect(normalizeAgentModelSelection({ source: 'byok', modelId })).toEqual({ source: 'byok', modelId })
    }
  })

  it.each([[['model-a', 'model-b'], 'hot'], [['model-a'], 'reload']] as const)('switches a connection model live only when the engine lists it: %s', async (listed, applied) => {
    const connection = 'custom:11111111-1111-4111-8111-111111111111'
    const f = loadSelectionForTest(`${connection}:model-a`)
    f.readSessionOptions.mockResolvedValue({ model: { available: listed.map((id) => ({ id })) } })
    await expect(f.selectModel({ sessionId: 'session', runningOn: 'own', selection: { source: 'byok', modelId: `${connection}:model-b` } })).resolves.toMatchObject({ applied })
    expect(f.setModelOption).toHaveBeenCalledTimes(applied === 'hot' ? 1 : 0)
    expect(f.reloadEmdashSession).toHaveBeenCalledTimes(applied === 'hot' ? 0 : 1)
  })

  it('still reloads when the same model is requested on a different explicit connection', async () => {
    const f = loadSelectionForTest('custom:11111111-1111-4111-8111-111111111111:gpt-6.2-sol')
    const modelId = 'custom:22222222-2222-4222-8222-222222222222:gpt-6.2-sol'
    const selection = normalizeAgentModelSelection({ source: 'byok', modelId })
    await f.selectModel({ sessionId: 'session', runningOn: 'own', selection })
    expect(f.setModelOption).not.toHaveBeenCalled()
    expect(f.reloadEmdashSession).toHaveBeenCalledExactlyOnceWith({ sessionId: 'session', reason: 'model-switch', model: modelId, modelSource: 'own' })
  })
})
