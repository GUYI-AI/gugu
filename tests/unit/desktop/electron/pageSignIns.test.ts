// Accounts in their own processes (design §1): the window keeps every signed-in account's page sign-in sealed
// (account-process/page-sign-ins.ts), kept on each sign-in the page pushes and forgotten when that account leaves, and
// hands one to the page for a switch.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>()
vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, fn: never) => handlers.set(channel, fn), on: () => {} } }))
vi.mock('../../../../apps/desktop/electron/sessionpage/host-api/platform-models', () => ({ loadCustomModels: async () => ({}) }))

const webContents = { mainFrame: {} }
const window = { isDestroyed: () => false, webContents }
const own = { sender: webContents, senderFrame: webContents.mainFrame }
// A keychain that marks what it seals, so a test sees nothing is written in plain text.
const seal = { available: () => true, encrypt: (plain: string) => Buffer.from(`sealed:${Buffer.from(plain).toString('base64')}`),
  decrypt: (sealed: Buffer) => Buffer.from(sealed.toString().replace(/^sealed:/, ''), 'base64').toString() }
const A = '5daf70b9-a0c9-462e-9af4-708b880cd2be', B = '3a284cba-d8f4-4170-8b72-7272acdd899e'
const mirror = (user_id: string, n: number) => ({ user_id, email: `${user_id.slice(0, 4)}@example.com`, access_token: `access-${user_id}-${n}`,
  refresh_token: `refresh-${user_id}-${n}`, refresh_owner: 'desktop', updated_at: new Date().toISOString() })

let userData = ''
beforeEach(() => { handlers.clear(); userData = fs.mkdtempSync(path.join(os.tmpdir(), 'page-sign-ins-')) })
afterEach(() => fs.rmSync(userData, { recursive: true, force: true }))

async function register(signedIn: () => string | null, keychain: typeof seal = seal) {
  const { createPageSignIns } = await import('../../../../apps/desktop/electron/account-process/page-sign-ins')
  const { registerAccountSessionIpcHandlers } = await import('../../../../apps/desktop/electron/account-session-ipc')
  const pageSignIns = createPageSignIns(userData, keychain)
  registerAccountSessionIpcHandlers({
    state: { mainWindow: window as never, mainRendererDocument: 1, deviceRuntimeHost: null },
    identityMigrationPause: { reconnected: async () => {} } as never, accountId: signedIn,
    humanAuthSessionIpc: { write: async () => {}, clear: async () => {} }, pageSignIns,
    accountProcesses: { leave: async () => {}, pageSignIn: async (id: string) => ({ accessToken: `fresh-access-${id}`, refreshToken: `fresh-refresh-${id}` }) },
    desktopFiles: { forgetAccount: async () => {} }, getLocalDeviceSelfSnapshot: async () => null,
  })
  const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!(own, ...args)
  return { pageSignIns, call }
}

