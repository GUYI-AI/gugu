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
  const state = section('const { run: runLocalSessionAction,', '\n', main)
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
  it('keeps identity and timeout on phone file chunks and asks for a grant only on the first call', async () => {
    const input = { id: 'photo' }
    const signal = new AbortController().signal
    const transfer = { ok: true, file: 'local-photo' }
    const first = { ok: true, offset: 0 }
    const call = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce({ ok: true, offset: 4 })
    const receivePhoneDeviceFile = vi.fn(async ({ read }: { read: (args: unknown) => Promise<unknown> }) => {
      await read({ ...input, offset: 4 })
      return transfer
    })
    const imports: Record<string, unknown> = {
      '@gugu/core/local/state/localData': { homePath: (...parts: string[]) => parts.join('/') },
      '@gugu/core': { resolveGuguHome: () => '/data' },
      './activity-summary-query': { createActivitySummaryQuery: () => vi.fn() },
      './phone-device-file': { receivePhoneDeviceFile },
      './device-action-results': { hoistDevicePictures: (value: unknown) => value },
    }
    const helper = compile(readFileSync(new URL('local-session-actions.ts', electron), 'utf8'))
    const dispatcher = runInNewContext(`${helper}\nexports.createLocalSessionActionDispatcher`, {
      exports: {}, process: { env: {} }, require: (name: string) => imports[name] ?? {},
    })({
      remoteCaller: async () => ({ agentUserId: 'agent', name: 'Caller' }),
      deviceActionCaller: () => ({ call }),
    }) as Action
    await expect(dispatcher({ userId: 'owner' }, { sessionId: 'session' }, {
      action: 'device_call', name: 'photos.read', device: 'phone', args: input, timeout_ms: 7000,
    }, signal)).resolves.toBe(transfer)
    const request = { deviceId: 'phone', action: 'photos.read', timeoutMs: 7000, caller: { agent_user_id: 'agent', name: 'Caller' }, signal }
    const askGrant: unknown = expect.any(Function)
    expect(call.mock.calls).toEqual([
      [{ ...request, args: { ...input, _phone_file_transport: 1 }, askGrant }],
      [{ ...request, args: { ...input, offset: 4, _phone_file_transport: 1 } }],
    ])
    expect(receivePhoneDeviceFile).toHaveBeenCalledWith(expect.objectContaining({
      first, args: input, root: '/data/device-reads/session', signal,
    }))
  })

  it('starts no session of a sandboxed one on another computer; any other session\'s goes there as asked', async () => {
    const imports: Record<string, unknown> = {
      '@gugu/core/local/state/localData': { homePath: () => '' }, '@gugu/core': { resolveGuguHome: () => '/data' },
      './activity-summary-query': { createActivitySummaryQuery: () => vi.fn() },
      './foundation/session-sandbox': { sessionSandbox: (id: string) => id === 'boxed' ? {} : undefined, SANDBOX_SAME_FOLDER: 'its own folder' },
    }
    const helper = compile(readFileSync(new URL('local-session-actions.ts', electron), 'utf8'))
    const runOnDevice = vi.fn(async () => 'started')
    const dispatcher = runInNewContext(`${helper}\nexports.createLocalSessionActionDispatcher`, {
      exports: {}, process: { env: {} }, require: (name: string) => imports[name] ?? {},
    })({
      remoteCaller: async () => 'caller', crossMachine: () => ({ isThisDevice: async () => false, runOnDevice }),
      emdash: { assertTerminalModeAllowed: async () => {} },
    }) as Action
    const signal = new AbortController().signal
    const spawn = { action: 'spawn', prompt: 'go', sandbox: true, device: 'device:b' }
    await expect(dispatcher({}, { sessionId: 'boxed' }, spawn, signal)).rejects.toThrow('its own folder')
    expect(runOnDevice).not.toHaveBeenCalled()
    await expect(dispatcher({}, { sessionId: 'open' }, spawn, signal)).resolves.toBe('started')
    expect(runOnDevice).toHaveBeenCalledWith('device:b', 'caller', { action: 'spawn', prompt: 'go', sandbox: true }, signal)
  })

  it('sends no terminal spawn to another computer while this one refuses it, named or inherited', async () => {
    const imports: Record<string, unknown> = {
      './activity-summary-query': { createActivitySummaryQuery: () => vi.fn() },
      './foundation/session-sandbox': { sessionSandbox: () => undefined },
    }
    const helper = compile(readFileSync(new URL('local-session-actions.ts', electron), 'utf8'))
    const runOnDevice = vi.fn(async () => 'started')
    const caller = { transport: 'acp' }
    const assertTerminalModeAllowed = vi.fn(async (runtime: string) => { if (runtime === 'pty') throw new Error('terminal is off') })
    const dispatcher = runInNewContext(`${helper}\nexports.createLocalSessionActionDispatcher`, {
      exports: {}, process: { env: {} }, require: (name: string) => imports[name] ?? {},
    })({
      remoteCaller: async () => caller, crossMachine: () => ({ isThisDevice: async () => false, runOnDevice }),
      emdash: { assertTerminalModeAllowed },
    }) as Action
    const signal = new AbortController().signal
    const spawn = (extra: object) => dispatcher({}, { sessionId: 'session' }, { action: 'spawn', prompt: 'go', device: 'device:b', ...extra }, signal)
    await expect(spawn({ transport: 'pty' })).rejects.toThrow('terminal is off')
    caller.transport = 'pty'
    await expect(spawn({})).rejects.toThrow('terminal is off')
    expect(runOnDevice).not.toHaveBeenCalled()
    await expect(spawn({ transport: 'acp' })).resolves.toBe('started')
  })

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
