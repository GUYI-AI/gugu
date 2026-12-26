import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes, randomUUID } from 'node:crypto'
import { VaultError, type VaultKeyProtector } from '../../../apps/desktop/electron/password-vault/contracts'
import { seal, unseal } from '../../../apps/desktop/electron/password-vault/crypto'
import { WINDOW_ACCOUNT_NOT_SHOWN } from '../../../apps/desktop/electron/foundation/server/attach-protocol'
import type { PasswordUiCommand, PasswordUiReply } from '../../../packages/core/src/shared/passwordBetaProtocol'
import { accountProcess, DEVICE, windowOf } from '../desktop/electron/accountWindowRig'

const h = vi.hoisted(() => ({ root: '', keys: undefined as unknown as VaultKeyProtector, person: undefined as unknown as (...args: unknown[]) => Promise<PasswordUiReply>,
  callWindow: undefined as unknown as (method: string, payload: unknown) => Promise<unknown>, overLink: undefined as unknown as (method: string, payload: unknown) => Promise<unknown> }))
vi.mock('electron', () => ({ app: { getPath: () => h.root, once() {} }, ipcMain: { handle: (_channel: string, answer: typeof h.person) => { h.person = answer } } }))
vi.mock('../../../apps/desktop/electron/server/window-calls', async original => {
  const real = await original<typeof import('../../../apps/desktop/electron/server/window-calls')>()
  h.overLink = real.callWindow as typeof h.overLink
  return { ...real, callWindow: (method: string, payload: unknown) => h.callWindow(method, payload) }
})
vi.mock('../../../apps/desktop/electron/password-vault/system-keys', () => ({ systemVaultKeyProtector: () => h.keys }))
vi.mock('@gugu/core/local/state/agentFileBoundary', async original => ({ ...await original<typeof import('@gugu/core/local/state/agentFileBoundary')>(), protectedPrivateStorageStatus: async () => ({ status: 'ready' }) }))
vi.mock('../../../apps/desktop/electron/permissions/password-beta-access', () => ({ createBetaPasswordAccess: (options: { signal: AbortSignal }) => ({
  acquireFeatureGuard: async () => ({ status: 'ready', signal: options.signal, assertCurrent: () => options.signal.throwIfAborted() }),
}) }))
vi.mock('../../../apps/desktop/electron/sessionpage/host-api/password-vault', () => ({ passwordGrantSubjects: () => [], passwordRequestPresentation: () => ({}) }))
import { answerPasswordWindowCall, installPasswordBetaHost, passwordVaultOwnerChanged } from '../../../apps/desktop/electron/password-vault/beta-host'
import { PASSWORD_AGENT_RPC, PASSWORD_WINDOW_CALL } from '../../../apps/desktop/electron/password-vault/server-delivery'
import { passwordVaultOfWindow as vault, passwordWindowRelayHandlers } from '../../../apps/desktop/electron/password-vault/window-relay'

const a = randomUUID(), b = randomUUID(), token = 'canary-github-token'
const github = { origin: 'https://github.com', name: 'GitHub', account: 'mona', password: token }
const page = { webContents: { mainFrame: {}, send() {} }, isDestroyed: () => false }
let shown: string, linked: boolean, failures: string[]
const person = (command: PasswordUiCommand) => h.person({ sender: page.webContents, senderFrame: page.webContents.mainFrame }, shown, command)
const kept = async () => { const reply = await person({ type: 'snapshot' }); return reply.ok ? reply.snapshot.items.map(item => ({ id: item.reference.id, account: item.account })) : reply.code }
async function show(account: string) { shown = account; await passwordVaultOwnerChanged(account) }
const refused = async (call: Promise<unknown>) => { const error = await call.then(() => { throw new Error('answered') }, (reason: unknown) => reason) as Error & { code: string }; failures.push(JSON.stringify([error.code, error.message, error.stack])); return error }

beforeEach(async () => {
  linked = true; failures = []
  // The link of account A's process: JSON, and the window knows whose process it is.
  h.callWindow = async (method, payload) => {
    expect(method).toBe(PASSWORD_WINDOW_CALL)
    if (!linked) throw Object.assign(new Error('No window of this computer is connected'), { code: 'window_absent' })
    return JSON.parse(JSON.stringify(await answerPasswordWindowCall(JSON.parse(JSON.stringify(payload)), a).catch((error: { code: string; message: string }) => { throw Object.assign(new Error(error.message), { code: error.code }) }))) as unknown
  }
  h.root = await mkdtemp(join(await realpath(tmpdir()), 'password-window-host-'))
  vi.stubEnv('GUGU_HOME', h.root)
  const key = randomBytes(32)
  h.keys = { verifyPerson: async () => {}, wrap: async (bytes, binding) => JSON.stringify(seal(key, bytes, binding)), unwrap: async (wrapped, binding) => unseal(key, JSON.parse(wrapped), binding) }
  installPasswordBetaHost({ window: () => page as never, account: async () => shown, device: () => 'this-device', deliver: async () => {}, runCommand: async () => ({ exitCode: 0, signal: null, stdout: '', stderr: '' }), runRefusal: async () => null, deliverRun: async () => {}, deliverSave: async () => {},
    readPolicy: async () => ({}) as never, verifyOwner: async () => {}, presence: () => 'active', notify() {},
    changes: async () => async () => {}, atMachine: () => () => {}, rpc: async () => ({ initialized: false }) })
  await show(a)
})
afterEach(async () => {
  expect(failures.join()).not.toContain(token)
  await passwordVaultOwnerChanged(null)
  await rm(h.root, { force: true, recursive: true }); vi.unstubAllEnvs()
})

