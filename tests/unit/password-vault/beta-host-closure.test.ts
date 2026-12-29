import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lstat, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes, randomUUID } from 'node:crypto'
import { VaultError, type VaultKeyProtector } from '../../../apps/desktop/electron/password-vault/contracts'
import { PASSWORD_SAVE_CARD_RPC } from '@gugu/core/shared/passwordCardCipher'
import { seal, unseal } from '../../../apps/desktop/electron/password-vault/crypto'
import { createDesktopClosureService } from '../../../apps/desktop/electron/account-closure/service'
import { eraseClosedAccountPasswordData } from '../../../apps/desktop/electron/account-closure/password-data'
import { privatePasswordVaultDirectory } from '@gugu/core/local/state/protectedPrivateStorage'
import { SyncError, VaultSync, syncDirectory, type SyncRpc } from '../../../apps/desktop/electron/password-vault/sync'
import type { PasswordUiCommand } from '@gugu/core/shared/passwordBetaProtocol'
import { BetaPasswordRuns } from '../../../apps/desktop/electron/password-vault/beta-run'
import { LocalPasswordVault } from '../../../apps/desktop/electron/password-vault/service'
import { PASSWORD_AGENT_RPC } from '../../../apps/desktop/electron/password-vault/server-delivery'
import { passwordCloud } from './passwordCloud'
import { passwordCloudMany } from './passwordCloudMany'
import { defaultPermissionPolicy } from '../../../apps/desktop/electron/permissions/rules'

const h = vi.hoisted(() => ({ root: '', handlers: new Map<string, (event: unknown, owner: unknown, command: unknown) => Promise<unknown>>(), keys: undefined as unknown as VaultKeyProtector, logged: vi.fn(),
  told: [] as string[], stopping: undefined as Promise<void> | undefined }))
vi.mock('../../../apps/desktop/electron/lib/logger', () => ({ createLogger: () => ({ info() {}, warn() {}, debug() {}, error: h.logged }) }))
vi.mock('../../../apps/desktop/electron/password-vault/beta-messages', () => ({ unlessStopping: async () => h.stopping, openPasswordRequest: async () => {}, passwordRunStarting: async () => {} }))
vi.mock('electron', () => ({ app: { getPath: () => h.root, once() {} }, ipcMain: { handle: (name: string, callback: (event: unknown, owner: unknown, command: unknown) => Promise<unknown>) => h.handlers.set(name, callback) } }))
vi.mock('../../../apps/desktop/electron/password-vault/system-keys', () => ({ systemVaultKeyProtector: () => h.keys }))
vi.mock('@gugu/core/local/state/agentFileBoundary', async original => ({ ...await original<typeof import('@gugu/core/local/state/agentFileBoundary')>(), protectedPrivateStorageStatus: async () => ({ status: 'ready' }) }))
vi.mock('../../../apps/desktop/electron/permissions/password-beta-access', () => ({ createBetaPasswordAccess: (options: { signal: AbortSignal }) => ({
  acquireFeatureGuard: async () => ({ status: 'ready', signal: options.signal, assertCurrent: () => options.signal.throwIfAborted() }),
}) }))
vi.mock('../../../apps/desktop/electron/session/main/core/sessions/password-beta-presentation', () => ({
  passwordGrantSubjects: () => [], passwordRequestPresentation: () => ({}),
}))
vi.mock('../../../apps/desktop/electron/sessionpage/host-api/password-vault', async original => ({ ...await original<typeof import('../../../apps/desktop/electron/sessionpage/host-api/password-vault')>(),
  windowWorkspaceRequest: () => ({ passwordRun: async () => null }) }))
import type { GuguMcpContext } from '../../../apps/desktop/electron/acp-engine-utils'
import { answerPasswordWindowCall, closePasswordVaultForAccountClosure, installPasswordBetaHost, passwordBetaAgent, passwordBetaRemoteHandlers, PASSWORD_UI_CHANNEL, passwordVaultForHost, passwordVaultOwnerChanged } from '../../../apps/desktop/electron/password-vault/beta-host'

