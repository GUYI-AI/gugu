import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes, randomUUID } from 'node:crypto'
import { awaitFact } from '../../support/awaitFact'
import type { GuguMcpContext } from '../../../apps/desktop/electron/acp-engine-utils'
import type { VaultKeyProtector } from '../../../apps/desktop/electron/password-vault/contracts'
import type { PasswordRequestView, PasswordUiCommand, PasswordUiReply } from '../../../packages/core/src/shared/passwordBetaProtocol'
import { createPasswordCardKey, openPasswordCard, sealPasswordCard, PASSWORD_SAVE_CARD_RPC } from '../../../packages/core/src/shared/passwordCardCipher'
import { seal, unseal } from '../../../apps/desktop/electron/password-vault/crypto'
import { defaultPermissionPolicy } from '../../../apps/desktop/electron/permissions/rules'

type Tab = EventEmitter & { url: string; ended: boolean; getURL(): string; isDestroyed(): boolean }
const h = vi.hoisted(() => {
  vi.stubGlobal('__GUGU_TIER__', 'beta')
  return { root: '', keys: undefined as unknown as VaultKeyProtector, person: undefined as unknown as (...args: unknown[]) => Promise<PasswordUiReply>,
    tabs: [] as { browserId: string; sessionId: string; tab: unknown }[], filled: [] as { tab: unknown; values: string[] }[],
    inFront: [] as string[], typing: undefined as Promise<void> | undefined, asks: [] as { view: PasswordRequestView; reject: () => unknown }[],
    callWindow: undefined as unknown as (method: string, payload: unknown) => Promise<unknown>, stopping: undefined as Promise<void> | undefined }
})
vi.mock('electron', () => ({ app: { getPath: () => h.root, once() {} }, ipcMain: { handle: (_channel: string, answer: typeof h.person) => { h.person = answer } } }))
vi.mock('../../../apps/desktop/electron/foundation/server/window-calls', () => ({ callWindow: (method: string, payload: unknown) => h.callWindow(method, payload) }))
vi.mock('../../../apps/desktop/electron/password-vault/system-keys', () => ({ systemVaultKeyProtector: () => h.keys }))
vi.mock('@gugu/core/local/state/agentFileBoundary', async original => ({ ...await original<typeof import('@gugu/core/local/state/agentFileBoundary')>(), protectedPrivateStorageStatus: async () => ({ status: 'ready' }) }))
vi.mock('../../../apps/desktop/electron/sessionpage/host-api/password-vault-log', () => ({ log: { warn() {} } }))
// The window of a computer whose accounts have their own processes: the Agents' tabs are here, their sessions are not.
vi.mock('../../../apps/desktop/electron/sessionpage/host-api/password-vault', () => ({
  browserWebContentsRegistry: {
    browsersOfSession: (sessionId: string) => h.tabs.filter(entry => entry.sessionId === sessionId && !(entry.tab as Tab).ended).map(entry => ({ browserId: entry.browserId, webContents: entry.tab })),
    showBrowser: (browserId: string) => { h.inFront.push(browserId) },
    registeredPartitions: new Set(['test']),
    isRegisteredForSession: (browserId: string, sessionId: string) => h.tabs.some(entry => entry.browserId === browserId && entry.sessionId === sessionId),
  },
  passwordGrantSubjects: () => { throw new Error('no such session') }, passwordRequestPresentation: () => { throw new Error('no such session') },
}))
vi.mock('../../../apps/desktop/electron/password-vault/credential/vault-agent-page-fill', async original => { const actual = await original<typeof import('../../../apps/desktop/electron/password-vault/credential/vault-agent-page-fill')>(); return { ...actual, AgentPageFill: class {
  constructor(private readonly tab: unknown) {}
  review = async (fills: string[]) => { if ((this.tab as Tab).url.endsWith('/unseen')) throw new actual.FillTargetUnseenError(); return ({ documentId: 'doc', frameId: 'frame', labels: fills, passwordInputs: fills.map(into => into === '#pass') }) }
  fill = async (_review: unknown, _fills: string[], values: Buffer[]) => { h.filled.push({ tab: this.tab, values: values.map(value => value.toString('utf8')) }); await h.typing; return true }
  passwordPresent = async () => undefined
} } })
vi.mock('../../../apps/desktop/electron/password-vault/beta-messages', () => ({ unlessStopping: async () => h.stopping, openPasswordRequest: async (view: PasswordRequestView, reject: () => unknown) => { h.asks.push({ view, reject }) } }))
import * as window from '../../../apps/desktop/electron/password-vault/beta-host'
import { createServerPasswordAgent } from '../../../apps/desktop/electron/password-vault/server-agent'
import { PASSWORD_AGENT_RPC, PasswordAccountNotShownError } from '../../../apps/desktop/electron/password-vault/server-delivery'
import { passwordWindowRelayHandlers } from '../../../apps/desktop/electron/password-vault/window-relay'