describe('the app in an account\'s own process uses the vault the window keeps', () => {
  it('disconnecting removes the credential the person sees in their passwords', async () => {
    const id = await vault.save(github)
    expect(await kept()).toEqual([{ id, account: 'mona' }])
    await vault.remove(id)
    expect(await kept()).toEqual([])
    await expect(vault.secret(id, 'github.com')).resolves.toBeNull()
    await expect(vault.remove(id)).resolves.toBeUndefined()
  })

  it('says a removal failed when the window did not do it', async () => {
    const id = await vault.save(github)
    linked = false
    expect(await refused(vault.remove(id))).toMatchObject({ name: 'VaultError', code: 'UNAVAILABLE' })
    linked = true
    expect(await kept()).toEqual([{ id, account: 'mona' }])
  })

  it('lists without values, reads one value for its own website, and signing in again keeps one credential', async () => {
    const id = await vault.save(github), other = await vault.save({ ...github, origin: 'https://mail.example', password: 'canary-mail' })
    const listed = await vault.list('github.com')
    expect(listed).toMatchObject([{ id, name: 'GitHub', origin: 'https://github.com', account: 'mona' }])
    expect(JSON.stringify([listed, await vault.list('mail.example')])).not.toContain('canary')
    await expect(vault.secret(id, 'github.com')).resolves.toBe(token)
    await expect(vault.save({ ...github, password: 'canary-new' }, id)).resolves.toBe(id)
    await expect(vault.secret(id, 'github.com')).resolves.toBe('canary-new')
    expect((await kept()).length).toBe(2)
    // The website is the one saved with the credential, not the one asked for.
    for (const [credential, site] of [[other, 'github.com'], [id, 'mail.example'], [id, 'evil-github.com'], [id, 'com.example'], [randomUUID(), 'github.com']] as const)
      await expect(vault.secret(credential, site)).resolves.toBeNull()
  })

  it('lists for one website only', async () => {
    await vault.save(github)
    expect(JSON.stringify(await answerPasswordWindowCall({ op: 'hostList' }, a))).not.toContain('mona')
    expect(JSON.stringify(await answerPasswordWindowCall({ op: 'hostList', site: 'github.com' }, a))).toContain('mona')
  })

  it('answers nothing of an account the window does not show', async () => {
    const id = await vault.save(github)
    // The link itself keeps another account out (server/ssh-link-ipc.ts), so this goes over a real one.
    const { socketPath } = await accountProcess()
    const { links } = windowOf(socketPath, (_method, payload, account) => answerPasswordWindowCall(payload, account), () => shown === a, () => a)
    await links.open(DEVICE)
    h.callWindow = h.overLink
    await expect(vault.secret(id, 'github.com')).resolves.toBe(token)
    await show(b)
    for (const call of [() => vault.secret(id, 'github.com'), () => vault.list('github.com'), () => vault.save(github), () => vault.remove(id)])
      expect(await refused(call())).toMatchObject({ code: WINDOW_ACCOUNT_NOT_SHOWN })
    expect(await kept()).toEqual([])
    await show(a)
    await expect(vault.secret(id, 'github.com')).resolves.toBe(token)
  })

  it('answers none of the four calls for another account than the one shown, whichever way they come', async () => {
    const id = await vault.save(github)
    for (const payload of [{ op: 'hostList', site: 'github.com' }, { op: 'hostSecret', credentialId: id, site: 'github.com' }, { op: 'hostSave', input: github }, { op: 'hostRemove', credentialId: id }])
      expect(await answerPasswordWindowCall(payload, b), payload.op).toEqual({ error: { code: 'UNAVAILABLE' } })
    expect(await kept()).toEqual([{ id, account: 'mona' }])
  })

  it('gives the vault\'s own reason when this computer cannot protect it', async () => {
    h.keys = { ...h.keys, wrap: async () => { throw new VaultError('SYSTEM_STORAGE_UNAVAILABLE') } }
    expect(await refused(vault.save(github))).toMatchObject({ name: 'VaultError', code: 'SYSTEM_STORAGE_UNAVAILABLE' })
  })

  it('is not asked by another machine of the account', async () => {
    const id = await vault.save(github)
    for (const payload of [{ op: 'hostSecret', credentialId: id, site: 'github.com' }, { op: 'hostList', site: 'github.com' }, { op: 'hostRemove', credentialId: id }]) {
      const answer = await passwordWindowRelayHandlers()[PASSWORD_AGENT_RPC]!(payload, { request: { user_id: a } } as never)
      expect(answer).toHaveProperty('error')
      expect(JSON.stringify(answer)).not.toContain('canary')
    }
    expect(await kept()).toEqual([{ id, account: 'mona' }])
  })
})
