import { randomUUID } from 'node:crypto'
import type { PasswordItem, PasswordSaveDraft, PasswordSaveRequest } from '@gugu/core/shared/passwordBetaProtocol'
import type { GuguMcpContext } from '../acp-engine-utils'
import { openPasswordRequest } from './beta-messages'
import { maskedAccount } from './schema'
import { createPasswordCardKey, type PasswordCardKey } from '@gugu/core/shared/passwordCardCipher'
import { PasswordSaveError } from './save-error'

const unavailable = () => new PasswordSaveError('REQUEST_ENDED')
/** The person may answer later; a proposal is held in memory only, never on disk or in a message. */
const SAVE_REQUEST_TTL_MS = 30 * 60_000
/** What an Agent proposes. A field without a value is one the person fills in; `secret` defaults to true. `hint` and `help`
 * only tell the person what to enter and where to get it (the card shows them). */
export interface SaveProposal { name?: string; account?: string; accountSecret?: boolean; password?: string; fields?: { name: string; value?: string; secret?: boolean }[]
  hint?: string; help?: string }
export type SaveResult = 'saved' | 'rejected' | 'expired' | 'invalidated'
type Pending = { saving?: boolean; key: PasswordCardKey; view: PasswordSaveRequest; draft: PasswordSaveDraft; result: 'pending' | SaveResult; credentialId?: string; timer: ReturnType<typeof setTimeout>; remote?: string }
interface BetaSaveHost {
  deviceId: string
  changed(): void
  describe(agentId: string, sessionId: string): { agentName: string; sessionTitle: string }
  deliver(sessionId: string, requestId: string, status: SaveResult, credentialId?: string): Promise<void>
}

