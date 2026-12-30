// Accounts in their own processes (design §1): the window keeps every signed-in account's page sign-in in a file only
// this user reads (account-process/page-sign-ins.ts), kept on each sign-in the page pushes and forgotten when that account leaves, and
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
const A = '5daf70b9-a0c9-462e-9af4-708b880cd2be', B = '3a284cba-d8f4-4170-8b72-7272acdd899e'
const mirror = (user_id: string, n: number) => ({ user_id, email: `${user_id.slice(0, 4)}@example.com`, access_token: `access-${user_id}-${n}`,
  refresh_token: `refresh-${user_id}-${n}`, refresh_owner: 'desktop', updated_at: new Date().toISOString() })

let userData = ''
beforeEach(() => { handlers.clear(); userData = fs.mkdtempSync(path.join(os.tmpdir(), 'page-sign-ins-')) })
afterEach(() => fs.rmSync(userData, { recursive: true, force: true }))

async function register(signedIn: () => string | null, mayLeaveAccount = async () => true) {
  const { createPageSignIns } = await import('../../../../apps/desktop/electron/account-process/page-sign-ins')
  const { registerAccountSessionIpcHandlers } = await import('../../../../apps/desktop/electron/account-session-ipc')
  const pageSignIns = createPageSignIns(userData)
  registerAccountSessionIpcHandlers({
    state: { mainWindow: window as never, deviceRuntimeHost: null },
    accountId: signedIn,
    humanAuthSessionIpc: { write: async () => {}, clear: async () => {} }, pageSignIns, mayLeaveAccount, terminalsStopped: async () => true, terminalsGivenTimeToStop: async () => {},
    accountProcesses: { leave: async () => {} },
    desktopFiles: { forgetAccount: async () => {} }, getLocalDeviceSelfSnapshot: async () => null,
    serverMode: false, handleShellChannel: () => {},
  })
  const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!(own, ...args)
  return { pageSignIns, call }
}

