import { PASSWORD_SAVE_CARD_RPC } from '@gugu/core/shared/passwordCardCipher'
import { passwordSaveCardHandler } from './save-card-host'
import { PasswordSaveError } from './save-error'
import { app, ipcMain, type BrowserWindow } from 'electron'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { passwordGrantLevel, type PasswordUiCommand, type PasswordUiReply, type PasswordSnapshot } from '@gugu/core/shared/passwordBetaProtocol'
import { privatePasswordVaultDirectory, PASSWORD_VAULT_STORAGE } from '@gugu/core/local/state/protectedPrivateStorage'
import { protectedPrivateStorageStatus } from '@gugu/core/local/state/agentFileBoundary'
import { createBetaPasswordAccess } from '../permissions/password-beta-access'
import { parsePermissionPolicy, type PermissionPolicy } from '../permissions/rules'
import { decidePasswordUsePermission } from '../permissions/password-policy'
import { createLogger } from '../lib/logger'
import { passwordNativeMcpIdentity, type PasswordIdentity } from '../mcp/password-native-identity'
import type { GuguMcpContext } from '../acp-engine-utils'
import { createVaultStorage } from './host'
import { systemVaultKeyProtector } from './system-keys'
import { VaultError, type CredentialGrant } from './contracts'
import { KeyTries } from './key-tries'
import { httpsOrigin } from './schema'
import { passwordGrantSubjects, passwordRequestPresentation, windowWorkspaceRequest } from '../sessionpage/host-api/password-vault'
import { BetaPasswordLogin } from './beta-login'
import { unlessStopping } from './beta-messages'
import { BetaPasswordSaves, type SaveProposal, type SaveResult } from './beta-save'
import { SyncError, VaultSync, syncDirectory, type SyncView } from './sync'
import { sealTo } from './sync-crypto'
import { BetaRemoteLogins } from './beta-remote'
import { BetaPasswordRuns, type BetaRunHost, type RunInput } from './beta-run'
import { PASSWORD_AGENT_RPC, remoteOpSchema, passwordVaultUnavailable, windowFillSchema, windowHostSchema, windowRelaySchema, windowRunSchema, type RemoteCaller, type RemoteOp, type WindowHost, type WindowRun } from './server-delivery'
import { agentCredential, planAgentSave, searchCredentials, type CredentialSearch } from './beta-agent-view'
import type { FillInput } from './beta-runtime-port'
import { PasswordAccountLifetime } from './account-lifetime'
import { createVaultPulling } from './pulling'
import type { LocalPasswordVault } from './service'

export const PASSWORD_UI_CHANNEL = 'gugu:password-beta-ui'
const PASSWORD_CHANGED_CHANNEL = 'gugu:password-beta-changed'
interface NativeHost { window(): BrowserWindow | null; account(): Promise<string | null>; device(): string | null | Promise<string | null>;
  deliver(sessionId: string, requestId: string, status: string): Promise<void>;
  deliverSave(sessionId: string, requestId: string, status: SaveResult, credentialId?: string): Promise<void>;
  runCommand: BetaRunHost['execute']
  runRefusal: BetaRunHost['refusal']
  deliverRun: BetaRunHost['deliver']
  readPolicy(ownerId: string, signal: AbortSignal): Promise<PermissionPolicy>
  /** System owner verification (Touch ID or login password) through the native helper. */
  verifyOwner(reason: string): Promise<void>
  /** Signed-in identity-schema RPC for vault sync; throws the backend error (with its SQLSTATE `code`). */
  rpc(name: string, args: Record<string, unknown>): Promise<unknown>
  /** Is the person at this machine: used in the last half minute, idle but unlocked, or locked. */
  presence(): 'active' | 'idle' | 'locked'
  /** A system notification that brings the window forward when clicked; nothing when the window already has focus. */
  notify(title: string, body: string): void
  /** The owner's vault change hint (`vault` on the owner's events topic): `changed` on each hint and (re)subscription.
   * Its stop settles once the channel has left (the same topic subscribed again before that would get the leaving one). */
  changes(ownerId: string, changed: () => void): Promise<() => Promise<void>>
  /** The person may be at this machine now (Gugu came to the front, the screen was unlocked). Returns its stop. */
  atMachine(listener: () => void): () => void }
