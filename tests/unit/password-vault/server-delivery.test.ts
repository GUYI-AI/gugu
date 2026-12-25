import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GuguMcpContext } from '../../../apps/desktop/electron/acp-engine-utils'
import { registerPasswordBetaTools } from '../../../apps/desktop/electron/mcp/password-beta-tools'
import { bindPasswordBetaAgent } from '../../../apps/desktop/electron/password-vault/beta-runtime-port'
import { BetaRemoteLogins } from '../../../apps/desktop/electron/password-vault/beta-remote'
import { createServerPasswordAgent, type ServerPasswordHost } from '../../../apps/desktop/electron/password-vault/server-agent'
import { PasswordAccountNotShownError, remoteOpSchema, serverDeliveryKey, type RemoteCaller, type RemoteOp, type WindowFill } from '../../../apps/desktop/electron/password-vault/server-delivery'
import { sealTo } from '../../../apps/desktop/electron/password-vault/sync-crypto'
import type { PasswordItem } from '../../../packages/core/src/shared/passwordBetaProtocol'

// The request opens as an Ask of the Agent's session on this server (beta-messages.ts).
let opened: string[] = []
const refusals: (() => unknown)[] = []
vi.mock('../../../apps/desktop/electron/password-vault/beta-messages', () => ({ openPasswordRequest: async (view: unknown, reject: () => unknown) => {
  opened.push(JSON.stringify(view)); refusals.push(reject) } }))
const tab = vi.hoisted(() => ({ browserOfTab: vi.fn(async (_sessionId: string, link: string): Promise<string | undefined> => link.endsWith('/tab/second') ? 'browser-2' : undefined) }))
vi.mock('../../../apps/desktop/electron/sessionpage/host-api/password-vault-asks', () => ({ loadSessionTabs: async () => tab }))
const agentId = '11111111-1111-4111-8111-111111111111', owner = '99999999-9999-4999-8999-999999999999'
const caller: RemoteCaller = { deviceId: '77777777-7777-4777-8777-777777777777', sessionId: '66666666-6666-4666-8666-666666666661', agentId, agentName: '研究助理', sessionTitle: '登录' }
const item: PasswordItem = { reference: { id: '22222222-2222-4222-8222-222222222222', version: 1, epoch: 'e' }, origin: 'https://site.example', name: '',
  maskedAccount: 't***', accountSecret: false, hasPassword: true, fields: [], grants: [], sites: [] }
afterEach(() => { vi.useRealTimers() })

describe('「本机送」 on the desktop: requests from a server', () => {
  const logins = () => new BetaRemoteLogins({ deviceId: 'mac-1', changed: () => {} })
  it('a granted request is approved at once, released once, and only to the session that asked', async () => {
    const remote = logins()
    const { requestId, status, view } = remote.request(caller, item, true)
    expect(status).toBe('approved')
    expect(view).toMatchObject({ deviceId: 'mac-1', origin: item.origin, maskedAccount: 't***', agentName: '研究助理' })
    await expect(remote.release(requestId, { ...caller, sessionId: '66666666-6666-4666-8666-666666666662' }, async () => 'sealed')).rejects.toThrow()
    expect(await remote.release(requestId, caller, async () => 'sealed')).toBe('sealed')
    await expect(remote.release(requestId, caller, async () => 'again')).rejects.toThrow()
    expect(remote.status(requestId, caller)).toBe('used')
  })
  it('without a grant it waits for the card; 拒绝 ends it, 允许 lets one use through', async () => {
    const remote = logins()
    const first = remote.request(caller, item, false)
    expect(first.status).toBe('pending')
    expect(remote.pending().map(view => view.requestId)).toEqual([first.requestId])
    await expect(remote.release(first.requestId, caller, async () => 'x')).rejects.toThrow()
    remote.decide(first.requestId, 'reject')
    expect(remote.status(first.requestId, caller)).toBe('rejected')
    const second = remote.request(caller, item, false)
    remote.decide(second.requestId, 'allow_once')
    expect(await remote.release(second.requestId, caller, async () => 'sealed')).toBe('sealed')
  })
  it('one open request per server session, and unanswered requests expire', () => {
    vi.useFakeTimers()
    const remote = logins()
    const { requestId } = remote.request(caller, item, false)
    expect(() => remote.request(caller, item, false)).toThrow()
    expect(() => remote.request({ ...caller, sessionId: '66666666-6666-4666-8666-666666666662' }, item, false)).not.toThrow()
    vi.advanceTimersByTime(11 * 60_000)
    expect(remote.status(requestId, caller)).toBe('expired')
    expect(remote.pending()).toEqual([])
  })
})

