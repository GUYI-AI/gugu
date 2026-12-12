import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function setup() {
  const reloadEmdashSession = vi.fn(async (_request: Record<string, unknown>) => ({ nativeSession: 'running' }))
  const loadEmdashBridge = vi.fn<() => { reloadEmdashSession: typeof reloadEmdashSession } | null>(
    () => ({ reloadEmdashSession }),
  )
  const requiredIpcString = vi.fn((value: unknown) => {
    if (typeof value !== 'string' || !value.trim()) throw new Error('sessionId is required')
    return value.trim()
  })
  const parse = vi.fn((value: unknown) => value)
  const codexStartupKind = vi.fn<(_error: unknown) => string | undefined>(() => undefined)
  const handleShellChannel = vi.fn((_channel: string, _handler: (_event: unknown, input: unknown) => Promise<unknown>) => {})
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const start = source.indexOf('handleShellChannel(SESSIONPAGE_SESSION_RELOAD_CHANNEL,')
  const end = source.indexOf('registerClipboardNotificationIpcHandlers(', start)
  if (start < 0 || end < 0) throw new Error('Missing session reload route')
  const { outputText } = ts.transpileModule(source.slice(start, end), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/sessionpage-reload-host.ts', import.meta.url), 'utf8')
  const { outputText: helperJs } = ts.transpileModule(helper, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const createSessionReloadHandler = runInNewContext(`${helperJs}\nexports.createSessionReloadHandler`, {
    Error, exports: {}, require: () => ({ requiredIpcString, codexStartupKind, sessionContextChoiceSchema: { parse } }),
  })
  runInNewContext(outputText, {
    handleShellChannel, loadEmdashBridge, createSessionReloadHandler, SESSIONPAGE_SESSION_RELOAD_CHANNEL: 'session-reload',
  })
  const [channel, handler] = handleShellChannel.mock.calls[0]
  return {
    channel, invoke: (input: unknown) => handler(undefined, input), loadEmdashBridge,
    reloadEmdashSession, requiredIpcString, parse, codexStartupKind,
  }
}

describe('session reload IPC', () => {
  it('loads the bridge lazily and reports when it is missing', async () => {
    const f = setup()
    expect(f.channel).toBe('session-reload')
    expect(f.loadEmdashBridge).not.toHaveBeenCalled()
    f.loadEmdashBridge.mockReturnValueOnce(null)
    await expect(f.invoke(null)).resolves.toEqual({
      ok: false, error: 'session page module is not loaded; cannot reload the session',
    })
    expect(f.requiredIpcString).not.toHaveBeenCalled()
  })

  it('preserves explicit selections and signals that an unstarted session should start normally', async () => {
    const f = setup()
    const context = { kind: 'explicit' }
    f.parse.mockReturnValueOnce(context)
    f.reloadEmdashSession.mockResolvedValueOnce({ nativeSession: 'not-started' })
    await expect(f.invoke({
      sessionId: ' session ', reason: 'permission-switch', model: ' model ', modelSource: 'own',
      effort: ' ', mcpDisabledServers: [false], contextChoice: {}, permissionMode: 'future-mode',
    })).resolves.toEqual({ ok: true, notStarted: true })
    expect(f.parse).toHaveBeenCalledExactlyOnceWith({})
    expect(f.reloadEmdashSession).toHaveBeenCalledExactlyOnceWith({
      sessionId: 'session', reason: 'permission-switch', model: 'model', modelSource: 'own',
      effort: null, mcpDisabledServers: [], contextChoice: context, permissionMode: 'future-mode',
    })
  })

  it('omits absent selections and uses the model-switch fallback for unrecognized reasons', async () => {
    const f = setup()
    await expect(f.invoke({ sessionId: 's', reason: 'other', model: ' ', modelSource: 'platform' }))
      .resolves.toEqual({ ok: true })
    expect(f.reloadEmdashSession).toHaveBeenCalledExactlyOnceWith({ sessionId: 's', reason: 'model-switch' })
    expect(f.parse).not.toHaveBeenCalled()
  })

  it('returns validation and startup errors with the original message', async () => {
    const f = setup()
    f.parse.mockImplementationOnce(() => { throw new Error('invalid context selection') })
    await expect(f.invoke({ sessionId: 's', contextChoice: {} })).resolves.toEqual({
      ok: false, error: 'invalid context selection',
    })
    expect(f.reloadEmdashSession).not.toHaveBeenCalled()
    const error = new Error('provider session is already attached')
    f.reloadEmdashSession.mockRejectedValueOnce(error)
    f.codexStartupKind.mockReturnValueOnce('resume-failed')
    await expect(f.invoke({ sessionId: 's', reason: 'manual' })).resolves.toEqual({
      ok: false, error: error.message, startupReason: 'resume-failed',
    })
    expect(f.codexStartupKind).toHaveBeenLastCalledWith(error)
  })
})