const a = randomUUID(), b = randomUUID(), device = randomUUID(), agentId = randomUUID(), sessionId = randomUUID()
const site = 'https://site.example', url = `${site}/login`, fill = [{ field: '账号', into: '#user' }, { field: '密码', into: '#pass' }]
const context = { kind: 'social', expectedOwnerUserId: a, subjectId: agentId, nativeSessionId: sessionId } as unknown as GuguMcpContext
const page = { webContents: { mainFrame: {}, send() {} }, isDestroyed: () => false }
let shown: string | null, linked: boolean, told: string[], toldByWindow: string[]

function openTab(session = sessionId, at = url) {
  const tab = Object.assign(new EventEmitter(), { url: at, ended: false, getURL: () => tab.url, isDestroyed: () => tab.ended }) as Tab
  h.tabs.push({ browserId: `browser-${h.tabs.length}`, sessionId: session, tab })
  return { tab, browserId: h.tabs.at(-1)!.browserId, close() { tab.ended = true; tab.emit('destroyed') } }
}
/** The link between the account's process and the window: what goes over it is JSON, and the window knows whose process it is. */
const callWindow = async (method: string, payload: unknown) => {
  expect(method).toBe('password')
  if (!linked) throw Object.assign(new Error('No window of this computer is connected'), { code: 'window_absent' })
  // The link's own refusal (server/ssh-link-ipc.ts): the window shows another account.
  if (shown && shown !== a) throw new PasswordAccountNotShownError()
  return JSON.parse(JSON.stringify(await window.answerPasswordWindowCall(JSON.parse(JSON.stringify(payload)), a))) as { result?: unknown }
}
/** The Agent in its account's process, whose only way to the window is that link. */
const agent = () => createServerPasswordAgent({
  ownerId: async () => a, thisDevice: async () => device, desktops: async () => [device],
  call: (_device, payload) => callWindow('password', payload),
  describe: () => ({ agentName: '研究助理', sessionTitle: '登录' }),
  deliver: async (session, requestId, status) => { expect(session).toBe(sessionId); told.push(`${requestId}:${status}`) },
  deliverSave: async (_session, requestId, status) => { told.push(`${requestId}:${status}`) },
  home: () => h.root, privateLogin: null, runs: null,
})
const ask = (process: ReturnType<typeof agent>, input: { browserId?: string } = {}) =>
  process.request(context, new AbortController().signal, { url, fill, ...input }) as Promise<{ requestId: string; status: string }>