type Account = Awaited<ReturnType<typeof createAccount>>
let native: NativeHost | undefined
const unavailable = () => new VaultError('UNAVAILABLE')
const accounts = new PasswordAccountLifetime<Account>({
  currentOwner: async () => {
    const owner = await native?.account()
    if (owner && !/^[a-f0-9-]{36}$/i.test(owner)) throw unavailable()
    return owner ?? null
  },
  create: owner => { if (!native) throw unavailable(); return createAccount(owner, native) },
  invalidate(value) {
    value.controller.abort(); value.login.invalidate(); value.saves.invalidate(); value.remote.invalidate(); value.runs.invalidate()
    value.sync.sealAdmission()
  },
  async dispose(value) {
    // Each is ended whatever became of the one before it.
    try { await value.pull.stop() } finally { try { await value.vault.dispose() } finally { await value.sync.close() } }
  },
  unclean: error => createLogger('password-vault').error({ code: error instanceof VaultError ? error.code : 'unknown' }, 'password vault of an account that was left did not end cleanly'),
  unavailable,
})
const person = Object.freeze({})
const changed = () => {
  const window = native?.window()
  if (window && !window.isDestroyed()) window.webContents.send(PASSWORD_CHANGED_CHANNEL)
}
async function createAccount(ownerId: string, host: NativeHost) {
  const controller = new AbortController(), root = join(privatePasswordVaultDirectory(), ownerId)
  const assertCurrent = () => { controller.signal.throwIfAborted(); if (accounts.isClosing(ownerId) || accounts.current && accounts.current.ownerId !== ownerId) throw unavailable() }
  const protection = async () => { if ((await protectedPrivateStorageStatus(PASSWORD_VAULT_STORAGE)).status !== 'ready') throw unavailable() }
  await protection()
  const access = createBetaPasswordAccess({ signal: controller.signal,
    readPolicy: async (owner, signal) => {
      if (await host.account() !== ownerId || owner !== ownerId) throw unavailable()
      assertCurrent()
      return host.readPolicy(owner, signal)
    } })
  const deviceId = await host.device()
  if (!deviceId) throw unavailable()
  const describe = (agentId: string, sessionId: string) => passwordRequestPresentation(ownerId, agentId, sessionId)
  /** This vault closing ends what is open: that is told only by a process that stays. */
  const told = <A extends unknown[]>(deliver: (...outcome: A) => Promise<void>) => async (...outcome: A) => {
    if (controller.signal.aborted) await unlessStopping()
    await deliver(...outcome)
  }
  const login = new BetaPasswordLogin({ ownerId, deviceId, signal: controller.signal, access, assertCurrent, changed, describe,
    subjects: (agentId, sessionId) => passwordGrantSubjects(ownerId, agentId, sessionId), denied: () => false, deliver: told(host.deliver),
    remember: async ({ credentialId, origin, subject, values }) => {
      const items = await credentials({ vault, sync })
      const item = items.find(entry => entry.reference.id === credentialId)
      if (credentialId && !item) return
      const pick = (key: string) => values.find(entry => entry.key === key)
      // Blank keeps a stored value; a value typed on the card replaces it or is added under its name.
      const fields = [...(item?.fields ?? []).map(field => ({ id: field.id, name: field.name, value: pick(field.id)?.value ?? '', secret: pick(field.id)?.secret ?? field.secret })),
        // The person's own items (「+ 添加一项」) are fields whatever their name; only typed values named 账号/密码 are those.
        ...values.filter(entry => (entry.key.startsWith('extra:') || entry.key.startsWith('typed:') && !['账号', '密码'].includes(entry.name)) && entry.value)
          .map(entry => ({ id: randomUUID(), name: entry.name, value: entry.value, secret: entry.secret }))]
      const readField = (key: string, name: string) => pick(key) ?? values.find(entry => entry.key.startsWith('typed:') && entry.name === name)
      const account = readField('account', '账号'), password = readField('password', '密码')
      const sites = item ? (item.origin === origin || item.sites.includes(origin) ? item.sites : [...item.sites, origin]) : []
      const grant = subject ? { subject, level: 'read' as const } : undefined
      const saved = await vault.save(person, randomUUID(), { origin: item?.origin ?? origin, ...(item ? {} : { name: new URL(origin).hostname }), account: account?.value ?? '',
        accountSecret: account?.secret ?? item?.accountSecret ?? false, password: password?.value ?? '', fields, sites }, item?.reference, item ? undefined : grant)
      if (item && grant && !saved.grants.some(entry => entry.subject === grant.subject)) await vault.setGrants(person, saved.reference, [...saved.grants, grant])
      changed()
    } })
  const saves = new BetaPasswordSaves({ deviceId, changed, describe, deliver: told(host.deliverSave) })
  const remote = new BetaRemoteLogins({ deviceId, changed })
  const runs = new BetaPasswordRuns({ deviceId, changed, describe, execute: host.runCommand, refusal: host.runRefusal, deliver: told(host.deliverRun),
    release: (reference, name, audit) => vault.releaseForRun(reference, name, audit),
    // The owner's rules for password use, read fresh each time, as filling a page reads them.
    denied: async ({ agentId, sessionId, toolScope }) => {
      const installation = await vault.prepareInstallationIdentity()
      assertCurrent(); installation.assertCurrent()
      if (installation.value.status !== 'persisted') throw unavailable()
      const caller = { ownerId, subjectId: agentId, sessionId, installationId: installation.value.installationId, deviceId, toolScope }
      const policy = parsePermissionPolicy(await host.readPolicy(ownerId, controller.signal))
      assertCurrent()
      return decidePasswordUsePermission({ caller, policy, resource: { ownerId, agentOwnerId: ownerId, agentId, sessionId,
        installationId: caller.installationId, deviceId, toolScope } }).effect === 'deny'
    },
    undelivered: (result, error) => createLogger('password-vault').error({ decision: result.decision, code: error instanceof Error ? error.message : 'unknown' },
      'password run result not delivered: the Agent was not told how its request ended') })
  const keys = systemVaultKeyProtector(reason => host.verifyOwner(reason))
  // The vault publishes through this port before each local commit; the engine exists once the vault does.
  const port: { sync?: VaultSync } = {}
  const assertPerson = (value: unknown) => { assertCurrent(); if (value !== person) throw unavailable() }
  const syncRoot = syncDirectory(privatePasswordVaultDirectory(), ownerId), vaultTries = new KeyTries(join(syncRoot, 'vault-key-tries.json'))
  const { vault } = createVaultStorage({ root, accountId: ownerId, installationBinding: app.getPath('userData'),
    sync: { publish: change => port.sync!.publish(change), opened: vault => port.sync!.opened(vault), wrote: vault => port.sync!.wrote(vault) },
    assertLocalPerson: assertPerson, assertOwnedLocalAgent: assertPerson,
    assertPrivateStorageReady: protection, keys: vaultTries.watch(keys),
    invalidate: async event => { login.invalidate(); remote.invalidate(); runs.invalidate(event.credentialId); if (event.reason === 'replaced') changed() },
  }, login.sink, async (operation, signal) => {
    if (await host.account() !== ownerId) throw unavailable()
    const result = await access.acquireFeatureGuard(operation, signal)
    if (result.status !== 'ready') throw unavailable()
    return result
  })
  login.bindVault(vault)
  const sync = port.sync = new VaultSync({ root: syncRoot, ownerId, deviceId, keys, changed, vaultKeyLost: () => vaultTries.lost(),
    rpc: async (name, args) => { assertCurrent(); const currentOwner = await host.account(); assertCurrent(); if (currentOwner !== ownerId) throw unavailable(); return host.rpc(name, args) },
    vault: { syncExport: () => vault.syncExport(person), syncApply: changes => vault.syncApply(person, changes), startEmpty: () => vault.startEmpty(person), setAside: folder => vault.setAside(person, folder) } })
  return { ownerId, deviceId, vault, login, saves, remote, runs, controller, assertCurrent, sync, pull: createVaultPulling(sync, {
    presence: () => host.presence(), notify: (title, body) => host.notify(title, body), changes: changed => host.changes(ownerId, changed),
    atMachine: listener => host.atMachine(listener),
  }, controller.signal) }
}
// Closure waits for the owned vault's pending sync and serialized I/O.
export function closePasswordVaultForAccountClosure(ownerId: string): Promise<void> {
  return accounts.close(ownerId)
}
const MISSING = { none: 'DATA_MISSING', unreached: 'DATA_MISSING_SYNCED', unopened: 'DATA_MISSING_UNOPENED' } as const
/** What is saved here, for every reader: this window, this computer's Agents, another computer and Gugu's own screens.
 * Where the files are gone and the cloud has them, they are brought back first. */
