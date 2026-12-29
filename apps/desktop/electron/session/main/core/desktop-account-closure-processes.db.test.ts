import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { messageItemFromRow } from '@gugu/core/cloud/messageItem'
import { listAgents } from '@gugu/core/local/state/agents'
import { agentRuntimeSessionFile } from '@gugu/core/local/agent/agentRuntimeSession'
import { humanAuthSessionFile, writeHumanAuthSession } from '@gugu/core/local/identity/humanAuthSession'
import { privatePasswordVaultDirectory } from '@gugu/core/local/state/protectedPrivateStorage'
import { initializeDatabase } from '../db/initialize'
import { openPhysicalDatabase } from '../db/physical-connection'
import { createImMessageStore } from './im-messages/store'
import { createDesktopAccountClosureHost } from '../../../sessionpage/desktop-account-closure'

const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('@main/db/client', () => ({ db: {}, sqlite: {} }))
vi.mock('electron', () => ({ app: { getPath: () => paths.userData }, safeStorage: {} }))
vi.mock('../../../password-vault/beta-host', () => ({ closePasswordVaultForAccountClosure: async () => {} }))
vi.mock('../lib/file-logger', () => ({ setLogFileOwner: () => null, flushLogWrites: async () => {}, getLogFileDestination: () => null }))

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const agentOf: Record<string, string> = { [A]: 'a1111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa', [B]: 'b2222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }
let root: string
const machine = () => join(root, 'home')
const account = (owner: string) => join(paths.userData, 'accounts', owner)
const homeOf = (owner: string) => ({ ...process.env, GUGU_HOME: join(account(owner), 'home') })
const machineEnv = () => ({ ...process.env, GUGU_HOME: machine() })
const put = (file: string, text = 'x') => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, text) }
const mirror = (owner: string, env: NodeJS.ProcessEnv) => writeHumanAuthSession({
  user_id: owner, access_token: 'access', refresh_token: 'refresh', email: null, updated_at: new Date().toISOString(), refresh_owner: 'desktop',
}, env)

/** What an account leaves in `env`'s home: its roster row and that agent's sign-in. */
function agents(env: NodeJS.ProcessEnv, owners: string[]) {
  put(join(env.GUGU_HOME!, 'agents.json'), JSON.stringify({ agents: owners.map(owner => ({ gugu_user_id: agentOf[owner], ownerId: owner })) }))
  for (const owner of owners) put(agentRuntimeSessionFile(agentOf[owner]!, env))
}
function messages(owner: string) {
  const row = messageItemFromRow({ id: `m-${owner}`, chat_id: 'chat', seq: 1, sender_user_id: owner,
    content_type: 'text', content: 'kept', created_at: '2026-11-02T00:00:00Z' }, owner)!
  delete row.local_send_state
  return { writes: [{ type: 'put' as const, message: row }], ranges: [{ chatId: 'chat', fromSeq: 1, toSeq: 1, ev: 1 }] }
}
async function database<T>(owner: string, use: (connection: ReturnType<typeof openPhysicalDatabase>) => T): Promise<T> {
  const connection = openPhysicalDatabase(join(account(owner), 'gugu4.db'))
  try { await initializeDatabase(connection); return use(connection) } finally { connection.close() }
}

beforeEach(async () => {
  // The erase refuses a folder reached through a link, and macOS' temporary folder is one (/var).
  root = mkdtempSync(join(realpathSync(tmpdir()), 'closure-accounts-'))
  paths.userData = join(root, 'userData')
  vi.stubEnv('GUGU_HOME', machine())
  agents(machineEnv(), [A, B])
  await mirror(A, machineEnv())
  for (const owner of [A, B]) {
    mkdirSync(account(owner), { recursive: true })
    agents(homeOf(owner), [owner])
    await mirror(owner, homeOf(owner))
    put(join(account(owner), 'logs', 'users', owner, 'gugu-main.log'))
    put(join(paths.userData, 'logs', 'users', owner, 'gugu-main.log'))
    put(join(privatePasswordVaultDirectory(), owner, 'vault'))
    await database(owner, connection => createImMessageStore(connection).ingest(owner, messages(owner)))
  }
})
afterEach(() => { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }) })

