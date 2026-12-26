import type { GuguMcpContext } from '../acp-engine-utils'
import { passwordNativeMcpIdentity } from '../mcp/password-native-identity'
import type { PasswordApproval, PasswordSaveRequest } from '@gugu/core/shared/passwordBetaProtocol'
import { openPasswordRequest, unlessStopping } from './beta-messages'
import type { SaveProposal } from './beta-save'
import { httpsOrigin } from './schema'
import { PASSWORD_DESKTOP_AWAY, PasswordAccountNotShownError, PasswordDesktopAwayError, releasedSchema, serverDeliveryKey, type RemoteCaller, type RemoteOp, type WindowFill, type WindowRun } from './server-delivery'
import { openSealed } from './sync-crypto'
import { searchCredentials, type AgentCredential, type CredentialSearch } from './beta-agent-view'
import type { FillInput } from './beta-runtime-port'
import type { RunInput } from './beta-run'
import { createAccountPasswordRuns, type AccountRunHost } from './account-runs'

/** Polled while the person may still answer the card on their desktop. */
const POLL_MS = 3_000
const POLL_FOR_MS = 31 * 60_000
type Selection = { account: string; password: string }
export interface ServerPasswordHost {
  ownerId(): Promise<string | null>
  thisDevice(): Promise<string>
  /** The account's desktops that may keep the vault, likeliest first. */
  desktops(): Promise<string[]>
  call(deviceId: string, payload: RemoteOp | WindowFill | WindowRun, signal?: AbortSignal): Promise<{ result?: unknown; error?: { code?: unknown } }>
  describe(ownerId: string, agentId: string, sessionId: string): { agentName: string; sessionTitle: string }
  deliver(sessionId: string, requestId: string, status: string): Promise<void>
  deliverSave(sessionId: string, requestId: string, status: string, credentialId?: string): Promise<void>
  /** What a password_run needs here (account-runs.ts); null on a server, which runs none. */
  runs: Omit<AccountRunHost, 'ask'> | null
  /** This server's private home: the delivery key lives there. */
  home(): string
  /** Signs in in a browser of this server's own; null on a personal computer: its window fills in the Agent's own tab. */
  privateLogin: ((sessionId: string, input: { url: string; origin: string; selection: Selection; account: string; password: string; signal: AbortSignal }) =>
    Promise<{ status: string; error?: string }>) | null
}
const unavailable = () => new Error('password_server_unavailable')

/**
 * The password tools on a Gugu server (「本机送」, server-delivery.ts), and in a computer's account process, whose window
 * keeps the vault and the Agent's tabs, and runs its commands (account-runs.ts): the same Agent surface as on a desktop, each step
 * answered by the account's desktop that keeps the vault. The request is opened in the Agent's own session here; the
 * outcome is polled from the desktop and told to that session like a local one.
 */