async function credentials({ vault, sync }: { vault: LocalPasswordVault; sync: VaultSync }) {
  const missing = (error: unknown) => error instanceof VaultError && error.code === 'DATA_MISSING'
  try { return await vault.list(person) }
  catch (error) {
    // Nobody was asked who they are for a list: the key store did not open the key.
    if (!missing(error)) throw error instanceof VaultError && error.code === 'CANNOT_UNLOCK' ? new VaultError('SYSTEM_STORAGE_UNAVAILABLE') : error
    const copy = await sync.cloudCopy()
    return vault.list(person).catch((again: unknown) => { throw missing(again) ? new VaultError(MISSING[copy]) : again })
  }
}
async function snapshot(value: Account): Promise<PasswordSnapshot> {
  const items = await credentials(value).catch((error: unknown) => { throw value.sync.view().state === 'lost' ? new VaultError('LOST') : error })
  return { items, approvals: [...value.login.pending(), ...value.remote.pending()], outcomes: [...value.login.outcomes(), ...value.saves.outcomes(), ...value.runs.outcomes()], saves: value.saves.pending(), runs: value.runs.pending(), deviceId: value.deviceId, canReveal: value.vault.canReveal, sync: value.sync.view() }
}
/** A dedicated native renderer IPC. Never uses generic action logging, transcript or device RPC. */
export function installPasswordBetaHost(host: NativeHost): void {
  if (native) return
  native = host
  // `owner`: the account the page shows. Answered only while this window has the same one: a page that already shows
  // another account (it reloaded into it before the window heard) is refused, and reads again when the window has it.
  ipcMain.handle(PASSWORD_UI_CHANNEL, async (event, owner: unknown, command: PasswordUiCommand): Promise<PasswordUiReply> => {
    try {
      const window = host.window()
      if (!window || event.sender !== window.webContents || event.senderFrame !== event.sender.mainFrame) throw unavailable()
      if (typeof owner !== 'string') throw unavailable()
      return await accounts.use(value => invokePasswordCommand(value, command), owner)
    } catch { return { ok: false, code: 'UNAVAILABLE' } }
  })
  app.once('before-quit', () => { if (accounts.current) void accounts.close(accounts.current.ownerId).catch(() => {}) })
}
async function invokePasswordCommand(value: Account, command: PasswordUiCommand): Promise<PasswordUiReply> {
  try {
    switch (command?.type) {
      case 'snapshot': value.pull.soon(); break
      case 'save': await savePasswordPerson(value, command); break
      case 'save-draft': return { ok: true, snapshot: await snapshot(value), draft: value.saves.draft(command.requestId) }
      case 'reject-save': value.saves.reject(command.requestId); break
      case 'delete': await value.vault.delete(person, randomUUID(), command.reference); break
      case 'reveal': return { ok: true, snapshot: await snapshot(value), secrets: await value.vault.reveal(person, command.reference) }
      case 'retry': await value.sync.refresh().catch(() => undefined); break
      case 'start-empty': await startEmpty(value); break
      case 'way-out': await value.sync.takeWayOut(command.way); break
      case 'grants': await value.vault.setGrants(person, command.reference, command.grants); break
      case 'decide': decidePasswordLogin(value, command); break
      default: return await invokePasswordSyncCommand(value, command)
    }
    // Snapshot subscribers read here; broadcasting a read would recursively request another snapshot.
    if (command.type !== 'snapshot') changed()
    return { ok: true, snapshot: await snapshot(value) }
  } catch (error) { return commandFailed(error, value.sync.view()) }
}
/** Keep command data and underlying errors out of both the renderer and logs. */
function commandFailed(error: unknown, sync: SyncView): PasswordUiReply {
  if (error instanceof VaultError && error.code === 'LOST' && sync.state === 'lost') return { ok: false, code: 'LOST', way: sync.way }
  return { ok: false, code: error instanceof VaultError ? error.code : error instanceof SyncError && error.code === 'STALE' ? 'STALE_REFERENCE' : 'UNAVAILABLE' }
}