const person = (command: PasswordUiCommand) => h.person({ sender: page.webContents, senderFrame: page.webContents.mainFrame }, shown, command)
const waiting = async () => { const reply = await person({ type: 'snapshot' }); return reply.ok ? reply.snapshot.approvals.map(view => view.requestId) : [] }
// The fill finishes before its grant is saved. vi.waitFor would also advance the Agent's clock on every snapshot.
const settled = (requestId: string, remember = false) => awaitFact(remember ? 'the window to save the grant' : 'the window to finish filling', async () => {
  const reply = await person({ type: 'snapshot' })
  if (!reply.ok) throw new Error(reply.code)
  const { outcomes } = reply.snapshot
  if (outcomes?.some(use => use.result === 'approved' || use.result === 'running')) return
  const use = outcomes?.find(entry => entry.requestId === requestId)
  if (!use) throw new Error('Missing fill outcome')
  expect(use.result).toBe('filled')
  if (remember) {
    if (!use.keep || use.keep === 'waiting') return
    expect(use.keep).toBe('kept')
  }
  return reply
})
const allow = async (requestId: string, remember = false) => {
  const reply = await person({ type: 'decide', requestId, decision: 'allow_once', ...(remember ? { remember } : {}) })
  return reply.ok ? settled(requestId, remember) : reply
}
/** One round of the account process asking how its request stands. */
const poll = () => vi.advanceTimersByTimeAsync(3_100)
async function show(account: string | null) { shown = account; await window.passwordVaultOwnerChanged(account) }

beforeEach(async () => {
  shown = a; linked = true; told = []; toldByWindow = []; h.callWindow = callWindow; h.stopping = undefined
  h.tabs.length = h.filled.length = h.asks.length = h.inFront.length = 0
  h.root = await mkdtemp(join(await realpath(tmpdir()), 'password-window-fill-'))
  vi.stubEnv('GUGU_HOME', h.root)
  const key = randomBytes(32)
  h.keys = { verifyPerson: async () => {}, wrap: async (bytes, binding) => JSON.stringify(seal(key, bytes, binding)),
    unwrap: async (wrapped, binding) => unseal(key, JSON.parse(wrapped), binding) }
  window.installPasswordBetaHost({ window: () => page as never, account: async () => shown, device: () => device,
    deliver: async (_session, requestId, status) => { toldByWindow.push(`${requestId}:${status}`) }, deliverSave: async () => {},
    runCommand: async () => ({ exitCode: 0, signal: null, stdout: '', stderr: '' }), runRefusal: async () => null, deliverRun: async () => {},
    readPolicy: async () => defaultPermissionPolicy(), verifyOwner: async () => {}, presence: () => 'active', notify() {},
    changes: async () => async () => {}, atMachine: () => () => {}, rpc: async () => ({ initialized: false }) })
  await show(a)
  vi.useFakeTimers({ shouldAdvanceTime: true })
  expect(await person({ type: 'save', origin: site, name: '', account: 'tomsmith', password: 'canary-pass', fields: [] })).toMatchObject({ ok: true })
})
afterEach(async () => {
  await window.passwordVaultOwnerChanged(null)
  vi.useRealTimers(); vi.unstubAllEnvs()
  await rm(h.root, { force: true, recursive: true })
})