describe('closing an account whose sessions run in their own process', () => {
  it('erases that account from its folder and the machine home, and nothing of another account', async () => {
    const accounts = { directory: account, stop: vi.fn(async () => {}), restart: vi.fn(), signOut: vi.fn(async () => {}) }
    const clearAuthMirror = vi.fn(async () => {})
    const host = createDesktopAccountClosureHost({
      profileBinding: 'profile', accounts, currentOwner: async () => A, stopOwner: async () => {},
      detachMainLog: async () => [], clearAuthMirror,
    })
    const scope = { ownerId: A, localOperationId: 'operation' }
    await host.native.receipt.put(scope, 'local-v2')
    await host.prepare(scope, 'cccccccc-cccc-4ccc-8ccc-cccccccccccc')
    await host.beginNativeErasure(scope, 'cccccccc-cccc-4ccc-8ccc-cccccccccccc')
    await host.retireMessages(A)
    await expect(host.native.eraseLocal(scope)).resolves.toMatchObject({ status: 'complete' })

    expect(accounts.stop).toHaveBeenCalledWith(A)
    expect(accounts.stop).not.toHaveBeenCalledWith(B)
    expect(clearAuthMirror).toHaveBeenCalledExactlyOnceWith(A)
    await database(A, connection => {
      expect(createImMessageStore(connection).windows(A, ['chat'], 10)).toEqual([])
      expect(() => createImMessageStore(connection).ingest(A, messages(A))).toThrow('im_account_retired')
    })
    for (const env of [homeOf(A), machineEnv()]) {
      expect(existsSync(agentRuntimeSessionFile(agentOf[A]!, env))).toBe(false)
      expect((await listAgents(env, { includeGuests: true })).map(agent => agent.gugu_user_id)).not.toContain(agentOf[A]!)
      expect(existsSync(humanAuthSessionFile(env))).toBe(false)
    }
    for (const logs of [join(account(A), 'logs'), join(paths.userData, 'logs')]) expect(existsSync(join(logs, 'users', A))).toBe(false)
    expect(existsSync(join(privatePasswordVaultDirectory(), A))).toBe(false)
    // The account's folder itself stays, as the sessions and settings in it did before.
    expect(existsSync(join(account(A), 'gugu4.db'))).toBe(true)

    await database(B, connection => expect(createImMessageStore(connection).windows(B, ['chat'], 10)).toHaveLength(1))
    expect(existsSync(agentRuntimeSessionFile(agentOf[B]!, homeOf(B)))).toBe(true)
    expect(existsSync(agentRuntimeSessionFile(agentOf[B]!, machineEnv()))).toBe(true)
    expect((await listAgents(machineEnv(), { includeGuests: true })).map(agent => agent.gugu_user_id)).toEqual([agentOf[B]!])
    expect(existsSync(humanAuthSessionFile(homeOf(B)))).toBe(true)
    expect(existsSync(join(account(B), 'logs', 'users', B))).toBe(true)
    expect(existsSync(join(paths.userData, 'logs', 'users', B))).toBe(true)
    expect(existsSync(join(privatePasswordVaultDirectory(), B))).toBe(true)

    // Kept in a file of the window's own: it opens no database for them.
    const records = join(paths.userData, 'account-closure.json')
    expect(statSync(records).mode & 0o777).toBe(0o600)
    expect(readFileSync(records, 'utf8')).toContain('account-closure')
  })

  it('leaves nothing paused after a cancel: the account\'s process starts again', async () => {
    const accounts = { directory: account, stop: vi.fn(async () => {}), restart: vi.fn(), signOut: vi.fn(async () => {}) }
    const host = createDesktopAccountClosureHost({
      profileBinding: 'profile', accounts, currentOwner: async () => A, stopOwner: async () => {},
      detachMainLog: async () => [], clearAuthMirror: async () => {},
    })
    const scope = { ownerId: A, localOperationId: 'operation' }, generation = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    await host.native.receipt.put(scope, 'local-v2')
    await host.prepare(scope, generation)
    expect(await host.isPaused(A)).toBe(true)
    await host.releaseNativePreparation(scope, generation)
    expect(accounts.restart).toHaveBeenCalledExactlyOnceWith(A)
    expect(await host.isPaused(A)).toBe(false)
    expect(await host.isSealed(A)).toBe(false)
  })
})