async function startEmpty({ sync, vault, pull }: Account) {
  // The page shows an earlier answer: the cloud is asked once more before an empty one is made.
  await sync.refresh().catch(() => undefined)
  const copy = await sync.cloudCopy()
  if (copy !== 'none') throw new VaultError(MISSING[copy])
  await vault.startEmpty(person); pull.now()
}

async function savePasswordPerson(value: Account, command: Extract<PasswordUiCommand, { type: 'save' }>) {
  // Completing an Agent's request: a new credential stays writable by that Agent, nobody else gains access.
  const request = command.requestId ? value.saves.open(command.requestId).view : undefined
  if (request && request.credentialId !== command.reference?.id) throw unavailable()
  const creator: CredentialGrant | undefined = request && !command.reference ? { subject: `agent:${request.agent}`, level: 'write' } : undefined
  const write = () => value.vault.save(person, request?.requestId ?? randomUUID(), { origin: command.origin, name: command.name, account: command.account, accountSecret: command.accountSecret,
    password: command.password, fields: (command.fields ?? []).map(field => ({ ...field, secret: field.secret ?? true })), sites: command.sites }, command.reference, creator)
  if (request) await value.saves.saving(request.requestId, write)
  else await write()
  value.pull.now()
}

function decidePasswordLogin(value: Account, command: Extract<PasswordUiCommand, { type: 'decide' }>) {
  if (!['allow_once', 'reject'].includes(command.decision)) throw unavailable()
  if (value.runs.has(command.requestId)) value.runs.decide(command.requestId, command.decision, command.note)
  else if (value.remote.has(command.requestId)) {
    if (command.remember || command.typed?.some(Boolean) || command.extra?.length) throw unavailable()
    value.remote.decide(command.requestId, command.decision)
  } else {
    value.login.decide(command.requestId, command.decision, command.typed, command.remember, command.secret, command.extra)
  }
}