describe('the window keeps each signed-in account\'s page sign-in for a switch', () => {
  it('keeps each sign-in the page pushes (renewals replace it) in a file of its own, and hands it back for a switch', async () => {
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
    for (const name of fs.readdirSync(path.join(userData, 'page-sign-ins'))) {
      const file = path.join(userData, 'page-sign-ins', name)
      // Only the sign-in file holds a token, and only this user reads it; the switcher's rows beside it hold none.
      if (name.endsWith('.sign-in')) { expect(fs.statSync(file).mode & 0o777).toBe(0o600); continue }
      const bytes = fs.readFileSync(file, 'utf8')
      expect(bytes).not.toContain('refresh-')
      expect(bytes).not.toContain('access-')
    }
  })

  it('forgets an account that signs out, keeps the row of one whose sign-in is lost, and opens none for an account never signed in', async () => {
    let shown: string | null = A
    const { call } = await register(() => shown)
    await call('human-auth-session:write', mirror(A, 1))
    shown = B
    await call('human-auth-session:write', mirror(B, 1))
    await call('human-auth-session:clear', 'lost')
    expect(await call('page-sign-ins:open', B)).toBeNull()
    shown = A
    await call('human-auth-session:clear', 'signed-out')
    expect(await call('page-sign-ins:list')).toEqual([{ accountId: B, email: `${B.slice(0, 4)}@example.com`, space: null, signedOut: true }])
    // Found lost by a switch, then signed in again: the mark goes.
    shown = A
    await call('human-auth-session:write', mirror(A, 2))
    await call('page-sign-ins:lost', A)
    expect(await call('page-sign-ins:open', A)).toBeNull()
    await call('human-auth-session:write', mirror(A, 3))
    expect(await call('page-sign-ins:list')).toEqual(expect.arrayContaining([expect.objectContaining({ accountId: A, signedOut: false })]))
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
      { accountId: A, email: `${A.slice(0, 4)}@example.com`, space: { kind: 'personal', name: null }, signedOut: false },
      { accountId: B, email: `${B.slice(0, 4)}@example.com`, space: null, signedOut: false },
    ]))
    await call('page-sign-ins:describe', B, { kind: 'organization', name: '明川研究院' })
    await expect(call('page-sign-ins:describe', B, { kind: 'company', name: 'x' })).rejects.toThrow()
    // An account with no sign-in kept here is not described: nothing to show a row for.
    await call('page-sign-ins:describe', '00000000-0000-0000-0000-000000000000', { kind: 'personal', name: null })
    const listed = await call('page-sign-ins:list') as { accountId: string; space: unknown }[]
    expect(listed.find(entry => entry.accountId === B)?.space).toEqual({ kind: 'organization', name: '明川研究院' })
    expect(listed).toHaveLength(2)
    // The address its page knows the account by is kept with the row.
    await call('page-sign-ins:describe', B, { kind: 'organization', name: '明川研究院', address: 'b@work.example.com' })
    expect((await call('page-sign-ins:list') as typeof listed).find(entry => entry.accountId === B)?.space).toEqual({ kind: 'organization', name: '明川研究院', address: 'b@work.example.com' })
    // A row an earlier version wrote reads as an organization's.
    fs.writeFileSync(path.join(userData, 'page-sign-ins', `${B}.space.json`), JSON.stringify({ kind: 'earlier', name: '明川研究院' }))
    expect((await call('page-sign-ins:list') as typeof listed).find(entry => entry.accountId === B)?.space).toEqual({ kind: 'organization', name: '明川研究院' })
    await call('human-auth-session:clear', 'signed-out')
    expect(fs.readdirSync(path.join(userData, 'page-sign-ins')).filter(name => name.startsWith(B))).toEqual([])
  })

  it('reopens only the pictures of the right kind, and drops a removed mark with the next description', async () => {
    const { call } = await register(() => A)
    const { createPageSignIns } = await import('../../../../apps/desktop/electron/account-process/page-sign-ins')
    await call('human-auth-session:write', mirror(A, 1))
    const reopen = () => createPageSignIns(userData).list()[0]?.space
    const person = { kind: 'personal', name: null, avatarUrl: 'https://example.test/portrait.png' }
    const logo = 'data:image/png;base64,AA==', logoDark = 'data:image/png;base64,AQ=='
    await call('page-sign-ins:describe', A, { ...person, logo })
    expect(reopen()).toEqual(person)
    const lab = { kind: 'organization', name: 'Lab' }
    await call('page-sign-ins:describe', A, { ...lab, logo, logoDark, avatarUrl: person.avatarUrl })
    expect(reopen()).toEqual({ ...lab, logo, logoDark })
    await call('page-sign-ins:describe', A, { ...lab, logo: 'blob:temporary' })
    expect(reopen()).toEqual(lab)
    await call('page-sign-ins:describe', A, { ...person, avatarUrl: 'https://example.test/avatar?token=private' })
    expect(reopen()).toEqual({ kind: 'personal', name: null })
  })

  it('keeps the sign-in just made when the account shown is not left for it', async () => {
    let may = true
    const { call } = await register(() => A, async () => may)
    await expect(call('page-sign-ins:leave', mirror(B, 1))).resolves.toBe(true)
    // Left: the page takes B and pushes it itself.
    expect(await call('page-sign-ins:open', B)).toBeNull()
    may = false
    await expect(call('page-sign-ins:leave', mirror(B, 1))).resolves.toBe(false)
    expect(await call('page-sign-ins:open', B)).toEqual({ access_token: `access-${B}-1`, refresh_token: `refresh-${B}-1` })
    await expect(handlers.get('page-sign-ins:leave')!({ sender: {}, senderFrame: {} }, mirror(B, 1))).rejects.toThrow()
  })

  it('says an account is disabled once told so, and removes one the person removes', async () => {
    let shown: string | null = A
    const { call } = await register(() => shown)
    await call('human-auth-session:write', mirror(A, 1))
    await call('page-sign-ins:describe', A, { kind: 'organization', name: 'Lab', address: 'me@lab.test' })
    shown = B
    await call('page-sign-ins:lost', A, true)
    await call('page-sign-ins:lost', A)
    expect(await call('page-sign-ins:list')).toEqual([{ accountId: A, email: `${A.slice(0, 4)}@example.com`,
      space: { kind: 'organization', name: 'Lab', address: 'me@lab.test' }, signedOut: true, disabled: true }])
    await call('page-sign-ins:forget', A)
    expect(await call('page-sign-ins:list')).toEqual([])
    expect(fs.readdirSync(path.join(userData, 'page-sign-ins'))).toEqual([])
    await expect(handlers.get('page-sign-ins:forget')!({ sender: {}, senderFrame: {} }, A)).rejects.toThrow()
  })

  it('keeps a renewal of a kept account the page does not show, and makes no sign-in of one it does not keep', async () => {
    let shown: string | null = A
    const { call } = await register(() => shown)
    await call('human-auth-session:write', mirror(A, 1))
    shown = B
    await call('page-sign-ins:renewed', A, { access_token: 'access-2', refresh_token: 'refresh-2' })
    expect(await call('page-sign-ins:open', A)).toEqual({ access_token: 'access-2', refresh_token: 'refresh-2' })
    await call('page-sign-ins:renewed', B, { access_token: 'access-2', refresh_token: 'refresh-2' })
    await call('page-sign-ins:lost', A)
    await call('page-sign-ins:renewed', A, { access_token: 'access-3', refresh_token: 'refresh-3' })
    expect(await call('page-sign-ins:open', A)).toBeNull()
    expect(await call('page-sign-ins:open', B)).toBeNull()
    await expect(handlers.get('page-sign-ins:renewed')!({ sender: {}, senderFrame: {} }, A, {})).rejects.toThrow()
  })

  it('keeps with an account what it can enter', async () => {
    const { call } = await register(() => A)
    await call('human-auth-session:write', mirror(A, 1))
    const reach = [{ accountId: B, name: '明川研究院', key: 'team-1' }]
    await call('page-sign-ins:describe', A, { kind: 'personal', name: null, reach })
    expect(await call('page-sign-ins:list')).toEqual([expect.objectContaining({ space: { kind: 'personal', name: null, reach } })])
    await expect(call('page-sign-ins:describe', A, { kind: 'personal', name: null, reach: [{ name: 'x' }] })).rejects.toThrow()
  })

  it('answers only this computer\'s own window', async () => {
    const { call } = await register(() => A)
    await expect(handlers.get('page-sign-ins:open')!({ sender: {}, senderFrame: {} }, A)).rejects.toThrow()
    await expect(handlers.get('page-sign-ins:list')!({ sender: {}, senderFrame: {} })).rejects.toThrow()
    expect(await call('page-sign-ins:list')).toEqual([])
  })

  it('lists without reading a sign-in, and a kept file that does not read fails that one account alone', async () => {
    let shown: string | null = A
    const { call } = await register(() => shown)
    await call('human-auth-session:write', mirror(A, 1))
    await call('page-sign-ins:describe', A, { kind: 'personal', name: null })
    shown = B
    await call('human-auth-session:write', mirror(B, 1))
    await call('page-sign-ins:describe', B, { kind: 'organization', name: '明川研究院' })
    // Torn writes (A's sign-in, B's row): the menu still lists both.
    const directory = path.join(userData, 'page-sign-ins')
    fs.writeFileSync(path.join(directory, `${A}.sign-in`), '{"accessToken":')
    fs.writeFileSync(path.join(directory, `${B}.space.json`), '{"kind":')
    expect(await call('page-sign-ins:list')).toEqual(expect.arrayContaining([
      { accountId: A, email: `${A.slice(0, 4)}@example.com`, space: { kind: 'personal', name: null }, signedOut: false },
      { accountId: B, email: `${B.slice(0, 4)}@example.com`, space: null, signedOut: false },
    ]))
    // A's switch finds no kept sign-in (the page then asks A's process for a fresh one); A's row stays.
    expect(await call('page-sign-ins:open', A)).toBeNull()
    expect(fs.existsSync(path.join(directory, `${A}.sign-in`))).toBe(false)
    expect((await call('page-sign-ins:list') as { accountId: string }[]).map(entry => entry.accountId).sort()).toEqual([A, B].sort())
    expect(await call('page-sign-ins:open', B)).toEqual({ access_token: `access-${B}-1`, refresh_token: `refresh-${B}-1` })
  })
})
