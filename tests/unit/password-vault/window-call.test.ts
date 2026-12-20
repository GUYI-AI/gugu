import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes, randomUUID } from 'node:crypto'
import type { VaultKeyProtector } from '../../../apps/desktop/electron/password-vault/contracts'
import { seal, unseal } from '../../../apps/desktop/electron/password-vault/crypto'
import { privatePasswordVaultDirectory } from '@gugu/core/local/state/protectedPrivateStorage'
import { PasswordAccountNotShownError, type RemoteCaller } from '../../../apps/desktop/electron/password-vault/server-delivery'

const h = vi.hoisted(() => ({ root: '', keys: undefined as unknown as VaultKeyProtector }))
vi.mock('electron', () => ({ app: { getPath: () => h.root, once() {} }, ipcMain: { handle: () => {} } }))
vi.mock('../../../apps/desktop/electron/password-vault/system-keys', () => ({ systemVaultKeyProtector: () => h.keys }))
vi.mock('@gugu/core/local/state/agentFileBoundary', async original => ({ ...await original<typeof import('@gugu/core/local/state/agentFileBoundary')>(), protectedPrivateStorageStatus: async () => ({ status: 'ready' }) }))
vi.mock('../../../apps/desktop/electron/permissions/password-beta-access', () => ({ createBetaPasswordAccess: (options: { signal: AbortSignal }) => ({
  acquireFeatureGuard: async () => ({ status: 'ready', signal: options.signal, assertCurrent: () => options.signal.throwIfAborted() }),
}) }))
vi.mock('../../../apps/desktop/electron/session/main/core/sessions/password-beta-presentation', () => ({
  passwordGrantCandidates: () => [], passwordGrantSubjects: () => [], passwordRequestPresentation: () => ({}),
}))
import { answerPasswordWindowCall, closePasswordVaultForAccountClosure, installPasswordBetaHost } from '../../../apps/desktop/electron/password-vault/beta-host'

// With accounts in their own processes each account's process asks the window of this computer for its Agents'
// passwords (server-delivery.ts PASSWORD_WINDOW_CALL). The window answers only for the account it shows.
const shown = randomUUID(), other = randomUUID()
const caller: RemoteCaller = { deviceId: randomUUID(), sessionId: randomUUID(), agentId: randomUUID(), agentName: 'Agent', sessionTitle: 'Login' }
beforeEach(async () => {
  h.root = await mkdtemp(join(await realpath(tmpdir()), 'password-window-call-'))
  vi.stubEnv('GUGU_HOME', h.root)
  const key = randomBytes(32)
  h.keys = { verifyPerson: async () => {}, wrap: async (bytes, binding) => JSON.stringify(seal(key, bytes, binding)),
    unwrap: async (wrapped, binding) => unseal(key, JSON.parse(wrapped), binding) }
  installPasswordBetaHost({ window: () => null, account: async () => shown, device: () => 'this-device', deliver: async () => {}, deliverSave: async () => {},
    readPolicy: async () => ({}) as never, verifyOwner: async () => {}, presence: () => 'active', notify() {},
    changes: async () => () => {}, atMachine: () => () => {}, rpc: async () => ({ initialized: false }) })
})
afterEach(async () => {
  await closePasswordVaultForAccountClosure(shown)
  await rm(h.root, { force: true, recursive: true }); vi.unstubAllEnvs()
})

describe('the window answers its account processes\' password requests', () => {
  it('refuses another account than the one it shows before any vault is opened, and answers the shown one', async () => {
    await expect(answerPasswordWindowCall({ account: other, payload: { op: 'list', caller } })).rejects.toBeInstanceOf(PasswordAccountNotShownError)
    await expect(answerPasswordWindowCall({ payload: { op: 'list', caller } })).rejects.toBeInstanceOf(PasswordAccountNotShownError)
    for (const owner of [shown, other]) await expect(lstat(join(privatePasswordVaultDirectory(), owner))).rejects.toMatchObject({ code: 'ENOENT' })

    await expect(answerPasswordWindowCall({ account: shown, payload: { op: 'list', caller } })).resolves.toEqual({ result: [] })
    await expect(lstat(join(privatePasswordVaultDirectory(), shown))).resolves.toBeTruthy()
  })
})