describe('「本机送」 on the server: the password tools ask the desktop', () => {
  let home: string | undefined
  afterEach(async () => { if (home) await rm(home, { recursive: true, force: true }); home = undefined })
  function server(desktop: (op: RemoteOp | WindowFill) => unknown, extra: Partial<ServerPasswordHost> = {}) {
    const posted: string[] = [], delivered: string[] = []
    const context = { kind: 'social', expectedOwnerUserId: owner, subjectId: agentId, nativeSessionId: '66666666-6666-4666-8666-666666666661', agentId,
    } as unknown as GuguMcpContext
    opened = posted
    const calls: string[] = []
    const host: ServerPasswordHost = {
      ownerId: async () => owner, thisDevice: async () => '77777777-7777-4777-8777-777777777777', desktops: async () => ['old-laptop', 'mac-1'],
      call: async (device, payload) => {
        calls.push(`${device}:${payload.op}`)
        expect(remoteOpSchema.safeParse(payload).success).toBe(true)
        if (device !== 'mac-1') return { error: { code: 'PASSWORD_UNAVAILABLE' } }
        return { result: await desktop(payload) }
      },
      describe: () => ({ agentName: '研究助理', sessionTitle: '登录' }),
      deliver: async (_session, requestId, status) => { delivered.push(`${requestId}:${status}`) },
      deliverSave: async () => {},
      home: () => home!,
      privateLogin: vi.fn(async () => ({ status: 'submitted_unconfirmed' })),
      ...extra,
    }
    return { agent: createServerPasswordAgent(host), context, posted, delivered, calls, host }
  }
  const fill = { fill: [{ field: '账号', into: '#user' }, { field: '密码', into: '#pass' }] }
  const selection = { account: '#user', password: '#pass' }

  // The desktop's own account process asks the window of this computer, which shows another account: the Agent is told
  // that, as it is (never `unavailable`), no further desktop is asked, and nothing is posted to its session.
  it('says the account is not the one shown when the window refuses, and asks no other desktop', async () => {
    const calls: string[] = []
    const { agent, context, posted } = server(() => { throw new Error('never answered') }, {
      desktops: async () => ['this-computer', 'mac-1'],
      call: async (device, payload) => { calls.push(`${device}:${payload.op}`); throw new PasswordAccountNotShownError() },
    })
    await expect(agent.list(context)).rejects.toBeInstanceOf(PasswordAccountNotShownError)
    await expect(agent.request(context, new AbortController().signal, { credentialId: item.reference.id, url: 'https://site.example/login', ...fill }))
      .rejects.toBeInstanceOf(PasswordAccountNotShownError)
    expect(calls).toEqual(['this-computer:list', 'this-computer:request'])
    expect(posted).toEqual([])
  })

  it('finds the desktop that keeps the vault, posts the card from its own session, and tells the session the answer', async () => {
    home = await mkdtemp(path.join(tmpdir(), 'server-home-'))
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let answer = 'pending'
    const { agent, context, posted, delivered, calls } = server(op => op.op === 'request'
      ? { requestId: '33333333-3333-4333-8333-333333333333', status: 'pending', view: { kind: 'login', requestId: '33333333-3333-4333-8333-333333333333' } }
      : { status: answer })
    const reply = await agent.request(context, new AbortController().signal, { credentialId: item.reference.id, url: 'https://site.example/login', ...fill })
    expect(reply).toEqual({ requestId: '33333333-3333-4333-8333-333333333333', status: 'pending' })
    expect(calls.slice(0, 2)).toEqual(['old-laptop:request', 'mac-1:request'])
    expect(posted).toHaveLength(1)
    answer = 'approved'
    await vi.advanceTimersByTimeAsync(3_100)
    expect(delivered).toEqual(['33333333-3333-4333-8333-333333333333:approved'])
  })

  it('「拒绝」 where the server asked turns down that request on the desktop, as its caller', async () => {
    home = await mkdtemp(path.join(tmpdir(), 'server-home-'))
    const ops: { op: string }[] = []
    const { agent, context } = server(op => { ops.push(op); return op.op === 'request'
      ? { requestId: '33333333-3333-4333-8333-333333333334', status: 'pending', view: { kind: 'login', requestId: '33333333-3333-4333-8333-333333333334' } }
      : op.op === 'reject' ? {} : { status: 'pending' } })
    await agent.request(context, new AbortController().signal, { credentialId: item.reference.id, url: 'https://site.example/login', ...fill })
    await refusals.at(-1)!()
    expect(ops.at(-1)).toMatchObject({ op: 'reject', requestId: '33333333-3333-4333-8333-333333333334', caller: { sessionId: caller.sessionId, agentId } })
  })

  it('start opens what the desktop sealed to this server, logs in privately, and returns only the status', async () => {
    home = await mkdtemp(path.join(tmpdir(), 'server-home-'))
    const requestId = '44444444-4444-4444-8444-444444444444'
    const { agent, context, host } = server(async op => {
      if (op.op === 'request') return { requestId, status: 'approved', view: {} }
      if (op.op === 'release') return { sealed: await sealTo(op.serverKey, Buffer.from(JSON.stringify({ account: 'tomsmith', password: 'canary-pass' }))) }
      return { status: 'approved' }
    })
    await agent.request(context, new AbortController().signal, { credentialId: item.reference.id, url: 'https://site.example/login', ...fill })
    const result = await agent.start(context, requestId)
    expect(result).toEqual({ status: 'submitted_unconfirmed' })
    expect(JSON.stringify(result)).not.toContain('canary')
    expect(host.privateLogin).toHaveBeenCalledWith('66666666-6666-4666-8666-666666666661', expect.objectContaining({ origin: 'https://site.example', selection, account: 'tomsmith', password: 'canary-pass' }))
    // Used once: a second start has nothing to release.
    await expect(agent.start(context, requestId)).rejects.toThrow()
    // The delivery key stays on this server, private.
    expect((await stat(path.join(home, 'password-delivery-key'))).mode & 0o777).toBe(0o600)
    expect((await serverDeliveryKey(home)).publicKey).toBe((await serverDeliveryKey(home)).publicKey)
  })

  it('refuses a request that is not https, and another session’s request', async () => {
    home = await mkdtemp(path.join(tmpdir(), 'server-home-'))
    const { agent, context } = server(() => ({ requestId: '55555555-5555-4555-8555-555555555555', status: 'approved', view: {} }))
    await expect(agent.request(context, new AbortController().signal, { credentialId: item.reference.id, url: 'http://site.example/login', ...fill })).rejects.toThrow()
    await agent.request(context, new AbortController().signal, { credentialId: item.reference.id, url: 'https://site.example/login', ...fill })
    // A server's browser takes logins only for now: anything else is refused before the desktop is asked.
    expect(await agent.request(context, new AbortController().signal, { credentialId: item.reference.id, url: 'https://site.example/settings',
      fill: [{ field: 'API Key', into: '#key' }] })).toMatchObject({ status: 'invalid_request' })
    const other = { ...context, nativeSessionId: '66666666-6666-4666-8666-666666666662' } as GuguMcpContext
    await expect(agent.start(other, '55555555-5555-4555-8555-555555555555')).rejects.toThrow()
  })

  // Bound once per process: every test's Agent answers through this one.
  let current: ReturnType<typeof createServerPasswordAgent>
  type Port = Parameters<typeof bindPasswordBetaAgent>[0]
  const names = ['list', 'request', 'start', 'status', 'save', 'saveStatus', 'run'] as const
  bindPasswordBetaAgent(Object.fromEntries(names.map(name => [name, (...args: unknown[]) => (current[name] as (...args: unknown[]) => unknown)(...args)])) as unknown as Port)
  /** The Agent's own way in: the tools over MCP, with their parameter lists. */
  async function tools(agent: typeof current, context: GuguMcpContext) {
    current = agent
    const mcp = new McpServer({ name: 'password', version: '1' }), client = new Client({ name: 'agent', version: '1' })
    registerPasswordBetaTools(mcp, () => context, work => work, new AbortController().signal)
    const [near, far] = InMemoryTransport.createLinkedPair()
    await mcp.connect(far); await client.connect(near)
    return async (name: string, args: Record<string, unknown>) => {
      const text = ((await client.callTool({ name, arguments: args })).content as { text: string }[])[0]!.text
      try { return JSON.parse(text) as unknown } catch { return text }
    }
  }

  it('an Agent fills in a login through the tools: request, then start', async () => {
    home = await mkdtemp(path.join(tmpdir(), 'server-home-'))
    const requestId = '44444444-4444-4444-8444-444444444445'
    const { agent, context, host } = server(async op => op.op === 'request' ? { requestId, status: 'approved', view: {} }
      : { sealed: await sealTo((op as { serverKey: string }).serverKey, Buffer.from(JSON.stringify({ account: 'tomsmith', password: 'canary-pass' }))) })
    const call = await tools(agent, context)
    const request = { action: 'request', credentialId: item.reference.id, url: 'https://site.example/login', ...fill }
    expect(await call('password_fill', request)).toEqual({ requestId, status: 'approved' })
    expect(await call('password_fill', { action: 'start', requestId })).toEqual({ status: 'submitted_unconfirmed' })
    expect(host.privateLogin).toHaveBeenCalledWith(caller.sessionId, expect.objectContaining({ selection, password: 'canary-pass' }))
    // Why nothing was filled in reaches the Agent.
    vi.mocked(host.privateLogin!).mockResolvedValueOnce({ status: 'not_filled', error: 'not in a form' })
    await call('password_fill', request)
    expect(await call('password_fill', { action: 'start', requestId })).toEqual({ status: 'not_filled', error: 'not in a form' })
  })

  it('fills in the tab whose link the Agent passes, and says what to pass for anything else', async () => {
    const calls: unknown[] = []
    const { agent, context } = server(() => ({}), { privateLogin: null, call: async (_device, payload) => { calls.push(payload); return { result: { status: 'filled' } } } })
    const call = await tools(agent, context), request = { action: 'request', url: 'https://site.example/login', ...fill }
    const link = `gugu-session://${caller.sessionId}/tab/second`
    expect(await call('password_fill', { ...request, tabLink: link })).toEqual({ status: 'filled' })
    expect(tab.browserOfTab).toHaveBeenLastCalledWith(caller.sessionId, link, expect.any(AbortSignal))
    expect(calls).toEqual([expect.objectContaining({ op: 'fill', browserId: 'browser-2' })])
    const other = `gugu-session://${caller.sessionId}/tab/gone`
    expect(await call('password_fill', { ...request, tabLink: other })).toEqual({ status: 'invalid_request', retry: false, error: expect.stringContaining('the link cua gives') })
    // The page's address, which an Agent with one tab gave here: refused by the argument's own form.
    expect(await call('password_fill', { ...request, tabLink: request.url })).toContain('gugu-session://')
    expect(calls).toHaveLength(1)
  })

  it('says what the person can do when no computer with the passwords answers, and not when one said no', async () => {
    const away = { status: 'unavailable', retry: false, error: expect.stringContaining('open Gugu on that computer') }
    const asks: [string, Record<string, unknown>][] = [['password_credentials', { site: 'site.example' }], ['password_fill', { action: 'request', credentialId: item.reference.id, url: 'https://site.example/login', ...fill }],
      ['password_save', { action: 'request', origin: 'https://site.example', account: 'dora' }]]
    const off = server(() => ({}), { call: async () => { throw new Error('no answer') } }), none = server(() => ({}), { desktops: async () => [] })
    for (const { agent, context } of [off, none]) { const call = await tools(agent, context); for (const [name, args] of asks) expect(await call(name, args)).toEqual(away) }
    const no = server(() => ({}), { call: async device => { if (device === 'mac-1') return { error: { code: 'PASSWORD_UNAVAILABLE' } }; throw new Error('no answer') } })
    const call = await tools(no.agent, no.context)
    for (const [name, args] of asks) expect(await call(name, args)).not.toHaveProperty('error', away.error)
  })

  it('takes as many values to save as the tool does', async () => {
    const { agent, context } = server(() => ({ status: 'saved', credentialId: item.reference.id }))
    const call = await tools(agent, context)
    const fields = Array.from({ length: 64 }, (_, index) => ({ name: `value ${index}`, value: 'x', secret: false }))
    expect(await call('password_save', { action: 'request', origin: 'https://site.example', fields })).toEqual({ status: 'saved', credentialId: item.reference.id })
  })

  it('runs no command on a personal computer with accounts in their own processes yet, says so at once and asks nobody', async () => {
    const { agent, context, posted, calls } = server(() => ({}), { privateLogin: null })
    const call = await tools(agent, context)
    expect(await call('password_run', { name: 'n', description: 'd', command: 'true', cwd: tmpdir(), secrets: [{ env: 'KEY', credentialId: item.reference.id }] }))
      .toEqual({ status: 'not_available', retry: false, error: expect.not.stringContaining('Gugu server') })
    expect(calls).toEqual([])
    expect(posted).toEqual([])
  })

  it('says that running a command is for a desktop computer', async () => {
    const { agent, context } = server(() => ({}))
    const call = await tools(agent, context)
    expect(await call('password_run', { name: 'n', description: 'd', command: 'true', cwd: tmpdir(), secrets: [{ env: 'KEY', credentialId: item.reference.id }] }))
      .toMatchObject({ status: 'not_available' })
  })
})