async function invokePasswordSyncCommand(value: Account, command: Extract<PasswordUiCommand, { type: `sync-${string}` }>): Promise<PasswordUiReply> {
  const { sync } = value
  let recovery: { recoveryCode: string } | undefined
  switch (command?.type) {
    case 'sync-approve': await sync.approve(command.deviceId); break
    case 'sync-reject': await sync.reject(command.deviceId); break
    case 'sync-ask-again': await sync.askAgain(); break
    case 'sync-recovery-create': recovery = { recoveryCode: (await sync.createRecovery()).code }; break
    case 'sync-recovery-remove': await sync.removeRecovery(); break
    case 'sync-recovery-skip': await sync.skipRecovery(); break
    case 'sync-recover':
      try { recovery = { recoveryCode: (await sync.recover(command.code)).code } }
      catch (error) { throw error instanceof SyncError && (error.code === 'INVALID' || error.code === 'NOT_MEMBER') ? new VaultError('RECOVERY_INVALID') : error }
      break
    default: throw unavailable()
  }
  changed()
  return { ok: true, snapshot: await snapshot(value), ...recovery }
}

async function findCredential(value: Account, id: string) {
  return (await credentials(value)).find(item => item.reference.id === id)
}

// For an existing credential, only an authorized write that preserves secret fields can bypass the person's form.
async function agentSave(value: Account, caller: { agentId: string; sessionId: string }, subjects: string[], input: SaveProposal & { origin: string; credentialId?: string },
  context: GuguMcpContext | null, remote?: { agentName: string; sessionTitle: string; remote: string }) {
  let origin: string
  try { origin = httpsOrigin(input.origin) } catch { throw new VaultError('INVALID_INPUT') }
  const item = input.credentialId ? await findCredential(value, input.credentialId) : undefined
  if (input.credentialId && (!item || item.origin !== origin)) throw new PasswordSaveError('CREDENTIAL_CHANGED')
  const fields = planAgentSave(item, subjects, input, randomUUID)
  if (item && fields) {
    const saved = await value.vault.save(person, randomUUID(), { origin, name: input.name, account: input.account ?? '', accountSecret: input.accountSecret,
      password: input.password ?? '', fields }, item.reference)
    changed()
    return { status: 'saved' as const, credentialId: saved.reference.id }
  }
  const pending = await value.saves.request(context, caller, origin, item, input, remote)
  return remote ? pending : { requestId: pending.requestId, status: pending.status }
}
/** password_fill for one Agent: which credential it is, then the request on its own tab (beta-login.ts). */
async function agentFill(value: Account, who: () => PasswordIdentity | undefined, subjects: string[], signal: AbortSignal, input: FillInput,
  remote?: { agentName: string; sessionTitle: string }) {
  const items = await credentials(value)
  let item = input.credentialId ? items.find(entry => entry.reference.id === input.credentialId) : undefined
  if (input.credentialId && !item) throw unavailable()
  if (!item) {
    // The page's website picks it: the only one saved for it, or the only one of those usable without asking.
    let origin: string
    try { origin = httpsOrigin(new URL(input.url).origin) } catch { return { status: 'invalid_request', retry: false, error: 'url must be an https page.' } }
    const here = items.filter(entry => entry.origin === origin || entry.sites.includes(origin))
    const usable = here.filter(entry => passwordGrantLevel(entry.grants, subjects))
    item = here.length === 1 ? here[0] : usable.length === 1 ? usable[0] : undefined
    // Several saved: the Agent picks. None: the person fills the values in on the card.
    if (!item && here.length) return { status: 'choose', retry: false, candidates: searchCredentials(here.map(entry => agentCredential(entry, subjects))).items }
  }
  return value.login.request(who, signal, item, input, remote)
}
type Caller = { value: Account; identity: PasswordIdentity; subjects: string[] }
/** One Agent operation, admitted like every other (accounts.use): only for the Agent's own account. */
function asCaller<R>(context: GuguMcpContext, operation: (caller: Caller) => Promise<R>): Promise<R> {
  const identity = passwordNativeMcpIdentity(context)
  if (!identity) return Promise.reject(unavailable())
  return accounts.use(value => operation({ value, identity, subjects: passwordGrantSubjects(value.ownerId, identity.subjectId, identity.sessionId) }), identity.ownerId)
}
/** Agent surface returns metadata/status only. No person evidence or secret-bearing command exists. */
export const passwordBetaAgent = Object.freeze({
  start: (context: GuguMcpContext, requestId: string) => accounts.use(async value => value.login.start(context, requestId)),
  list: (context: GuguMcpContext, search: CredentialSearch = {}) => asCaller(context, async ({ value, subjects }) =>
    searchCredentials((await credentials(value)).map(item => agentCredential(item, subjects)), search)),
  request: (context: GuguMcpContext, signal: AbortSignal, input: FillInput) => asCaller(context, ({ value, subjects }) =>
    agentFill(value, () => passwordNativeMcpIdentity(context), subjects, signal, input)),
  status: (context: GuguMcpContext, requestId: string) => asCaller(context, async ({ value, identity }) =>
    ({ status: value.login.status(requestId, identity.sessionId) })),
  run: (context: GuguMcpContext, input: RunInput) => asCaller(context, async ({ value, identity }) =>
    value.runs.request({ agentId: identity.subjectId, sessionId: identity.sessionId, toolScope: identity.toolScope }, await credentials(value), input)),
  save: (context: GuguMcpContext, input: SaveProposal & { origin: string; credentialId?: string }) => asCaller(context, ({ value, identity, subjects }) =>
    agentSave(value, { agentId: identity.subjectId, sessionId: identity.sessionId }, subjects, input, context)),
  saveStatus: (context: GuguMcpContext, requestId: string) => asCaller(context, async ({ value, identity }) =>
    value.saves.status(requestId, identity.sessionId)),
})

