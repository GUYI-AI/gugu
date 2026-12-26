import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes, randomUUID } from 'node:crypto'
import type { VaultKeyProtector } from '../../../apps/desktop/electron/password-vault/contracts'
import { seal, unseal } from '../../../apps/desktop/electron/password-vault/crypto'
import { privatePasswordVaultDirectory } from '@gugu/core/local/state/protectedPrivateStorage'
import type { RemoteCaller } from '../../../apps/desktop/electron/password-vault/server-delivery'

const h = vi.hoisted(() => ({ root: '', keys: undefined as unknown as VaultKeyProtector,
  changes: undefined as unknown as (owner: string, changed: () => void) => Promise<() => Promise<void>> }))
vi.mock('electron', () => ({ app: { getPath: () => h.root, once() {} }, ipcMain: { handle: () => {} } }))
vi.mock('../../../apps/desktop/electron/password-vault/system-keys', () => ({ systemVaultKeyProtector: () => h.keys }))
vi.mock('@gugu/core/local/state/agentFileBoundary', async original => ({ ...await original<typeof import('@gugu/core/local/state/agentFileBoundary')>(), protectedPrivateStorageStatus: async () => ({ status: 'ready' }) }))
vi.mock('../../../apps/desktop/electron/permissions/password-beta-access', () => ({ createBetaPasswordAccess: (options: { signal: AbortSignal }) => ({
  acquireFeatureGuard: async () => ({ status: 'ready', signal: options.signal, assertCurrent: () => options.signal.throwIfAborted() }),
}) }))
vi.mock('../../../apps/desktop/electron/session/main/core/sessions/password-beta-presentation', () => ({
  passwordGrantSubjects: () => [], passwordRequestPresentation: () => ({}),
}))
import { answerPasswordWindowCall, installPasswordBetaHost, passwordVaultOwnerChanged } from '../../../apps/desktop/electron/password-vault/beta-host'

// With accounts in their own processes each account's process asks the window of this computer for its Agents'
// passwords (`password`, server/window-capabilities.ts). The window answers only for the account it shows.
const a = randomUUID(), b = randomUUID()
let shown = a
const caller: RemoteCaller = { deviceId: randomUUID(), sessionId: randomUUID(), agentId: randomUUID(), agentName: 'Agent', sessionTitle: 'Login' }
// realtime-js: a topic subscribed again before its leave settled gets the leaving channel back, which hears nothing.
const channels = new Map<string, { listener: () => void; leaving?: Promise<void> }>()
const hint = (owner: string) => { const entry = channels.get(owner); if (entry && !entry.leaving) entry.listener() }
beforeEach(async () => {
  shown = a
  channels.clear()
  h.changes = async (owner, changed) => {
    if (channels.get(owner)?.leaving) return async () => {}
    const entry: { listener: () => void; leaving?: Promise<void> } = { listener: changed }
    channels.set(owner, entry)
    return () => entry.leaving ??= new Promise<void>(resolve => setTimeout(resolve, 30)).then(() => { if (channels.get(owner) === entry) channels.delete(owner) })
  }
  h.root = await mkdtemp(join(await realpath(tmpdir()), 'password-window-call-'))
  vi.stubEnv('GUGU_HOME', h.root)
  const key = randomBytes(32)
  h.keys = { verifyPerson: async () => {}, wrap: async (bytes, binding) => JSON.stringify(seal(key, bytes, binding)),
    unwrap: async (wrapped, binding) => unseal(key, JSON.parse(wrapped), binding) }
  installPasswordBetaHost({ window: () => null, account: async () => shown, device: () => 'this-device', deliver: async () => {}, runCommand: async () => ({ exitCode: 0, signal: null, stdout: '', stderr: '' }), runRefusal: async () => null, deliverRun: async () => {}, deliverSave: async () => {},
    readPolicy: async () => ({}) as never, verifyOwner: async () => {}, presence: () => 'active', notify() {},
    changes: async (owner, changed) => h.changes(owner, changed), atMachine: () => () => {}, rpc: async () => ({ initialized: false }) })
})
afterEach(async () => {
  await passwordVaultOwnerChanged(null)
  await rm(h.root, { force: true, recursive: true }); vi.unstubAllEnvs()
})

describe('the window answers its account processes\' password requests', () => {
  // The link refuses an account this window does not show (windowCalls.test.ts); the vault still answers only its owner.
  it('answers the shown account, and never another one from its vault', async () => {
    await expect(answerPasswordWindowCall({ op: 'list', caller }, a)).resolves.toEqual({ result: [] })
    await expect(lstat(join(privatePasswordVaultDirectory(), a))).resolves.toBeTruthy()

    await expect(answerPasswordWindowCall({ op: 'list', caller }, b)).resolves.toMatchObject({ error: { code: 'PASSWORD_UNAVAILABLE' } })
    await expect(lstat(join(privatePasswordVaultDirectory(), b))).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

describe('switching the shown account locks the vault of the one that left', () => {
  // The open vault holds its key in memory (service.ts state 'unlocked'); a disposed one is gone with its key.
  const open = async () => { await answerPasswordWindowCall({ op: 'list', caller }, shown) }
  it('A open, switch to B: A is disposed at once, before any use of B; back to A: A opens anew', async () => {
    const vaults: object[] = []
    const { LocalPasswordVault } = await import('../../../apps/desktop/electron/password-vault/service')
    const dispose = vi.spyOn(LocalPasswordVault.prototype, 'dispose')
    const list = vi.spyOn(LocalPasswordVault.prototype, 'list').mockImplementation(async function (this: object) { vaults.push(this); return [] })
    await open()
    shown = b; await passwordVaultOwnerChanged(b)
    expect(dispose.mock.instances).toEqual([vaults[0]])
    shown = a; await passwordVaultOwnerChanged(a)
    expect(dispose).toHaveBeenCalledTimes(1)
    await open()
    expect(vaults).toHaveLength(2)
    expect(vaults[1]).not.toBe(vaults[0])
    // A renewal of the shown account's sign-in changes nothing.
    await passwordVaultOwnerChanged(a)
    expect(dispose).toHaveBeenCalledTimes(1)
    list.mockRestore(); dispose.mockRestore()
  })
})

describe('a quick switch away and back keeps hearing the vault\'s change hints', () => {
  it('A → B → A: A subscribes again only once its earlier channel has left, and its hint is heard', async () => {
    const { VaultSync } = await import('../../../apps/desktop/electron/password-vault/sync')
    const refresh = vi.spyOn(VaultSync.prototype, 'refresh')
    await answerPasswordWindowCall({ op: 'list', caller }, a)
    shown = b; await passwordVaultOwnerChanged(b)
    shown = a; await passwordVaultOwnerChanged(a)
    await answerPasswordWindowCall({ op: 'list', caller }, a)
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled())
    refresh.mockClear()
    hint(a)
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
    refresh.mockRestore()
  })
})
