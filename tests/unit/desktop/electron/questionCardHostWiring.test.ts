import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

type Auth = { accessToken: string }
type CardOutcome = { state: string; answers?: Record<string, string> }
type SyncDeps = {
  auth: () => Promise<Auth | null>
  publish: (auth: Auth, messageId: string, result: CardOutcome) => Promise<unknown>
  failed: (error: unknown) => void
}

function setup() {
  const auth = { accessToken: 'test-access' }
  const getAuth = vi.fn(async () => auth)
  const desktopAuthProvider = vi.fn(() => ({ getAuth }))
  const rpc = vi.fn<(_channel: string, _input: unknown) => Promise<{ data: unknown; error: { message: string } | null }>>()
    .mockResolvedValue({ data: true, error: null })
  const makeChatClient = vi.fn((_token: string) => ({ rpc }))
  const sync = { cloudAnswered: vi.fn(), wake: vi.fn(), stop: vi.fn() }
  const startQuestionCardSync = vi.fn((_deps: SyncDeps) => sync)
  const onElectronCloudAnswer = vi.fn()
  const warn = vi.fn()
  const createLogger = vi.fn(() => ({ warn }))
  const ready = Promise.withResolvers<void>()
  const app = { whenReady: () => ready.promise, once: vi.fn() }
  const globals = { startQuestionCardSync, onElectronCloudAnswer, desktopAuthProvider, makeChatClient, createLogger, app }
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const start = source.indexOf('const questionCardSync = startDesktopQuestionCardSync(')
  const end = source.indexOf('let primaryGuguMcpHost:', start)
  if (start < 0 || end < 0) throw new Error('Missing desktop question card wiring')
  const { outputText } = ts.transpileModule(source.slice(start, end), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const helper = readFileSync(new URL('../../../../apps/desktop/electron/question-card-host.ts', import.meta.url), 'utf8')
  const { outputText: helperJs } = ts.transpileModule(helper, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const startDesktopQuestionCardSync = runInNewContext(`${helperJs}\nexports.startDesktopQuestionCardSync`, {
    Error, exports: {}, require: () => globals,
  })
  runInNewContext(outputText, { ...globals, startDesktopQuestionCardSync })
  return {
    ...globals, sync, auth, getAuth, rpc, warn, ready, deps: startQuestionCardSync.mock.calls[0][0],
  }
}

describe('desktop question card synchronization', () => {
  it('binds notifications and lifecycle while reading the account only on demand', async () => {
    const f = setup()
    expect(f.desktopAuthProvider).not.toHaveBeenCalled()
    expect(f.onElectronCloudAnswer).toHaveBeenCalledExactlyOnceWith(f.sync.cloudAnswered)
    expect(f.app.once).toHaveBeenCalledExactlyOnceWith('will-quit', f.sync.stop)
    expect(f.sync.wake).not.toHaveBeenCalled()
    await expect(f.deps.auth()).resolves.toBe(f.auth)
    expect(f.getAuth).toHaveBeenCalledTimes(1)
    f.ready.resolve()
    await vi.waitFor(() => expect(f.sync.wake).toHaveBeenCalledTimes(1))
  })

  it('publishes outcomes with the current token and reports synchronization failures', async () => {
    const f = setup()
    const answers = { confirm: 'yes' }
    await expect(f.deps.publish(f.auth, 'message', { state: 'answered', answers })).resolves.toBe(true)
    expect(f.makeChatClient).toHaveBeenCalledExactlyOnceWith(f.auth.accessToken)
    expect(f.rpc).toHaveBeenCalledExactlyOnceWith('settle_agent_question_card', {
      p_message_id: 'message', p_state: 'answered', p_answers: answers,
    })
    f.rpc.mockResolvedValueOnce({ data: null, error: { message: 'temporarily unavailable' } })
    await expect(f.deps.publish(f.auth, 'old', { state: 'dismissed' }))
      .rejects.toThrow('Question card update failed: temporarily unavailable')
    expect(f.rpc).toHaveBeenLastCalledWith('settle_agent_question_card', {
      p_message_id: 'old', p_state: 'dismissed', p_answers: null,
    })
    f.deps.failed(new Error('waiting to retry'))
    expect(f.createLogger).toHaveBeenCalledExactlyOnceWith('question-card/sync')
    expect(f.warn).toHaveBeenCalledExactlyOnceWith({ error: 'Error: waiting to retry' }, 'Question card result is waiting to synchronize')
  })
})