describe('password_fill of an Agent whose account has its own process: the window fills in its tab', () => {
  it('asks where the Agent\'s session is, fills in on the person\'s yes, and only then tells the Agent', async () => {
    const { tab } = openTab(), process = agent(), { requestId, status } = await ask(process)
    expect(status).toBe('pending')
    expect(h.asks.map(entry => entry.view)).toMatchObject([{ requestId, agentName: '研究助理', sessionTitle: '登录', maskedAccount: expect.stringMatching(/^t\*+/) }])
    expect(JSON.stringify(h.asks)).not.toContain('canary-pass')
    await poll()
    expect([told, h.filled]).toEqual([[], []])
    expect(await allow(requestId)).toMatchObject({ ok: true })
    await poll()
    expect(h.filled).toEqual([{ tab, values: ['tomsmith', 'canary-pass'] }])
    expect(told).toEqual([`${requestId}:filled`])
    expect(await process.status(context, requestId)).toEqual({ status: 'filled' })
    // The window has no such session: it tells nobody itself.
    expect(toldByWindow).toEqual([])
  })

  it('tells the Agent nothing while the values are going in', async () => {
    openTab()
    const typed = Promise.withResolvers<void>(), { requestId } = await ask(agent())
    h.typing = typed.promise
    await vi.advanceTimersByTimeAsync(2_800)
    await person({ type: 'decide', requestId, decision: 'allow_once' })
    await vi.waitFor(() => expect(h.filled).toHaveLength(1))
    await vi.advanceTimersByTimeAsync(400)
    expect(told).toEqual([])
    typed.resolve(); h.typing = undefined
    await settled(requestId)
    await poll()
    expect(told).toEqual([`${requestId}:filled`])
  })

  it('fills in nothing after a no, on the card or where the session is', async () => {
    openTab()
    const process = agent(), first = await ask(process)
    await person({ type: 'decide', requestId: first.requestId, decision: 'reject' })
    const second = await ask(process)
    await h.asks.at(-1)!.reject()
    await poll()
    expect(told).toEqual([`${first.requestId}:rejected`, `${second.requestId}:rejected`])
    expect(h.filled).toEqual([])
  })

  it('says that another request is waiting, not whose or for which website, and takes the next one after it', async () => {
    openTab()
    const process = agent(), first = await ask(process), second = await ask(process) as unknown
    expect(second).toEqual({ status: 'busy', retry: true, error: expect.stringContaining('try again when it is done') })
    expect(JSON.stringify(second)).not.toMatch(new RegExp(`研究助理|登录|${new URL(site).hostname}|${first.requestId}`))
    expect(h.asks).toHaveLength(1)
    await person({ type: 'decide', requestId: first.requestId, decision: 'reject' })
    expect(await ask(process)).toMatchObject({ status: 'pending' })
  })

  it('fills in at once, without asking, for an Agent always allowed', async () => {
    openTab()
    const process = agent(), first = await ask(process)
    expect(h.asks[0]?.view).toMatchObject({ requestId: first.requestId, remember: 'auto' })
    const reply = await allow(first.requestId, true)
    expect(reply.ok && reply.snapshot.items[0]!.grants).toEqual([{ subject: `agent:${agentId}`, level: 'read' }])
    expect(await ask(process)).toMatchObject({ status: 'filled' })
    expect([h.asks.length, h.filled.length]).toEqual([1, 2])
  })

  it('fills in the tab the Agent names, or its own one on that website, never another session\'s', async () => {
    openTab(randomUUID())
    const process = agent()
    expect(await ask(process)).toMatchObject({ status: 'invalid_request', error: expect.stringContaining('no tab of this task') })
    expect(await ask(process, { browserId: 'browser-0' })).toMatchObject({ status: 'invalid_request' })
    openTab(sessionId, 'https://other.example/'); const third = openTab(), fourth = openTab()
    await allow((await ask(process)).requestId)
    expect(h.filled.map(entry => entry.tab)).toEqual([third.tab])
    await allow((await ask(process, { browserId: fourth.browserId })).requestId)
    expect(h.filled.map(entry => entry.tab)).toEqual([third.tab, fourth.tab])
  })

  it('leaves an input the person cannot see to them, with that tab in front', async () => {
    openTab(); const { browserId } = openTab(sessionId, `${site}/unseen`)
    expect(await ask(agent(), { browserId })).toMatchObject({ status: 'invalid_request', error: expect.stringContaining('cannot be seen') })
    expect([h.inFront, h.asks]).toEqual([[browserId], []])
  })

  it.each(['the window', 'its account process'])('cannot be asked for by another machine, whether %s answers that machine', async answers => {
    openTab()
    const caller = { deviceId: device, sessionId, agentId, agentName: 'Agent', sessionTitle: 'Login' }
    const op = { op: 'fill', caller, toolScope: 'gugu', url, fill }
    const handlers = answers === 'the window' ? window.passwordBetaRemoteHandlers() : passwordWindowRelayHandlers()
    for (const payload of [op, { rpc: PASSWORD_AGENT_RPC, user: a, payload: op }])
      expect(await handlers[PASSWORD_AGENT_RPC]!(payload, { request: { user_id: a } } as never)).toMatchObject({ error: { code: 'PASSWORD_UNAVAILABLE' } })
    expect(await waiting()).toEqual([])
  })
})