const owners: string[] = [], releases: Array<() => void> = []
const mainFrame = {}, webContents = { mainFrame, send: vi.fn() }
let currentHost: { owner(): string; rpc: SyncRpc }
beforeEach(async () => {
  h.logged.mockClear()
  h.root = await mkdtemp(join(await realpath(tmpdir()), 'beta-host-closure-'))
  vi.stubEnv('GUGU_HOME', h.root)
  const key = randomBytes(32)
  h.keys = { verifyPerson: async () => {}, wrap: async (bytes, binding) => JSON.stringify(seal(key, bytes, binding)),
    unwrap: async (wrapped, binding) => unseal(key, JSON.parse(wrapped), binding) }
})
afterEach(async () => {
  for (const release of releases.splice(0)) release()
  for (const owner of owners.splice(0)) await closePasswordVaultForAccountClosure(owner)
  await rm(h.root, { force: true, recursive: true }); vi.unstubAllEnvs(); vi.restoreAllMocks()
})
function host() {
  let owner = randomUUID(); owners.push(owner)
  const entered = new Map<string, ReturnType<typeof Promise.withResolvers<void>>>(), held = new Map<string, ReturnType<typeof Promise.withResolvers<unknown>>>()
  currentHost = { owner: () => owner, rpc: async () => {
    const actual = owner
    entered.get(actual)?.resolve()
    return held.get(actual)?.promise ?? { initialized: false }
  } }
  installPasswordBetaHost({ window: () => ({ webContents, isDestroyed: () => false }) as never,
    account: async () => currentHost.owner(), device: () => 'controlled-device', deliver: async () => {}, runCommand: async () => ({ exitCode: 0, signal: null, stdout: '', stderr: '' }), runRefusal: async () => null, deliverRun: async () => {}, deliverSave: async (_session, _request, status) => { h.told.push(status) },
    readPolicy: async () => defaultPermissionPolicy(), verifyOwner: async () => {}, presence: () => 'active', notify() {},
    changes: async () => async () => {}, atMachine: () => () => {}, rpc: (name, args) => currentHost.rpc(name, args) })
  const block = (id: string) => {
    const start = Promise.withResolvers<void>(), pending = Promise.withResolvers<unknown>(); entered.set(id, start); held.set(id, pending)
    releases.push(() => pending.resolve({ initialized: false }))
    return { entered: start.promise, release: () => pending.resolve({ initialized: false }) }
  }
  // The page shows the account the window has when it asks (passwordVaultUi.ts).
  const invoke = (command: PasswordUiCommand) => h.handlers.get(PASSWORD_UI_CHANNEL)!({ sender: webContents, senderFrame: mainFrame }, owner, command)
  const snapshot = () => invoke({ type: 'snapshot' })
  const save = () => invoke({ type: 'save', origin: 'https://controlled.invalid', account: 'controlled', password: 'controlled', fields: [], sites: [] })
  return { owner: () => owner, block, invoke, snapshot, save, switchToB: () => { owner = randomUUID(); owners.push(owner); return owner } }
}
describe('real beta-host disposal hook in native owner cleanup', () => {
  it('keeps native erase pending for the original host sync IO and then erases both real A roots', async () => {
    const f = host(), A = f.owner(), blocked = f.block(A)
    expect(await f.snapshot()).toMatchObject({ ok: true }); await blocked.entered
    expect(await f.save()).toMatchObject({ ok: true })
    await new Promise(resolve => setTimeout(resolve, 0))
    const disposed = vi.spyOn(LocalPasswordVault.prototype, 'dispose')
    const secrets = new Map<string, string>(), scope = { ownerId: A, localOperationId: 'controlled' }
    const native = createDesktopClosureService({ profileBinding: h.root, currentOwner: async () => A,
      secrets: { getSecret: async key => secrets.get(key) ?? null, setSecret: async (key, value) => { secrets.set(key, value) } },
      stopOwner: async () => {}, restart: () => {}, steps: [{ name: 'password-data', run: async () => {
        await closePasswordVaultForAccountClosure(A); await eraseClosedAccountPasswordData(privatePasswordVaultDirectory(), A); return true
      } }], retained: async () => [] })
    await native.native.receipt.put(scope, 'controlled'); await native.prepare(scope)
    let erased = false
    const erasing = native.native.eraseLocal(scope).then(value => { erased = true; return value })
    await new Promise(resolve => setImmediate(resolve)); expect(erased).toBe(false); expect(disposed).not.toHaveBeenCalled()
    expect(await readFile(join(syncDirectory(privatePasswordVaultDirectory(), A), 'sync-device.json'), 'utf8')).toContain('controlled-device')
    blocked.release(); expect(await erasing).toMatchObject({ status: 'complete' })
    for (const path of [join(privatePasswordVaultDirectory(), A), syncDirectory(privatePasswordVaultDirectory(), A)])
      await expect(lstat(path)).rejects.toMatchObject({ code: 'ENOENT' })
  })
  it('closing an old A account does not wait for or abort B real host sync', async () => {
    const f = host(), A = f.owner(), a = f.block(A)
    expect(await f.snapshot()).toMatchObject({ ok: true }); await a.entered; a.release()
    const B = f.switchToB(), b = f.block(B)
    expect(await f.snapshot()).toMatchObject({ ok: true }); await b.entered
    await closePasswordVaultForAccountClosure(A)
    expect(await f.snapshot()).toMatchObject({ ok: true })
    expect(await readFile(join(syncDirectory(privatePasswordVaultDirectory(), B), 'sync-device.json'), 'utf8')).toContain('controlled-device')
    b.release(); await closePasswordVaultForAccountClosure(B)
  })
})