export function createServerPasswordAgent(host: ServerPasswordHost) {
  let desktop: { id: string; until: number } | undefined
  const logins = new Map<string, { desktop: string; caller: RemoteCaller; page?: { url: string; origin: string; selection: Selection } }>()
  // Only a server's Agent acts on an approval (start); a window fills in at once, so there the outcome is what follows.
  const waiting = host.privateLogin ? ['pending'] : ['pending', 'approved', 'running']
  const saves = new Map<string, { desktop: string; caller: RemoteCaller }>()

  async function caller(context: GuguMcpContext): Promise<RemoteCaller> {
    const identity = passwordNativeMcpIdentity(context), owner = await host.ownerId()
    if (!identity || !owner || identity.ownerId !== owner) throw unavailable()
    const { agentName, sessionTitle } = host.describe(owner, identity.subjectId, identity.sessionId)
    return { deviceId: await host.thisDevice(), sessionId: identity.sessionId, agentId: identity.subjectId, agentName, sessionTitle }
  }
  async function ask<T>(device: string, payload: RemoteOp | WindowFill | WindowRun, signal?: AbortSignal): Promise<T> {
    const reply = await host.call(device, payload, signal).catch((error: unknown) => { throw error instanceof PasswordAccountNotShownError ? error : new PasswordDesktopAwayError() })
    if (reply.error?.code === PASSWORD_DESKTOP_AWAY) throw new PasswordDesktopAwayError()
    if (reply.error || reply.result === undefined) throw unavailable()
    return reply.result as T
  }
  /** The desktop that answers for the vault; found again when it stops answering. */
  async function vault<T>(payload: RemoteOp): Promise<{ device: string; result: T }> {
    if (desktop && desktop.until > Date.now()) {
      try { return { device: desktop.id, result: await ask<T>(desktop.id, payload) } } catch (error) {
        if (error instanceof PasswordAccountNotShownError) throw error
        desktop = undefined
      }
    }
    let refused = false
    for (const id of await host.desktops()) {
      try {
        const result = await ask<T>(id, payload)
        desktop = { id, until: Date.now() + 5 * 60_000 }
        return { device: id, result }
      } catch (error) {
        // The window of this computer shows another account: said to the Agent as it is, no other desktop asked.
        if (error instanceof PasswordAccountNotShownError) throw error
        refused ||= !(error instanceof PasswordDesktopAwayError)
      }
    }
    throw refused ? unavailable() : new PasswordDesktopAwayError()
  }
  /** Poll until the person answers (or the desktop ends it), then tell the Agent's session. */
  function watch(read: () => Promise<{ status: string; credentialId?: string }>, done: (value: { status: string; credentialId?: string }) => void, until = Date.now() + POLL_FOR_MS) {
    const tick = async () => {
      try {
        const value = await read()
        if (!waiting.includes(value.status)) return done(value)
      } catch (error) {
        // The window shows another account now: what this one had open there ended with the switch.
        if (error instanceof PasswordAccountNotShownError) { await unlessStopping(); return done({ status: 'invalidated' }) }
        // Offline for a moment, or starting: keep polling.
      }
      if (Date.now() > until) return done({ status: 'expired' })
      setTimeout(() => void tick(), POLL_MS).unref?.()
    }
    setTimeout(() => void tick(), POLL_MS).unref?.()
  }

  /** The request waits for the person where the Agent's session is; its outcome is told there. */
  async function openRequest(device: string, who: RemoteCaller, view: PasswordApproval, until?: number) {
    const { requestId } = view
    const reject = () => ask(device, { op: 'reject', caller: who, requestId }).then(() => {})
    try { await openPasswordRequest(view, reject) } catch (error) { await reject().catch(() => {}); throw error }
    watch(() => ask<{ status: string }>(device, { op: 'status', caller: who, requestId }),
      ({ status }) => { void host.deliver(who.sessionId, requestId, status).catch(() => {}) }, until)
  }
  async function status(context: GuguMcpContext, requestId: string) {
    const who = await caller(context), login = logins.get(requestId)
    if (!login || login.caller.sessionId !== who.sessionId) throw unavailable()
    return { status: (await ask<{ status: string }>(login.desktop, { op: 'status', caller: who, requestId })).status }
  }

  const runs = host.runs && createAccountPasswordRuns({ ...host.runs, ask: async payload => ask(await host.thisDevice(), payload) })

  return Object.freeze({
    async run(context: GuguMcpContext, input: RunInput) {
      if (!runs) return { status: 'not_available', retry: false, error: 'password_run works only for agents on a desktop computer, not on a Gugu server.' }
      return runs.request(await caller(context), passwordNativeMcpIdentity(context)!.toolScope, input)
    },
    async list(context: GuguMcpContext, search: CredentialSearch = {}) {
      // The desktop answers with this Agent's view of every credential; the search runs here, the same as on a desktop.
      return searchCredentials((await vault<AgentCredential[]>({ op: 'list', caller: await caller(context) })).result, search)
    },
    async request(context: GuguMcpContext, _lifetime: AbortSignal, input: FillInput) {
      if (!host.privateLogin) {
        const who = await caller(context), { toolScope } = passwordNativeMcpIdentity(context)!
        const { view, ...result } = await ask<{ requestId?: string; status: string; view?: PasswordApproval }>(who.deviceId, { op: 'fill', caller: who, toolScope, ...input })
        if (result.requestId) logins.set(result.requestId, { desktop: who.deviceId, caller: who })
        if (view) await openRequest(who.deviceId, who, view, view.expiresAt)
        return result
      }
      // A server's browser takes a login for now: 账号 and 密码 into one form, from the credential of that website.
      const account = input.fill.filter(entry => !entry.code && ['账号', 'account', 'username', '用户名'].includes(entry.field.trim().toLowerCase()))
      const password = input.fill.filter(entry => !entry.code && ['密码', 'password'].includes(entry.field.trim().toLowerCase()))
      if (!input.credentialId || input.fill.length !== 2 || account.length !== 1 || password.length !== 1)
        return { status: 'invalid_request', retry: false, error: 'On a Gugu server, password_fill signs in: credentialId, and fill with exactly 账号 and 密码.' }
      const selection: Selection = { account: account[0]!.into, password: password[0]!.into }
      const who = await caller(context)
      let origin: string
      try { origin = httpsOrigin(new URL(input.url).origin) } catch { throw unavailable() }
      const { device, result } = await vault<{ requestId: string; status: string; view: PasswordApproval }>({ op: 'request', caller: who, credentialId: input.credentialId, origin })
      logins.set(result.requestId, { desktop: device, caller: who, page: { url: input.url, origin, selection } })
      if (result.status === 'pending') await openRequest(device, who, result.view)
      return { requestId: result.requestId, status: result.status }
    },
    status,
    async start(context: GuguMcpContext, requestId: string) {
      // Filled in by the window when the person allowed it: as in a window of one process, this reads the result.
      if (!host.privateLogin) return status(context, requestId)
      const who = await caller(context), login = logins.get(requestId)
      if (!login?.page || login.caller.sessionId !== who.sessionId || login.caller.agentId !== who.agentId) throw unavailable()
      logins.delete(requestId)
      const key = await serverDeliveryKey(host.home())
      const { sealed } = await ask<{ sealed: string }>(login.desktop, { op: 'release', caller: who, requestId, serverKey: key.publicKey })
      const opened = await openSealed(key, sealed)
      let secrets: { account: string; password: string }
      try { secrets = releasedSchema.parse(JSON.parse(opened.toString('utf8'))) } finally { opened.fill(0); key.secretKey.fill(0) }
      const outcome = await host.privateLogin(who.sessionId, { ...login.page,
        account: secrets.account, password: secrets.password, signal: AbortSignal.timeout(120_000) }).catch(() => ({ status: 'unavailable', error: undefined }))
      return { status: outcome.status, ...(outcome.error ? { error: outcome.error } : {}) }
    },
    async save(context: GuguMcpContext, input: SaveProposal & { origin: string; credentialId?: string }) {
      const who = await caller(context)
      const { device, result } = await vault<{ requestId?: string; status: string; credentialId?: string; view?: PasswordSaveRequest }>({ op: 'save', caller: who,
        origin: input.origin, credentialId: input.credentialId, name: input.name, account: input.account, accountSecret: input.accountSecret, password: input.password, fields: input.fields })
      if (result.status !== 'pending' || !result.requestId || !result.view) return { status: result.status, ...(result.credentialId ? { credentialId: result.credentialId } : {}) }
      const requestId = result.requestId
      saves.set(requestId, { desktop: device, caller: who })
      await openPasswordRequest({ ...result.view, ...(input.hint ? { hint: input.hint } : {}), ...(input.help ? { help: input.help } : {}) },
        () => ask(device, { op: 'reject', caller: who, requestId }).then(() => {}))
      watch(() => ask<{ status: string; credentialId?: string }>(device, { op: 'saveStatus', caller: who, requestId }),
        ({ status, credentialId }) => { void host.deliverSave(who.sessionId, requestId, status, credentialId).catch(() => {}) })
      return { requestId, status: 'pending' }
    },
    async saveStatus(context: GuguMcpContext, requestId: string) {
      const who = await caller(context), save = saves.get(requestId)
      if (!save || save.caller.sessionId !== who.sessionId) throw unavailable()
      return ask<{ status: string; credentialId?: string }>(save.desktop, { op: 'saveStatus', caller: who, requestId })
    },
  })
}