describe('a Gugu server and a phone of the account ask a computer whose account has its own process', () => {
  const asked = (rpc: string, payload: unknown, user = a) => passwordWindowRelayHandlers()[rpc]!(JSON.parse(JSON.stringify(payload)), { request: { user_id: user } } as never) as Promise<{ result?: unknown; error?: { code?: unknown } }>
  const typed: { account: string; password: string }[] = [], elsewhere = randomUUID()
  /** The Agent's tools on that server, and what its own browser is given to type. */
  const server = () => createServerPasswordAgent({
    ownerId: async () => a, thisDevice: async () => elsewhere, desktops: async () => [device],
    call: (_device, payload) => asked(PASSWORD_AGENT_RPC, payload), describe: () => ({ agentName: '服务器上的助理', sessionTitle: '登录' }),
    deliver: async (_session, requestId, status) => { told.push(`${requestId}:${status}`) }, deliverSave: async (_session, requestId, status) => { told.push(`${requestId}:${status}`) },
    home: () => h.root, runs: null, privateLogin: async (_session, { account, password }) => { typed.push({ account, password }); return { status: 'submitted_unconfirmed' } },
  })
  const signIn = async (agentThere: ReturnType<typeof server>) => {
    const { items } = await agentThere.list(context) as { items: { credentialId: string }[] }
    return agentThere.request(context, new AbortController().signal, { credentialId: items[0]!.credentialId, url, fill }) as Promise<{ requestId: string; status: string }>
  }
  beforeEach(() => { typed.length = 0 })

  it('signs in on that server after the person\'s yes here, and not after a no', async () => {
    const there = server(), first = await signIn(there)
    expect(first.status).toBe('pending')
    expect(await waiting()).toEqual([first.requestId])
    await person({ type: 'decide', requestId: first.requestId, decision: 'reject' }); await poll()
    await expect(there.start(context, first.requestId)).rejects.toThrow()
    const second = await signIn(there)
    await person({ type: 'decide', requestId: second.requestId, decision: 'allow_once' }); await poll()
    expect(told).toEqual([`${first.requestId}:rejected`, `${second.requestId}:approved`])
    expect(await there.start(context, second.requestId)).toEqual({ status: 'submitted_unconfirmed' })
    expect(typed).toEqual([{ account: 'tomsmith', password: 'canary-pass' }])
  })

  it('saves what an Agent on that server proposes, filled in on a phone', async () => {
    const saving = await server().save(context, { origin: 'https://new.example', account: 'dora' }) as { requestId: string; status: string }
    expect(saving.status).toBe('pending')
    const { saveKey } = h.asks.at(-1)!.view as { saveKey: string }, replies = await createPasswordCardKey(), nonce = randomUUID()
    const command = { type: 'save', requestId: saving.requestId, origin: 'https://new.example', account: 'dora', password: 'typed-on-a-phone', fields: [] }
    const { result } = await asked(PASSWORD_SAVE_CARD_RPC, { requestId: saving.requestId, sealed: await sealPasswordCard(saveKey, { requestId: saving.requestId, nonce, replyKey: replies.publicKey, command }) })
    expect(await openPasswordCard(replies, (result as { sealed: string }).sealed)).toMatchObject({ nonce, reply: { ok: true } })
    await poll()
    expect(told).toEqual([`${saving.requestId}:saved`])
  })

  it('is told no when it is signed in as somebody else, when another account is shown, and while the window is away', async () => {
    const list = { op: 'list', caller: { deviceId: randomUUID(), sessionId, agentId, agentName: 'Agent', sessionTitle: 'Login' } }
    const no = { error: { code: 'PASSWORD_UNAVAILABLE', message: expect.any(String) } }
    expect(await asked(PASSWORD_AGENT_RPC, list)).toMatchObject({ result: [{ hasPassword: true }] })
    expect(await asked(PASSWORD_AGENT_RPC, list, b)).toEqual(no)
    // Nobody is there to answer: the Agent on that server hears what the person can do about it.
    linked = false
    await expect(server().list(context)).rejects.toThrow('open Gugu on that computer')
    linked = true; await show(b)
    await expect(server().list(context)).rejects.toThrow('open Gugu on that computer')
    expect(await asked(PASSWORD_SAVE_CARD_RPC, { requestId: randomUUID(), sealed: 'x' })).toMatchObject({ error: { code: 'PASSWORD_CARD_UNAVAILABLE' } })
  })
})