describe('a request still open when the vault closes', () => {
  it('is told to its Agent only if this process stays; one that is quitting leaves it to its next start', async () => {
    const f = host(), stays = Promise.withResolvers<void>()
    h.told.length = 0; h.stopping = stays.promise
    const context = { kind: 'social', expectedOwnerUserId: f.owner(), subjectId: randomUUID(), nativeSessionId: randomUUID() } as unknown as GuguMcpContext
    expect(await passwordBetaAgent.save(context, { origin: 'https://controlled.invalid', account: 'new' })).toMatchObject({ status: 'pending' })
    await closePasswordVaultForAccountClosure(f.owner())
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(h.told).toEqual([])
    stays.resolve()
    await vi.waitFor(() => expect(h.told).toEqual(['invalidated']))
  })
})

describe('an account whose vault does not end cleanly', () => {
  /** Its last usage record cannot be written: a file is where their folder was. */
  const unwritable = async (owner: string) => {
    const root = join(privatePasswordVaultDirectory(), owner), audit = join(root, (await readdir(root)).find(name => name.length === 64)!, 'audit')
    await rename(audit, `${audit}-away`); await writeFile(audit, '', { mode: 0o600 })
    return async () => { await rm(audit); await rename(`${audit}-away`, audit) }
  }
  const noted = [{ code: 'AUDIT_FAILED' }, 'password vault of an account that was left did not end cleanly']
  it('has its passwords again when it comes back after a sign-out, without a restart', async () => {
    const f = host(), A = f.owner(), closed = vi.spyOn(VaultSync.prototype, 'close')
    await passwordVaultOwnerChanged(A)
    expect(await f.save()).toMatchObject({ ok: true })
    const mend = await unwritable(A)
    await passwordVaultOwnerChanged(null)
    expect(closed).toHaveBeenCalled(); expect(h.logged).toHaveBeenCalledWith(...noted)
    await mend(); await passwordVaultOwnerChanged(A)
    expect(await f.snapshot()).toMatchObject({ ok: true, snapshot: { items: [expect.objectContaining({ origin: 'https://controlled.invalid' })] } })
    expect(await f.save()).toMatchObject({ ok: true })
  })
  it('does not fail the first use of the next account', async () => {
    const f = host(), A = f.owner()
    expect(await f.save()).toMatchObject({ ok: true })
    await unwritable(A); f.switchToB()
    expect(await f.snapshot()).toMatchObject({ ok: true, snapshot: { items: [] } })
    expect(h.logged).toHaveBeenCalledWith(...noted)
  })
  it('opens for an account whose sign-in was lost while its vault was being opened, once it is signed in again', async () => {
    const f = host(), signedIn = currentHost.owner; let asked = 0
    // Asked when it begins and once the vault is there: that answer is the one lost.
    currentHost.owner = () => { if (++asked === 2) throw new Error('Session permanently lost'); return signedIn() }
    expect(await f.snapshot()).toEqual({ ok: false, code: 'UNAVAILABLE' })
    expect(await f.snapshot()).toMatchObject({ ok: true, snapshot: { items: [] } })
    expect(await f.save()).toMatchObject({ ok: true })
  })
  it.each(['its last record', 'the cleanup of its pages'] as const)('is told to the closing of the account for good (%s), and its sync is ended', async what => {
    const f = host(), A = f.owner(), closed = vi.spyOn(VaultSync.prototype, 'close')
    expect(await f.save()).toMatchObject({ ok: true })
    if (what === 'its last record') await unwritable(A)
    else { const ending = BetaPasswordRuns.prototype.invalidate; let times = 0; vi.spyOn(BetaPasswordRuns.prototype, 'invalidate').mockImplementation(function (this: BetaPasswordRuns, ...args) { if (++times === 2) throw new Error('a page was not cleaned'); return ending.apply(this, args) }) }
    await expect(closePasswordVaultForAccountClosure(A)).rejects.toMatchObject({ code: 'AUDIT_FAILED' })
    expect(closed).toHaveBeenCalled(); expect(h.logged).not.toHaveBeenCalled()
  })
})