describe('the window keeps each signed-in account\'s page sign-in for a switch', () => {
  it('keeps each sign-in the page pushes (renewals replace it), sealed, and hands it back for a switch', async () => {
    let shown: string | null = A
    const { call } = await register(() => shown)
    await call('human-auth-session:write', mirror(A, 1))
    shown = B
    await call('human-auth-session:write', mirror(B, 1))
    await call('human-auth-session:write', mirror(B, 2))
    const list = await call('page-sign-ins:list') as { accountId: string }[]
    expect(list.map(entry => entry.accountId).sort()).toEqual([A, B].sort())
    expect(await call('page-sign-ins:open', A)).toEqual({ access_token: `access-${A}-1`, refresh_token: `refresh-${A}-1` })
    expect(await call('page-sign-ins:open', B)).toEqual({ access_token: `access-${B}-2`, refresh_token: `refresh-${B}-2` })
    // The kept one no longer renews (design §2): the account's process grants a fresh one.
    expect(await call('page-sign-ins:renew', A)).toEqual({ access_token: `fresh-access-${A}`, refresh_token: `fresh-refresh-${A}` })
    for (const name of fs.readdirSync(path.join(userData, 'page-sign-ins'))) {
      const bytes = fs.readFileSync(path.join(userData, 'page-sign-ins', name), 'utf8')
      if (name.endsWith('.enc')) expect(bytes).toMatch(/^sealed:/)
      expect(bytes).not.toContain('refresh-')
      expect(bytes).not.toContain('access-')
    }
  })

  it('forgets an account that signs out or whose sign-in is lost, and opens none for an account never signed in', async () => {
    let shown: string | null = A
    const { call } = await register(() => shown)
    await call('human-auth-session:write', mirror(A, 1))
    shown = B
    await call('human-auth-session:write', mirror(B, 1))
    await call('human-auth-session:clear', 'lost')
    expect(await call('page-sign-ins:open', B)).toBeNull()
    shown = A
    await call('human-auth-session:clear', 'signed-out')
    expect(await call('page-sign-ins:list')).toEqual([])
    expect(await call('page-sign-ins:open', '00000000-0000-0000-0000-000000000000')).toBeNull()
  })

  it('lists what each page said its account is (the switcher\'s rows), and forgets that with the sign-in', async () => {
    let shown: string | null = A
    const { call } = await register(() => shown)
    await call('human-auth-session:write', mirror(A, 1))
    await call('page-sign-ins:describe', A, { kind: 'personal', name: null })
    shown = B
    await call('human-auth-session:write', mirror(B, 1))
    expect(await call('page-sign-ins:list')).toEqual(expect.arrayContaining([
      { accountId: A, email: `${A.slice(0, 4)}@example.com`, space: { kind: 'personal', name: null } },
      { accountId: B, email: `${B.slice(0, 4)}@example.com`, space: null },
    ]))
    await call('page-sign-ins:describe', B, { kind: 'team', name: '明川研究院' })
    await expect(call('page-sign-ins:describe', B, { kind: 'company', name: 'x' })).rejects.toThrow()
    // An account with no sign-in kept here is not described: nothing to show a row for.
    await call('page-sign-ins:describe', '00000000-0000-0000-0000-000000000000', { kind: 'personal', name: null })
    const listed = await call('page-sign-ins:list') as { accountId: string; space: unknown }[]
    expect(listed.find(entry => entry.accountId === B)?.space).toEqual({ kind: 'team', name: '明川研究院' })
    expect(listed).toHaveLength(2)
    await call('human-auth-session:clear', 'signed-out')
    expect(fs.readdirSync(path.join(userData, 'page-sign-ins')).filter(name => name.startsWith(B))).toEqual([])
  })

  it('answers only this computer\'s own window, and keeps nothing without a keychain', async () => {
    const { call } = await register(() => A)
    await expect(handlers.get('page-sign-ins:open')!({ sender: {}, senderFrame: {} }, A)).rejects.toThrow()
    await expect(handlers.get('page-sign-ins:list')!({ sender: {}, senderFrame: {} })).rejects.toThrow()
    const { createPageSignIns } = await import('../../../../apps/desktop/electron/account-process/page-sign-ins')
    expect(() => createPageSignIns(userData, { ...seal, available: () => false }).keep({ accountId: A, email: null, accessToken: 'a', refreshToken: 'r' }))
      .toThrow('keychain')
    expect(await call('page-sign-ins:list')).toEqual([])
  })

  // Cold review of #6082: the session push went on writing and then rejected on every sign-in and renewal there.
  it('takes every sign-in the page pushes without a keychain, and keeps none of them', async () => {
    const { call } = await register(() => A, { ...seal, available: () => false })
    await expect(call('human-auth-session:write', mirror(A, 1))).resolves.toBeUndefined()
    await expect(call('human-auth-session:write', mirror(A, 2))).resolves.toBeUndefined()
    expect(fs.existsSync(path.join(userData, 'page-sign-ins'))).toBe(false)
    expect(await call('page-sign-ins:list')).toEqual([])
  })

  it('lists without unsealing, and a kept file that does not read fails that one account alone', async () => {
    let unsealed = 0
    let shown: string | null = A
    const { call } = await register(() => shown, { ...seal, decrypt: (sealed: Buffer) => { unsealed++; return seal.decrypt(sealed) } })
    await call('human-auth-session:write', mirror(A, 1))
    await call('page-sign-ins:describe', A, { kind: 'personal', name: null })
    shown = B
    await call('human-auth-session:write', mirror(B, 1))
    await call('page-sign-ins:describe', B, { kind: 'team', name: '明川研究院' })
    expect(await call('page-sign-ins:list')).toHaveLength(2)
    expect(unsealed).toBe(0)
    // A keychain reset (A's sealed file no longer opens) and a torn write (B's row): the menu still lists both.
    const directory = path.join(userData, 'page-sign-ins')
    fs.writeFileSync(path.join(directory, `${A}.enc`), 'not sealed by this keychain')
    fs.writeFileSync(path.join(directory, `${B}.space.json`), '{"kind":')
    expect(await call('page-sign-ins:list')).toEqual(expect.arrayContaining([
      { accountId: A, email: `${A.slice(0, 4)}@example.com`, space: { kind: 'personal', name: null } },
      { accountId: B, email: `${B.slice(0, 4)}@example.com`, space: null },
    ]))
    // A's switch finds no kept sign-in (the page then asks A's process for a fresh one); A's row stays.
    expect(await call('page-sign-ins:open', A)).toBeNull()
    expect(fs.existsSync(path.join(directory, `${A}.enc`))).toBe(false)
    expect((await call('page-sign-ins:list') as { accountId: string }[]).map(entry => entry.accountId).sort()).toEqual([A, B].sort())
    expect(await call('page-sign-ins:open', B)).toEqual({ access_token: `access-${B}-1`, refresh_token: `refresh-${B}-1` })
  })

  // Linux with no keyring: Electron's safeStorage falls back to a backend that is no encryption (basic_text). The window
  // refuses there: nothing is written, never a sign-in in plain text.
  it('keeps nothing where the system keychain is the plain-text backend', async () => {
    vi.resetModules()
    vi.doMock('electron', () => ({ ipcMain: { handle: () => {}, on: () => {} }, app: {}, dialog: {},
      safeStorage: { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'basic_text', encryptString: (plain: string) => Buffer.from(plain), decryptString: (b: Buffer) => b.toString() } }))
    // Imported before the platform is faked: their import chains pick native prebuilds by platform, and the seal reads
    // the platform when it is asked.
    const { keychainSeal } = await import('../../../../apps/desktop/electron/account-process/account-process-host')
    const { createPageSignIns } = await import('../../../../apps/desktop/electron/account-process/page-sign-ins')
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: 'linux' })
    try {
      expect(keychainSeal.available()).toBe(false)
      expect(() => createPageSignIns(userData, keychainSeal).keep({ accountId: A, email: null, accessToken: 'a', refreshToken: 'r' })).toThrow('keychain')
      expect(fs.existsSync(path.join(userData, 'page-sign-ins', `${A}.enc`))).toBe(false)
    } finally {
      Object.defineProperty(process, 'platform', platform)
      vi.doUnmock('electron'); vi.resetModules()
    }
  })
})