/**
 * The account process of this computer asks the vault for one of its Agents (`password` over the window's own link,
 * foundation/server/window-calls.ts; `account` is that link's): answered as the device RPC above, and only from that account's
 * vault (accounts.use). The link has already refused an account this window does not show (server/ssh-link-ipc.ts).
 * Filling in is asked only here (server-delivery.ts windowFillSchema): the Agent's tab is this window's.
 */
export async function answerPasswordWindowCall(payload: unknown, account: string): Promise<{ result?: unknown; error?: unknown }> {
  const relayed = windowRelaySchema.safeParse(payload)
  // Another machine of the account: only what its device RPC takes, and only for the account whose process passed it on.
  if (relayed.success) return relayed.data.user !== account ? passwordVaultUnavailable()
    : passwordBetaRemoteHandlers()[relayed.data.rpc](relayed.data.payload, { request: { user_id: account } })
  const run = windowRunSchema.safeParse(payload)
  if (run.success) try { return { result: await answerWindowRun(run.data, account) } } catch { return passwordVaultUnavailable() }
  const host = windowHostSchema.safeParse(payload)
  if (host.success) return answerWindowHost(host.data, account)
  const asked = windowFillSchema.safeParse(payload)
  if (!asked.success) return passwordBetaRemoteHandlers()[PASSWORD_AGENT_RPC](payload, { request: { user_id: account } })
  const { op: _op, caller: { agentId, sessionId, agentName, sessionTitle }, toolScope, ...input } = asked.data
  const identity = Object.freeze({ ownerId: account, subjectId: agentId, sessionId, toolScope })
  try {
    return { result: await accounts.use(value => agentFill(value, () => identity, [`agent:${agentId}`], value.controller.signal, input, { agentName, sessionTitle }), account) }
  } catch { return passwordVaultUnavailable() }
}
/** A session of the account's process may take this long to say whether it may still run a command. */
const RUN_CHECK_MS = 10_000
/** password_run for an Agent of that process (account-runs.ts @@@password-run-in-window): the same runs as this window's own
 * Agents had, but its session is there. So there it is asked whether it may run, when it asks and once the person allowed it. */