describe('passwords whose files are gone from this computer', () => {
  /** An account with one password saved, signed out; its files go; signed in again. */
  const gone = async (cloud?: ReturnType<typeof passwordCloud>, meanwhile = () => {}) => {
    const f = host(), A = f.owner(), folder = join(privatePasswordVaultDirectory(), A)
    if (cloud) currentHost.rpc = cloud.rpc
    const kept = await f.save() as { snapshot: { items: { reference: { id: string } }[] } }; await f.invoke({ type: 'retry' })
    await passwordVaultOwnerChanged(null)
    for (const name of await readdir(folder)) if (name !== 'installation.json') await rm(join(folder, name), { recursive: true })
    meanwhile(); await passwordVaultOwnerChanged(A)
    return { ...f, id: kept.snapshot.items[0]!.reference.id }
  }
  const saved = { ok: true, snapshot: { items: [expect.objectContaining({ origin: 'https://controlled.invalid' })] } }
  it('says so where the cloud never had them, and goes on without them only when told', async () => {
    const f = await gone()
    expect(await f.snapshot()).toEqual({ ok: false, code: 'DATA_MISSING' }); expect(await f.save()).toEqual({ ok: false, code: 'DATA_MISSING' })
    expect(await f.invoke({ type: 'retry' })).toEqual({ ok: false, code: 'DATA_MISSING' })
    expect(await f.invoke({ type: 'start-empty' })).toMatchObject({ ok: true, snapshot: { items: [] } })
    expect(await f.save()).toMatchObject(saved)
  })
  it('asks the cloud once more before it starts empty, and does not when the answer is another one now', async () => {
    const f = await gone(), asked = vi.spyOn(VaultSync.prototype, 'refresh'), copy = vi.spyOn(VaultSync.prototype, 'cloudCopy')
    expect(await f.snapshot()).toEqual({ ok: false, code: 'DATA_MISSING' })
    asked.mockClear(); copy.mockImplementation(async () => { expect(asked).toHaveBeenCalled(); return 'unreached' })
    expect(await f.invoke({ type: 'start-empty' })).toEqual({ ok: false, code: 'DATA_MISSING_SYNCED' })
    copy.mockRestore()
    expect(await f.snapshot()).toEqual({ ok: false, code: 'DATA_MISSING' })
  })
  it('answers with them at once where the cloud has them', async () => {
    const f = await gone(passwordCloud())
    expect(await f.snapshot()).toMatchObject(saved)
  })
  const agent = randomUUID(), session = randomUUID(), site = 'controlled.invalid'
  const input = (credentialId: string) => ({ name: 'Usage', description: 'Reads this month', command: 'curl "$KEY"', cwd: h.root, secrets: [{ env: 'KEY', credentialId }] })
  const elsewhere = { deviceId: randomUUID(), agentId: agent, sessionId: session, agentName: 'Agent', sessionTitle: 'Task' }
  it.each<[string, (owner: string, id: string) => Promise<unknown>]>([
    ['an Agent here that runs a command with one', (owner, id) => passwordBetaAgent.run({ kind: 'social', expectedOwnerUserId: owner, subjectId: agent, nativeSessionId: session } as unknown as GuguMcpContext, input(id))],
    ['an Agent of the account\'s process that does', (owner, id) => answerPasswordWindowCall({ op: 'run', requestId: randomUUID(), caller: elsewhere, toolScope: 'session', ...input(id) }, owner)],
    ['an Agent of another computer that lists them', owner => passwordBetaRemoteHandlers()[PASSWORD_AGENT_RPC]({ op: 'list', caller: elsewhere }, { request: { user_id: owner } })],
    ['an Agent of another computer that asks for one', (owner, id) => passwordBetaRemoteHandlers()[PASSWORD_AGENT_RPC]({ op: 'request', caller: elsewhere, credentialId: id, origin: `https://${site}` }, { request: { user_id: owner } })],
    ['Gugu\'s own screens', () => passwordVaultForHost.list(site)],
  ])('brings them back for whoever reads first: %s', async (_who, read) => {
    const f = await gone(passwordCloud()), found = vi.spyOn(VaultSync.prototype, 'cloudCopy')
    const answer = await read(f.owner(), f.id).then(value => value, (error: { code?: string }) => ({ error: error.code ?? String(error) }))
    expect(found).toHaveBeenCalledOnce(); expect(answer).not.toHaveProperty('error')
  })
  it('says that the cloud will bring them back while it cannot be reached, does not start empty then, and has them at a retry', async () => {
    const cloud = passwordCloud(), f = await gone(cloud, () => { cloud.net.offline = true })
    expect(await f.snapshot()).toEqual({ ok: false, code: 'DATA_MISSING_SYNCED' })
    webContents.send.mockClear()
    expect(await f.snapshot()).toEqual({ ok: false, code: 'DATA_MISSING_SYNCED' }); expect(webContents.send).not.toHaveBeenCalled()
    expect(await f.invoke({ type: 'start-empty' })).toEqual({ ok: false, code: 'DATA_MISSING_SYNCED' })
    cloud.net.offline = false
    expect(await f.invoke({ type: 'retry' })).toMatchObject(saved)
  })
})