/** An Agent asks; the person fills or checks the values in Settings and saves. The Agent receives only the outcome. */
export class BetaPasswordSaves {
  private readonly requests = new Map<string, Pending>()
  constructor(private readonly host: BetaSaveHost) {}
  has(requestId: string): boolean { return this.requests.has(requestId) }
  pending(): PasswordSaveRequest[] { return [...this.requests.values()].filter(value => value.result === 'pending').map(value => value.view) }
  /** context null: an Agent on one of the account's servers (「本机送」). That server opens the request in its session and polls the outcome. */
  async request(context: GuguMcpContext | null, caller: { agentId: string; sessionId: string }, origin: string, item: PasswordItem | undefined,
    proposal: SaveProposal, remote?: { agentName: string; sessionTitle: string; remote: string }): Promise<{ requestId: string; status: 'pending'; view: PasswordSaveRequest }> {
    // One open request per session: a looping Agent cannot stack requests in front of the person.
    const pending = [...this.requests.values()].find(value => value.result === 'pending' && value.view.sessionId === caller.sessionId)
    if (pending) throw new PasswordSaveError('REQUEST_PENDING', pending.view.requestId)
    const key = await createPasswordCardKey()
    // Key creation yields; another request from this session may have opened meanwhile.
    const concurrent = [...this.requests.values()].find(value => value.result === 'pending' && value.view.sessionId === caller.sessionId)
    if (concurrent) { key.privateKey.fill(0); throw new PasswordSaveError('REQUEST_PENDING', concurrent.view.requestId) }
    const requestId = randomUUID(), presentation = remote ? { agentName: remote.agentName, sessionTitle: remote.sessionTitle } : this.host.describe(caller.agentId, caller.sessionId)
    // The card shows the account the Agent proposed (masked like every stored one), else the stored one.
    const shown = proposal.account ? maskedAccount(proposal.account) : item?.maskedAccount
    const fields = (proposal.fields ?? []).map(field => {
      const stored = item?.fields.find(value => value.name === field.name)
      return { id: stored?.id ?? randomUUID(), name: field.name, value: field.value ?? '', secret: field.secret ?? stored?.secret ?? true }
    })
    // The card is the form: an account and a password unless the Agent proposed only named values (an API key).
    const login = proposal.account !== undefined || proposal.password !== undefined || !fields.length
    const inputs = [...(login ? [{ key: 'account', name: '账号', secret: proposal.accountSecret ?? item?.accountSecret ?? false }, { key: 'password', name: '密码', secret: true }] : []),
      ...fields.map(field => ({ key: field.id, name: field.name, secret: field.secret }))]
    const view: PasswordSaveRequest = { kind: 'save', requestId, origin, ...(item ? { credentialId: item.reference.id } : {}), ...(shown ? { maskedAccount: shown } : {}),
      agent: caller.agentId, ...presentation, sessionId: caller.sessionId, deviceId: this.host.deviceId, expiresAt: Date.now() + SAVE_REQUEST_TTL_MS, inputs, saveKey: key.publicKey,
      ...(proposal.hint ? { hint: proposal.hint } : {}), ...(proposal.help ? { help: proposal.help } : {}) }
    const draft: PasswordSaveDraft = { origin, ...(proposal.name !== undefined ? { name: proposal.name } : {}), account: proposal.account ?? '',
      ...(proposal.accountSecret !== undefined ? { accountSecret: proposal.accountSecret } : {}), password: proposal.password ?? '', fields, agentName: presentation.agentName,
      ...(item ? { credentialId: item.reference.id } : {}) }
    const timer = setTimeout(() => this.finish(requestId, 'expired'), SAVE_REQUEST_TTL_MS)
    timer.unref?.()
    this.requests.set(requestId, { key, view, draft, result: 'pending', timer, ...(remote ? { remote: remote.remote } : {}) })
    if (context) {
      try { await openPasswordRequest(view, () => this.reject(requestId)) }
      catch { this.drop(requestId); throw new PasswordSaveError('CARD_DELIVERY_FAILED') }
    }
    this.host.changed()
    return { requestId, status: 'pending', view }
  }
  /** Person-only: the values the Agent proposed, for the person's own form. */
  draft(requestId: string): PasswordSaveDraft {
    const value = this.open(requestId)
    return { ...value.draft, fields: value.draft.fields.map(field => ({ ...field })) }
  }
  /** Person-only: the request being completed. Throws unless it is still open. */
  open(requestId: string): Pending {
    const value = this.requests.get(requestId)
    if (!value || value.result !== 'pending') throw unavailable()
    return value
  }
  card(requestId: string): Pending {
    const value = this.requests.get(requestId)
    if (!value) throw unavailable()
    return value
  }
  outcomes() { return [...this.requests.values()].filter(value => value.result !== 'pending').map(value => ({ requestId: value.view.requestId, result: value.result })) }
  async saving<T extends { reference: { id: string } }>(requestId: string, write: () => Promise<T>): Promise<T> {
    const value = this.open(requestId)
    if (value.saving) throw new PasswordSaveError('REQUEST_PENDING', requestId)
    value.saving = true; clearTimeout(value.timer)
    try { const saved = await write(); this.complete(requestId, saved.reference.id); return saved }
    finally {
      value.saving = false
      if (value.result === 'pending') value.timer = setTimeout(() => this.finish(requestId, 'expired'), Math.max(0, value.view.expiresAt - Date.now()))
      value.timer.unref?.()
    }
  }
  complete(requestId: string, credentialId: string): void { this.finish(requestId, 'saved', credentialId) }
  reject(requestId: string): void { if (this.open(requestId).saving) throw new PasswordSaveError('REQUEST_PENDING', requestId); this.finish(requestId, 'rejected') }
  status(requestId: string, sessionId: string): { status: string; credentialId?: string } {
    const value = this.requests.get(requestId)
    if (!value || value.view.sessionId !== sessionId) throw unavailable()
    return { status: value.result, ...(value.credentialId ? { credentialId: value.credentialId } : {}) }
  }
  invalidate(): void { for (const [requestId, value] of this.requests) if (value.result === 'pending') this.finish(requestId, 'invalidated') }
  private finish(requestId: string, result: SaveResult, credentialId?: string): void {
    const value = this.requests.get(requestId)
    if (!value || value.result !== 'pending') return
    clearTimeout(value.timer)
    value.result = result
    if (credentialId) value.credentialId = credentialId
    this.wipe(value)
    // Keep only the ephemeral key and outcome until the original deadline, so other screens can see completion.
    value.timer = setTimeout(() => value.key.privateKey.fill(0), Math.max(0, value.view.expiresAt - Date.now()))
    value.timer.unref?.()
    // A server's request: that server polls the outcome and tells its own session.
    if (!value.remote) void this.host.deliver(value.view.sessionId, requestId, result, credentialId).catch(() => {})
    this.host.changed()
  }
  private drop(requestId: string): void {
    const value = this.requests.get(requestId)
    if (!value) return
    clearTimeout(value.timer); this.wipe(value); value.key.privateKey.fill(0); this.requests.delete(requestId)
  }
  private wipe(value: Pending): void {
    value.draft.account = ''; value.draft.password = ''
    for (const field of value.draft.fields) field.value = ''
  }
}