describe('a request nobody can answer any more ends at once, and the Agent is told', () => {
  it('when the window shows another account, a request to save too; back again, the old card allows nothing', async () => {
    openTab()
    const process = agent(), { requestId } = await ask(process)
    const saving = await process.save(context, { origin: site, account: 'new' }) as { requestId: string }
    const stays = Promise.withResolvers<void>()
    h.stopping = stays.promise
    await show(b)
    await poll()
    // The account's process is most likely stopping: then its next start tells.
    expect(told).toEqual([])
    stays.resolve()
    await poll()
    expect(told.sort()).toEqual([`${requestId}:invalidated`, `${saving.requestId}:invalidated`].sort())
    await show(a)
    expect(await allow(requestId)).toMatchObject({ ok: false })
    expect(h.filled).toEqual([])
  })

  it('but not while the window is away or shows no account yet: the request goes on', async () => {
    openTab()
    const { requestId } = await ask(agent())
    linked = false; await poll()
    linked = true; shown = null; await poll()
    expect(told).toEqual([])
    shown = a
    await allow(requestId); await poll()
    expect(told).toEqual([`${requestId}:filled`])
  })

  it('when Gugu was restarted and knows neither the request to fill nor the one to save', async () => {
    openTab()
    const process = agent(), { requestId } = await ask(process)
    const saving = await process.save(context, { origin: site, account: 'new' }) as { requestId: string }
    linked = false; await window.passwordVaultOwnerChanged(b); await window.passwordVaultOwnerChanged(a); linked = true
    await poll()
    expect(told.sort()).toEqual([`${requestId}:invalidated`, `${saving.requestId}:invalidated`].sort())
  })

  it('when its tab is gone: closed, or the window reloaded', async () => {
    const other = openTab(sessionId, 'https://other.example/'), tab = openTab(), process = agent(), { requestId } = await ask(process)
    other.close(); await poll()
    expect(told).toEqual([])
    tab.close(); await poll()
    expect(told).toEqual([`${requestId}:invalidated`])
    expect(await waiting()).toEqual([])
    // Nothing is left in the way of the next one.
    openTab()
    expect(await ask(process)).toMatchObject({ status: 'pending' })
  })

  it('when the account\'s process is gone: its card goes, and the next process can ask', async () => {
    openTab()
    const { requestId } = await ask(agent())
    window.passwordAccountProcessLost(b)
    expect(await waiting()).toEqual([requestId])
    window.passwordAccountProcessLost(a)
    expect(await waiting()).toEqual([])
    expect(await ask(agent())).toMatchObject({ status: 'pending' })
  })

  it('when the window never comes back, once the request itself has run out', async () => {
    openTab()
    const { requestId } = await ask(agent()), { expiresAt } = h.asks[0]!.view
    linked = false
    await vi.advanceTimersByTimeAsync(expiresAt - Date.now() - 1_000)
    expect(told).toEqual([])
    await vi.advanceTimersByTimeAsync(8_000)
    expect(told).toEqual([`${requestId}:expired`])
  })
})
