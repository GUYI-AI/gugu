import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

const main = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
const electron = new URL('../../../../apps/desktop/electron/', import.meta.url)

function compile(source: string): string {
  return ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText
}

function section(startMarker: string, endMarker: string, source = main): string {
  const start = source.indexOf(startMarker)
  const end = source.indexOf(endMarker, start)
  if (start < 0 || end < 0) throw new Error(`Missing session dispatch wiring at ${startMarker}`)
  return source.slice(start, end)
}

type Action = (auth: unknown, context: unknown, action: unknown, signal: AbortSignal) => Promise<unknown>

function dispatchHost() {
  const state = section('const { run: runLocalSessionAction,', 'let crossMachineRequester:')
  const helper = compile(readFileSync(new URL('local-session-actions.ts', electron), 'utf8'))
  const createLocalSessionActionPort = runInNewContext(`${helper}\nexports.createLocalSessionActionPort`, {
    exports: {}, require: () => ({}),
  })
  return runInNewContext(compile(`${state}
    ;({ run: runLocalSessionAction, set: setLocalSessionActionDispatcher })
  `), { createLocalSessionActionPort }) as { run: Action; set: (dispatcher: Action | null) => void }
}

function addressHost() {
  const listLocalSessions = vi.fn(async () => ({ sessions: [
    { conversationId: 'session', agent: { userId: 'agent' }, title: 'Assigned' },
    { conversationId: 'ordinary', title: 'Ordinary' },
  ] }))
  const resolveIdPrefixes = vi.fn((_input: object, rows: () => Promise<unknown>, _signal: AbortSignal) => rows())
  const crossMachine = () => ({ resolveIdPrefixes })
  const routeJs = compile(readFileSync(new URL('session-message-routing.ts', electron), 'utf8'))
  const createResolvePrefixes = runInNewContext(`${routeJs}\nexports.createResolvePrefixes`, {
    exports: {}, require: () => ({}),
  })
  const sessionReady = readFileSync(new URL('sessionpage-ready-stages.ts', electron), 'utf8')
  const resolvePrefixes = runInNewContext(compile(`${section('    const resolvePrefixes', '    const unifiedSessionMessage', sessionReady)}\nresolvePrefixes`), {
    createResolvePrefixes, crossMachine, emdash: { listLocalSessions },
  }) as (input: object, signal: AbortSignal) => Promise<unknown>
  return { resolvePrefixes, listLocalSessions, resolveIdPrefixes }
}

describe('local session dispatch readiness', () => {
  it('throws before wiring and after teardown, while passing all action inputs unchanged when installed', async () => {
    const host = dispatchHost()
    const run = vi.fn(async () => 'accepted')
    const auth = { userId: 'owner' }
    const context = { sessionId: 'session' }
    const action = { action: 'list' }
    const signal = new AbortController().signal
    expect(() => host.run(auth, context, action, signal)).toThrow('local session actions are unavailable')
    host.set(run)
    await expect(host.run(auth, context, action, signal)).resolves.toBe('accepted')
    expect(run).toHaveBeenCalledExactlyOnceWith(auth, context, action, signal)
    host.set(null)
    expect(() => host.run(auth, context, action, signal)).toThrow('local session actions are unavailable')
  })

  it('supplies live projected session identities and the original abort signal to prefix lookup', async () => {
    const host = addressHost()
    const input = { sessionIds: ['session'], agentIds: ['agent'] }
    const signal = new AbortController().signal
    expect(host.listLocalSessions).not.toHaveBeenCalled()
    await expect(host.resolvePrefixes(input, signal)).resolves.toEqual([
      { sessionId: 'session', agentUserId: 'agent', title: 'Assigned' },
      { sessionId: 'ordinary', agentUserId: null, title: 'Ordinary' },
    ])
    expect(host.resolveIdPrefixes).toHaveBeenCalledExactlyOnceWith(input, expect.any(Function), signal)
    await host.resolvePrefixes(input, signal)
    expect(host.listLocalSessions).toHaveBeenCalledTimes(2)
  })
})