function answerWindowRun(asked: WindowRun, account: string): Promise<unknown> {
  const { requestId, caller: { sessionId, agentId, agentName, sessionTitle } } = asked
  return accounts.use(async value => {
    const { runs, controller } = value
    switch (asked.op) {
      case 'run': {
        const { op: _op, requestId: _requestId, caller: _caller, toolScope, ...input } = asked
        const refusal = (start: boolean) => settledWithin(windowWorkspaceRequest()?.passwordRun({ requestId, sessionId, start }), RUN_CHECK_MS)
        return runs.request({ agentId, sessionId, toolScope }, await credentials(value), input, { requestId, agentName, sessionTitle, refusal })
      }
      case 'runResult': {
        const ended = await runs.ended(requestId, sessionId)
        // Ended by this vault closing: the Agent's process says so itself, if it stays.
        if (controller.signal.aborted) throw unavailable()
        return ended
      }
      case 'runEnd': runs.endRemote(requestId, sessionId, asked.decision); return {}
    }
  }, account)
}
async function settledWithin(answer: Promise<string | null> | undefined, ms: number): Promise<string | null> {
  const late = Promise.withResolvers<never>(), timer = setTimeout(() => late.reject(new Error()), ms)
  try {
    const refused = await Promise.race([answer, late.promise])
    if (refused === null || typeof refused === 'string') return refused
  } catch { /* Said below, whatever it was. */ } finally { clearTimeout(timer) }
  throw new Error('The session could not be asked whether it may run this command.')
}
/** The link to that account's process is gone, and with it the Agents whose unanswered fills and runs wait here. */
export function passwordAccountProcessLost(account: string): void {
  if (accounts.current?.ownerId !== account) return
  accounts.current.login.processLost()
  accounts.current.runs.invalidate()
}

/**
 * The window's account changed (a switch, a sign-out): the open vault of the account that left drops its keys and
 * stops following it at once, as a lock does. It opens again, from the keychain, when that account is shown and used.
 */
let shownOwner: string | null | undefined
export async function passwordVaultOwnerChanged(owner: string | null): Promise<void> {
  if (owner === shownOwner) return
  shownOwner = owner
  await accounts.release(owner)
  // A page that read before this window had its account was refused (owner check above): it reads again now.
  changed()
}

// Device RPC requires the same owner and a machine-independent Agent grant. Project grants stay local.
export function passwordBetaRemoteHandlers() {
  return {
    [PASSWORD_SAVE_CARD_RPC]: passwordSaveCardHandler((owner, operation) => accounts.use(value => operation({ saves: value.saves,
      items: () => credentials(value), invoke: command => invokePasswordCommand(value, command) }), owner)),
    [PASSWORD_AGENT_RPC]: async (payload: unknown, ctx: { request: { user_id: string } }) => {
      try {
        const op = remoteOpSchema.parse(payload)
        return await accounts.use(value => answerRemote(value, op), ctx.request.user_id)
      } catch { return passwordVaultUnavailable() }
    },
  }
}
/** One remote Agent operation for the account it was asked for, inside its admission (accounts.use). */
async function answerRemote(value: Account, op: RemoteOp): Promise<{ result: unknown } | ReturnType<typeof passwordVaultUnavailable>> {
  const caller: RemoteCaller = op.caller, subjects = [`agent:${caller.agentId}`]
  switch (op.op) {
    case 'list': return { result: (await credentials(value)).map(item => agentCredential(item, subjects)) }
    case 'request': {
      const item = await findCredential(value, op.credentialId)
      if (!item || item.origin !== httpsOrigin(op.origin)) return passwordVaultUnavailable()
      return { result: value.remote.request(caller, item, !!passwordGrantLevel(item.grants, subjects)) }
    }
    // A request this desktop does not know ended with the Gugu that knew it (restarted since): said as such, not as a failure.
    case 'status': return { result: { status: value.login.has(op.requestId) ? value.login.status(op.requestId, caller.sessionId)
      : value.remote.has(op.requestId) ? value.remote.status(op.requestId, caller) : 'invalidated' } }
    case 'release': return { result: { sealed: await value.remote.release(op.requestId, caller, item =>
      value.vault.releaseToServer(item.reference, plain => sealTo(op.serverKey, plain), { agentId: caller.agentId, sessionId: caller.sessionId, requestId: op.requestId })) } }
    case 'save': {
      const { op: _op, caller: _caller, ...input } = op
      // The server opens the request in its own session; this desktop keeps the proposal for the person's form.
      return { result: await agentSave(value, { agentId: caller.agentId, sessionId: caller.sessionId }, subjects, input, null,
        { agentName: caller.agentName, sessionTitle: caller.sessionTitle, remote: caller.deviceId }) }
    }
    case 'saveStatus': return { result: value.saves.has(op.requestId) ? value.saves.status(op.requestId, caller.sessionId) : { status: 'invalidated' } }
    case 'reject':
      if (value.login.has(op.requestId)) { value.login.status(op.requestId, caller.sessionId); value.login.decide(op.requestId, 'reject') }
      else if (value.remote.has(op.requestId)) { value.remote.status(op.requestId, caller); value.remote.decide(op.requestId, 'reject') }
      else { value.saves.status(op.requestId, caller.sessionId); value.saves.reject(op.requestId) }
      return { result: {} }
  }
}