describe('a computer whose key of the passwords does not open any more', () => {
  /** They were saved, the key store lost its key, and it failed before, long ago. */
  const lost = async () => {
    const f = host(), A = f.owner(), cloud = passwordCloudMany(), synced = syncDirectory(privatePasswordVaultDirectory(), A), key = randomBytes(32)
    currentHost.rpc = cloud.rpc
    expect(await f.save()).toMatchObject({ ok: true }); await f.invoke({ type: 'retry' }); expect(cloud.live()).toBe(1)
    await passwordVaultOwnerChanged(null)
    h.keys = { verifyPerson: async () => {}, wrap: async (bytes, binding) => JSON.stringify(seal(key, bytes, binding)),
      unwrap: async (wrapped, binding) => { try { return unseal(key, JSON.parse(wrapped), binding) } catch { throw new VaultError('CANNOT_UNLOCK') } } }
    const long = async () => { for (const name of ['vault', 'device']) await writeFile(join(synced, `${name}-key-tries.json`), JSON.stringify({ since: Date.now() - 11 * 60_000, last: Date.now() - 60_000, run: 'before', restarted: false, tries: 2 })) }
    await passwordVaultOwnerChanged(A)
    return { ...f, A, cloud, long }
  }
  it('says that the system does not open it, not that the person was not recognised; then what is left to do, and does it', async () => {
    const f = await lost()
    expect(await f.snapshot()).toEqual({ ok: false, code: 'SYSTEM_STORAGE_UNAVAILABLE' })
    expect(await f.invoke({ type: 'way-out', way: 'reset' })).toMatchObject({ ok: false }); expect(f.cloud.live()).toBe(1)
    await passwordVaultOwnerChanged(null); await f.long(); await passwordVaultOwnerChanged(f.A)
    await f.invoke({ type: 'retry' }); expect(await f.snapshot()).toEqual({ ok: false, code: 'LOST', way: 'reset' })
    expect(await f.invoke({ type: 'way-out', way: 'reset' })).toMatchObject({ ok: true, snapshot: { items: [], sync: { state: 'off' } } })
    expect(f.cloud.made).toBe(false)
  })
  it('❌ taken by an Agent, another computer or a phone: only this window\'s page can ask for it', async () => {
    const f = await lost(); await passwordVaultOwnerChanged(null); await f.long(); await passwordVaultOwnerChanged(f.A); await f.invoke({ type: 'retry' })
    const taken = vi.spyOn(VaultSync.prototype, 'takeWayOut'), command = { type: 'way-out', way: 'reset' }, caller = { deviceId: randomUUID(), agentId: randomUUID(), sessionId: randomUUID(), agentName: 'Agent', sessionTitle: 'Task' }
    const { [PASSWORD_AGENT_RPC]: agent, [PASSWORD_SAVE_CARD_RPC]: card } = passwordBetaRemoteHandlers(), ctx = { request: { user_id: f.A } }
    for (const payload of [command, { ...command, op: 'way-out', caller }, { op: 'way-out', way: 'reset', caller }]) {
      expect(await agent!(payload, ctx)).toHaveProperty('error'); expect(await card!(payload, ctx)).toHaveProperty('error'); expect(await answerPasswordWindowCall(payload, f.A)).toHaveProperty('error')
    }
    // Another page of this App, and one that shows another account.
    expect(await h.handlers.get(PASSWORD_UI_CHANNEL)!({ sender: {}, senderFrame: mainFrame }, f.A, command)).toEqual({ ok: false, code: 'UNAVAILABLE' })
    expect(await h.handlers.get(PASSWORD_UI_CHANNEL)!({ sender: webContents, senderFrame: mainFrame }, randomUUID(), command)).toEqual({ ok: false, code: 'UNAVAILABLE' })
    expect(Object.keys(passwordBetaAgent).sort()).toEqual(['list', 'request', 'run', 'save', 'saveStatus', 'start', 'status'])
    expect(taken).not.toHaveBeenCalled(); expect(f.cloud.live()).toBe(1)
  })
})

describe('native password commands', () => {
  it('returns the current snapshot without broadcasting another read and publishes after a successful save', async () => {
    const f = host(), blocked = f.block(f.owner())
    expect(await f.snapshot()).toMatchObject({ ok: true })
    await blocked.entered
    webContents.send.mockClear()

    expect(await f.snapshot()).toMatchObject({ ok: true, snapshot: { items: [] } })
    expect(webContents.send).not.toHaveBeenCalled()
    expect(await f.save()).toMatchObject({
      ok: true, snapshot: { items: [expect.objectContaining({ origin: 'https://controlled.invalid' })] },
    })
    expect(webContents.send).toHaveBeenCalledWith('gugu:password-beta-changed')
  })

  it('returns the vault error code for invalid recovery', async () => {
    const f = host()
    const recover = vi.spyOn(VaultSync.prototype, 'recover').mockRejectedValueOnce(new SyncError('INVALID'))
    expect(await f.invoke({ type: 'sync-recover', code: 'test-recovery' })).toEqual({ ok: false, code: 'RECOVERY_INVALID' })
    expect(recover).toHaveBeenCalledExactlyOnceWith('test-recovery')
  })
})