/** A saved credential as the host's own screens show it: never a secret value. */
interface HostCredential { id: string; name: string; origin: string; sites: readonly string[]; account?: string; maskedAccount: string }
/** Whether a credential is for `site` (a bare hostname): its own website or one of its other sites, subdomains included. */
const credentialServes = (item: { origin: string; sites: readonly string[] }, site: string) =>
  [item.origin, ...item.sites].some(origin => { const host = new URL(origin).hostname; return host === site || host.endsWith(`.${site}`) })

// Native host consumers use the person's access; only the host receives secret values. `owner`: the account whose process
// asks (answerPasswordWindowCall); without it, the account shown.
const vaultForHost = (owner?: string) => Object.freeze({
  async list(site?: string): Promise<HostCredential[]> {
    return accounts.use(async value => (await credentials(value))
      .filter(item => site === undefined || credentialServes(item, site))
      .map(item => ({ id: item.reference.id, name: item.name, origin: item.origin, sites: item.sites, ...(item.account !== undefined ? { account: item.account } : {}), maskedAccount: item.maskedAccount })), owner)
  },
  async save(input: { origin: string; name: string; account: string; password: string }, credentialId?: string): Promise<string> {
    return accounts.use(async value => {
      const previous = credentialId ? await findCredential(value, credentialId) : undefined
      const saved = await value.vault.save(person, randomUUID(), { ...input, fields: previous?.fields.map(field => ({ id: field.id, name: field.name, value: '', secret: field.secret })) ?? [] }, previous?.reference)
      changed()
      return saved.reference.id
    }, owner)
  },
  /** The secret value of a credential the person keeps for `site`, by the websites saved with it; null when there is none. */
  secret: (credentialId: string, site: string): Promise<string | null> => accounts.use(async value => {
    const item = await findCredential(value, credentialId)
    return item && credentialServes(item, new URL(`https://${site}`).hostname) ? value.vault.hostSecret(person, credentialId) : null
  }, owner),
  async remove(credentialId: string): Promise<void> {
    await accounts.use(async value => {
      const item = await findCredential(value, credentialId)
      if (item) { await value.vault.delete(person, randomUUID(), item.reference); changed() }
    }, owner)
  },
})
export const passwordVaultForHost = vaultForHost()

/** The same calls for the app in the account's own process: a refusal goes back as its code alone. */
async function answerWindowHost(asked: WindowHost, account: string): Promise<{ result?: unknown; error?: { code: string } }> {
  const vault = vaultForHost(account)
  try {
    switch (asked.op) {
      case 'hostList': return { result: await vault.list(asked.site) }
      case 'hostSecret': return { result: await vault.secret(asked.credentialId, asked.site) }
      case 'hostSave': return { result: await vault.save(asked.input, asked.credentialId) }
      case 'hostRemove': await vault.remove(asked.credentialId); return { result: null }
    }
  } catch (error) { return { error: { code: error instanceof VaultError ? error.code : 'UNAVAILABLE' } } }
}
